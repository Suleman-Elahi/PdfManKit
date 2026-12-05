# Third-Party Open-Source Licenses — PdfManKit

PdfManKit is built from scratch using **100% permissive open-source components** (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib). It contains **zero GPL, AGPL, LGPL, or Ghostscript** dependencies.

## Core Rust / WebAssembly Engine (`pdfmankit-wasm`)
- **lopdf** — MIT License (PDF object tree parser, modifier, and writer)
- **image** — MIT OR Apache-2.0 License (Pure-Rust PNG/JPEG encoding, decoding, and resizing)
- **flate2** — MIT OR Apache-2.0 License (Pure-Rust DEFLATE/Zlib compression via miniz_oxide)
- **zip** — MIT License (Pure-Rust ZIP archive creation and reading)
- **wasm-bindgen / js-sys / serde-wasm-bindgen** — MIT OR Apache-2.0 License (Rust-to-WASM bindings)
- **serde / serde_json** — MIT OR Apache-2.0 License (Serialization)
- **console_error_panic_hook** — MIT OR Apache-2.0 License (Readable panic reporting)

## Web Application (`web`)
- **React & React DOM** — MIT License
- **PDF Oxide (`pdf-oxide-wasm`)** — MIT OR Apache-2.0 License (Lazy-loaded Rust WASM PDF engine for encryption, extraction, search, Office conversion, redaction, and validation)
- **PDF.js (`pdfjs-dist`)** — Apache-2.0 License (Client-side PDF canvas rendering & previews)
- **Lucide React (`lucide-react`)** — ISC License (Iconography)
- **Tailwind CSS** — MIT License
- **Vite** — MIT License
- **TypeScript** — Apache-2.0 License

## Optional On-Demand Runtime Downloads (Not Bundled)
- **LlamaIndex LiteParse WASM (`@llamaindex/liteparse-wasm`)** — Apache-2.0 License (Loaded from external CDN only when the user explicitly opts in; 0 KB bundled)
- **OCRia-nano-1 Model Weights** — Modified OpenRAIL License (Personal & research use only; fetched from Hugging Face only when the user separately enables OCRia-nano-1 and acknowledges its license)
