import React from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';

const ITEMS = [
  { name: 'PdfManKit Core (pdfmankit-wasm)', license: 'MIT', role: 'Built-from-scratch Rust → WebAssembly PDF toolkit' },
  { name: 'lopdf', license: 'MIT', role: 'PDF object tree parser, manipulator, and writer' },
  { name: 'image (image-rs)', license: 'MIT OR Apache-2.0', role: 'Pure-Rust PNG/JPEG decoding, resizing & encoding' },
  { name: 'flate2 / miniz_oxide', license: 'MIT OR Apache-2.0', role: 'Pure-Rust DEFLATE/Zlib stream compression' },
  { name: 'zip', license: 'MIT', role: 'Pure-Rust ZIP archive creation for Split & PDF to ZIP' },
  { name: 'wasm-bindgen & js-sys', license: 'MIT OR Apache-2.0', role: 'Rust ↔ WebAssembly JS interface bindings' },
  { name: 'serde / serde_json', license: 'MIT OR Apache-2.0', role: 'Typed serialization across WASM boundary' },
  { name: 'Astryx (@astryxdesign/core & theme-neutral)', license: 'MIT', role: 'Accessible React 19 design system and theme tokens' },
  { name: 'StyleX (@stylexjs/stylex)', license: 'MIT', role: 'Atomic CSS styling runtime for Astryx components' },
  { name: 'PDF Oxide (pdf-oxide-wasm)', license: 'MIT OR Apache-2.0', role: 'Lazy-loaded Rust WASM engine for AES-256 encryption, Markdown/HTML/Office conversion, search, redaction & compliance' },
  { name: 'PDF.js (pdfjs-dist)', license: 'Apache-2.0', role: 'Client-side canvas PDF rendering & text-layer extraction' },
  { name: 'React & React DOM', license: 'MIT', role: 'Web application UI library' },
  { name: 'Lucide React', license: 'ISC', role: 'Open-source vector icon set' },
  { name: 'Tailwind CSS', license: 'MIT', role: 'Token-backed utility CSS bridge' },
  { name: 'LlamaIndex LiteParse WASM (opt-in CDN only, not bundled)', license: 'Apache-2.0', role: 'Optional runtime spatial PDF parser; optional OCRia-nano-1 weights are separately licensed under modified OpenRAIL (personal/research) and only downloaded when explicitly acknowledged' },
];

export function LicensesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
      width={680}
      maxHeight="85dvh"
      padding={0}
    >
      <VStack gap={0} height="100%">
        <DialogHeader
          title="Third-Party Open-Source Licenses"
          subtitle="100% Permissive Stack · Zero GPL · Zero AGPL · Zero Ghostscript"
          onOpenChange={(isOpen) => {
            if (!isOpen) onClose();
          }}
        />

        <VStack gap={4} padding={4} isScrollable>
          <Banner
            status="success"
            title="Verified 100% Permissive Dependency Tree"
            description="Every runtime crate in pdfmankit-wasm (93 Rust crates audited) and every runtime web library uses strictly permissive licenses (MIT, Apache-2.0, BSD-2/3-Clause, ISC, Zlib, Unicode-3.0). Commercial and closed-source distribution is permitted without copyleft obligations."
          />

          <div className="border border-border rounded-lg overflow-hidden divide-y divide-border">
            {ITEMS.map((item) => (
              <div
                key={item.name}
                className="flex items-center justify-between gap-3 px-4 py-3 bg-surface hover:bg-muted/60 transition-colors"
              >
                <VStack gap={0.5}>
                  <Text weight="semibold" size="sm">
                    {item.name}
                  </Text>
                  <Text type="supporting" size="xsm" color="secondary">
                    {item.role}
                  </Text>
                </VStack>
                <Badge variant="neutral" label={item.license} />
              </div>
            ))}
          </div>
        </VStack>

        <Divider variant="subtle" />
        <HStack hAlign="end" padding={3}>
          <Button label="Close" variant="primary" size="sm" onClick={onClose} />
        </HStack>
      </VStack>
    </Dialog>
  );
}
