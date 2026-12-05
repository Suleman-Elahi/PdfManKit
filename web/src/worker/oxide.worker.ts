import init, {
  WasmPdf,
  WasmPdfDocument,
  disableLogging,
  generateBarcodeSvg,
  generateQrSvg,
  hasDocumentTimestamp,
  planSplitByBookmarks,
  splitByBookmarks,
} from 'pdf-oxide-wasm/web';

let initialized = false;
let initPromise: Promise<void> | null = null;

async function ensureInit(): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = init()
      .then(() => {
        try {
          disableLogging();
        } catch {
          // Non-fatal if logging toggle is unavailable
        }
        initialized = true;
      })
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  await initPromise;
}

/**
 * Recursively converts serde-wasm-bindgen Map values into plain JS objects
 * while preserving Uint8Array and other typed arrays intact.
 */
function normalizeValue(val: unknown): unknown {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  if (ArrayBuffer.isView(val)) {
    return val;
  }
  if (val instanceof Map) {
    const obj: Record<string, unknown> = {};
    for (const [k, v] of val.entries()) {
      obj[String(k)] = normalizeValue(v);
    }
    return obj;
  }
  if (Array.isArray(val)) {
    return val.map(normalizeValue);
  }
  const plain: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    plain[k] = normalizeValue(v);
  }
  return plain;
}

/**
 * RAII wrapper ensuring WasmPdfDocument linear memory is always freed.
 */
function withDoc<T>(
  bytes: Uint8Array,
  password: string | null | undefined,
  fn: (doc: WasmPdfDocument) => T
): T {
  const doc = new WasmPdfDocument(bytes, password ?? null);
  try {
    return fn(doc);
  } finally {
    doc.free();
  }
}

function withPdf<T>(pdf: WasmPdf, fn: (p: WasmPdf) => T): T {
  try {
    return fn(pdf);
  } finally {
    pdf.free();
  }
}

function collectTransferables(value: unknown, seen = new Set<ArrayBuffer>(), out: Transferable[] = []): Transferable[] {
  if (!value || typeof value !== 'object') return out;
  if (value instanceof Uint8Array) {
    // Only transfer dedicated buffers (not views into WASM linear memory)
    if (value.buffer instanceof ArrayBuffer && value.byteOffset === 0 && value.byteLength === value.buffer.byteLength) {
      if (!seen.has(value.buffer)) {
        seen.add(value.buffer);
        out.push(value.buffer);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTransferables(item, seen, out);
    return out;
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    collectTransferables(v, seen, out);
  }
  return out;
}

function parseHexToRgbFloat(hex: string): Float32Array {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return new Float32Array([r, g, b]);
    }
  }
  return new Float32Array([0, 0, 0]);
}

function sanitizeFilename(title: string, idx: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const num = String(idx + 1).padStart(2, '0');
  return `${num}-${slug || 'section'}.pdf`;
}

function normalizeCompliance(raw: unknown, fallbackLevel?: string) {
  const norm = (normalizeValue(raw) || {}) as Record<string, unknown>;
  const errors = Array.isArray(norm.errors) ? norm.errors.map(String) : [];
  const warnings = Array.isArray(norm.warnings) ? norm.warnings.map(String) : [];
  const statsRaw = norm.stats && typeof norm.stats === 'object' ? (norm.stats as Record<string, unknown>) : undefined;
  const stats = statsRaw
    ? Object.fromEntries(Object.entries(statsRaw).map(([k, v]) => [k, Number(v) || 0]))
    : undefined;
  return {
    valid: Boolean(norm.valid),
    level: typeof norm.level === 'string' ? norm.level : fallbackLevel,
    errors,
    warnings,
    stats,
  };
}

function normalizeBookmarkSegment(raw: unknown): {
  title: string;
  startPage: number;
  endPage: number;
  level: number;
  pageCount: number;
} {
  const s = (normalizeValue(raw) || {}) as Record<string, unknown>;
  const start = Number(s.start_page ?? s.startPage ?? 0);
  const end = Number(s.end_page ?? s.endPage ?? start);
  const pageCount = Number(s.page_count ?? s.pageCount ?? Math.max(1, end - start + 1));
  return {
    title: String(s.title ?? s.name ?? 'Untitled Section'),
    startPage: start,
    endPage: end,
    level: Number(s.level ?? 1),
    pageCount,
  };
}

interface WorkerRequest {
  id: number;
  action: string;
  payload: Record<string, any>;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, action, payload } = event.data;
  try {
    await ensureInit();
    const t0 = performance.now();
    let result: unknown;

    switch (action) {
      case 'oxide_ping': {
        result = { ready: true };
        break;
      }

      case 'oxide_encrypt_pdf': {
        const {
          pdf,
          userPassword,
          ownerPassword,
          allowPrint = true,
          allowCopy = true,
          allowModify = false,
          allowAnnotate = true,
        } = payload;
        if (!userPassword && !ownerPassword) {
          throw new Error('Provide at least a user password or an owner password.');
        }
        result = withDoc(pdf, null, (doc) =>
          doc.saveEncryptedToBytes(
            userPassword || ownerPassword,
            ownerPassword || userPassword,
            Boolean(allowPrint),
            Boolean(allowCopy),
            Boolean(allowModify),
            Boolean(allowAnnotate)
          )
        );
        break;
      }

      case 'oxide_unlock_pdf': {
        const { pdf, password, linearize = false } = payload;
        result = withDoc(pdf, password ?? '', (doc) => {
          const ok = password ? doc.authenticate(password) : true;
          if (!ok && password) {
            throw new Error('Incorrect password — could not unlock this PDF.');
          }
          const pageCount = doc.pageCount();
          const bytes = doc.saveWithOptions(true, true, Boolean(linearize));
          return { data: bytes, pageCount };
        });
        break;
      }

      case 'oxide_linearize_pdf': {
        const { pdf, compress = true, garbageCollect = true, linearize = true } = payload;
        result = withDoc(pdf, null, (doc) =>
          doc.saveWithOptions(Boolean(compress), Boolean(garbageCollect), Boolean(linearize))
        );
        break;
      }

      case 'oxide_extract_content': {
        const {
          pdf,
          password,
          format = 'markdown',
          pageIndex = null,
          detectHeadings = true,
          includeImages = false,
          includeFormFields = true,
          preserveLayout = false,
        } = payload;

        result = withDoc(pdf, password, (doc) => {
          const pageCount = doc.pageCount();
          const pages: string[] = [];

          if (typeof pageIndex === 'number' && pageIndex >= 0 && pageIndex < pageCount) {
            let content = '';
            if (format === 'markdown') {
              content = doc.toMarkdown(pageIndex, detectHeadings, includeImages, includeFormFields);
            } else if (format === 'html') {
              content = doc.toHtml(pageIndex, preserveLayout, detectHeadings, includeFormFields);
            } else {
              content = doc.toPlainText(pageIndex);
            }
            pages.push(content);
            return {
              format,
              pageCount,
              content,
              pages,
              durationMs: Math.round(performance.now() - t0),
            };
          }

          // Extract page-by-page so callers (and future Gemini Nano chat) get both
          // per-page chunks AND the full combined document in one pass.
          for (let i = 0; i < pageCount; i++) {
            if (format === 'markdown') {
              pages.push(doc.toMarkdown(i, detectHeadings, includeImages, includeFormFields));
            } else if (format === 'html') {
              pages.push(doc.toHtml(i, preserveLayout, detectHeadings, includeFormFields));
            } else {
              pages.push(doc.toPlainText(i));
            }
          }
          const separator = format === 'html' ? '\n<hr />\n' : '\n\n---\n\n';
          return {
            format,
            pageCount,
            content: pages.join(separator),
            pages,
            durationMs: Math.round(performance.now() - t0),
          };
        });
        break;
      }

      case 'oxide_search_pdf': {
        const {
          pdf,
          password,
          pattern,
          caseInsensitive = true,
          literal = false,
          wholeWord = false,
          maxResults = 500,
          pageIndex = null,
        } = payload;
        if (!pattern || !String(pattern).trim()) {
          throw new Error('Enter a search query or regex pattern.');
        }
        result = withDoc(pdf, password, (doc) => {
          const pageCount = doc.pageCount();
          const raw =
            typeof pageIndex === 'number' && pageIndex >= 0
              ? doc.searchPage(pageIndex, pattern, caseInsensitive, literal, wholeWord, maxResults)
              : doc.search(pattern, caseInsensitive, literal, wholeWord, maxResults);
          const matches = (normalizeValue(raw) as unknown[]) || [];
          return {
            pageCount,
            matches,
            durationMs: Math.round(performance.now() - t0),
          };
        });
        break;
      }

      case 'oxide_extract_tables': {
        const { pdf, password } = payload;
        result = withDoc(pdf, password, (doc) => {
          const pageCount = doc.pageCount();
          const tables: Array<{ page: number; data: unknown }> = [];
          for (let i = 0; i < pageCount; i++) {
            const pageTables = (normalizeValue(doc.extractTables(i, null)) as unknown[]) || [];
            for (const tbl of pageTables) {
              tables.push({ page: i + 1, data: tbl });
            }
          }
          return {
            pageCount,
            tables,
            durationMs: Math.round(performance.now() - t0),
          };
        });
        break;
      }

      case 'oxide_extract_images': {
        const { pdf, password, maxPages = 50 } = payload;
        result = withDoc(pdf, password, (doc) => {
          const pageCount = doc.pageCount();
          const limit = Math.min(pageCount, Number(maxPages) || 50);
          const images: Array<{
            page: number;
            index: number;
            width: number;
            height: number;
            format: string;
            data: Uint8Array;
          }> = [];
          for (let i = 0; i < limit; i++) {
            const rawList = doc.extractImageBytes(i);
            const normalized = (normalizeValue(rawList) as Array<Record<string, any>>) || [];
            normalized.forEach((img, idx) => {
              if (img?.data instanceof Uint8Array && img.data.length > 0) {
                images.push({
                  page: i + 1,
                  index: idx + 1,
                  width: Number(img.width || 0),
                  height: Number(img.height || 0),
                  format: String(img.format || 'png').toLowerCase(),
                  data: img.data,
                });
              }
            });
          }
          return { pageCount, images, durationMs: Math.round(performance.now() - t0) };
        });
        break;
      }

      case 'oxide_from_markup': {
        const { kind = 'markdown', content, title, author } = payload;
        if (!content || !String(content).trim()) {
          throw new Error('Enter Markdown, HTML, or text content to convert.');
        }
        const pdfObj =
          kind === 'html'
            ? WasmPdf.fromHtml(content, title || null, author || null)
            : kind === 'text'
            ? WasmPdf.fromText(content, title || null, author || null)
            : WasmPdf.fromMarkdown(content, title || null, author || null);
        result = withPdf(pdfObj, (p) => p.toBytes());
        break;
      }

      case 'oxide_office_to_pdf': {
        const { bytes, format } = payload;
        const doc =
          format === 'pptx'
            ? WasmPdfDocument.openFromPptxBytes(bytes)
            : format === 'xlsx'
            ? WasmPdfDocument.openFromXlsxBytes(bytes)
            : WasmPdfDocument.openFromDocxBytes(bytes);
        try {
          const pageCount = doc.pageCount();
          const outBytes = doc.save();
          result = { data: outBytes, pageCount };
        } finally {
          doc.free();
        }
        break;
      }

      case 'oxide_pdf_to_office': {
        const { pdf, password, format = 'docx' } = payload;
        result = withDoc(pdf, password, (doc) => {
          const pageCount = doc.pageCount();
          const data =
            format === 'pptx'
              ? doc.toPptxBytes()
              : format === 'xlsx'
              ? doc.toXlsxBytes()
              : doc.toDocxBytes();
          return { data, pageCount };
        });
        break;
      }

      case 'oxide_plan_split_bookmarks': {
        const {
          pdf,
          titlePrefix = null,
          ignoreCase = true,
          level = 1,
          includeFrontMatter = true,
        } = payload;
        const raw = planSplitByBookmarks(
          pdf,
          titlePrefix || null,
          Boolean(ignoreCase),
          Number(level),
          Boolean(includeFrontMatter)
        );
        const list = (normalizeValue(raw) as unknown[]) || [];
        result = list.map(normalizeBookmarkSegment);
        break;
      }

      case 'oxide_split_bookmarks': {
        const {
          pdf,
          titlePrefix = null,
          ignoreCase = true,
          level = 1,
          includeFrontMatter = true,
        } = payload;
        const raw = splitByBookmarks(
          pdf,
          titlePrefix || null,
          Boolean(ignoreCase),
          Number(level),
          Boolean(includeFrontMatter)
        );
        const pairs = (normalizeValue(raw) as unknown[]) || [];
        result = pairs.map((entry, idx) => {
          if (Array.isArray(entry)) {
            const segment = normalizeBookmarkSegment(entry[0]);
            const bytes = entry[1] instanceof Uint8Array ? entry[1] : new Uint8Array(entry[1] as ArrayLike<number>);
            return { segment, filename: sanitizeFilename(segment.title, idx), bytes };
          }
          const rec = entry as Record<string, unknown>;
          const segment = normalizeBookmarkSegment(rec.segment ?? rec);
          const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array();
          return { segment, filename: sanitizeFilename(segment.title, idx), bytes };
        });
        break;
      }

      case 'oxide_validate_compliance': {
        const { pdf, password, pdfALevel = '2b' } = payload;
        const hasDocTs = (() => {
          try {
            return hasDocumentTimestamp(pdf);
          } catch {
            return false;
          }
        })();

        result = withDoc(pdf, password, (doc) => {
          const ver = doc.version();
          const pageCount = doc.pageCount();
          const sigCount = doc.signatureCount();
          const sigsRaw = sigCount > 0 ? doc.signatures() : [];
          const signatures = sigsRaw.map((sig) => {
            try {
              let verified = false;
              try {
                verified = sig.verifyDetached(pdf);
              } catch {
                try {
                  verified = sig.verify();
                } catch {
                  verified = false;
                }
              }
              return {
                signerName: sig.signerName,
                reason: sig.reason,
                location: sig.location,
                contactInfo: sig.contactInfo,
                coversWholeDocument: sig.coversWholeDocument,
                signingTime:
                  sig.signingTime !== undefined
                    ? new Date(Number(sig.signingTime) * 1000).toISOString()
                    : undefined,
                verified,
              };
            } finally {
              sig.free();
            }
          });

          return {
            pageCount,
            pdfVersion: `${ver[0]}.${ver[1]}`,
            hasStructureTree: doc.hasStructureTree(),
            hasXfa: doc.hasXfa(),
            hasDocumentTimestamp: hasDocTs,
            signatureCount: sigCount,
            signatures,
            pdfA: normalizeCompliance(doc.validatePdfA(pdfALevel), pdfALevel),
            pdfUa: normalizeCompliance(doc.validatePdfUa(null), 'PDF/UA-1'),
            pdfX: normalizeCompliance(doc.validatePdfX(null), 'PDF/X'),
            durationMs: Math.round(performance.now() - t0),
          };
        });
        break;
      }

      case 'oxide_form_export': {
        const { pdf, format = 'xfdf' } = payload;
        result = withDoc(pdf, null, (doc) => ({
          data: doc.exportFormData(format),
          hasXfa: doc.hasXfa(),
        }));
        break;
      }

      case 'oxide_form_info': {
        const { pdf } = payload;
        result = withDoc(pdf, null, (doc) => ({
          hasXfa: doc.hasXfa(),
          fieldCount: ((normalizeValue(doc.getFormFields()) as unknown[]) || []).length,
        }));
        break;
      }

      case 'oxide_flatten_pdf': {
        const { pdf } = payload;
        result = withDoc(pdf, null, (doc) => {
          doc.flattenForms();
          doc.flattenAllAnnotations();
          const warnings = doc.flattenWarnings() || [];
          const data = doc.save();
          return { data, warnings };
        });
        break;
      }

      case 'oxide_redact_destructive': {
        const {
          pdf,
          terms = [],
          rects = [],
          fillColor = '#000000',
          scrubMetadata = true,
          caseInsensitive = true,
        } = payload;
        const rgb = parseHexToRgbFloat(fillColor);
        result = withDoc(pdf, null, (doc) => {
          let queued = 0;
          for (const rect of rects as Array<{ page: number; x: number; y: number; width: number; height: number }>) {
            const pIdx = Math.max(0, Number(rect.page) - 1);
            doc.addRedaction(pIdx, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, rgb);
            queued++;
          }
          for (const term of terms as string[]) {
            const clean = term.trim();
            if (!clean) continue;
            const matches = (normalizeValue(doc.search(clean, caseInsensitive, true, false, 1000)) as Array<Record<string, any>>) || [];
            for (const m of matches) {
              const box = m?.bbox;
              if (box && typeof m.page === 'number') {
                doc.addRedaction(m.page, box.x, box.y, box.x + box.width, box.y + box.height, rgb);
                queued++;
              }
            }
          }
          if (queued === 0) {
            throw new Error('No matching text or regions found to redact.');
          }
          const stats = normalizeValue(doc.applyRedactionsDestructive(Boolean(scrubMetadata)));
          const data = doc.save();
          return { data, stats, queued };
        });
        break;
      }

      case 'oxide_generate_barcode': {
        const { kind = 'qr', data, barcodeType = 0, errorCorrection = 1, size = 240 } = payload;
        const svg =
          kind === 'qr'
            ? generateQrSvg(String(data), Number(errorCorrection), Number(size))
            : generateBarcodeSvg(Number(barcodeType), String(data));
        result = { svg };
        break;
      }

      default:
        throw new Error(`Unknown Oxide worker action: ${action}`);
    }

    const transfers = collectTransferables(result);
    self.postMessage({ id, ok: true, result }, transfers);
  } catch (err: any) {
    const message = typeof err === 'string' ? err : err?.message || String(err);
    self.postMessage({ id, ok: false, error: message });
  }
};
