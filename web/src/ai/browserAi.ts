/**
 * Cross-browser on-device Built-in AI adapter supporting:
 * - Google Chrome Built-in AI (Gemini Nano): Prompt API, Summarizer, Translator, LanguageDetector
 * - Microsoft Edge Web AI (Phi-4-mini / Aion Instruct): Prompt API, Writing Assistance, Translator, LanguageDetector
 *
 * Strictly opt-in: never downloads or instantiates any model until the user triggers an action.
 */

export type BrowserAiVendor = 'chrome' | 'edge' | 'other';
export type ModelAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface BuiltInAiDiagnostics {
  isSecureContext: boolean;
  hasLanguageModelGlobal: boolean;
  rawPromptAvailability?: string;
  promptProbeError?: string;
}

export interface BuiltInAiCapabilities {
  vendor: BrowserAiVendor;
  promptApi: ModelAvailability;
  summarizerApi: ModelAvailability;
  translatorApi: ModelAvailability;
  languageDetectorApi: ModelAvailability;
  anyAvailable: boolean;
  diagnostics: BuiltInAiDiagnostics;
}

export interface DownloadProgressInfo {
  /** Normalized 0..100 percentage */
  percent: number;
  loaded?: number;
  total?: number;
}

interface RawDownloadEvent {
  loaded?: number;
  total?: number;
}

interface RawMonitor {
  addEventListener: (event: 'downloadprogress', handler: (e: RawDownloadEvent) => void) => void;
}

interface ExpectedModality {
  type: 'text' | 'image' | 'audio';
  languages?: string[];
}

interface RawLanguageModelSession {
  prompt: (input: string, options?: { signal?: AbortSignal }) => Promise<string>;
  promptStreaming?: (
    input: string,
    options?: { signal?: AbortSignal }
  ) =>
    | AsyncIterable<string>
    | ReadableStream<string>
    | Promise<AsyncIterable<string> | ReadableStream<string>>;
  destroy?: () => void;
  contextUsage?: number;
  contextWindow?: number;
  inputUsage?: number;
  inputQuota?: number;
  tokensSoFar?: number;
  maxTokens?: number;
}

interface RawLanguageModelGlobal {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  capabilities?: () => Promise<{ available?: string }>;
  create: (options?: {
    initialPrompts?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    systemPrompt?: string;
    expectedInputs?: ExpectedModality[];
    expectedOutputs?: ExpectedModality[];
    signal?: AbortSignal;
    monitor?: (m: RawMonitor) => void;
  }) => Promise<RawLanguageModelSession>;
}

interface RawSummarizerInstance {
  summarize: (text: string, options?: { context?: string; signal?: AbortSignal }) => Promise<string>;
  summarizeStreaming?: (
    text: string,
    options?: { context?: string; signal?: AbortSignal }
  ) =>
    | AsyncIterable<string>
    | ReadableStream<string>
    | Promise<AsyncIterable<string> | ReadableStream<string>>;
  destroy?: () => void;
}

interface RawSummarizerGlobal {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  create: (options?: {
    type?: 'key-points' | 'tldr' | 'teaser' | 'headline';
    format?: 'markdown' | 'plain-text';
    length?: 'short' | 'medium' | 'long';
    sharedContext?: string;
    expectedInputLanguages?: string[];
    outputLanguage?: string;
    signal?: AbortSignal;
    monitor?: (m: RawMonitor) => void;
  }) => Promise<RawSummarizerInstance>;
}

interface RawLanguageDetectorGlobal {
  availability?: () => Promise<string>;
  create: (options?: {
    monitor?: (m: RawMonitor) => void;
  }) => Promise<{
    detect: (text: string) => Promise<Array<{ detectedLanguage: string; confidence: number }>>;
    destroy?: () => void;
  }>;
}

interface RawTranslatorGlobal {
  availability?: (options: { sourceLanguage: string; targetLanguage: string }) => Promise<string>;
  create: (options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (m: RawMonitor) => void;
  }) => Promise<{
    translate: (text: string) => Promise<string>;
    translateStreaming?: (
      text: string
    ) =>
      | AsyncIterable<string>
      | ReadableStream<string>
      | Promise<AsyncIterable<string> | ReadableStream<string>>;
    destroy?: () => void;
  }>;
}

/**
 * Shared session I/O declaration matching Chrome's Prompt API specification & official
 * Prompt API Playground (`expectedInputs` / `expectedOutputs` passed to both
 * `availability()` and `create()`).
 */
const DEFAULT_PROMPT_IO = {
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

function getGlobals(): {
  LanguageModel?: RawLanguageModelGlobal;
  Summarizer?: RawSummarizerGlobal;
  Translator?: RawTranslatorGlobal;
  LanguageDetector?: RawLanguageDetectorGlobal;
} {
  const s = (typeof self !== 'undefined' ? self : globalThis) as Record<string, any>;
  const g = globalThis as Record<string, any>;
  const legacyAi = s.ai ?? g.ai;
  return {
    LanguageModel: s.LanguageModel ?? g.LanguageModel ?? legacyAi?.languageModel,
    Summarizer: s.Summarizer ?? g.Summarizer ?? legacyAi?.summarizer,
    Translator: s.Translator ?? g.Translator ?? legacyAi?.translator,
    LanguageDetector: s.LanguageDetector ?? g.LanguageDetector ?? legacyAi?.languageDetector,
  };
}

export function hasPromptApiGlobal(): boolean {
  return Boolean(getGlobals().LanguageModel);
}

export function detectBrowserVendor(): BrowserAiVendor {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  if (/\bEdg\//i.test(ua)) return 'edge';
  if (/\bChrome\//i.test(ua) && !/\bOPR\//i.test(ua)) return 'chrome';
  return 'other';
}

function normalizeAvailability(raw: unknown): ModelAvailability {
  const val = String(raw || '').toLowerCase();
  if (val === 'available' || val === 'readily') return 'available';
  if (val === 'downloadable' || val === 'after-download') return 'downloadable';
  if (val === 'downloading') return 'downloading';
  return 'unavailable';
}

function makeMonitor(onProgress?: (info: DownloadProgressInfo) => void) {
  if (!onProgress) return undefined;
  return (m: RawMonitor) => {
    m.addEventListener('downloadprogress', (e: RawDownloadEvent) => {
      const loaded = typeof e.loaded === 'number' ? e.loaded : 0;
      const total = typeof e.total === 'number' ? e.total : 0;
      // Chrome emits loaded in 0..1; Edge emits loaded & total bytes.
      const ratio = total > 0 ? loaded / total : loaded <= 1 ? loaded : 0;
      const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
      onProgress({ percent, loaded, total: total > 0 ? total : undefined });
    });
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function probePromptApiAvailability(LanguageModel?: RawLanguageModelGlobal): Promise<{
  status: ModelAvailability;
  raw?: string;
  error?: string;
}> {
  if (!LanguageModel) {
    return { status: 'unavailable' };
  }

  let lastError: string | undefined;
  let lastRaw: string | undefined;

  if (typeof LanguageModel.availability === 'function') {
    const attempts: Array<Record<string, unknown> | undefined> = [
      // 1. Exact Chrome Prompt API Playground options shape
      {
        initialPrompts: [{ role: 'system', content: 'You are a helpful assistant.' }],
        ...DEFAULT_PROMPT_IO,
      },
      // 2. Modality/language I/O options only
      DEFAULT_PROMPT_IO,
      // 3. No-arg fallback for Edge / earlier Chrome builds
      undefined,
    ];

    for (const opts of attempts) {
      try {
        const raw = await withTimeout(
          opts ? LanguageModel.availability(opts) : LanguageModel.availability(),
          3500,
          'LanguageModel.availability'
        );
        lastRaw = String(raw);
        const norm = normalizeAvailability(raw);
        if (norm !== 'unavailable') {
          return { status: norm, raw: lastRaw };
        }
      } catch (e: any) {
        const msg = e?.message || String(e);
        lastError = msg;
        if (msg.includes('timed out')) break;
      }
    }
  }

  if (typeof LanguageModel.capabilities === 'function') {
    try {
      const cap = await withTimeout(LanguageModel.capabilities(), 3500, 'LanguageModel.capabilities');
      lastRaw = String(cap?.available ?? '');
      const norm = normalizeAvailability(cap?.available);
      if (norm !== 'unavailable') {
        return { status: norm, raw: lastRaw };
      }
    } catch (e: any) {
      lastError = e?.message || String(e);
    }
  }

  return { status: 'unavailable', raw: lastRaw, error: lastError };
}

export async function probeBuiltInAi(): Promise<BuiltInAiCapabilities> {
  const vendor = detectBrowserVendor();
  const secure = typeof window === 'undefined' ? true : Boolean(window.isSecureContext);
  const { LanguageModel, Summarizer, Translator, LanguageDetector } = getGlobals();

  const [promptProbe, summarizerApi, languageDetectorApi, translatorApi] = await Promise.all([
    probePromptApiAvailability(LanguageModel),
    (async (): Promise<ModelAvailability> => {
      if (!Summarizer || typeof Summarizer.availability !== 'function') return 'unavailable';
      try {
        const raw = await withTimeout(
          Summarizer.availability({ expectedInputLanguages: ['en'], outputLanguage: 'en' }),
          3500,
          'Summarizer.availability'
        );
        return normalizeAvailability(raw);
      } catch {
        try {
          return normalizeAvailability(
            await withTimeout(Summarizer.availability(), 3500, 'Summarizer.availability')
          );
        } catch {
          return 'unavailable';
        }
      }
    })(),
    (async (): Promise<ModelAvailability> => {
      if (!LanguageDetector || typeof LanguageDetector.availability !== 'function') return 'unavailable';
      try {
        return normalizeAvailability(
          await withTimeout(LanguageDetector.availability(), 3500, 'LanguageDetector.availability')
        );
      } catch {
        return 'unavailable';
      }
    })(),
    (async (): Promise<ModelAvailability> => {
      if (!Translator || typeof Translator.availability !== 'function') return 'unavailable';
      try {
        return normalizeAvailability(
          await withTimeout(
            Translator.availability({ sourceLanguage: 'en', targetLanguage: 'es' }),
            3500,
            'Translator.availability'
          )
        );
      } catch {
        return 'downloadable';
      }
    })(),
  ]);

  const promptApi = promptProbe.status;
  const anyAvailable =
    promptApi !== 'unavailable' ||
    summarizerApi !== 'unavailable' ||
    translatorApi !== 'unavailable';

  return {
    vendor,
    promptApi,
    summarizerApi,
    translatorApi,
    languageDetectorApi,
    anyAvailable,
    diagnostics: {
      isSecureContext: secure,
      hasLanguageModelGlobal: Boolean(LanguageModel),
      rawPromptAvailability: promptProbe.raw,
      promptProbeError: promptProbe.error,
    },
  };
}

/**
 * Safely consumes either AsyncIterable<string> or ReadableStream<string>
 * and handles both delta-chunk streams (W3C spec) and cumulative-chunk streams (older builds).
 */
async function consumeTextStream(
  streamOrPromise:
    | AsyncIterable<string>
    | ReadableStream<string>
    | Promise<AsyncIterable<string> | ReadableStream<string>>,
  onUpdate: (fullText: string) => void
): Promise<string> {
  const stream = await streamOrPromise;
  let accumulated = '';
  let previousChunk = '';
  const handleChunk = (chunk: string) => {
    if (!chunk) return;
    if (previousChunk && chunk.startsWith(previousChunk)) {
      accumulated += chunk.slice(previousChunk.length);
    } else if (accumulated.length > 0 && chunk.startsWith(accumulated)) {
      accumulated = chunk;
    } else {
      accumulated += chunk;
    }
    previousChunk = chunk;
    onUpdate(accumulated);
  };

  if (typeof (stream as ReadableStream<string>).getReader === 'function') {
    const reader = (stream as ReadableStream<string>).getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (typeof value === 'string') handleChunk(value);
      }
    } finally {
      reader.releaseLock();
    }
    return accumulated;
  }

  for await (const chunk of stream as AsyncIterable<string>) {
    if (typeof chunk === 'string') handleChunk(chunk);
  }
  return accumulated;
}

export class LocalPromptSession {
  private session: RawLanguageModelSession;

  private constructor(session: RawLanguageModelSession) {
    this.session = session;
  }

  static async create(options: {
    systemPrompt: string;
    signal?: AbortSignal;
    onDownloadProgress?: (info: DownloadProgressInfo) => void;
  }): Promise<LocalPromptSession> {
    const { LanguageModel } = getGlobals();
    if (!LanguageModel) {
      throw new Error(
        'Browser Built-in Prompt API (LanguageModel) is not exposed on this origin.'
      );
    }
    const monitor = makeMonitor(options.onDownloadProgress);

    // 1. Modern Chrome / W3C WebML signature (matches official Chrome Prompt API Playground)
    try {
      const session = await LanguageModel.create({
        initialPrompts: [{ role: 'system', content: options.systemPrompt }],
        ...DEFAULT_PROMPT_IO,
        signal: options.signal,
        monitor,
      });
      return new LocalPromptSession(session);
    } catch (firstErr: any) {
      if (firstErr?.name === 'AbortError' || firstErr?.name === 'NotAllowedError') {
        throw firstErr;
      }
      // 2. Fallback without expectedInputs / expectedOutputs (Edge or earlier Chrome builds)
      try {
        const session = await LanguageModel.create({
          initialPrompts: [{ role: 'system', content: options.systemPrompt }],
          signal: options.signal,
          monitor,
        });
        return new LocalPromptSession(session);
      } catch (secondErr: any) {
        if (secondErr?.name === 'AbortError' || secondErr?.name === 'NotAllowedError') {
          throw secondErr;
        }
        // 3. Legacy fallback accepting systemPrompt directly
        const session = await LanguageModel.create({
          systemPrompt: options.systemPrompt,
          signal: options.signal,
          monitor,
        });
        return new LocalPromptSession(session);
      }
    }
  }

  get usage(): { used: number; quota: number } | null {
    const quota =
      this.session.contextWindow ?? this.session.inputQuota ?? this.session.maxTokens;
    const used =
      this.session.contextUsage ?? this.session.inputUsage ?? this.session.tokensSoFar;
    if (typeof used === 'number' && typeof quota === 'number') {
      return { used, quota };
    }
    return null;
  }

  async promptStreaming(
    input: string,
    onUpdate: (fullText: string) => void,
    signal?: AbortSignal
  ): Promise<string> {
    if (typeof this.session.promptStreaming === 'function') {
      const stream = this.session.promptStreaming(input, { signal });
      return consumeTextStream(stream, onUpdate);
    }
    const full = await this.session.prompt(input, { signal });
    onUpdate(full);
    return full;
  }

  destroy(): void {
    try {
      this.session.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function summarizeLocally(options: {
  text: string;
  type: 'key-points' | 'tldr' | 'teaser';
  length: 'short' | 'medium' | 'long';
  context?: string;
  signal?: AbortSignal;
  onDownloadProgress?: (info: DownloadProgressInfo) => void;
  onUpdate: (fullText: string) => void;
}): Promise<{ text: string; engine: 'Summarizer API' | 'Prompt API' }> {
  const { Summarizer } = getGlobals();
  const trimmed = options.text.slice(0, 14000);

  if (Summarizer && typeof Summarizer.create === 'function') {
    try {
      let avail: ModelAvailability = 'available';
      if (typeof Summarizer.availability === 'function') {
        try {
          avail = normalizeAvailability(
            await Summarizer.availability({
              expectedInputLanguages: ['en'],
              outputLanguage: 'en',
            })
          );
        } catch {
          avail = normalizeAvailability(await Summarizer.availability());
        }
      }
      if (avail !== 'unavailable') {
        const summarizer = await Summarizer.create({
          type: options.type,
          format: 'markdown',
          length: options.length,
          sharedContext: options.context,
          expectedInputLanguages: ['en'],
          outputLanguage: 'en',
          signal: options.signal,
          monitor: makeMonitor(options.onDownloadProgress),
        });
        try {
          if (typeof summarizer.summarizeStreaming === 'function') {
            const out = await consumeTextStream(
              summarizer.summarizeStreaming(trimmed, {
                context: options.context,
                signal: options.signal,
              }),
              options.onUpdate
            );
            return { text: out, engine: 'Summarizer API' };
          }
          const out = await summarizer.summarize(trimmed, {
            context: options.context,
            signal: options.signal,
          });
          options.onUpdate(out);
          return { text: out, engine: 'Summarizer API' };
        } finally {
          summarizer.destroy?.();
        }
      }
    } catch {
      // Fall through to Prompt API
    }
  }

  // Fallback via Prompt API (works on both Chrome Gemini Nano and Edge Phi-4-mini / Aion)
  const styleDesc =
    options.type === 'key-points'
      ? 'bulleted key points in Markdown'
      : options.type === 'tldr'
      ? 'a concise TL;DR executive summary'
      : 'a brief overview teaser';
  const session = await LocalPromptSession.create({
    systemPrompt: `You summarize PDF documents concisely and accurately in Markdown. Never invent facts not present in the document.`,
    signal: options.signal,
    onDownloadProgress: options.onDownloadProgress,
  });
  try {
    const out = await session.promptStreaming(
      `Produce a ${options.length} ${styleDesc} of the following PDF content:\n\n${trimmed}`,
      options.onUpdate,
      options.signal
    );
    return { text: out, engine: 'Prompt API' };
  } finally {
    session.destroy();
  }
}

export async function detectLanguageLocally(
  sampleText: string,
  onDownloadProgress?: (info: DownloadProgressInfo) => void
): Promise<{ code: string; confidence: number } | null> {
  const { LanguageDetector } = getGlobals();
  if (!LanguageDetector || typeof LanguageDetector.create !== 'function') return null;
  try {
    const detector = await LanguageDetector.create({
      monitor: makeMonitor(onDownloadProgress),
    });
    try {
      const results = await detector.detect(sampleText.slice(0, 2000));
      if (results && results.length > 0 && results[0].detectedLanguage) {
        return {
          code: results[0].detectedLanguage,
          confidence: results[0].confidence ?? 1,
        };
      }
    } finally {
      detector.destroy?.();
    }
  } catch {
    return null;
  }
  return null;
}

export async function translateLocally(options: {
  text: string;
  sourceLanguage?: string;
  targetLanguage: string;
  targetLanguageLabel: string;
  signal?: AbortSignal;
  onDownloadProgress?: (info: DownloadProgressInfo) => void;
  onUpdate: (fullText: string) => void;
}): Promise<{ text: string; detectedSource?: string; engine: 'Translator API' | 'Prompt API' }> {
  const { Translator } = getGlobals();
  let sourceLang = options.sourceLanguage;
  if (!sourceLang || sourceLang === 'auto') {
    const detected = await detectLanguageLocally(options.text, options.onDownloadProgress);
    sourceLang = detected?.code || 'en';
  }

  if (
    Translator &&
    typeof Translator.create === 'function' &&
    sourceLang !== options.targetLanguage
  ) {
    try {
      const avail =
        typeof Translator.availability === 'function'
          ? normalizeAvailability(
              await Translator.availability({
                sourceLanguage: sourceLang,
                targetLanguage: options.targetLanguage,
              })
            )
          : 'available';
      if (avail !== 'unavailable') {
        const translator = await Translator.create({
          sourceLanguage: sourceLang,
          targetLanguage: options.targetLanguage,
          monitor: makeMonitor(options.onDownloadProgress),
        });
        try {
          // Translate in ~3,500-char paragraph chunks for reliable on-device throughput
          const chunks = splitTextForTranslation(options.text, 3500);
          const translatedParts: string[] = [];
          for (const chunk of chunks) {
            if (options.signal?.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const part = await translator.translate(chunk);
            translatedParts.push(part);
            options.onUpdate(translatedParts.join('\n\n'));
          }
          return {
            text: translatedParts.join('\n\n'),
            detectedSource: sourceLang,
            engine: 'Translator API',
          };
        } finally {
          translator.destroy?.();
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      // Fall through to Prompt API
    }
  }

  // Fallback via Prompt API
  const session = await LocalPromptSession.create({
    systemPrompt: `You are a precise document translator. Preserve Markdown structure (headings, lists, tables) and translate faithfully into ${options.targetLanguageLabel}. Output only the translation.`,
    signal: options.signal,
    onDownloadProgress: options.onDownloadProgress,
  });
  try {
    const out = await session.promptStreaming(
      `Translate the following PDF content into ${options.targetLanguageLabel}:\n\n${options.text.slice(0, 10000)}`,
      options.onUpdate,
      options.signal
    );
    return { text: out, detectedSource: sourceLang, engine: 'Prompt API' };
  } finally {
    session.destroy();
  }
}

function splitTextForTranslation(text: string, maxChars: number): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';
  for (const p of paragraphs) {
    if ((current + '\n\n' + p).length > maxChars && current.length > 0) {
      chunks.push(current);
      current = p;
    } else {
      current = current ? `${current}\n\n${p}` : p;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [text.slice(0, maxChars)];
}

/**
 * Selects the most relevant PDF pages for a user's question to stay cleanly
 * inside small on-device context windows (Gemini Nano / Edge Phi-4-mini).
 */
export function selectRelevantContext(
  pages: string[],
  query: string,
  maxChars = 9500
): { context: string; citedPages: number[] } {
  if (pages.length === 0) return { context: '', citedPages: [] };

  const tokens = Array.from(
    new Set(
      query
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    )
  );

  const scored = pages.map((text, idx) => {
    const lower = text.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      let pos = 0;
      let hits = 0;
      while ((pos = lower.indexOf(tok, pos)) !== -1 && hits < 8) {
        hits++;
        pos += tok.length;
      }
      score += hits * (tok.length >= 6 ? 2 : 1);
    }
    // Slight tie-breaker favoring earlier pages (title/abstract/TOC)
    score += idx === 0 ? 0.5 : 0;
    return { idx, text, score };
  });

  const hasMatches = scored.some((s) => s.score > 0.5);
  const ordered = hasMatches
    ? [...scored].sort((a, b) => b.score - a.score || a.idx - b.idx)
    : scored;

  const picked: Array<{ idx: number; text: string }> = [];
  let used = 0;
  for (const item of ordered) {
    if (!item.text.trim()) continue;
    const header = `--- [Page ${item.idx + 1}] ---\n`;
    const budget = maxChars - used - header.length;
    if (budget < 300) break;
    const snippet = item.text.length > budget ? `${item.text.slice(0, budget)}\n[...truncated]` : item.text;
    picked.push({ idx: item.idx, text: `${header}${snippet}` });
    used += header.length + snippet.length + 2;
  }

  picked.sort((a, b) => a.idx - b.idx);
  return {
    context: picked.map((p) => p.text).join('\n\n'),
    citedPages: picked.map((p) => p.idx + 1),
  };
}
