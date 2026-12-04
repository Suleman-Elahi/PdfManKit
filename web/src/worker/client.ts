import type {
  CompressStats,
  FormFieldInfo,
  PdfInspectResult,
  PdfMetadata,
  SizeAnalysisReport,
} from '../types';

class PdfWasmClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();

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
        else entry.reject(new Error(error || 'WASM operation failed'));
      };
      this.worker.onerror = (err) => {
        for (const [, p] of this.pending) {
          p.reject(new Error(err.message || 'Web Worker error'));
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  call<T = any>(action: string, payload: Record<string, any> = {}): Promise<T> {
    const id = this.nextId++;
    const worker = this.getWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, action, payload });
    });
  }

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
