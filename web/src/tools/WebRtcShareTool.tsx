import React, { useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  Check,
  Copy,
  QrCode,
  Radio,
  RotateCcw,
  Send,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import type { UploadedFile } from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import { PdfPreview } from '../components/PdfPreview';
import {
  PdfP2PReceiver,
  PdfP2PSender,
  generateRoomCode,
  type P2PState,
  type ReceivedPdfFile,
  type TransferProgress,
} from '../webrtc/p2pShare';
import { formatBytes, pdfEngine } from '../worker/client';

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function WebRtcShareTool({ initialFile, onOutputReady, onFileChange, output }: ToolPanelProps) {
  const [role, setRole] = useState<'send' | 'receive'>('send');
  const [signalMode, setSignalMode] = useState<'serverless' | 'relay'>('serverless');
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);

  const [state, setState] = useState<P2PState>('idle');
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Serverless copy/QR handshake state
  const [offerCode, setOfferCode] = useState('');
  const [answerCode, setAnswerCode] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [ackVerified, setAckVerified] = useState<boolean | null>(null);
  const [receivedFile, setReceivedFile] = useState<ReceivedPdfFile | null>(null);

  // Optional custom WebSocket relay & optional TURN server
  const [relayUrl, setRelayUrl] = useState('');
  const [roomCode, setRoomCode] = useState(() => generateRoomCode());
  const [showAdvancedIce, setShowAdvancedIce] = useState(false);
  const [turnUrl, setTurnUrl] = useState('');
  const [turnUser, setTurnUser] = useState('');
  const [turnPass, setTurnPass] = useState('');

  const senderRef = useRef<PdfP2PSender | null>(null);
  const receiverRef = useRef<PdfP2PReceiver | null>(null);

  useEffect(() => {
    if (initialFile) {
      setFiles([initialFile]);
      setRole('send');
    }
  }, [initialFile?.id]);

  useEffect(() => {
    return () => {
      senderRef.current?.close();
      receiverRef.current?.close();
    };
  }, []);

  const resetSession = () => {
    senderRef.current?.close();
    senderRef.current = null;
    receiverRef.current?.close();
    receiverRef.current = null;
    setState('idle');
    setProgress(null);
    setError(null);
    setOfferCode('');
    setAnswerCode('');
    setQrDataUrl(null);
    setAckVerified(null);
    setReceivedFile(null);
  };

  const addRawFiles = async (list: File[]) => {
    const f = list[0];
    if (!f) return;
    resetSession();
    const bytes = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(bytes)).page_count;
    } catch {}
    const uploaded: UploadedFile = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: f.name,
      bytes,
      size: bytes.length,
      pageCount,
    };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const loadSample = async () => {
    resetSession();
    try {
      const bytes = await pdfEngine.createSamplePdf(3, false);
      const info = await pdfEngine.inspectPdf(bytes);
      const uploaded: UploadedFile = {
        id: `sample-${Date.now()}`,
        name: 'sample-shared.pdf',
        bytes,
        size: bytes.length,
        pageCount: info.page_count,
      };
      setFiles([uploaded]);
      onFileChange?.(uploaded);
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      setError('Clipboard copy was blocked by the browser.');
    }
  };

  const getTurnConfig = () =>
    turnUrl.trim()
      ? {
          urls: turnUrl.trim(),
          username: turnUser.trim() || undefined,
          credential: turnPass.trim() || undefined,
        }
      : null;

  const generateQrForToken = async (token: string) => {
    // Only render QR when payload fits cleanly within standard QR capacity (< 2,200 chars)
    if (token.length > 2200) {
      setQrDataUrl(null);
      return;
    }
    try {
      const { svg } = await pdfEngine.generateBarcodeSvg({
        kind: 'qr',
        data: token,
        errorCorrection: 0,
        size: 240,
      });
      setQrDataUrl(svgToDataUrl(svg));
    } catch {
      setQrDataUrl(null);
    }
  };

  const startSender = async () => {
    const primary = files[0];
    if (!primary) {
      setError('Upload a PDF file (or load a sample PDF) to share.');
      return;
    }
    resetSession();
    try {
      const sender = new PdfP2PSender(
        { name: primary.name, bytes: primary.bytes },
        {
          onState: setState,
          onProgress: setProgress,
          onAck: setAckVerified,
          onError: setError,
        },
        getTurnConfig()
      );
      senderRef.current = sender;

      if (signalMode === 'relay') {
        if (!relayUrl.trim()) throw new Error('Enter the relay server URL (wss://...).');
        if (!roomCode.trim()) throw new Error('Enter a Room Code.');
        await sender.connectViaRelay(relayUrl.trim(), roomCode.trim().toUpperCase());
      } else {
        const code = await sender.createOfferCode();
        setOfferCode(code);
        void generateQrForToken(code);
      }
    } catch (e: any) {
      setState('error');
      setError(e?.message || String(e));
    }
  };

  const applyAnswer = async () => {
    if (!senderRef.current) return;
    setError(null);
    try {
      await senderRef.current.applyAnswerCode(answerCode);
    } catch (e: any) {
      setState('error');
      setError(e?.message || String(e));
    }
  };

  const startReceiver = async () => {
    setError(null);
    receiverRef.current?.close();
    try {
      const receiver = new PdfP2PReceiver(
        {
          onState: setState,
          onProgress: setProgress,
          onFileReceived: (file) => {
            setReceivedFile(file);
            onOutputReady({
              bytes: file.bytes,
              filename: file.filename,
              mimeType: 'application/pdf',
              message: file.verified
                ? 'Received via WebRTC P2P · integrity verified'
                : 'Received via WebRTC P2P (integrity check warning)',
            });
          },
          onError: setError,
        },
        getTurnConfig()
      );
      receiverRef.current = receiver;

      if (signalMode === 'relay') {
        if (!relayUrl.trim()) throw new Error('Enter the relay server URL (wss://...).');
        if (!roomCode.trim()) throw new Error('Enter the Sender Room Code.');
        receiver.connectViaRelay(relayUrl.trim(), roomCode.trim().toUpperCase());
      } else {
        if (!offerCode.trim()) throw new Error('Paste the Sender Offer Code first.');
        const ans = await receiver.acceptOfferAndCreateAnswer(offerCode);
        setAnswerCode(ans);
        void generateQrForToken(ans);
      }
    } catch (e: any) {
      setState('error');
      setError(e?.message || String(e));
    }
  };

  const statusDotVariant =
    state === 'completed'
      ? 'success'
      : state === 'error'
      ? 'error'
      : state === 'idle'
      ? 'neutral'
      : 'warning';

  const previewBytes =
    role === 'receive'
      ? receivedFile?.bytes ?? output?.bytes ?? null
      : files[0]?.bytes ?? null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Controls */}
      <div className="lg:col-span-5 space-y-4">
        <Card padding={4}>
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={statusDotVariant}
                  isPulsing={state === 'gathering' || state === 'connecting' || state === 'transferring'}
                  label="WebRTC status"
                />
                <Heading level={3}>Direct P2P PDF Share</Heading>
              </HStack>
              <Badge variant="green" label="Encrypted · Zero Upload" />
            </HStack>

            <Text type="supporting" size="xsm" color="secondary">
              Transfers PDFs directly browser-to-browser over WebRTC with end-to-end
              encryption and an integrity check. No server ever sees your file.
            </Text>

            <SegmentedControl
              label="Transfer role"
              size="sm"
              value={role}
              onChange={(v) => {
                resetSession();
                setRole(v as 'send' | 'receive');
              }}
            >
              <SegmentedControlItem value="send" label="Send PDF" />
              <SegmentedControlItem value="receive" label="Receive PDF" />
            </SegmentedControl>

            <SegmentedControl
              label="Connection method"
              size="sm"
              value={signalMode}
              onChange={(v) => {
                resetSession();
                setSignalMode(v as 'serverless' | 'relay');
              }}
            >
              <SegmentedControlItem value="serverless" label="Code or QR" />
              <SegmentedControlItem value="relay" label="Relay room" />
            </SegmentedControl>

            {signalMode === 'relay' && (
              <VStack gap={2}>
                <TextInput
                  label="Relay server URL"
                  size="sm"
                  value={relayUrl}
                  onChange={setRelayUrl}
                  placeholder="wss://your-signaling-worker.example.com"
                  startIcon={<Wifi className="w-4 h-4" />}
                  width="100%"
                />
                <HStack gap={2} vAlign="end">
                  <div className="flex-1">
                    <TextInput
                      label="Room Code"
                      size="sm"
                      value={roomCode}
                      onChange={(v) => setRoomCode(v.toUpperCase())}
                      placeholder="6-char room code"
                      width="100%"
                    />
                  </div>
                  {role === 'send' && (
                    <Button
                      label="New Code"
                      variant="secondary"
                      size="sm"
                      onClick={() => setRoomCode(generateRoomCode())}
                    />
                  )}
                </HStack>
              </VStack>
            )}

            <Switch
              label="Advanced: use a custom relay server (for strict networks)"
              size="sm"
              value={showAdvancedIce}
              onChange={setShowAdvancedIce}
            />

            {showAdvancedIce && (
              <VStack gap={2}>
                <TextInput
                  label="Relay server URL"
                  isOptional
                  size="sm"
                  value={turnUrl}
                  onChange={setTurnUrl}
                  placeholder="turn:turn.example.com:3478"
                  width="100%"
                />
                <div className="grid grid-cols-2 gap-2">
                  <TextInput
                    label="Username"
                    isOptional
                    size="sm"
                    value={turnUser}
                    onChange={setTurnUser}
                    width="100%"
                  />
                  <TextInput
                    label="Credential"
                    isOptional
                    type="password"
                    size="sm"
                    value={turnPass}
                    onChange={setTurnPass}
                    width="100%"
                  />
                </div>
              </VStack>
            )}
          </VStack>
        </Card>

        {role === 'send' && (
          <DropZone
            files={files}
            onFilesAdded={addRawFiles}
            onRemove={() => {
              resetSession();
              setFiles([]);
              onFileChange?.(null);
            }}
            onLoadSample={loadSample}
            label="Drop PDF to share peer-to-peer"
          />
        )}

        <Card padding={4}>
          <VStack gap={3}>
            {role === 'send' ? (
              <>
                <HStack gap={2}>
                  <Button
                    label={
                      state === 'gathering'
                        ? 'Preparing the connection...'
                        : signalMode === 'relay'
                        ? 'Host Room & Wait for Receiver'
                        : '1. Create Offer Code & QR'
                    }
                    variant="primary"
                    size="sm"
                    width="100%"
                    icon={<Send className="w-4 h-4" />}
                    isLoading={state === 'gathering'}
                    isDisabled={files.length === 0 || state === 'transferring'}
                    onClick={startSender}
                  />
                  {state !== 'idle' && (
                    <Button
                      label="Reset"
                      variant="ghost"
                      size="sm"
                      icon={<RotateCcw className="w-3.5 h-3.5" />}
                      onClick={resetSession}
                    />
                  )}
                </HStack>

                {signalMode === 'serverless' && offerCode && (
                  <VStack gap={2}>
                    <HStack hAlign="between" vAlign="center">
                      <Text size="xsm" weight="semibold">
                        Step 1: Share Offer Code with Receiver
                      </Text>
                      <Button
                        label={copiedField === 'offer' ? 'Copied' : 'Copy Offer'}
                        variant="secondary"
                        size="sm"
                        icon={
                          copiedField === 'offer' ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )
                        }
                        onClick={() => copyValue('offer', offerCode)}
                      />
                    </HStack>
                    <TextArea
                      label="Offer code"
                      isLabelHidden
                      isReadOnly
                      rows={3}
                      value={offerCode}
                      width="100%"
                    />

                    {qrDataUrl && (
                      <HStack gap={3} vAlign="center">
                        <img
                          src={qrDataUrl}
                          alt="WebRTC Offer QR Code"
                          className="w-36 h-36 rounded-lg border border-border bg-white p-1.5 shrink-0"
                        />
                        <VStack gap={1}>
                          <HStack gap={1.5} vAlign="center">
                            <QrCode className="w-4 h-4 text-primary" />
                            <Text size="xsm" weight="semibold">
                              QR Handshake
                            </Text>
                          </HStack>
                          <Text type="supporting" size="2xs" color="secondary">
                            Scan or copy this connection code into the Receiver&apos;s PdfManKit tab, then paste their reply below.
                          </Text>
                        </VStack>
                      </HStack>
                    )}

                    <Divider variant="subtle" />

                    <TextArea
                      label="Step 2: Paste Receiver's Answer Code"
                      rows={3}
                      value={answerCode}
                      onChange={setAnswerCode}
                      placeholder="Paste z1.… answer code from receiver"
                      width="100%"
                    />
                    <Button
                      label="2. Connect & Send PDF"
                      variant="primary"
                      size="sm"
                      width="100%"
                      icon={<Radio className="w-4 h-4" />}
                      isDisabled={!answerCode.trim() || state === 'transferring'}
                      onClick={applyAnswer}
                    />
                  </VStack>
                )}
              </>
            ) : (
              <>
                {signalMode === 'serverless' ? (
                  <VStack gap={2}>
                    <TextArea
                      label="Step 1: Paste Sender's Offer Code"
                      rows={3}
                      value={offerCode}
                      onChange={setOfferCode}
                      placeholder="Paste z1.… offer code from sender"
                      width="100%"
                    />
                    <HStack gap={2}>
                      <Button
                        label={
                          state === 'gathering'
                            ? 'Generating Answer...'
                            : '1. Generate Answer Code'
                        }
                        variant="primary"
                        size="sm"
                        width="100%"
                        icon={<Radio className="w-4 h-4" />}
                        isLoading={state === 'gathering'}
                        isDisabled={!offerCode.trim() || state === 'transferring'}
                        onClick={startReceiver}
                      />
                      {state !== 'idle' && (
                        <Button
                          label="Reset"
                          variant="ghost"
                          size="sm"
                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                          onClick={resetSession}
                        />
                      )}
                    </HStack>

                    {answerCode && (
                      <VStack gap={2}>
                        <HStack hAlign="between" vAlign="center">
                          <Text size="xsm" weight="semibold">
                            Step 2: Send Answer Code back to Sender
                          </Text>
                          <Button
                            label={copiedField === 'answer' ? 'Copied' : 'Copy Answer'}
                            variant="secondary"
                            size="sm"
                            icon={
                              copiedField === 'answer' ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )
                            }
                            onClick={() => copyValue('answer', answerCode)}
                          />
                        </HStack>
                        <TextArea
                          label="Answer code"
                          isLabelHidden
                          isReadOnly
                          rows={3}
                          value={answerCode}
                          width="100%"
                        />
                        {qrDataUrl && (
                          <img
                            src={qrDataUrl}
                            alt="WebRTC Answer QR Code"
                            className="w-36 h-36 rounded-lg border border-border bg-white p-1.5"
                          />
                        )}
                      </VStack>
                    )}
                  </VStack>
                ) : (
                  <HStack gap={2}>
                    <Button
                      label="Join Room & Receive PDF"
                      variant="primary"
                      size="sm"
                      width="100%"
                      icon={<Radio className="w-4 h-4" />}
                      isDisabled={state === 'transferring'}
                      onClick={startReceiver}
                    />
                    {state !== 'idle' && (
                      <Button
                        label="Reset"
                        variant="ghost"
                        size="sm"
                        icon={<RotateCcw className="w-3.5 h-3.5" />}
                        onClick={resetSession}
                      />
                    )}
                  </HStack>
                )}
              </>
            )}

            {progress && (
              <VStack gap={1.5}>
                <ProgressBar
                  label={role === 'send' ? 'Sending PDF via WebRTC' : 'Receiving PDF via WebRTC'}
                  value={progress.percent}
                  hasValueLabel
                  variant={state === 'completed' ? 'success' : 'accent'}
                />
                <Text type="code" size="2xs" color="secondary">
                  {formatBytes(progress.transferred)} / {formatBytes(progress.total)} ·{' '}
                  {formatBytes(progress.speedBps)}/s
                </Text>
              </VStack>
            )}

            {ackVerified !== null && (
              <Banner
                status={ackVerified ? 'success' : 'warning'}
                title={
                  ackVerified
                    ? 'Transfer Complete — Integrity Verified'
                    : 'Transfer Complete — Integrity Warning'
                }
                description="The other peer confirmed receipt of the full PDF over an encrypted WebRTC connection."
              />
            )}

            {receivedFile && (
              <Banner
                status={receivedFile.verified ? 'success' : 'warning'}
                title={`Received ${receivedFile.filename}`}
                description={`Integrity: ${receivedFile.verified ? 'Verified' : 'Mismatch'}. Download or chain it into any PdfManKit tool above.`}
              />
            )}

            {error && <Banner status="error" title="WebRTC Share Error" description={error} />}
          </VStack>
        </Card>
      </div>

      {/* Right Column: Live PDF Preview & Connection Info */}
      <div className="lg:col-span-7 space-y-4">
        <Card padding={3}>
          <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
            <HStack gap={2} vAlign="center">
              <ShieldCheck className="w-4 h-4 text-primary" />
              <Text size="xsm" weight="semibold">
                Direct browser-to-browser connection · encrypted
              </Text>
            </HStack>
            <Badge variant="neutral" label={`State: ${state}`} />
          </HStack>
        </Card>

        <PdfPreview
          bytes={previewBytes}
          title={
            role === 'receive'
              ? receivedFile
                ? `Received PDF — ${receivedFile.filename}`
                : 'Waiting for Peer PDF Transfer'
              : files[0]
              ? `Ready to Share — ${files[0].name}`
              : 'PDF Preview'
          }
        />
      </div>
    </div>
  );
}
