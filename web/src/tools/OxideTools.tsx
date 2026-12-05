import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TextArea } from '@astryxdesign/core/TextArea';
import {
  Bookmark,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Play,
  Search,
  ShieldCheck,
  Table2,
  Unlock,
  AlertTriangle,
  XCircle,
} from 'lucide-react';
import type {
  ArtifactMimeType,
  OxideBookmarkSegment,
  OxideBookmarkSplitItem,
  OxideComplianceReport,
  OxideEngineStatus,
  OxideExtractResult,
  OxideExtractedImage,
  OxideSearchResult,
  OxideTableExtractResult,
  UploadedFile,
} from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import { PdfPreview, type PdfOverlayRect } from '../components/PdfPreview';
import {
  createZipArchive,
  downloadBytes,
  formatBytes,
  pdfEngine,
} from '../worker/client';

const SAMPLE_MARKDOWN = `# Quarterly Product Report

Generated **100% locally** in your browser.

## Key Highlights

- Zero server uploads — every byte stays on your device
- Fast structured conversion from Markdown or HTML
- Ready for local analysis, archiving, and distribution

## Summary Metrics

| Quarter | Documents Processed | Avg Latency |
| --- | --- | --- |
| Q1 | 1,240 | 0.8 ms |
| Q2 | 2,890 | 0.7 ms |
| Q3 | 4,150 | 0.8 ms |
`;

const SAMPLE_HTML = `<h1>Project Brief</h1>
<p>Created completely offline with <strong>PdfManKit</strong>.</p>
<h2>Deliverables</h2>
<ul>
  <li>Client-side PDF conversion and extraction</li>
  <li>Document protection and unlocking</li>
  <li>Structured Markdown output for local AI workflows</li>
</ul>
`;

const OFFICE_MIME: Record<'docx' | 'pptx' | 'xlsx', ArtifactMimeType> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function detectOfficeFormat(filename: string): 'docx' | 'pptx' | 'xlsx' | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  return null;
}

export function OxideTools({
  toolId,
  initialFile,
  onOutputReady,
  onFileChange,
  output,
}: ToolPanelProps) {
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oxideStatus, setOxideStatus] = useState<OxideEngineStatus>(pdfEngine.getOxideStatus());
  const [copied, setCopied] = useState(false);
  const [previewPage, setPreviewPage] = useState(1);

  // Protect PDF state
  const [userPassword, setUserPassword] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(false);
  const [allowModify, setAllowModify] = useState(false);
  const [allowAnnotate, setAllowAnnotate] = useState(true);

  // Unlock PDF state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockLinearize, setUnlockLinearize] = useState(false);

  // PDF to Markdown / HTML / Text state
  const [extractFormat, setExtractFormat] = useState<'markdown' | 'html' | 'text'>('markdown');
  const [extractScope, setExtractScope] = useState<'all' | 'single'>('all');
  const [extractPageNum, setExtractPageNum] = useState(1);
  const [detectHeadings, setDetectHeadings] = useState(true);
  const [includeImages, setIncludeImages] = useState(false);
  const [includeFormFields, setIncludeFormFields] = useState(true);
  const [preserveLayout, setPreserveLayout] = useState(false);
  const [extractPassword, setExtractPassword] = useState('');
  const [extractResult, setExtractResult] = useState<OxideExtractResult | null>(null);

  // Markup to PDF state
  const [markupKind, setMarkupKind] = useState<'markdown' | 'html' | 'text'>('markdown');
  const [markupTitle, setMarkupTitle] = useState('Quarterly Product Report');
  const [markupAuthor, setMarkupAuthor] = useState('PdfManKit');
  const [markupContent, setMarkupContent] = useState(SAMPLE_MARKDOWN);

  // Office Converter state
  const [officeDirection, setOfficeDirection] = useState<'pdf-to-office' | 'office-to-pdf'>('pdf-to-office');
  const [officeTarget, setOfficeTarget] = useState<'docx' | 'pptx' | 'xlsx'>('docx');

  // Split by Bookmarks state
  const [bmLevel, setBmLevel] = useState(1);
  const [bmPrefix, setBmPrefix] = useState('');
  const [bmIgnoreCase, setBmIgnoreCase] = useState(true);
  const [bmFrontMatter, setBmFrontMatter] = useState(true);
  const [bmPlan, setBmPlan] = useState<OxideBookmarkSegment[] | null>(null);
  const [bmItems, setBmItems] = useState<OxideBookmarkSplitItem[] | null>(null);

  // Search & Extract state
  const [searchTab, setSearchTab] = useState<'search' | 'tables' | 'images'>('search');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCaseInsensitive, setSearchCaseInsensitive] = useState(true);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchWholeWord, setSearchWholeWord] = useState(false);
  const [searchResult, setSearchResult] = useState<OxideSearchResult | null>(null);
  const [tableResult, setTableResult] = useState<OxideTableExtractResult | null>(null);
  const [extractedImages, setExtractedImages] = useState<OxideExtractedImage[] | null>(null);

  // Compliance Validator state
  const [pdfALevel, setPdfALevel] = useState<'1b' | '2b' | '3b'>('2b');
  const [complianceReport, setComplianceReport] = useState<OxideComplianceReport | null>(null);

  useEffect(() => {
    return pdfEngine.subscribeOxideStatus(setOxideStatus);
  }, []);

  useEffect(() => {
    if (initialFile) {
      setFiles([initialFile]);
    }
  }, [initialFile?.id]);

  // Reset derived results when file changes
  useEffect(() => {
    setError(null);
    setExtractResult(null);
    setSearchResult(null);
    setTableResult(null);
    setExtractedImages(null);
    setBmPlan(null);
    setBmItems(null);
    setComplianceReport(null);
    setPreviewPage(1);
  }, [files[0]?.id, toolId]);

  const addRawFiles = async (list: File[]) => {
    setError(null);
    const f = list[0];
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    if (f.name.toLowerCase().endsWith('.pdf')) {
      try {
        pageCount = (await pdfEngine.inspectPdf(buf)).page_count;
      } catch {
        // Encrypted or non-standard PDFs will be handled directly by PDF Oxide
      }
    }
    const uploaded: UploadedFile = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: f.name,
      bytes: buf,
      size: buf.length,
      pageCount,
    };
    setFiles([uploaded]);
    if (f.name.toLowerCase().endsWith('.pdf')) onFileChange?.(uploaded);
  };

  const loadSample = async () => {
    setError(null);
    setBusy(true);
    try {
      const bytes = await pdfEngine.createSamplePdf(3, false);
      const info = await pdfEngine.inspectPdf(bytes);
      const uploaded: UploadedFile = {
        id: `sample-${Date.now()}`,
        name: 'sample-document.pdf',
        bytes,
        size: bytes.length,
        pageCount: info.page_count,
      };
      setFiles([uploaded]);
      onFileChange?.(uploaded);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (textToCopy: string) => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Clipboard access was blocked by the browser.');
    }
  };

  const runTool = async () => {
    setBusy(true);
    setError(null);
    try {
      const primary = files[0];
      const baseName = primary ? primary.name.replace(/\.[^.]+$/i, '') : 'document';

      switch (toolId) {
        case 'protect-pdf': {
          if (!primary) throw new Error('Upload a PDF file first.');
          if (!userPassword.trim() && !ownerPassword.trim()) {
            throw new Error('Enter at least a User Password or Owner Password.');
          }
          const out = await pdfEngine.encryptPdf(primary.bytes, {
            userPassword: userPassword.trim(),
            ownerPassword: ownerPassword.trim() || undefined,
            allowPrint,
            allowCopy,
            allowModify,
            allowAnnotate,
          });
          onOutputReady({
            bytes: out,
            filename: `${baseName}-protected.pdf`,
            mimeType: 'application/pdf',
            message: 'Encrypted locally with strong password protection',
          });
          break;
        }

        case 'unlock-pdf': {
          if (!primary) throw new Error('Upload an encrypted PDF file first.');
          const res = await pdfEngine.unlockPdf(primary.bytes, unlockPassword, unlockLinearize);
          onOutputReady({
            bytes: res.data,
            filename: `${baseName}-unlocked.pdf`,
            mimeType: 'application/pdf',
            message: `Unlocked ${res.pageCount} page${res.pageCount === 1 ? '' : 's'}${unlockLinearize ? ' + optimized for fast opening' : ''}`,
          });
          break;
        }

        case 'pdf-to-markdown': {
          if (!primary) throw new Error('Upload a PDF file first.');
          const res = await pdfEngine.extractContent(primary.bytes, {
            password: extractPassword || undefined,
            format: extractFormat,
            pageIndex: extractScope === 'single' ? Math.max(0, extractPageNum - 1) : null,
            detectHeadings,
            includeImages,
            includeFormFields,
            preserveLayout,
          });
          setExtractResult(res);
          const ext = extractFormat === 'markdown' ? 'md' : extractFormat === 'html' ? 'html' : 'txt';
          const mime: ArtifactMimeType =
            extractFormat === 'markdown'
              ? 'text/markdown'
              : extractFormat === 'html'
              ? 'text/html'
              : 'text/plain';
          const encoded = new TextEncoder().encode(res.content);
          onOutputReady({
            bytes: encoded,
            filename: `${baseName}.${ext}`,
            mimeType: mime,
            message: `Extracted ${res.pages.length} page${res.pages.length === 1 ? '' : 's'} to ${extractFormat.toUpperCase()} in ${res.durationMs} ms`,
          });
          break;
        }

        case 'markup-to-pdf': {
          const out = await pdfEngine.createPdfFromMarkup({
            kind: markupKind,
            content: markupContent,
            title: markupTitle.trim() || undefined,
            author: markupAuthor.trim() || undefined,
          });
          const slug =
            markupTitle
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-+|-+$/g, '') || 'generated';
          onOutputReady({
            bytes: out,
            filename: `${slug}.pdf`,
            mimeType: 'application/pdf',
            message: `Created PDF from ${markupKind.toUpperCase()} (${formatBytes(out.length)})`,
          });
          break;
        }

        case 'office-converter': {
          if (!primary) {
            throw new Error(
              officeDirection === 'office-to-pdf'
                ? 'Upload a DOCX, PPTX, or XLSX file first.'
                : 'Upload a PDF file first.'
            );
          }
          if (officeDirection === 'office-to-pdf') {
            const detected = detectOfficeFormat(primary.name) ?? officeTarget;
            const res = await pdfEngine.officeToPdf(primary.bytes, detected);
            onOutputReady({
              bytes: res.data,
              filename: `${baseName}.pdf`,
              mimeType: 'application/pdf',
              message: `Converted ${detected.toUpperCase()} to ${res.pageCount}-page PDF`,
            });
          } else {
            const res = await pdfEngine.pdfToOffice(primary.bytes, officeTarget);
            onOutputReady({
              bytes: res.data,
              filename: `${baseName}.${officeTarget}`,
              mimeType: OFFICE_MIME[officeTarget],
              message: `Exported ${res.pageCount}-page PDF to ${officeTarget.toUpperCase()}`,
            });
          }
          break;
        }

        case 'split-bookmarks': {
          if (!primary) throw new Error('Upload a PDF with bookmarks/outline first.');
          const items = await pdfEngine.splitByBookmarks(primary.bytes, {
            titlePrefix: bmPrefix.trim() || undefined,
            ignoreCase: bmIgnoreCase,
            level: bmLevel,
            includeFrontMatter: bmFrontMatter,
          });
          setBmItems(items);
          setBmPlan(items.map((i) => i.segment));
          const zipBytes = createZipArchive(
            items.map((item) => ({ name: item.filename, bytes: item.bytes }))
          );
          onOutputReady({
            bytes: zipBytes,
            filename: `${baseName}-bookmarks.zip`,
            mimeType: 'application/zip',
            message: `Split into ${items.length} bookmark section${items.length === 1 ? '' : 's'}`,
          });
          break;
        }

        case 'search-extract': {
          if (!primary) throw new Error('Upload a PDF file first.');
          if (searchTab === 'search') {
            const res = await pdfEngine.searchPdf(primary.bytes, {
              pattern: searchQuery,
              caseInsensitive: searchCaseInsensitive,
              literal: !searchRegex,
              wholeWord: searchWholeWord,
              maxResults: 500,
            });
            setSearchResult(res);
            if (res.matches.length > 0) {
              setPreviewPage(res.matches[0].page + 1);
            }
          } else if (searchTab === 'tables') {
            const res = await pdfEngine.extractTables(primary.bytes);
            setTableResult(res);
          } else {
            const res = await pdfEngine.extractImagesOxide(primary.bytes);
            setExtractedImages(res.images);
          }
          break;
        }

        case 'compliance-check': {
          if (!primary) throw new Error('Upload a PDF file first.');
          const report = await pdfEngine.validateCompliance(primary.bytes, { pdfALevel });
          setComplianceReport(report);
          break;
        }
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const previewBookmarkPlan = async () => {
    const primary = files[0];
    if (!primary) {
      setError('Upload a PDF file first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const plan = await pdfEngine.planSplitByBookmarks(primary.bytes, {
        titlePrefix: bmPrefix.trim() || undefined,
        ignoreCase: bmIgnoreCase,
        level: bmLevel,
        includeFrontMatter: bmFrontMatter,
      });
      setBmPlan(plan);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  // Highlight search match bounding boxes on the active preview page
  const searchOverlays: PdfOverlayRect[] = useMemo(() => {
    if (toolId !== 'search-extract' || !searchResult) return [];
    return searchResult.matches.map((m) => ({
      page: m.page + 1,
      x: m.bbox.x,
      y: m.bbox.y,
      width: Math.max(8, m.bbox.width),
      height: Math.max(8, m.bbox.height),
      color: 'rgba(250, 204, 21, 0.45)',
    }));
  }, [toolId, searchResult]);

  // Build object URLs for extracted images and revoke cleanly on change/unmount
  const imagePreviews = useMemo(() => {
    if (!extractedImages) return [];
    return extractedImages.map((img) => {
      const mime = img.format === 'jpeg' || img.format === 'jpg' ? 'image/jpeg' : 'image/png';
      const copy = new Uint8Array(img.data.byteLength);
      copy.set(img.data);
      const url = URL.createObjectURL(new Blob([copy], { type: mime }));
      return { ...img, mime, url };
    });
  }, [extractedImages]);

  useEffect(() => {
    return () => {
      for (const item of imagePreviews) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, [imagePreviews]);

  const previewPdfBytes =
    output?.mimeType === 'application/pdf'
      ? output.bytes
      : files[0]?.name.toLowerCase().endsWith('.pdf')
      ? files[0].bytes
      : null;

  const isOfficeUpload = toolId === 'office-converter' && officeDirection === 'office-to-pdf';
  const needsFileUpload = toolId !== 'markup-to-pdf';

  const actionLabel =
    toolId === 'protect-pdf'
      ? 'Encrypt PDF'
      : toolId === 'unlock-pdf'
      ? 'Unlock PDF'
      : toolId === 'pdf-to-markdown'
      ? `Extract to ${extractFormat.toUpperCase()}`
      : toolId === 'markup-to-pdf'
      ? 'Generate PDF'
      : toolId === 'office-converter'
      ? officeDirection === 'office-to-pdf'
        ? 'Convert Office File to PDF'
        : `Export PDF to ${officeTarget.toUpperCase()}`
      : toolId === 'split-bookmarks'
      ? 'Split by Bookmarks & Download ZIP'
      : toolId === 'search-extract'
      ? searchTab === 'search'
        ? 'Search Document'
        : searchTab === 'tables'
        ? 'Extract Tables'
        : 'Extract Embedded Images'
      : 'Run Compliance & Signature Check';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Control Column */}
      <div className="lg:col-span-5 space-y-5">
        {/* Lazy PDF Oxide Engine Indicator */}
        <Card padding={3}>
          <HStack hAlign="between" vAlign="center" gap={2}>
            <HStack gap={2} vAlign="center">
              <StatusDot
                variant={
                  oxideStatus === 'ready'
                    ? 'success'
                    : oxideStatus === 'loading'
                    ? 'warning'
                    : oxideStatus === 'error'
                    ? 'error'
                    : 'neutral'
                }
                isPulsing={oxideStatus === 'loading'}
                label="PDF engine status"
              />
              <VStack gap={0}>
                <Text size="xsm" weight="semibold">
                  PDF engine
                </Text>
                <Text type="supporting" size="2xs" color="secondary">
                  {oxideStatus === 'ready'
                    ? 'Ready · runs on your device'
                    : oxideStatus === 'loading'
                    ? 'Loading engine (one-time browser cache)...'
                    : oxideStatus === 'error'
                    ? 'Engine encountered an error — will retry on next run'
                    : 'Loads on demand so initial app startup stays lightweight'}
                </Text>
              </VStack>
            </HStack>
            <Badge
              variant={oxideStatus === 'ready' ? 'green' : oxideStatus === 'loading' ? 'orange' : 'neutral'}
              label={oxideStatus === 'ready' ? 'Ready' : oxideStatus === 'loading' ? 'Loading' : 'On Demand'}
            />
          </HStack>
        </Card>

        {needsFileUpload && (
          <DropZone
            files={files}
            onFilesAdded={addRawFiles}
            onRemove={() => {
              setFiles([]);
              onFileChange?.(null);
            }}
            accept={
              isOfficeUpload
                ? '.docx,.pptx,.xlsx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : '.pdf,application/pdf'
            }
            label={
              isOfficeUpload
                ? 'Drop DOCX, PPTX, or XLSX file here'
                : 'Drop PDF file here or click to browse'
            }
            onLoadSample={isOfficeUpload ? undefined : loadSample}
          />
        )}

        <Card padding={4}>
          <VStack gap={4}>
            {/* Protect PDF */}
            {toolId === 'protect-pdf' && (
              <VStack gap={3}>
                <TextInput
                  label="User Password (required to open)"
                  type="password"
                  size="sm"
                  value={userPassword}
                  onChange={setUserPassword}
                  placeholder="Enter password to open PDF"
                  startIcon={<Lock className="w-4 h-4" />}
                  width="100%"
                />
                <TextInput
                  label="Owner Password (optional, for permissions)"
                  isOptional
                  type="password"
                  size="sm"
                  value={ownerPassword}
                  onChange={setOwnerPassword}
                  placeholder="Defaults to user password if blank"
                  startIcon={<KeyRound className="w-4 h-4" />}
                  width="100%"
                />
                <Divider variant="subtle" />
                <Text size="xsm" weight="semibold">
                  Document Permissions
                </Text>
                <VStack gap={2}>
                  <Switch label="Allow printing" size="sm" value={allowPrint} onChange={setAllowPrint} />
                  <Switch label="Allow copying text & images" size="sm" value={allowCopy} onChange={setAllowCopy} />
                  <Switch label="Allow modifying document" size="sm" value={allowModify} onChange={setAllowModify} />
                  <Switch label="Allow annotations & form filling" size="sm" value={allowAnnotate} onChange={setAllowAnnotate} />
                </VStack>
              </VStack>
            )}

            {/* Unlock PDF */}
            {toolId === 'unlock-pdf' && (
              <VStack gap={3}>
                <TextInput
                  label="PDF Password"
                  type="password"
                  size="sm"
                  value={unlockPassword}
                  onChange={setUnlockPassword}
                  placeholder="Enter user or owner password"
                  startIcon={<Unlock className="w-4 h-4" />}
                  width="100%"
                />
                <Switch
                  label="Optimize for fast web viewing"
                  description="Optimize the file for quicker loading while keeping quality."
                  size="sm"
                  value={unlockLinearize}
                  onChange={setUnlockLinearize}
                />
              </VStack>
            )}

            {/* PDF to Markdown / HTML / Text */}
            {toolId === 'pdf-to-markdown' && (
              <VStack gap={3}>
                <VStack gap={1.5}>
                  <Text size="xsm" weight="semibold">
                    Output Format
                  </Text>
                  <SegmentedControl
                    label="Output format"
                    size="sm"
                    value={extractFormat}
                    onChange={(v) => setExtractFormat(v as 'markdown' | 'html' | 'text')}
                  >
                    <SegmentedControlItem value="markdown" label="Markdown" />
                    <SegmentedControlItem value="html" label="HTML" />
                    <SegmentedControlItem value="text" label="Plain Text" />
                  </SegmentedControl>
                </VStack>

                <VStack gap={1.5}>
                  <Text size="xsm" weight="semibold">
                    Page Scope
                  </Text>
                  <SegmentedControl
                    label="Extraction scope"
                    size="sm"
                    value={extractScope}
                    onChange={(v) => setExtractScope(v as 'all' | 'single')}
                  >
                    <SegmentedControlItem value="all" label="All Pages" />
                    <SegmentedControlItem value="single" label="Single Page" />
                  </SegmentedControl>
                  {extractScope === 'single' && (
                    <TextInput
                      label="Page number (1-based)"
                      size="sm"
                      value={String(extractPageNum)}
                      onChange={(v) => setExtractPageNum(Math.max(1, Number(v) || 1))}
                      width="100%"
                    />
                  )}
                </VStack>

                {extractFormat !== 'text' && (
                  <VStack gap={2}>
                    <Switch
                      label="Detect headings from font hierarchy"
                      size="sm"
                      value={detectHeadings}
                      onChange={setDetectHeadings}
                    />
                    <Switch
                      label="Include form field values"
                      size="sm"
                      value={includeFormFields}
                      onChange={setIncludeFormFields}
                    />
                    {extractFormat === 'markdown' && (
                      <Switch
                        label="Include image references"
                        size="sm"
                        value={includeImages}
                        onChange={setIncludeImages}
                      />
                    )}
                    {extractFormat === 'html' && (
                      <Switch
                        label="Preserve visual layout positioning"
                        size="sm"
                        value={preserveLayout}
                        onChange={setPreserveLayout}
                      />
                    )}
                  </VStack>
                )}

                <TextInput
                  label="Password (if encrypted)"
                  isOptional
                  type="password"
                  size="sm"
                  value={extractPassword}
                  onChange={setExtractPassword}
                  placeholder="Leave blank for unencrypted PDFs"
                  width="100%"
                />
              </VStack>
            )}

            {/* Markdown & HTML to PDF */}
            {toolId === 'markup-to-pdf' && (
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                  <SegmentedControl
                    label="Source markup format"
                    size="sm"
                    value={markupKind}
                    onChange={(v) => {
                      const next = v as 'markdown' | 'html' | 'text';
                      setMarkupKind(next);
                      if (next === 'html' && markupContent === SAMPLE_MARKDOWN) {
                        setMarkupContent(SAMPLE_HTML);
                      } else if (next === 'markdown' && markupContent === SAMPLE_HTML) {
                        setMarkupContent(SAMPLE_MARKDOWN);
                      }
                    }}
                  >
                    <SegmentedControlItem value="markdown" label="Markdown" />
                    <SegmentedControlItem value="html" label="HTML" />
                    <SegmentedControlItem value="text" label="Plain Text" />
                  </SegmentedControl>
                </HStack>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <TextInput
                    label="Document Title"
                    isOptional
                    size="sm"
                    value={markupTitle}
                    onChange={setMarkupTitle}
                    width="100%"
                  />
                  <TextInput
                    label="Author"
                    isOptional
                    size="sm"
                    value={markupAuthor}
                    onChange={setMarkupAuthor}
                    width="100%"
                  />
                </div>

                <TextArea
                  label={
                    markupKind === 'markdown'
                      ? 'Markdown Source'
                      : markupKind === 'html'
                      ? 'HTML Source'
                      : 'Plain Text Content'
                  }
                  rows={12}
                  value={markupContent}
                  onChange={setMarkupContent}
                  placeholder="Write or paste content here..."
                  width="100%"
                />
              </VStack>
            )}

            {/* PDF <-> Office Converter */}
            {toolId === 'office-converter' && (
              <VStack gap={3}>
                <VStack gap={1.5}>
                  <Text size="xsm" weight="semibold">
                    Conversion Direction
                  </Text>
                  <SegmentedControl
                    label="Conversion direction"
                    size="sm"
                    value={officeDirection}
                    onChange={(v) => {
                      setOfficeDirection(v as 'pdf-to-office' | 'office-to-pdf');
                      setFiles([]);
                    }}
                  >
                    <SegmentedControlItem value="pdf-to-office" label="PDF → Office" />
                    <SegmentedControlItem value="office-to-pdf" label="Office → PDF" />
                  </SegmentedControl>
                </VStack>

                {officeDirection === 'pdf-to-office' ? (
                  <VStack gap={1.5}>
                    <Text size="xsm" weight="semibold">
                      Target Office Format
                    </Text>
                    <SegmentedControl
                      label="Target format"
                      size="sm"
                      value={officeTarget}
                      onChange={(v) => setOfficeTarget(v as 'docx' | 'pptx' | 'xlsx')}
                    >
                      <SegmentedControlItem value="docx" label="Word (.docx)" />
                      <SegmentedControlItem value="pptx" label="Slides (.pptx)" />
                      <SegmentedControlItem value="xlsx" label="Excel (.xlsx)" />
                    </SegmentedControl>
                  </VStack>
                ) : (
                  <Text type="supporting" size="xsm" color="secondary">
                    Upload a <strong>.docx</strong>, <strong>.pptx</strong>, or <strong>.xlsx</strong> file above. The format is detected automatically from its file extension.
                  </Text>
                )}
              </VStack>
            )}

            {/* Split by Bookmarks */}
            {toolId === 'split-bookmarks' && (
              <VStack gap={3}>
                <Text type="supporting" size="xsm" color="secondary">
                  Splits a PDF cleanly at its outline/bookmark chapters and packages all sections into a ZIP archive.
                </Text>
                <div className="grid grid-cols-2 gap-2.5">
                  <TextInput
                    label="Bookmark Depth (0 = all)"
                    size="sm"
                    value={String(bmLevel)}
                    onChange={(v) => setBmLevel(Math.max(0, Number(v) || 0))}
                    width="100%"
                  />
                  <TextInput
                    label="Title Prefix Filter"
                    isOptional
                    size="sm"
                    value={bmPrefix}
                    onChange={setBmPrefix}
                    placeholder="e.g. Chapter"
                    width="100%"
                  />
                </div>
                <Switch
                  label="Include front-matter pages before first bookmark"
                  size="sm"
                  value={bmFrontMatter}
                  onChange={setBmFrontMatter}
                />
                <Switch
                  label="Case-insensitive prefix matching"
                  size="sm"
                  value={bmIgnoreCase}
                  onChange={setBmIgnoreCase}
                />
                <Button
                  label="Preview Bookmark Plan"
                  variant="secondary"
                  size="sm"
                  icon={<Bookmark className="w-3.5 h-3.5" />}
                  isDisabled={busy || files.length === 0}
                  onClick={previewBookmarkPlan}
                />
              </VStack>
            )}

            {/* Search & Extract Studio */}
            {toolId === 'search-extract' && (
              <VStack gap={3}>
                <SegmentedControl
                  label="Inspect mode"
                  size="sm"
                  value={searchTab}
                  onChange={(v) => setSearchTab(v as 'search' | 'tables' | 'images')}
                >
                  <SegmentedControlItem value="search" label="Text Search" />
                  <SegmentedControlItem value="tables" label="Tables" />
                  <SegmentedControlItem value="images" label="Images" />
                </SegmentedControl>

                {searchTab === 'search' && (
                  <VStack gap={2}>
                    <TextInput
                      label="Search Pattern"
                      size="sm"
                      value={searchQuery}
                      onChange={setSearchQuery}
                      placeholder={searchRegex ? 'e.g. \\b[A-Z]{2,}-\\d{4}\\b' : 'Enter keyword or phrase...'}
                      startIcon={<Search className="w-4 h-4" />}
                      hasClear
                      width="100%"
                    />
                    <Switch
                      label="Case-insensitive"
                      size="sm"
                      value={searchCaseInsensitive}
                      onChange={setSearchCaseInsensitive}
                    />
                    <Switch
                      label="Regular expression (regex)"
                      size="sm"
                      value={searchRegex}
                      onChange={setSearchRegex}
                    />
                    <Switch
                      label="Whole words only"
                      size="sm"
                      value={searchWholeWord}
                      onChange={setSearchWholeWord}
                    />
                  </VStack>
                )}

                {searchTab === 'tables' && (
                  <Text type="supporting" size="xsm" color="secondary">
                    Detects and extracts structured tables across every page in the PDF as inspectable JSON.
                  </Text>
                )}

                {searchTab === 'images' && (
                  <Text type="supporting" size="xsm" color="secondary">
                    Extracts embedded raster images (PNG/JPEG) from up to the first 50 pages with instant previews and downloads.
                  </Text>
                )}
              </VStack>
            )}

            {/* Compliance Validator */}
            {toolId === 'compliance-check' && (
              <VStack gap={3}>
                <VStack gap={1.5}>
                  <Text size="xsm" weight="semibold">
                    PDF/A Target Conformance Level
                  </Text>
                  <SegmentedControl
                    label="PDF/A level"
                    size="sm"
                    value={pdfALevel}
                    onChange={(v) => setPdfALevel(v as '1b' | '2b' | '3b')}
                  >
                    <SegmentedControlItem value="1b" label="PDF/A-1b" />
                    <SegmentedControlItem value="2b" label="PDF/A-2b" />
                    <SegmentedControlItem value="3b" label="PDF/A-3b" />
                  </SegmentedControl>
                </VStack>
                <Text type="supporting" size="xsm" color="secondary">
                  Checks archival and accessibility standards, print readiness, and embedded digital signatures locally.
                </Text>
              </VStack>
            )}

            {error && <Banner status="error" title="Operation Error" description={error} />}

            <Button
              label={busy ? (oxideStatus === 'loading' ? 'Loading engine...' : 'Processing...') : actionLabel}
              variant="primary"
              size="md"
              width="100%"
              icon={<Play className="w-4 h-4" />}
              isLoading={busy}
              isDisabled={busy || (needsFileUpload && files.length === 0)}
              onClick={runTool}
            />
          </VStack>
        </Card>
      </div>

      {/* Right Result / Preview Column */}
      <div className="lg:col-span-7 space-y-5">
        {/* Extracted Markdown / HTML / Text Panel */}
        {toolId === 'pdf-to-markdown' && extractResult && (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                <HStack gap={2} vAlign="center">
                  <FileCode2 className="w-4 h-4 text-primary" />
                  <Heading level={3}>
                    Extracted {extractResult.format.toUpperCase()}
                  </Heading>
                  <Badge
                    variant="green"
                    label={`${extractResult.pages.length} page${extractResult.pages.length === 1 ? '' : 's'} · ${extractResult.durationMs} ms`}
                  />
                </HStack>
                <HStack gap={2}>
                  <Button
                    label={copied ? 'Copied' : 'Copy'}
                    variant="secondary"
                    size="sm"
                    icon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    onClick={() => copyText(extractResult.content)}
                  />
                </HStack>
              </HStack>

              <pre className="w-full max-h-[520px] overflow-auto rounded-lg border border-border bg-muted p-4 text-xs font-mono text-primary whitespace-pre-wrap break-words">
                {extractResult.content || '(No text content detected on these pages.)'}
              </pre>
            </VStack>
          </Card>
        )}

        {/* Bookmark Split Plan / Sections */}
        {toolId === 'split-bookmarks' && bmPlan && (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center">
                <Heading level={3}>Bookmark Sections ({bmPlan.length})</Heading>
                <Badge variant="purple" label={bmItems ? 'Split Complete' : 'Preview Plan'} />
              </HStack>
              <div className="border border-border rounded-lg divide-y divide-border max-h-96 overflow-y-auto">
                {bmPlan.map((seg, idx) => {
                  const splitItem = bmItems?.[idx];
                  return (
                    <div
                      key={`${seg.title}-${idx}`}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-surface"
                    >
                      <VStack gap={0}>
                        <Text size="sm" weight="semibold">
                          {idx + 1}. {seg.title}
                        </Text>
                        <Text type="code" size="2xs" color="secondary">
                          Pages {seg.startPage + 1}–{seg.endPage + 1} ({seg.pageCount} page{seg.pageCount === 1 ? '' : 's'}) · Level {seg.level}
                        </Text>
                      </VStack>
                      {splitItem && (
                        <Button
                          label={formatBytes(splitItem.bytes.length)}
                          variant="secondary"
                          size="sm"
                          icon={<Download className="w-3.5 h-3.5" />}
                          onClick={() =>
                            downloadBytes(splitItem.bytes, splitItem.filename, 'application/pdf')
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </VStack>
          </Card>
        )}

        {/* Search Results List */}
        {toolId === 'search-extract' && searchTab === 'search' && searchResult && (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center">
                <Heading level={3}>
                  Search Matches ({searchResult.matches.length})
                </Heading>
                <Badge variant="blue" label={`${searchResult.durationMs} ms · ${searchResult.pageCount} pages`} />
              </HStack>
              {searchResult.matches.length === 0 ? (
                <Text type="supporting" size="sm" color="secondary">
                  No matches found for "{searchQuery}".
                </Text>
              ) : (
                <div className="border border-border rounded-lg divide-y divide-border max-h-64 overflow-y-auto">
                  {searchResult.matches.map((m, idx) => (
                    <button
                      key={`${m.page}-${m.start_index}-${idx}`}
                      type="button"
                      onClick={() => setPreviewPage(m.page + 1)}
                      className="w-full text-left px-3.5 py-2.5 bg-surface hover:bg-muted/70 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <VStack gap={0.5}>
                        <Text size="sm" weight="medium">
                          {m.text}
                        </Text>
                        <Text type="code" size="2xs" color="secondary">
                          x={Math.round(m.bbox.x)}, y={Math.round(m.bbox.y)}, {Math.round(m.bbox.width)}×{Math.round(m.bbox.height)} pt
                        </Text>
                      </VStack>
                      <Badge variant="neutral" label={`Page ${m.page + 1}`} />
                    </button>
                  ))}
                </div>
              )}
            </VStack>
          </Card>
        )}

        {/* Extracted Tables */}
        {toolId === 'search-extract' && searchTab === 'tables' && tableResult && (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center">
                <HStack gap={2} vAlign="center">
                  <Table2 className="w-4 h-4 text-primary" />
                  <Heading level={3}>Detected Tables ({tableResult.tables.length})</Heading>
                </HStack>
                <HStack gap={2}>
                  <Badge variant="green" label={`${tableResult.durationMs} ms`} />
                  {tableResult.tables.length > 0 && (
                    <Button
                      label={copied ? 'Copied JSON' : 'Copy JSON'}
                      variant="secondary"
                      size="sm"
                      icon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      onClick={() => copyText(JSON.stringify(tableResult.tables, null, 2))}
                    />
                  )}
                </HStack>
              </HStack>
              {tableResult.tables.length === 0 ? (
                <Text type="supporting" size="sm" color="secondary">
                  No structured tables detected in this PDF.
                </Text>
              ) : (
                <pre className="w-full max-h-96 overflow-auto rounded-lg border border-border bg-muted p-3 text-xs font-mono text-primary">
                  {JSON.stringify(tableResult.tables, null, 2)}
                </pre>
              )}
            </VStack>
          </Card>
        )}

        {/* Extracted Images */}
        {toolId === 'search-extract' && searchTab === 'images' && extractedImages && (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center">
                <HStack gap={2} vAlign="center">
                  <ImageIcon className="w-4 h-4 text-primary" />
                  <Heading level={3}>Embedded Images ({imagePreviews.length})</Heading>
                </HStack>
                {imagePreviews.length > 0 && (
                  <Button
                    label="Download All (ZIP)"
                    variant="secondary"
                    size="sm"
                    icon={<Download className="w-3.5 h-3.5" />}
                    onClick={() => {
                      const zip = createZipArchive(
                        imagePreviews.map((img) => ({
                          name: `page-${img.page}-img-${img.index}.${img.format === 'jpeg' ? 'jpg' : img.format}`,
                          bytes: img.data,
                        }))
                      );
                      downloadBytes(zip, 'extracted-images.zip', 'application/zip');
                    }}
                  />
                )}
              </HStack>
              {imagePreviews.length === 0 ? (
                <Text type="supporting" size="sm" color="secondary">
                  No embedded raster images found in this PDF.
                </Text>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[480px] overflow-y-auto">
                  {imagePreviews.map((img) => (
                    <Card key={`${img.page}-${img.index}`} padding={2}>
                      <VStack gap={2}>
                        <img
                          src={img.url}
                          alt={`Page ${img.page} image ${img.index}`}
                          className="w-full h-28 object-contain rounded bg-muted border border-border"
                        />
                        <HStack hAlign="between" vAlign="center">
                          <Text type="code" size="2xs" color="secondary">
                            p.{img.page} · {img.width}×{img.height}
                          </Text>
                          <Button
                            label="Save"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              downloadBytes(
                                img.data,
                                `page-${img.page}-img-${img.index}.${img.format === 'jpeg' ? 'jpg' : img.format}`,
                                img.mime
                              )
                            }
                          />
                        </HStack>
                      </VStack>
                    </Card>
                  ))}
                </div>
              )}
            </VStack>
          </Card>
        )}

        {/* Compliance & Signature Report */}
        {toolId === 'compliance-check' && complianceReport && (
          <Card padding={4}>
            <VStack gap={4}>
              <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                <HStack gap={2} vAlign="center">
                  <ShieldCheck className="w-5 h-5 text-primary" />
                  <Heading level={3}>Audit Summary</Heading>
                </HStack>
                <HStack gap={1.5} wrap="wrap">
                  <Badge variant="neutral" label={`PDF ${complianceReport.pdfVersion}`} />
                  <Badge variant="neutral" label={`${complianceReport.pageCount} pages`} />
                  <Badge
                    variant={complianceReport.hasStructureTree ? 'green' : 'neutral'}
                    label={complianceReport.hasStructureTree ? 'Tagged PDF' : 'Untagged'}
                  />
                  {complianceReport.hasXfa && <Badge variant="orange" label="Contains XFA" />}
                  <Badge variant="blue" label={`${complianceReport.durationMs} ms`} />
                </HStack>
              </HStack>

              {/* Standard Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(
                  [
                    [`PDF/A-${complianceReport.pdfA.level ?? pdfALevel}`, complianceReport.pdfA],
                    ['PDF/UA-1', complianceReport.pdfUa],
                    ['PDF/X', complianceReport.pdfX],
                  ] as const
                ).map(([title, sec]) => (
                  <Card key={title} padding={3}>
                    <VStack gap={1.5}>
                      <HStack hAlign="between" vAlign="center">
                        <Text size="sm" weight="semibold">
                          {title}
                        </Text>
                        {sec.valid ? (
                          <CheckCircle2 className="w-4 h-4 text-green-vivid" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-600" />
                        )}
                      </HStack>
                      <Text type="supporting" size="xsm" color="secondary">
                        {sec.valid ? 'Compliant' : `${sec.errors.length} error${sec.errors.length === 1 ? '' : 's'}`} · {sec.warnings.length} warning{sec.warnings.length === 1 ? '' : 's'}
                      </Text>
                    </VStack>
                  </Card>
                ))}
              </div>

              {/* Digital Signatures */}
              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center">
                  <Text size="sm" weight="semibold">
                    Digital Signatures ({complianceReport.signatureCount})
                  </Text>
                  {complianceReport.hasDocumentTimestamp && (
                    <Badge variant="green" label="Document Timestamp (PAdES)" />
                  )}
                </HStack>
                {complianceReport.signatures.length === 0 ? (
                  <Text type="supporting" size="xsm" color="secondary">
                    No cryptographic PDF digital signatures found.
                  </Text>
                ) : (
                  <div className="border border-border rounded-lg divide-y divide-border">
                    {complianceReport.signatures.map((sig, idx) => (
                      <div key={idx} className="px-3 py-2.5 flex items-center justify-between gap-3">
                        <VStack gap={0.5}>
                          <Text size="sm" weight="semibold">
                            {sig.signerName || `Signature #${idx + 1}`}
                          </Text>
                          <Text type="supporting" size="2xs" color="secondary">
                            {[sig.reason, sig.location, sig.signingTime].filter(Boolean).join(' · ') || 'No metadata'}
                          </Text>
                        </VStack>
                        <Badge
                          variant={sig.verified ? 'green' : 'orange'}
                          label={sig.verified ? 'Verified' : 'Unverified'}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </VStack>

              {/* Detailed Errors & Warnings */}
              {(
                [
                  [`PDF/A-${complianceReport.pdfA.level ?? pdfALevel} Issues`, complianceReport.pdfA],
                  ['PDF/UA-1 Issues', complianceReport.pdfUa],
                ] as const
              ).map(([heading, sec]) =>
                sec.errors.length > 0 || sec.warnings.length > 0 ? (
                  <VStack key={heading} gap={1.5}>
                    <Divider variant="subtle" />
                    <Text size="xsm" weight="semibold">
                      {heading}
                    </Text>
                    <div className="max-h-44 overflow-y-auto space-y-1">
                      {sec.errors.map((errMsg, i) => (
                        <HStack key={`e-${i}`} gap={1.5} vAlign="start">
                          <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                          <Text size="2xs" color="secondary">
                            {errMsg}
                          </Text>
                        </HStack>
                      ))}
                      {sec.warnings.map((wMsg, i) => (
                        <HStack key={`w-${i}`} gap={1.5} vAlign="start">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <Text size="2xs" color="secondary">
                            {wMsg}
                          </Text>
                        </HStack>
                      ))}
                    </div>
                  </VStack>
                ) : null
              )}
            </VStack>
          </Card>
        )}

        {/* Live PDF Canvas Preview */}
        {toolId !== 'compliance-check' && (
          <PdfPreview
            bytes={previewPdfBytes}
            title={
              output?.mimeType === 'application/pdf'
                ? `Output Preview — ${output.filename}`
                : files[0]?.name.toLowerCase().endsWith('.pdf')
                ? `Source Preview — ${files[0].name}`
                : toolId === 'office-converter' && officeDirection === 'office-to-pdf'
                ? 'Converted PDF Preview'
                : 'PDF Preview'
            }
            overlayRects={searchOverlays}
            controlledPage={toolId === 'search-extract' ? previewPage : undefined}
            onPageChange={toolId === 'search-extract' ? setPreviewPage : undefined}
          />
        )}

        {toolId === 'office-converter' && output && output.mimeType !== 'application/pdf' && (
          <Card padding={4}>
            <HStack gap={3} vAlign="center">
              <FileSpreadsheet className="w-6 h-6 text-primary shrink-0" />
              <VStack gap={0.5}>
                <Text size="sm" weight="semibold">
                  Ready to Download: {output.filename}
                </Text>
                <Text type="supporting" size="xsm" color="secondary">
                  {output.message} ({formatBytes(output.bytes.length)}). Click Download in the banner above to save the Office document.
                </Text>
              </VStack>
            </HStack>
          </Card>
        )}
      </div>
    </div>
  );
}
