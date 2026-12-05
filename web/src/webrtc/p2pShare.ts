/**
 * End-to-end encrypted (DTLS) peer-to-peer PDF file transfer over WebRTC RTCDataChannel.
 * Uses free Cloudflare & Google STUN servers by default, with optional custom TURN and
 * optional custom WebSocket signaling relay for room codes.
 */

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export interface TurnConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export interface TransferProgress {
  transferred: number;
  total: number;
  percent: number;
  speedBps: number;
}

export interface ReceivedPdfFile {
  filename: string;
  bytes: Uint8Array;
  sha256: string;
  verified: boolean;
}

export type P2PState =
  | 'idle'
  | 'gathering'
  | 'waiting-answer'
  | 'connecting'
  | 'transferring'
  | 'completed'
  | 'error';

interface ControlHeader {
  t: 'meta';
  name: string;
  size: number;
  sha256: string;
  chunkSize: number;
}

interface ControlDone {
  t: 'done';
}

interface ControlAck {
  t: 'ack';
  verified: boolean;
}

const CHUNK_SIZE = 32 * 1024; // 32 KB — fast and safe under SCTP max message size across all browsers
const HIGH_WATER_MARK = 512 * 1024;
const LOW_WATER_MARK = 128 * 1024;

export function buildIceServers(turn?: TurnConfig | null): RTCIceServer[] {
  const servers = [...DEFAULT_ICE_SERVERS];
  if (turn?.urls?.trim()) {
    const entry: RTCIceServer = { urls: turn.urls.trim() };
    if (turn.username?.trim()) entry.username = turn.username.trim();
    if (turn.credential?.trim()) entry.credential = turn.credential.trim();
    servers.push(entry);
  }
  return servers;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Compresses an SDP description using native CompressionStream('deflate-raw')
 * for compact copy/paste & QR codes, with graceful fallback to raw base64url.
 */
export async function encodeSignal(desc: RTCSessionDescriptionInit): Promise<string> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify({ type: desc.type, sdp: desc.sdp }));
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const readablePromise = new Response(cs.readable).arrayBuffer();
      const writer = cs.writable.getWriter();
      await writer.write(jsonBytes);
      await writer.close();
      const compressed = new Uint8Array(await readablePromise);
      return `z1.${toBase64Url(compressed)}`;
    } catch {
      // Fallback below
    }
  }
  return `r1.${toBase64Url(jsonBytes)}`;
}

export async function decodeSignal(token: string): Promise<RTCSessionDescriptionInit> {
  const trimmed = token.trim();
  if (!trimmed) throw new Error('Paste a valid WebRTC Offer or Answer code.');
  if (trimmed.startsWith('z1.')) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support DecompressionStream for compressed codes.');
    }
    const raw = fromBase64Url(trimmed.slice(3));
    const ds = new DecompressionStream('deflate-raw');
    const readablePromise = new Response(ds.readable).arrayBuffer();
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    await writer.write(copy);
    await writer.close();
    const plain = new TextDecoder().decode(await readablePromise);
    return JSON.parse(plain) as RTCSessionDescriptionInit;
  }
  if (trimmed.startsWith('r1.')) {
    const plain = new TextDecoder().decode(fromBase64Url(trimmed.slice(3)));
    return JSON.parse(plain) as RTCSessionDescriptionInit;
  }
  // Also accept raw JSON SDP
  return JSON.parse(trimmed) as RTCSessionDescriptionInit;
}

async function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 4000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }, timeoutMs);
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

function waitForBufferDrain(dc: RTCDataChannel): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('DataChannel closed during transfer.'));
    };
    const cleanup = () => {
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
    };
    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
  });
}

export class PdfP2PSender {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel;
  private ws: WebSocket | null = null;
  private closed = false;

  constructor(
    private readonly file: { name: string; bytes: Uint8Array },
    private readonly callbacks: {
      onState: (state: P2PState) => void;
      onProgress: (p: TransferProgress) => void;
      onAck: (verified: boolean) => void;
      onError: (msg: string) => void;
    },
    turn?: TurnConfig | null
  ) {
    this.pc = new RTCPeerConnection({ iceServers: buildIceServers(turn) });
    this.dc = this.pc.createDataChannel('pdfmankit-file', { ordered: true });
    this.dc.binaryType = 'arraybuffer';
    this.dc.bufferedAmountLowThreshold = LOW_WATER_MARK;

    this.dc.onopen = () => {
      void this.streamFile();
    };
    this.dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as ControlAck;
          if (msg.t === 'ack') {
            this.callbacks.onAck(msg.verified);
            this.callbacks.onState('completed');
          }
        } catch {
          // Ignore malformed control frames
        }
      }
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'disconnected') {
        if (!this.closed) this.callbacks.onError('Peer connection failed or disconnected.');
      }
    };
  }

  async createOfferCode(): Promise<string> {
    this.callbacks.onState('gathering');
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await waitForIceGathering(this.pc);
    this.callbacks.onState('waiting-answer');
    if (!this.pc.localDescription) throw new Error('Failed to create WebRTC offer.');
    return encodeSignal(this.pc.localDescription);
  }

  async applyAnswerCode(answerCode: string): Promise<void> {
    this.callbacks.onState('connecting');
    const answer = await decodeSignal(answerCode);
    await this.pc.setRemoteDescription(answer);
  }

  async connectViaRelay(relayUrl: string, roomCode: string): Promise<void> {
    const offerCode = await this.createOfferCode();
    this.ws = new WebSocket(relayUrl);
    this.ws.onopen = () => {
      this.ws?.send(JSON.stringify({ type: 'join', role: 'sender', room: roomCode }));
      this.ws?.send(JSON.stringify({ type: 'offer', room: roomCode, payload: offerCode }));
    };
    this.ws.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'peer-joined') {
          this.ws?.send(JSON.stringify({ type: 'offer', room: roomCode, payload: offerCode }));
        } else if (msg.type === 'answer' && typeof msg.payload === 'string') {
          await this.applyAnswerCode(msg.payload);
        }
      } catch (err: any) {
        this.callbacks.onError(err?.message || 'Signaling relay error');
      }
    };
    this.ws.onerror = () => {
      this.callbacks.onError('Could not connect to custom WebSocket signaling relay.');
    };
  }

  private async streamFile(): Promise<void> {
    try {
      this.callbacks.onState('transferring');
      const { name, bytes } = this.file;
      const hash = await sha256Hex(bytes);
      const header: ControlHeader = {
        t: 'meta',
        name,
        size: bytes.byteLength,
        sha256: hash,
        chunkSize: CHUNK_SIZE,
      };
      this.dc.send(JSON.stringify(header));

      const t0 = performance.now();
      let offset = 0;
      while (offset < bytes.byteLength) {
        if (this.closed || this.dc.readyState !== 'open') {
          throw new Error('Transfer cancelled or connection closed.');
        }
        if (this.dc.bufferedAmount > HIGH_WATER_MARK) {
          await waitForBufferDrain(this.dc);
        }
        const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
        this.dc.send(bytes.slice(offset, end));
        offset = end;
        const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
        this.callbacks.onProgress({
          transferred: offset,
          total: bytes.byteLength,
          percent: Math.round((offset / Math.max(1, bytes.byteLength)) * 100),
          speedBps: offset / elapsedSec,
        });
      }

      const doneMsg: ControlDone = { t: 'done' };
      this.dc.send(JSON.stringify(doneMsg));
    } catch (err: any) {
      if (!this.closed) {
        this.callbacks.onState('error');
        this.callbacks.onError(err?.message || String(err));
      }
    }
  }

  close(): void {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {}
    try {
      this.dc.close();
    } catch {}
    try {
      this.pc.close();
    } catch {}
  }
}

export class PdfP2PReceiver {
  private pc: RTCPeerConnection;
  private ws: WebSocket | null = null;
  private closed = false;

  constructor(
    private readonly callbacks: {
      onState: (state: P2PState) => void;
      onProgress: (p: TransferProgress) => void;
      onFileReceived: (file: ReceivedPdfFile) => void;
      onError: (msg: string) => void;
    },
    turn?: TurnConfig | null
  ) {
    this.pc = new RTCPeerConnection({ iceServers: buildIceServers(turn) });
    this.pc.ondatachannel = (ev) => {
      this.attachChannel(ev.channel);
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'disconnected') {
        if (!this.closed) this.callbacks.onError('Peer connection failed or disconnected.');
      }
    };
  }

  async acceptOfferAndCreateAnswer(offerCode: string): Promise<string> {
    this.callbacks.onState('gathering');
    const offer = await decodeSignal(offerCode);
    await this.pc.setRemoteDescription(offer);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await waitForIceGathering(this.pc);
    this.callbacks.onState('connecting');
    if (!this.pc.localDescription) throw new Error('Failed to create WebRTC answer.');
    return encodeSignal(this.pc.localDescription);
  }

  connectViaRelay(relayUrl: string, roomCode: string): void {
    this.callbacks.onState('connecting');
    this.ws = new WebSocket(relayUrl);
    this.ws.onopen = () => {
      this.ws?.send(JSON.stringify({ type: 'join', role: 'receiver', room: roomCode }));
    };
    this.ws.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'offer' && typeof msg.payload === 'string') {
          const answerCode = await this.acceptOfferAndCreateAnswer(msg.payload);
          this.ws?.send(JSON.stringify({ type: 'answer', room: roomCode, payload: answerCode }));
        }
      } catch (err: any) {
        this.callbacks.onError(err?.message || 'Signaling relay error');
      }
    };
    this.ws.onerror = () => {
      this.callbacks.onError('Could not connect to custom WebSocket signaling relay.');
    };
  }

  private attachChannel(dc: RTCDataChannel): void {
    dc.binaryType = 'arraybuffer';
    let meta: ControlHeader | null = null;
    const chunks: Uint8Array[] = [];
    let received = 0;
    let t0 = performance.now();

    dc.onmessage = async (ev) => {
      try {
        if (typeof ev.data === 'string') {
          const msg = JSON.parse(ev.data) as ControlHeader | ControlDone;
          if (msg.t === 'meta') {
            meta = msg;
            chunks.length = 0;
            received = 0;
            t0 = performance.now();
            this.callbacks.onState('transferring');
          } else if (msg.t === 'done' && meta) {
            const combined = new Uint8Array(received);
            let pos = 0;
            for (const c of chunks) {
              combined.set(c, pos);
              pos += c.byteLength;
            }
            const actualHash = await sha256Hex(combined);
            const verified = actualHash === meta.sha256;
            const ack: ControlAck = { t: 'ack', verified };
            try {
              dc.send(JSON.stringify(ack));
            } catch {}
            this.callbacks.onState('completed');
            this.callbacks.onFileReceived({
              filename: meta.name,
              bytes: combined,
              sha256: actualHash,
              verified,
            });
          }
          return;
        }

        const chunk =
          ev.data instanceof ArrayBuffer
            ? new Uint8Array(ev.data)
            : new Uint8Array(await (ev.data as Blob).arrayBuffer());
        chunks.push(chunk);
        received += chunk.byteLength;
        const total = meta?.size || received;
        const elapsedSec = Math.max(0.05, (performance.now() - t0) / 1000);
        this.callbacks.onProgress({
          transferred: received,
          total,
          percent: Math.min(100, Math.round((received / Math.max(1, total)) * 100)),
          speedBps: received / elapsedSec,
        });
      } catch (err: any) {
        this.callbacks.onState('error');
        this.callbacks.onError(err?.message || String(err));
      }
    };
  }

  close(): void {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {}
    try {
      this.pc.close();
    } catch {}
  }
}

export function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rand = new Uint8Array(6);
  crypto.getRandomValues(rand);
  return Array.from(rand)
    .map((n) => alphabet[n % alphabet.length])
    .join('');
}
