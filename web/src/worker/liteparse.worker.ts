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
      isComplex?: (bytes: Uint8Array) => boolean;
      free?: () => void;
    };
    withOcriaNano?: (
      config: Record<string, unknown>,
      ocria: unknown
    ) => {
      parse: (bytes: Uint8Array) => Promise<any>;
      isComplex?: (bytes: Uint8Array) => boolean;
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

let loadedUrl: string | null = null;
let loadedMod: LiteParseModule | null = null;
let loadPromise: Promise<LiteParseModule> | null = null;

let cachedOcriaKey: string | null = null;
let cachedOcriaHandle: unknown | null = null;

async function ensureLiteParse(moduleUrl: string): Promise<LiteParseModule> {
  const target = moduleUrl.trim() || DEFAULT_LITEPARSE_CDN_URL;
  if (loadedMod && loadedUrl === target) return loadedMod;
  if (loadPromise && loadedUrl === target) return loadPromise;

  loadedUrl = target;
  loadPromise = (async () => {
    const mod = (await import(/* @vite-ignore */ target)) as LiteParseModule;
    if (typeof mod.default !== 'function' || !mod.LiteParse) {
      throw new Error('Loaded module does not expose LiteParse WASM exports.');
    }
    // Derive companion .wasm URL next to the JS entry
    const wasmUrl = target.replace(/liteparse_wasm\.js(\?.*)?$/i, 'liteparse_wasm_bg.wasm');
    await mod.default(wasmUrl !== target ? wasmUrl : undefined);
    loadedMod = mod;
    return mod;
  })().catch((err) => {
    loadPromise = null;
    loadedMod = null;
    loadedUrl = null;
    throw err;
  });

  return loadPromise;
}

async function ensureOcria(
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
    return cachedOcriaHandle;
  }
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
  return handle;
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
        await ensureLiteParse(moduleUrl);
        self.postMessage({
          id,
          ok: true,
          result: { ready: true, moduleUrl, durationMs: Math.round(performance.now() - t0) },
        });
        return;
      }

      case 'liteparse_parse': {
        const mod = await ensureLiteParse(moduleUrl);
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

        const config: Record<string, unknown> = {
          ocrEnabled: Boolean(ocrEnabled),
          outputFormat,
          keepHeadersFooters: Boolean(keepHeadersFooters),
          extractLinks: Boolean(extractLinks),
          imageMode,
          quiet: true,
        };
        if (targetPages && String(targetPages).trim()) {
          config.targetPages = String(targetPages).trim();
        }
        if (password && String(password).trim()) {
          config.password = String(password);
        }

        let parser: { parse: (b: Uint8Array) => Promise<any>; isComplex?: (b: Uint8Array) => boolean; free?: () => void };
        if (ocrEnabled) {
          const ocria = await ensureOcria(mod, {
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
          let isComplex: boolean | null = null;
          if (typeof parser.isComplex === 'function') {
            try {
              isComplex = Boolean(parser.isComplex(pdf));
            } catch {
              isComplex = null;
            }
          }
          const raw = await parser.parse(pdf);
          const textOut =
            typeof raw?.text === 'string'
              ? raw.text
              : typeof raw === 'string'
              ? raw
              : JSON.stringify(raw, null, 2);
          const pages: Array<{ pageNum: number; text: string }> = Array.isArray(raw?.pages)
            ? raw.pages.map((p: any, idx: number) => ({
                pageNum: Number(p?.pageNum ?? idx + 1),
                text: String(p?.text ?? ''),
              }))
            : [];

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
