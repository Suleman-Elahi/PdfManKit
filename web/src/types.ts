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
  | 'alternate-mix'
  | 'pages-per-sheet'
  | 'flip-mirror'
  | 'organize-pages'
  | 'rotate'
  | 'crop-resize'
  | 'pdf-to-zip'
  | 'edit-pdf'
  | 'sign-pdf'
  | 'fill-form'
  | 'redact'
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

export interface UploadedFile {
  id: string;
  name: string;
  bytes: Uint8Array;
  size: number;
  pageCount?: number;
}

export interface OutputArtifact {
  bytes: Uint8Array;
  filename: string;
  mimeType: 'application/pdf' | 'application/zip' | 'image/png';
  stats?: CompressStats;
  message?: string;
}
