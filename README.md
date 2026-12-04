# PdfManKit

A 100% client-side PDF manipulation toolkit built from scratch in **Rust + WebAssembly** and **React + TypeScript**, using strictly **permissive open-source licenses** (MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib).

Zero server uploads. Zero Ghostscript. Zero GPL or AGPL dependencies.

## Architecture

- **`crates/pdfmankit-wasm/`**: Pure-Rust PDF engine compiled to WebAssembly (`wasm-pack --target web --release`, `wasm-opt -Os` optimized). Built on `lopdf` (MIT), `image` (MIT/Apache-2.0), `flate2` (MIT/Apache-2.0), and `zip` (MIT).
- **`web/src/worker/pdf.worker.ts`**: Dedicated Web Worker hosting the WASM binary so heavy PDF operations never block the UI thread.
- **`web/`**: Vite + React + TypeScript + Tailwind CSS studio UI with live client-side PDF rendering via `pdfjs-dist` (Apache-2.0) and a built-in Third-Party Licenses viewer.
- **`deny.toml` & `scripts/check-licenses.mjs`**: Automated license policy auditing every Rust crate and npm dependency.

## Included Tools (28)

- **Organize & Convert**: Merge PDFs, Delete PDF Pages, Extract PDF Pages, Split PDF (ZIP), Alternate & Mix (with duplex reverse), Pages Per Sheet (vector N-up via Form XObjects), Flip / Mirror, Organize Pages (visual thumbnail studio), Rotate PDF, Crop & Resize, PDF to ZIP
- **Optimize & Inspect**: Compress PDF (Flate stream compression, object pruning, JPEG image downsampling), PDF Size Analyzer
- **Edit, Sign & Forms**: Edit PDF & Signature, Sign PDF (draw pad, typed script, transparent PNG), Fill PDF Form (AcroForm detection, fill & appearance generation), Flatten PDF
- **Security & Stamping**: Redact PDF (content-stream text scrubbing + opaque boxes), Add Watermark (text & image), Page Numbers, Bates Numbering, Headers & Footers, Edit Metadata, Invert PDF Colours (blend-mode & deep rewrite)
- **Creative, Handwriting & Thumbmark**: PDF to Handwriting, Text to Handwriting (procedural vector Bézier handwriting engine), Thumbmark Maker (procedural whorl/loop/arch dermatoglyphic generator + PDF stamper), Handwriting to PDF (scan enhancement + interactive notebook pad)

## Quick Start

### 1. Run Rust Unit Tests
```bash
cargo test
```

### 2. Rebuild the WebAssembly Engine
```bash
npx wasm-pack build crates/pdfmankit-wasm --target web --release --out-dir ../../web/src/wasm-pkg
```

### 3. Verify Permissive-Only Licenses
```bash
node scripts/check-licenses.mjs
```

### 4. Run the Web UI
```bash
cd web
pnpm install
pnpm dev
```

To build for production:
```bash
cd web
pnpm build
pnpm preview
```
