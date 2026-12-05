/**
 * On-demand LlamaIndex LiteParse WASM + opt-in OCRia-nano-1 Web Worker.
 *
 * Zero bundle footprint: dynamically loads @llamaindex/liteparse-wasm (Apache-2.0)
 * from a CDN only when the user explicitly opts in, and only downloads OCRia-nano-1
 * weights (modified OpenRAIL — personal & research use) when separately enabled.
 */

export const DEFAULT_LITEPARSE_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@llamaindex/liteparse-wasm@2.22.0/pkg/liteparse_wasm.js';

interface LiteParseModule {
  default: (moduleOrPath?: unknown) => Promise<unknown>;
  LiteParse: {
    new (config?: Record<string, unknown>): {
      parse: (bytes: Uint8Array) => Promise<any>;
      isComplex?: (bytes: Uint8Array) => Promise<any[]>;
      free?: () => void;
    };
    withOcriaNano?: (
      config: Record<string, unknown>,
      ocria: unknown
    ) => {
      parse: (bytes: Uint8Array) => Promise<any>;
      isComplex?: (bytes: Uint8Array) => Promise<any[]>;
      free?: () => void;
    };
  };
  OcriaNano?: {
    fromUrl: (options?: {
      baseUrl?: string;
      scripts?: string[];
      layout?: boolean;
      verify?: boolean;
    }) => Promise<unknown>;
  };
}

interface ProgressPayload {
  phase: 'downloading-wasm' | 'initializing-wasm' | 'downloading-ocr' | 'loading-ocr' | 'parsing' | 'ready';
  label: string;
  file?: string;
  loadedBytes?: number;
  totalBytes?: number;
  percent?: number;
  filesCompleted?: number;
  filesTotal?: number;
  ocrPagesCompleted?: number;
  wasmLoaded: boolean;
  ocriaLoaded: boolean;
  ocriaScripts?: string[];
  ocriaLayout?: boolean;
}

let loadedUrl: string | null = null;
let loadedMod: LiteParseModule | null = null;
let loadPromise: Promise<LiteParseModule> | null = null;

let cachedOcriaKey: string | null = null;
let cachedOcriaHandle: unknown | null = null;
let cachedOcriaScripts: string[] = [];
let cachedOcriaLayout = false;

const nativeFetch = self.fetch.bind(self);

let activeDownloadContext: {
  id: number;
  phase: 'downloading-wasm' | 'downloading-ocr';
  filesCompleted: number;
  filesTotal: number;
  fileBytes: Map<string, { loaded: number; total: number }>;
  lastEmitAt: number;
} | null = null;

function emitProgress(id: number, partial: Omit<ProgressPayload, 'wasmLoaded' | 'ocriaLoaded' | 'ocriaScripts' | 'ocriaLayout'>) {
  const progress: ProgressPayload = {
    ...partial,
    wasmLoaded: Boolean(loadedMod),
    ocriaLoaded: Boolean(cachedOcriaHandle),
    ocriaScripts: cachedOcriaHandle ? cachedOcriaScripts : undefined,
    ocriaLayout: cachedOcriaHandle ? cachedOcriaLayout : undefined,
  };
  self.postMessage({ type: 'progress', id, progress });
}

function shortFilename(url: string): string {
  try {
    const clean = url.split('?')[0];
    const parts = clean.split('/');
    return parts[parts.length - 1] || clean;
  } catch {
    return url;
  }
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Wraps global fetch inside this worker so LiteParse WASM binary and OCRia-nano-1
 * Hugging Face model downloads stream real byte-level progress back to the UI.
 */
self.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const ctx = activeDownloadContext;
  const resp = await nativeFetch(input, init);
  if (!ctx || !resp.ok || !resp.body) {
    return resp;
  }

  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const file = shortFilename(urlStr);
  const contentLength = Number(resp.headers.get('content-length') || 0);
  ctx.fileBytes.set(file, { loaded: 0, total: contentLength });

  const emitAggregated = (force = false) => {
    const now = performance.now();
    if (!force && now - ctx.lastEmitAt < 80) return;
    ctx.lastEmitAt = now;

    let sumLoaded = 0;
    let sumTotal = 0;
    for (const v of ctx.fileBytes.values()) {
      sumLoaded += v.loaded;
      sumTotal += v.total > 0 ? v.total : v.loaded;
    }
    const percent =
      sumTotal > 0 ? Math.max(0, Math.min(99, Math.round((sumLoaded / sumTotal) * 100))) : undefined;

    const label =
      ctx.phase === 'downloading-wasm'
        ? `Downloading LiteParse WASM (${file}${sumTotal > 0 ? ` · ${formatMb(sumLoaded)} / ${formatMb(sumTotal)}` : ''})`
        : `Downloading OCRia-nano-1 model: ${file}${
            sumTotal > 0 ? ` (${formatMb(sumLoaded)} / ${formatMb(sumTotal)})` : ` (${formatMb(sumLoaded)})`
          }`;

    emitProgress(ctx.id, {
      phase: ctx.phase,
      label,
      file,
      loadedBytes: sumLoaded,
      totalBytes: sumTotal > 0 ? sumTotal : undefined,
      percent,
      filesCompleted: ctx.filesCompleted,
      filesTotal: ctx.filesTotal > 0 ? ctx.filesTotal : ctx.fileBytes.size,
    });
  };

  emitAggregated(true);

  const reader = resp.body.getReader();
  const trackedStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        const entry = ctx.fileBytes.get(file);
        if (entry && entry.total === 0) entry.total = entry.loaded;
        ctx.filesCompleted += 1;
        emitAggregated(true);
        controller.close();
        return;
      }
      if (value) {
        const entry = ctx.fileBytes.get(file);
        if (entry) entry.loaded += value.byteLength;
        emitAggregated(false);
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return new Response(trackedStream, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}) as typeof fetch;

async function ensureLiteParse(id: number, moduleUrl: string): Promise<LiteParseModule> {
  const target = moduleUrl.trim() || DEFAULT_LITEPARSE_CDN_URL;
  if (loadedMod && loadedUrl === target) return loadedMod;
  if (loadPromise && loadedUrl === target) return loadPromise;

  loadedUrl = target;
  loadPromise = (async () => {
    activeDownloadContext = {
      id,
      phase: 'downloading-wasm',
      filesCompleted: 0,
      filesTotal: 1,
      fileBytes: new Map(),
      lastEmitAt: 0,
    };
    emitProgress(id, {
      phase: 'downloading-wasm',
      label: 'Downloading LiteParse WASM engine from CDN...',
      percent: 0,
    });
    try {
      const mod = (await import(/* @vite-ignore */ target)) as LiteParseModule;
      if (typeof mod.default !== 'function' || !mod.LiteParse) {
        throw new Error('Loaded module does not expose LiteParse WASM exports.');
      }
      const wasmUrl = target.replace(/liteparse_wasm\.js(\?.*)?$/i, 'liteparse_wasm_bg.wasm');
      await mod.default(wasmUrl !== target ? wasmUrl : undefined);
      emitProgress(id, {
        phase: 'initializing-wasm',
        label: 'LiteParse WASM engine initialized',
        percent: 100,
      });
      loadedMod = mod;
      return mod;
    } finally {
      activeDownloadContext = null;
    }
  })().catch((err) => {
    loadPromise = null;
    loadedMod = null;
    loadedUrl = null;
    throw err;
  });

  return loadPromise;
}

async function ensureOcria(
  id: number,
  mod: LiteParseModule,
  options: { scripts: string[]; layout: boolean; baseUrl?: string }
): Promise<unknown> {
  if (!mod.OcriaNano || typeof mod.OcriaNano.fromUrl !== 'function') {
    throw new Error('This LiteParse WASM build does not expose OcriaNano.fromUrl().');
  }
  const key = JSON.stringify({
    scripts: [...options.scripts].sort(),
    layout: options.layout,
    baseUrl: options.baseUrl || '',
  });
  if (cachedOcriaHandle && cachedOcriaKey === key) {
    emitProgress(id, {
      phase: 'loading-ocr',
      label: 'Using cached OCRia-nano-1 model in memory',
      percent: 100,
    });
    return cachedOcriaHandle;
  }

  // Estimate number of files fetched (det + router + layout? + 2-3 files per script)
  const estFiles = 3 + options.scripts.length * 2 + (options.layout ? 1 : 0);
  activeDownloadContext = {
    id,
    phase: 'downloading-ocr',
    filesCompleted: 0,
    filesTotal: estFiles,
    fileBytes: new Map(),
    lastEmitAt: 0,
  };
  emitProgress(id, {
    phase: 'downloading-ocr',
    label: 'Downloading OCRia-nano-1 neural OCR weights from Hugging Face...',
    percent: 0,
    filesCompleted: 0,
    filesTotal: estFiles,
  });

  try {
    const fromUrlOpts: Record<string, unknown> = {
      scripts: options.scripts,
      layout: options.layout,
      verify: true,
    };
    if (options.baseUrl?.trim()) {
      fromUrlOpts.baseUrl = options.baseUrl.trim();
    }
    const handle = await mod.OcriaNano.fromUrl(fromUrlOpts as any);
    cachedOcriaHandle = handle;
    cachedOcriaKey = key;
    cachedOcriaScripts = [...options.scripts];
    cachedOcriaLayout = options.layout;
    emitProgress(id, {
      phase: 'loading-ocr',
      label: 'OCRia-nano-1 model verified & loaded in memory',
      percent: 100,
    });
    return handle;
  } finally {
    activeDownloadContext = null;
  }
}

/**
 * Recursively converts wasm-bindgen Maps and strips huge raw binary byte arrays
 * so Structured JSON output is clean, readable, and valid JSON.
 */
function normalizeForJson(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (val instanceof Map) {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of val.entries()) {
      obj[String(k)] = normalizeForJson(v);
    }
    return obj;
  }
  if (val instanceof Uint8Array) {
    return { byteLength: val.byteLength };
  }
  if (Array.isArray(val)) {
    return val.map((item) => normalizeForJson(item));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if ((k === 'bytes' || k === 'imageBytes') && Array.isArray(v) && v.length > 64) {
        out[k] = `<${v.length} bytes omitted>`;
      } else {
        out[k] = normalizeForJson(v);
      }
    }
    return out;
  }
  return val;
}

interface WorkerRequest {
  id: number;
  action: string;
  payload: Record<string, any>;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, action, payload } = event.data;
  try {
    const t0 = performance.now();
    const moduleUrl = String(payload?.moduleUrl || DEFAULT_LITEPARSE_CDN_URL);

    switch (action) {
      case 'liteparse_init': {
        await ensureLiteParse(id, moduleUrl);
        emitProgress(id, {
          phase: 'ready',
          label: 'LiteParse WASM ready',
          percent: 100,
        });
        self.postMessage({
          id,
          ok: true,
          result: { ready: true, moduleUrl, durationMs: Math.round(performance.now() - t0) },
        });
        return;
      }

      case 'liteparse_parse': {
        const mod = await ensureLiteParse(id, moduleUrl);
        const {
          pdf,
          outputFormat = 'markdown',
          targetPages = '',
          ocrEnabled = false,
          ocrScripts = ['latin'],
          ocrLayout = true,
          ocrBaseUrl = '',
          keepHeadersFooters = false,
          extractLinks = true,
          imageMode = 'placeholder',
          password = '',
        } = payload;

        let ocrPagesCompleted = 0;

        const config: Record<string, unknown> = {
          ocrEnabled: Boolean(ocrEnabled),
          outputFormat,
          keepHeadersFooters: Boolean(keepHeadersFooters),
          extractLinks: Boolean(extractLinks),
          imageMode,
          quiet: true,
          // Populate structured layout blocks, complexity, and metadata when JSON output is requested
          extractBlocks: outputFormat === 'json',
          includeComplexity: outputFormat === 'json',
          extractDocumentMetadata: outputFormat === 'json',
          extractFormFields: outputFormat === 'json',
          onOcrPage: (page: any) => {
            ocrPagesCompleted += 1;
            emitProgress(id, {
              phase: 'parsing',
              label: `Running OCR on page ${page?.pageNum ?? ocrPagesCompleted}...`,
              ocrPagesCompleted,
            });
          },
        };
        if (targetPages && String(targetPages).trim()) {
          config.targetPages = String(targetPages).trim();
        }
        if (password && String(password).trim()) {
          config.password = String(password);
        }

        let parser: {
          parse: (b: Uint8Array) => Promise<any>;
          isComplex?: (b: Uint8Array) => Promise<any[]>;
          free?: () => void;
        };
        if (ocrEnabled) {
          const ocria = await ensureOcria(id, mod, {
            scripts: Array.isArray(ocrScripts) && ocrScripts.length > 0 ? ocrScripts : ['latin'],
            layout: Boolean(ocrLayout),
            baseUrl: ocrBaseUrl || undefined,
          });
          if (typeof mod.LiteParse.withOcriaNano !== 'function') {
            throw new Error('LiteParse.withOcriaNano is not available in this module.');
          }
          parser = mod.LiteParse.withOcriaNano(config, ocria);
        } else {
          parser = new mod.LiteParse(config);
        }

        try {
          emitProgress(id, {
            phase: 'parsing',
            label: ocrEnabled ? 'Parsing PDF with OCRia-nano-1...' : 'Parsing PDF layout...',
          });

          let isComplex: boolean | null = null;
          if (typeof parser.isComplex === 'function') {
            try {
              const stats = await parser.isComplex(pdf);
              isComplex = Array.isArray(stats)
                ? stats.some((s: any) => Boolean(s?.isComplex || s?.needsOcr))
                : Boolean(stats);
            } catch {
              isComplex = null;
            }
          }

          const raw = await parser.parse(pdf);
          const pages: Array<{ pageNum: number; text: string }> = Array.isArray(raw?.pages)
            ? raw.pages.map((p: any, idx: number) => ({
                pageNum: Number(p?.pageNum ?? idx + 1),
                text: String(
                  outputFormat === 'markdown' ? p?.markdown ?? p?.text ?? '' : p?.text ?? ''
                ),
              }))
            : [];

          let textOut: string;
          if (outputFormat === 'json') {
            textOut = JSON.stringify(normalizeForJson(raw), null, 2);
          } else if (outputFormat === 'markdown') {
            // Prefer per-page markdown if raw.text is plain text or empty
            if (typeof raw?.text === 'string' && raw.text.trim().length > 0) {
              textOut = raw.text;
            } else {
              textOut = pages.map((p) => p.text).join('\n\n---\n\n');
            }
          } else {
            textOut =
              typeof raw?.text === 'string'
                ? raw.text
                : typeof raw === 'string'
                ? raw
                : JSON.stringify(normalizeForJson(raw), null, 2);
          }

          emitProgress(id, {
            phase: 'ready',
            label: ocrEnabled
              ? `Done · OCRia-nano-1 cached in memory`
              : `Done · LiteParse WASM cached in memory`,
            percent: 100,
            ocrPagesCompleted: ocrEnabled ? ocrPagesCompleted : undefined,
          });

          self.postMessage({
            id,
            ok: true,
            result: {
              text: textOut,
              totalPages: Number(raw?.totalPages ?? pages.length),
              pages,
              isComplex,
              ocrUsed: Boolean(ocrEnabled),
              outputFormat,
              durationMs: Math.round(performance.now() - t0),
            },
          });
        } finally {
          try {
            parser.free?.();
          } catch {}
        }
        return;
      }

      default:
        throw new Error(`Unknown LiteParse worker action: ${action}`);
    }
  } catch (err: any) {
    const message = typeof err === 'string' ? err : err?.message || String(err);
    self.postMessage({ id, ok: false, error: message });
  }
};
