import type { ToolCategory, ToolDef } from './types';

export const CATEGORY_META: Record<
  ToolCategory,
  { label: string; accent: string; bg: string; border: string; text: string; badgeVariant: 'purple' | 'green' | 'blue' | 'orange' | 'pink' }
> = {
  organize: {
    label: 'Organize & Convert',
    accent: 'purple',
    bg: 'bg-purple-subtle',
    border: 'border-purple-ring',
    text: 'text-purple-vivid',
    badgeVariant: 'purple',
  },
  optimize: {
    label: 'Optimize & Inspect',
    accent: 'green',
    bg: 'bg-green-subtle',
    border: 'border-green-ring',
    text: 'text-green-vivid',
    badgeVariant: 'green',
  },
  edit: {
    label: 'Edit, Sign & Forms',
    accent: 'blue',
    bg: 'bg-blue-subtle',
    border: 'border-blue-ring',
    text: 'text-blue-vivid',
    badgeVariant: 'blue',
  },
  stamp: {
    label: 'Security & Stamping',
    accent: 'orange',
    bg: 'bg-orange-subtle',
    border: 'border-orange-ring',
    text: 'text-orange-vivid',
    badgeVariant: 'orange',
  },
  creative: {
    label: 'Handwriting & Thumbmark',
    accent: 'pink',
    bg: 'bg-pink-subtle',
    border: 'border-pink-ring',
    text: 'text-pink-vivid',
    badgeVariant: 'pink',
  },
};

export const TOOLS: ToolDef[] = [
  // Organize & Convert
  {
    id: 'merge',
    name: 'Merge PDFs',
    shortDesc: 'Combine multiple PDF documents in custom order with optional per-file page ranges.',
    category: 'organize',
    icon: 'Layers',
  },
  {
    id: 'delete-pages',
    name: 'Delete PDF Pages',
    shortDesc: 'Remove specific pages or ranges cleanly and prune unreferenced PDF objects.',
    category: 'organize',
    icon: 'Trash2',
  },
  {
    id: 'extract-pages',
    name: 'Extract PDF Pages',
    shortDesc: 'Pull out chosen pages or ranges into a compact, standalone PDF file.',
    category: 'organize',
    icon: 'FileOutput',
  },
  {
    id: 'split',
    name: 'Split PDF',
    shortDesc: 'Split by every N pages, custom range groups, or individual pages bundled in a ZIP.',
    category: 'organize',
    icon: 'Scissors',
  },
  {
    id: 'alternate-mix',
    name: 'Alternate & Mix',
    shortDesc: 'Interleave pages from 2+ PDFs with reverse-order toggle for duplex scans.',
    category: 'organize',
    icon: 'Shuffle',
  },
  {
    id: 'pages-per-sheet',
    name: 'Pages Per Sheet',
    shortDesc: 'Vector N-up imposition (2, 4, 6, 9, or 16 pages per sheet) via PDF Form XObjects.',
    category: 'organize',
    icon: 'LayoutGrid',
  },
  {
    id: 'flip-mirror',
    name: 'Flip / Mirror',
    shortDesc: 'Mirror pages horizontally, vertically, or both while preserving crisp vector text.',
    category: 'organize',
    icon: 'FlipHorizontal2',
  },
  {
    id: 'organize-pages',
    name: 'Organize Pages',
    shortDesc: 'Visual page studio to reorder, rotate, duplicate, or remove pages in one pass.',
    category: 'organize',
    icon: 'Grid2X2',
  },
  {
    id: 'rotate',
    name: 'Rotate PDF',
    shortDesc: 'Rotate all pages or targeted page ranges by 90°, 180°, or 270°.',
    category: 'organize',
    icon: 'RotateCw',
  },
  {
    id: 'crop-resize',
    name: 'Crop & Resize',
    shortDesc: 'Trim margins in points or percent and scale cleanly to A4, Letter, Legal, or custom.',
    category: 'organize',
    icon: 'Crop',
  },
  {
    id: 'pdf-to-zip',
    name: 'PDF to ZIP',
    shortDesc: 'Package individual page PDFs, extracted embedded images, and metadata manifest into ZIP.',
    category: 'organize',
    icon: 'Archive',
  },

  // Optimize & Inspect
  {
    id: 'compress',
    name: 'Compress PDF',
    shortDesc: 'Shrink PDFs locally via Flate stream packing, object pruning, and JPEG image downsampling.',
    category: 'optimize',
    icon: 'Minimize2',
    badge: 'No Ghostscript',
  },
  {
    id: 'size-analyzer',
    name: 'PDF Size Analyzer',
    shortDesc: 'Inspect byte breakdown across images, fonts, streams, metadata, and individual pages.',
    category: 'optimize',
    icon: 'PieChart',
  },

  // Edit, Sign & Forms
  {
    id: 'edit-pdf',
    name: 'Edit PDF Studio',
    shortDesc: 'Click to edit existing PDF text in-place, or add and freely move text, shapes, images, and vector ink.',
    category: 'edit',
    icon: 'PenLine',
    badge: 'Interactive',
  },
  {
    id: 'sign-pdf',
    name: 'Sign PDF',
    shortDesc: 'Draw on the signature pad, type a script signature, or upload a PNG with transparency.',
    category: 'edit',
    icon: 'Signature',
  },
  {
    id: 'fill-form',
    name: 'Fill PDF Form',
    shortDesc: 'Auto-detect AcroForm text fields and checkboxes, fill values, and optionally flatten.',
    category: 'edit',
    icon: 'ClipboardEdit',
  },
  {
    id: 'flatten',
    name: 'Flatten PDF',
    shortDesc: 'Bake interactive AcroForm fields and annotations permanently into static page content.',
    category: 'edit',
    icon: 'Layers2',
  },

  // Security & Stamping
  {
    id: 'redact',
    name: 'Redact PDF',
    shortDesc: 'Structurally scrub matching text from PDF streams and paint opaque redaction boxes.',
    category: 'stamp',
    icon: 'ShieldAlert',
  },
  {
    id: 'watermark',
    name: 'Add Watermark',
    shortDesc: 'Stamp customizable text or transparent image watermarks (diagonal, tiled, or centered).',
    category: 'stamp',
    icon: 'Stamp',
  },
  {
    id: 'page-numbers',
    name: 'Page Numbers',
    shortDesc: 'Insert formatted page numbers with custom templates, starting offset, and 6-zone placement.',
    category: 'stamp',
    icon: 'Hash',
  },
  {
    id: 'bates-numbering',
    name: 'Bates Numbering',
    shortDesc: 'Add sequential legal discovery Bates codes with prefix, zero-padding, suffix, and sub-label.',
    category: 'stamp',
    icon: 'ListOrdered',
  },
  {
    id: 'headers-footers',
    name: 'Headers & Footers',
    shortDesc: 'Configure 6-zone headers and footers with dynamic {page}, {total}, {date}, and divider rules.',
    category: 'stamp',
    icon: 'PanelTop',
  },
  {
    id: 'edit-metadata',
    name: 'Edit Metadata',
    shortDesc: 'Inspect, update, or completely scrub Title, Author, Subject, Keywords, and XMP streams.',
    category: 'stamp',
    icon: 'Tags',
  },
  {
    id: 'invert-colours',
    name: 'Invert PDF Colours',
    shortDesc: 'Convert bright documents to eye-friendly dark mode via blend-mode or deep pixel inversion.',
    category: 'stamp',
    icon: 'Contrast',
  },

  // Creative, Handwriting & Thumbmark
  {
    id: 'pdf-to-handwriting',
    name: 'PDF to Handwriting',
    shortDesc: 'Extract PDF text and render it onto notebook paper with our procedural vector handwriting engine.',
    category: 'creative',
    icon: 'FilePenLine',
    badge: 'Pure Rust',
  },
  {
    id: 'text-to-handwriting',
    name: 'Text to Handwriting',
    shortDesc: 'Turn typed notes into realistic cursive, neat print, or architect handwritten PDF pages.',
    category: 'creative',
    icon: 'NotebookPen',
  },
  {
    id: 'thumbmark-maker',
    name: 'Thumbmark Maker',
    shortDesc: 'Generate realistic whorl, loop, or arch thumbprints as transparent PNG, PDF card, or PDF stamp.',
    category: 'creative',
    icon: 'Fingerprint',
    badge: 'Procedural',
  },
  {
    id: 'handwriting-to-pdf',
    name: 'Handwriting to PDF',
    shortDesc: 'Convert handwritten scans with paper-whitening enhancement or drawn ink pages into clean PDFs.',
    category: 'creative',
    icon: 'ScanLine',
  },
];
