import init, * as wasm from '../wasm-pkg/pdfmankit_wasm.js';

let initialized = false;
let initPromise: Promise<void> | null = null;

async function ensureInit(): Promise<void> {
  if (initialized) return;
  if (!initPromise) {
    initPromise = init().then(() => {
      initialized = true;
    });
  }
  await initPromise;
}

interface WorkerRequest {
  id: number;
  action: string;
  payload: any;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, action, payload } = event.data;
  try {
    await ensureInit();
    let result: any;

    switch (action) {
      case 'engine_info':
        result = wasm.engine_info();
        break;
      case 'create_sample_pdf':
        result = wasm.create_sample_pdf(payload.pageCount ?? 3, !!payload.withForm);
        break;
      case 'inspect_pdf':
        result = wasm.inspect_pdf(payload.pdf);
        break;
      case 'get_metadata':
        result = wasm.get_metadata(payload.pdf);
        break;
      case 'edit_metadata':
        result = wasm.edit_metadata(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'merge_pdfs':
        result = wasm.merge_pdfs(payload.files, JSON.stringify(payload.options ?? {}));
        break;
      case 'compress_pdf':
        result = wasm.compress_pdf(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'analyze_pdf_size':
        result = wasm.analyze_pdf_size(payload.pdf);
        break;
      case 'delete_pages':
        result = wasm.delete_pages(payload.pdf, payload.pageSpec);
        break;
      case 'extract_pages':
        result = wasm.extract_pages(payload.pdf, payload.pageSpec);
        break;
      case 'split_pdf':
        result = wasm.split_pdf(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'alternate_mix_pdfs':
        result = wasm.alternate_mix_pdfs(payload.files, JSON.stringify(payload.options ?? {}));
        break;
      case 'pages_per_sheet':
        result = wasm.pages_per_sheet(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'flip_pages':
        result = wasm.flip_pages(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'organize_pages':
        result = wasm.organize_pages(payload.pdf, JSON.stringify(payload.items ?? []));
        break;
      case 'rotate_pdf':
        result = wasm.rotate_pdf(payload.pdf, payload.degrees, payload.pageRange ?? 'all');
        break;
      case 'crop_resize_pdf':
        result = wasm.crop_resize_pdf(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'pdf_to_zip':
        result = wasm.pdf_to_zip(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'edit_pdf':
        result = wasm.edit_pdf(
          payload.pdf,
          JSON.stringify(payload.options ?? {}),
          payload.images && payload.images.length > 0 ? payload.images : undefined
        );
        break;
      case 'sign_pdf':
        result = wasm.sign_pdf(
          payload.pdf,
          JSON.stringify(payload.options ?? {}),
          payload.signatureImage ?? undefined
        );
        break;
      case 'inspect_form_fields':
        result = wasm.inspect_form_fields(payload.pdf);
        break;
      case 'fill_pdf_form':
        result = wasm.fill_pdf_form(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'redact_pdf':
        result = wasm.redact_pdf(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'add_watermark':
        result = wasm.add_watermark(
          payload.pdf,
          JSON.stringify(payload.options ?? {}),
          payload.imageBytes ?? undefined
        );
        break;
      case 'add_page_numbers':
        result = wasm.add_page_numbers(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'add_bates_numbering':
        result = wasm.add_bates_numbering(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'add_headers_footers':
        result = wasm.add_headers_footers(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'flatten_pdf':
        result = wasm.flatten_pdf(payload.pdf);
        break;
      case 'invert_pdf_colours':
        result = wasm.invert_pdf_colours(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'pdf_to_handwriting':
        result = wasm.pdf_to_handwriting(payload.pdf, JSON.stringify(payload.options ?? {}));
        break;
      case 'text_to_handwriting':
        result = wasm.text_to_handwriting(payload.text, JSON.stringify(payload.options ?? {}));
        break;
      case 'generate_thumbmark_png':
        result = wasm.generate_thumbmark_png(JSON.stringify(payload.options ?? {}));
        break;
      case 'create_thumbmark_pdf':
        result = wasm.create_thumbmark_pdf(JSON.stringify(payload.options ?? {}));
        break;
      case 'stamp_thumbmark_on_pdf':
        result = wasm.stamp_thumbmark_on_pdf(
          payload.pdf,
          JSON.stringify(payload.options ?? {}),
          payload.customImage ?? undefined
        );
        break;
      case 'handwriting_to_pdf':
        result = wasm.handwriting_to_pdf(
          payload.images ?? [],
          JSON.stringify(payload.options ?? {})
        );
        break;
      default:
        throw new Error(`Unknown WASM worker action: ${action}`);
    }

    const transfer: Transferable[] = [];
    if (result instanceof Uint8Array) {
      transfer.push(result.buffer);
    } else if (result && result.data instanceof Uint8Array) {
      transfer.push(result.data.buffer);
    }

    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err: any) {
    const message = typeof err === 'string' ? err : err?.message || String(err);
    self.postMessage({ id, ok: false, error: message });
  }
};
