export type ToolCategory =
  | 'organize'
  | 'optimize'
  | 'edit'
  | 'stamp'
  | 'creative';

export type ToolId =
  | 'merge'
  | 'compress'
  | 'size-analyzer'
  | 'delete-pages'
  | 'extract-pages'
  | 'split'
  | 'split-bookmarks'
  | 'alternate-mix'
  | 'pages-per-sheet'
  | 'flip-mirror'
  | 'organize-pages'
  | 'rotate'
  | 'crop-resize'
  | 'pdf-to-zip'
  | 'pdf-to-markdown'
  | 'markup-to-pdf'
  | 'office-converter'
  | 'search-extract'
  | 'compliance-check'
  | 'ai-chat'
  | 'webrtc-share'
  | 'liteparse-ocr'
  | 'edit-pdf'
  | 'sign-pdf'
  | 'fill-form'
  | 'redact'
  | 'protect-pdf'
  | 'unlock-pdf'
  | 'watermark'
  | 'page-numbers'
  | 'bates-numbering'
  | 'headers-footers'
  | 'flatten'
  | 'edit-metadata'
  | 'invert-colours'
  | 'pdf-to-handwriting'
  | 'text-to-handwriting'
  | 'thumbmark-maker'
  | 'handwriting-to-pdf';

export interface ToolDef {
  id: ToolId;
  name: string;
  shortDesc: string;
  category: ToolCategory;
  icon: string;
  badge?: string;
}

export interface PageSummary {
  page_number: number;
  width: number;
  height: number;
  rotation: number;
}

export interface PdfInspectResult {
  page_count: number;
  version: string;
  file_size: number;
  pages: PageSummary[];
  has_forms: boolean;
  is_encrypted: boolean;
}

export interface CompressStats {
  original_bytes: number;
  compressed_bytes: number;
  saved_bytes: number;
  savings_percent: number;
  images_inspected: number;
  images_reencoded: number;
  streams_compressed: number;
  objects_removed: number;
}

export interface SizeCategory {
  name: string;
  bytes: number;
  percent: number;
  object_count: number;
}

export interface LargeObjectInfo {
  object_id: string;
  category: string;
  subtype: string;
  bytes: number;
  uncompressed_bytes: number;
  filter: string;
  details: string;
}

export interface PageSizeInfo {
  page_number: number;
  bytes: number;
  image_count: number;
  width: number;
  height: number;
}

export interface SizeAnalysisReport {
  total_bytes: number;
  page_count: number;
  object_count: number;
  pdf_version: string;
  categories: SizeCategory[];
  pages: PageSizeInfo[];
  largest_objects: LargeObjectInfo[];
  recommendations: string[];
}

export interface FormFieldInfo {
  name: string;
  field_type: 'Text' | 'Checkbox' | 'Radio' | 'Choice' | 'Signature' | 'Unknown';
  value: string;
  options: string[];
  page: number | null;
  rect: [number, number, number, number] | null;
  read_only: boolean;
}

export interface PdfMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  creation_date: string;
  mod_date: string;
  custom: Record<string, string>;
  strip_all?: boolean;
  strip_xmp?: boolean;
}

// ============================================================================
// PDF Oxide (Lazy WASM Worker) Result Types
// ============================================================================

export type OxideEngineStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface OxideExtractResult {
  format: 'markdown' | 'html' | 'text';
  pageCount: number;
  content: string;
  /** Page-by-page extracted strings (0-indexed) — reusable for future local AI chunking */
  pages: string[];
  durationMs: number;
}

export interface OxideBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OxideSearchMatch {
  page: number;
  text: string;
  bbox: OxideBBox;
  start_index: number;
  end_index: number;
  span_boxes?: OxideBBox[];
}

export interface OxideSearchResult {
  pageCount: number;
  matches: OxideSearchMatch[];
  durationMs: number;
}

export interface OxideExtractedImage {
  page: number;
  index: number;
  width: number;
  height: number;
  format: string;
  data: Uint8Array;
}

export interface OxideTableExtractResult {
  pageCount: number;
  tables: Array<{ page: number; data: unknown }>;
  durationMs: number;
}

export interface OxideBookmarkSegment {
  title: string;
  startPage: number;
  endPage: number;
  level: number;
  pageCount: number;
}

export interface OxideBookmarkSplitItem {
  segment: OxideBookmarkSegment;
  filename: string;
  bytes: Uint8Array;
}

export interface OxideComplianceSection {
  valid: boolean;
  level?: string;
  errors: string[];
  warnings: string[];
  stats?: Record<string, number>;
}

export interface OxideSignatureSummary {
  signerName?: string;
  reason?: string;
  location?: string;
  contactInfo?: string;
  coversWholeDocument: boolean;
  signingTime?: string;
  verified: boolean;
}

export interface OxideComplianceReport {
  pageCount: number;
  pdfVersion: string;
  hasStructureTree: boolean;
  hasXfa: boolean;
  hasDocumentTimestamp: boolean;
  signatureCount: number;
  signatures: OxideSignatureSummary[];
  pdfA: OxideComplianceSection;
  pdfUa: OxideComplianceSection;
  pdfX: OxideComplianceSection;
  durationMs: number;
}

export interface OxideRedactionStats {
  regions: number;
  glyphs_removed: number;
  images_modified: number;
  images_removed: number;
  paths_pruned: number;
  annotations_removed: number;
  bytes_removed: number;
}

export interface LiteParseProgress {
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

export interface LiteParseResult {
  text: string;
  totalPages: number;
  pages: Array<{ pageNum: number; text: string }>;
  isComplex: boolean | null;
  ocrUsed: boolean;
  outputFormat: 'markdown' | 'text' | 'json';
  durationMs: number;
}

export interface UploadedFile {
  id: string;
  name: string;
  bytes: Uint8Array;
  size: number;
  pageCount?: number;
}

export type ArtifactMimeType =
  | 'application/pdf'
  | 'application/zip'
  | 'application/json'
  | 'image/png'
  | 'image/svg+xml'
  | 'text/markdown'
  | 'text/html'
  | 'text/plain'
  | 'application/vnd.fdf'
  | 'application/vnd.adobe.xfdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface OutputArtifact {
  bytes: Uint8Array;
  filename: string;
  mimeType: ArtifactMimeType;
  stats?: CompressStats;
  message?: string;
}
