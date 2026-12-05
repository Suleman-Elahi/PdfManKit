import type {
  CompressStats,
  FormFieldInfo,
  LiteParseProgress,
  LiteParseResult,
  OxideBookmarkSegment,
  OxideBookmarkSplitItem,
  OxideComplianceReport,
  OxideEngineStatus,
  OxideExtractResult,
  OxideExtractedImage,
  OxideRedactionStats,
  OxideSearchResult,
  OxideTableExtractResult,
  PdfInspectResult,
  PdfMetadata,
  SizeAnalysisReport,
} from '../types';

type PendingEntry = {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
};

type StatusListener = (status: OxideEngineStatus) => void;
type LiteParseProgressListener = (progress: LiteParseProgress | null) => void;

class PdfWasmClient {
  private worker: Worker | null = null;
  private oxideWorker: Worker | null = null;
  private liteParseWorker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingEntry>();
  private oxidePending = new Map<number, PendingEntry>();
  private liteParsePending = new Map<number, PendingEntry>();
  private oxideStatus: OxideEngineStatus = 'idle';
  private oxideListeners = new Set<StatusListener>();
  private liteParseStatus: OxideEngineStatus = 'idle';
  private liteParseListeners = new Set<StatusListener>();
  private liteParseProgress: LiteParseProgress | null = null;
  private liteParseProgressListeners = new Set<LiteParseProgressListener>();

  private setOxideStatus(next: OxideEngineStatus) {
    if (this.oxideStatus === next) return;
    this.oxideStatus = next;
    for (const fn of this.oxideListeners) {
      fn(next);
    }
  }

  getOxideStatus(): OxideEngineStatus {
    return this.oxideStatus;
  }

  subscribeOxideStatus(listener: StatusListener): () => void {
    this.oxideListeners.add(listener);
    listener(this.oxideStatus);
    return () => {
      this.oxideListeners.delete(listener);
    };
  }

  private setLiteParseStatus(next: OxideEngineStatus) {
    if (this.liteParseStatus === next) return;
    this.liteParseStatus = next;
    for (const fn of this.liteParseListeners) {
      fn(next);
    }
  }

  getLiteParseStatus(): OxideEngineStatus {
    return this.liteParseStatus;
  }

  subscribeLiteParseStatus(listener: StatusListener): () => void {
    this.liteParseListeners.add(listener);
    listener(this.liteParseStatus);
    return () => {
      this.liteParseListeners.delete(listener);
    };
  }

  private setLiteParseProgress(next: LiteParseProgress | null) {
    this.liteParseProgress = next;
    for (const fn of this.liteParseProgressListeners) {
      fn(next);
    }
  }

  getLiteParseProgress(): LiteParseProgress | null {
    return this.liteParseProgress;
  }

  subscribeLiteParseProgress(listener: LiteParseProgressListener): () => void {
    this.liteParseProgressListeners.add(listener);
    listener(this.liteParseProgress);
    return () => {
      this.liteParseProgressListeners.delete(listener);
    };
  }

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./pdf.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent) => {
        const { id, ok, result, error } = event.data;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if (ok) entry.resolve(result);
        else entry.reject(new Error(error || 'Processing failed'));
      };
      this.worker.onerror = (err) => {
        for (const [, p] of this.pending) {
          p.reject(new Error(err.message || 'Processing error'));
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  /**
   * Lazily spawns the dedicated PDF Oxide Web Worker only when an Oxide-powered
   * feature is invoked, keeping first-load lightweight for core tools.
   */
  private getOxideWorker(): Worker {
    if (!this.oxideWorker) {
      this.setOxideStatus('loading');
      this.oxideWorker = new Worker(new URL('./oxide.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.oxideWorker.onmessage = (event: MessageEvent) => {
        const { id, ok, result, error } = event.data;
        const entry = this.oxidePending.get(id);
        if (!entry) return;
        this.oxidePending.delete(id);
        if (ok) {
          this.setOxideStatus('ready');
          entry.resolve(result);
        } else {
          if (this.oxideStatus === 'loading') {
            this.setOxideStatus('error');
          }
          entry.reject(new Error(error || 'PDF operation failed'));
        }
      };
      this.oxideWorker.onerror = (err) => {
        this.setOxideStatus('error');
        for (const [, p] of this.oxidePending) {
          p.reject(new Error(err.message || 'PDF processing error'));
        }
        this.oxidePending.clear();
        this.oxideWorker?.terminate();
        this.oxideWorker = null;
      };
    }
    return this.oxideWorker;
  }

  /**
   * Terminate the lazy PDF Oxide worker to immediately release its WASM linear memory.
   */
  terminateOxideWorker(): void {
    if (this.oxideWorker) {
      for (const [, p] of this.oxidePending) {
        p.reject(new Error('PDF engine was reset.'));
      }
      this.oxidePending.clear();
      this.oxideWorker.terminate();
      this.oxideWorker = null;
      this.setOxideStatus('idle');
    }
  }

  call<T = any>(action: string, payload: Record<string, any> = {}): Promise<T> {
    const id = this.nextId++;
    const worker = this.getWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload });
    });
  }

  callOxide<T = any>(action: string, payload: Record<string, any> = {}): Promise<T> {
    const id = this.nextId++;
    const worker = this.getOxideWorker();
    return new Promise<T>((resolve, reject) => {
      this.oxidePending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload });
    });
  }

  // ============================================================================
  // PdfManKit Core Rust WASM Actions
  // ============================================================================

  engineInfo() {
    return this.call<{ name: string; version: string; license: string; features: number }>(
      'engine_info'
    );
  }

  createSamplePdf(pageCount = 3, withForm = false) {
    return this.call<Uint8Array>('create_sample_pdf', { pageCount, withForm });
  }

  inspectPdf(pdf: Uint8Array) {
    return this.call<PdfInspectResult>('inspect_pdf', { pdf });
  }

  getMetadata(pdf: Uint8Array) {
    return this.call<PdfMetadata>('get_metadata', { pdf });
  }

  editMetadata(pdf: Uint8Array, options: PdfMetadata) {
    return this.call<Uint8Array>('edit_metadata', { pdf, options });
  }

  mergePdfs(files: Uint8Array[], options: { page_ranges?: string[] } = {}) {
    return this.call<Uint8Array>('merge_pdfs', { files, options });
  }

  compressPdf(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<{ data: Uint8Array; stats: CompressStats }>('compress_pdf', {
      pdf,
      options,
    });
  }

  analyzePdfSize(pdf: Uint8Array) {
    return this.call<SizeAnalysisReport>('analyze_pdf_size', { pdf });
  }

  deletePages(pdf: Uint8Array, pageSpec: string) {
    return this.call<Uint8Array>('delete_pages', { pdf, pageSpec });
  }

  extractPages(pdf: Uint8Array, pageSpec: string) {
    return this.call<Uint8Array>('extract_pages', { pdf, pageSpec });
  }

  splitPdf(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('split_pdf', { pdf, options });
  }

  alternateMixPdfs(files: Uint8Array[], options: Record<string, any>) {
    return this.call<Uint8Array>('alternate_mix_pdfs', { files, options });
  }

  pagesPerSheet(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('pages_per_sheet', { pdf, options });
  }

  flipPages(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('flip_pages', { pdf, options });
  }

  organizePages(pdf: Uint8Array, items: Array<{ page: number; rotation: number }>) {
    return this.call<Uint8Array>('organize_pages', { pdf, items });
  }

  rotatePdf(pdf: Uint8Array, degrees: number, pageRange = 'all') {
    return this.call<Uint8Array>('rotate_pdf', { pdf, degrees, pageRange });
  }

  cropResizePdf(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('crop_resize_pdf', { pdf, options });
  }

  pdfToZip(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('pdf_to_zip', { pdf, options });
  }

  editPdf(pdf: Uint8Array, options: Record<string, any>, images?: Uint8Array[]) {
    return this.call<Uint8Array>('edit_pdf', { pdf, options, images: images ?? [] });
  }

  signPdf(pdf: Uint8Array, options: Record<string, any>, signatureImage?: Uint8Array) {
    return this.call<Uint8Array>('sign_pdf', { pdf, options, signatureImage });
  }

  inspectFormFields(pdf: Uint8Array) {
    return this.call<FormFieldInfo[]>('inspect_form_fields', { pdf });
  }

  fillPdfForm(pdf: Uint8Array, options: { values: Record<string, string>; flatten: boolean }) {
    return this.call<Uint8Array>('fill_pdf_form', { pdf, options });
  }

  redactPdf(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('redact_pdf', { pdf, options });
  }

  addWatermark(pdf: Uint8Array, options: Record<string, any>, imageBytes?: Uint8Array) {
    return this.call<Uint8Array>('add_watermark', { pdf, options, imageBytes });
  }

  addPageNumbers(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('add_page_numbers', { pdf, options });
  }

  addBatesNumbering(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('add_bates_numbering', { pdf, options });
  }

  addHeadersFooters(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('add_headers_footers', { pdf, options });
  }

  flattenPdf(pdf: Uint8Array) {
    return this.call<Uint8Array>('flatten_pdf', { pdf });
  }

  invertPdfColours(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('invert_pdf_colours', { pdf, options });
  }

  pdfToHandwriting(pdf: Uint8Array, options: Record<string, any>) {
    return this.call<Uint8Array>('pdf_to_handwriting', { pdf, options });
  }

  textToHandwriting(text: string, options: Record<string, any>) {
    return this.call<Uint8Array>('text_to_handwriting', { text, options });
  }

  generateThumbmarkPng(options: Record<string, any>) {
    return this.call<Uint8Array>('generate_thumbmark_png', { options });
  }

  createThumbmarkPdf(options: Record<string, any>) {
    return this.call<Uint8Array>('create_thumbmark_pdf', { options });
  }

  stampThumbmarkOnPdf(pdf: Uint8Array, options: Record<string, any>, customImage?: Uint8Array) {
    return this.call<Uint8Array>('stamp_thumbmark_on_pdf', { pdf, options, customImage });
  }

  handwritingToPdf(images: Uint8Array[], options: Record<string, any>) {
    return this.call<Uint8Array>('handwriting_to_pdf', { images, options });
  }

  // ============================================================================
  // PDF Oxide Lazy WASM Worker Actions
  // ============================================================================

  encryptPdf(
    pdf: Uint8Array,
    options: {
      userPassword: string;
      ownerPassword?: string;
      allowPrint?: boolean;
      allowCopy?: boolean;
      allowModify?: boolean;
      allowAnnotate?: boolean;
    }
  ) {
    return this.callOxide<Uint8Array>('oxide_encrypt_pdf', { pdf, ...options });
  }

  unlockPdf(pdf: Uint8Array, password: string, linearize = false) {
    return this.callOxide<{ data: Uint8Array; pageCount: number }>('oxide_unlock_pdf', {
      pdf,
      password,
      linearize,
    });
  }

  linearizePdf(
    pdf: Uint8Array,
    options: { compress?: boolean; garbageCollect?: boolean; linearize?: boolean } = {}
  ) {
    return this.callOxide<Uint8Array>('oxide_linearize_pdf', { pdf, ...options });
  }

  extractContent(
    pdf: Uint8Array,
    options: {
      password?: string;
      format?: 'markdown' | 'html' | 'text';
      pageIndex?: number | null;
      detectHeadings?: boolean;
      includeImages?: boolean;
      includeFormFields?: boolean;
      preserveLayout?: boolean;
    } = {}
  ) {
    return this.callOxide<OxideExtractResult>('oxide_extract_content', { pdf, ...options });
  }

  searchPdf(
    pdf: Uint8Array,
    options: {
      password?: string;
      pattern: string;
      caseInsensitive?: boolean;
      literal?: boolean;
      wholeWord?: boolean;
      maxResults?: number;
      pageIndex?: number | null;
    }
  ) {
    return this.callOxide<OxideSearchResult>('oxide_search_pdf', { pdf, ...options });
  }

  extractTables(pdf: Uint8Array, password?: string) {
    return this.callOxide<OxideTableExtractResult>('oxide_extract_tables', { pdf, password });
  }

  extractImagesOxide(pdf: Uint8Array, options: { password?: string; maxPages?: number } = {}) {
    return this.callOxide<{ pageCount: number; images: OxideExtractedImage[]; durationMs: number }>(
      'oxide_extract_images',
      { pdf, ...options }
    );
  }

  createPdfFromMarkup(options: {
    kind: 'markdown' | 'html' | 'text';
    content: string;
    title?: string;
    author?: string;
  }) {
    return this.callOxide<Uint8Array>('oxide_from_markup', options);
  }

  officeToPdf(bytes: Uint8Array, format: 'docx' | 'pptx' | 'xlsx') {
    return this.callOxide<{ data: Uint8Array; pageCount: number }>('oxide_office_to_pdf', {
      bytes,
      format,
    });
  }

  pdfToOffice(pdf: Uint8Array, format: 'docx' | 'pptx' | 'xlsx', password?: string) {
    return this.callOxide<{ data: Uint8Array; pageCount: number }>('oxide_pdf_to_office', {
      pdf,
      format,
      password,
    });
  }

  planSplitByBookmarks(
    pdf: Uint8Array,
    options: {
      titlePrefix?: string;
      ignoreCase?: boolean;
      level?: number;
      includeFrontMatter?: boolean;
    } = {}
  ) {
    return this.callOxide<OxideBookmarkSegment[]>('oxide_plan_split_bookmarks', { pdf, ...options });
  }

  splitByBookmarks(
    pdf: Uint8Array,
    options: {
      titlePrefix?: string;
      ignoreCase?: boolean;
      level?: number;
      includeFrontMatter?: boolean;
    } = {}
  ) {
    return this.callOxide<OxideBookmarkSplitItem[]>('oxide_split_bookmarks', { pdf, ...options });
  }

  validateCompliance(pdf: Uint8Array, options: { password?: string; pdfALevel?: string } = {}) {
    return this.callOxide<OxideComplianceReport>('oxide_validate_compliance', { pdf, ...options });
  }

  exportFormData(pdf: Uint8Array, format: 'fdf' | 'xfdf' = 'xfdf') {
    return this.callOxide<{ data: Uint8Array; hasXfa: boolean }>('oxide_form_export', {
      pdf,
      format,
    });
  }

  inspectOxideFormInfo(pdf: Uint8Array) {
    return this.callOxide<{ hasXfa: boolean; fieldCount: number }>('oxide_form_info', { pdf });
  }

  flattenPdfOxide(pdf: Uint8Array) {
    return this.callOxide<{ data: Uint8Array; warnings: string[] }>('oxide_flatten_pdf', { pdf });
  }

  redactPdfDestructive(
    pdf: Uint8Array,
    options: {
      terms: string[];
      rects: Array<{ page: number; x: number; y: number; width: number; height: number }>;
      fillColor?: string;
      scrubMetadata?: boolean;
      caseInsensitive?: boolean;
    }
  ) {
    return this.callOxide<{ data: Uint8Array; stats: OxideRedactionStats; queued: number }>(
      'oxide_redact_destructive',
      { pdf, ...options }
    );
  }

  generateBarcodeSvg(options: {
    kind: 'qr' | '1d';
    data: string;
    barcodeType?: number;
    errorCorrection?: number;
    size?: number;
  }) {
    return this.callOxide<{ svg: string }>('oxide_generate_barcode', options);
  }

  // ============================================================================
  // On-Demand LlamaIndex LiteParse + OCRia-nano-1 Worker (Zero Bundle Footprint)
  // ============================================================================

  private getLiteParseWorker(): Worker {
    if (!this.liteParseWorker) {
      this.setLiteParseStatus('loading');
      this.liteParseWorker = new Worker(new URL('./liteparse.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.liteParseWorker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data?.type === 'progress') {
          this.setLiteParseProgress(data.progress as LiteParseProgress);
          if (data.progress?.wasmLoaded && this.liteParseStatus === 'loading') {
            this.setLiteParseStatus('ready');
          }
          return;
        }
        const { id, ok, result, error } = data;
        const entry = this.liteParsePending.get(id);
        if (!entry) return;
        this.liteParsePending.delete(id);
        if (ok) {
          this.setLiteParseStatus('ready');
          entry.resolve(result);
        } else {
          if (this.liteParseStatus === 'loading') {
            this.setLiteParseStatus('error');
          }
          entry.reject(new Error(error || 'LiteParse operation failed'));
        }
      };
      this.liteParseWorker.onerror = (err) => {
        this.setLiteParseStatus('error');
        for (const [, p] of this.liteParsePending) {
          p.reject(new Error(err.message || 'Document parser error'));
        }
        this.liteParsePending.clear();
        this.liteParseWorker?.terminate();
        this.liteParseWorker = null;
      };
    }
    return this.liteParseWorker;
  }

  terminateLiteParseWorker(): void {
    if (this.liteParseWorker) {
      for (const [, p] of this.liteParsePending) {
        p.reject(new Error('LiteParse worker was unloaded.'));
      }
      this.liteParsePending.clear();
      this.liteParseWorker.terminate();
      this.liteParseWorker = null;
      this.setLiteParseStatus('idle');
      this.setLiteParseProgress(null);
    }
  }

  private callLiteParse<T = any>(action: string, payload: Record<string, any> = {}): Promise<T> {
    const id = this.nextId++;
    const worker = this.getLiteParseWorker();
    return new Promise<T>((resolve, reject) => {
      this.liteParsePending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload });
    });
  }

  parseWithLiteParse(
    pdf: Uint8Array,
    options: {
      moduleUrl?: string;
      outputFormat?: 'markdown' | 'text' | 'json';
      targetPages?: string;
      ocrEnabled?: boolean;
      ocrScripts?: string[];
      ocrLayout?: boolean;
      ocrBaseUrl?: string;
      keepHeadersFooters?: boolean;
      extractLinks?: boolean;
      password?: string;
    } = {}
  ) {
    return this.callLiteParse<LiteParseResult>('liteparse_parse', { pdf, ...options });
  }
}

export const pdfEngine = new PdfWasmClient();

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  const val = abs / Math.pow(1024, i);
  return `${sign}${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function downloadBytes(bytes: Uint8Array, filename: string, mimeType: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * Minimal zero-dependency ZIP writer (STORE method, IEEE 802.3 CRC-32)
 * for bundling multiple Oxide-generated PDFs (e.g., Split by Bookmarks) on the client.
 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipArchive(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.bytes;
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
