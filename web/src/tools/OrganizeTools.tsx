import React, { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Banner } from '@astryxdesign/core/Banner';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Download,
  Play,
  RotateCw,
  Trash2,
} from 'lucide-react';
import type {
  CompressStats,
  OutputArtifact,
  SizeAnalysisReport,
  ToolId,
  UploadedFile,
} from '../types';
import { DropZone } from '../components/DropZone';
import { PdfPageThumb, PdfPreview } from '../components/PdfPreview';
import { SizeAnalyzerView } from '../components/SizeAnalyzerView';
import { formatBytes, pdfEngine } from '../worker/client';

export interface ToolPanelProps {
  toolId: ToolId;
  initialFile?: UploadedFile | null;
  onOutputReady: (artifact: OutputArtifact) => void;
  onFileChange?: (file: UploadedFile | null) => void;
  onSwitchTool: (toolId: ToolId, carryFile?: UploadedFile) => void;
  output: OutputArtifact | null;
}

export function OrganizeTools({
  toolId,
  initialFile,
  onOutputReady,
  onFileChange,
  onSwitchTool,
  output,
}: ToolPanelProps) {
  const isMulti = toolId === 'merge' || toolId === 'alternate-mix';
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Per-tool state
  const [pageRanges, setPageRanges] = useState<Record<string, string>>({});
  const [reverseFlags, setReverseFlags] = useState<Record<string, boolean>>({});
  const [mixStep, setMixStep] = useState(1);

  const [compressPreset, setCompressPreset] = useState<'low' | 'medium' | 'high' | 'custom'>('medium');
  const [customDpiDim, setCustomDpiDim] = useState(1400);
  const [customQuality, setCustomQuality] = useState(70);
  const [stripMeta, setStripMeta] = useState(false);
  const [linearizeOutput, setLinearizeOutput] = useState(false);
  const [compressStats, setCompressStats] = useState<CompressStats | null>(null);

  const [sizeReport, setSizeReport] = useState<SizeAnalysisReport | null>(null);

  const [pageSpec, setPageSpec] = useState('1');
  const [splitMode, setSplitMode] = useState<'single_pages' | 'every_n' | 'ranges'>('single_pages');
  const [splitEveryN, setSplitEveryN] = useState(2);
  const [splitRanges, setSplitRanges] = useState('1-2; 3');

  const [nup, setNup] = useState(4);
  const [nupPaper, setNupPaper] = useState('a4');
  const [nupOrient, setNupOrient] = useState('auto');
  const [nupMargin, setNupMargin] = useState(24);
  const [nupGutter, setNupGutter] = useState(12);
  const [nupBorder, setNupBorder] = useState(true);

  const [flipDir, setFlipDir] = useState<'horizontal' | 'vertical' | 'both'>('horizontal');
  const [rotateDeg, setRotateDeg] = useState(90);
  const [targetRange, setTargetRange] = useState('all');

  const [cropTop, setCropTop] = useState(0);
  const [cropRight, setCropRight] = useState(0);
  const [cropBottom, setCropBottom] = useState(0);
  const [cropLeft, setCropLeft] = useState(0);
  const [cropUnit, setCropUnit] = useState<'pt' | 'percent'>('pt');
  const [resizePaper, setResizePaper] = useState('a4');
  const [customW, setCustomW] = useState(595);
  const [customH, setCustomH] = useState(842);
  const [scaleMode, setScaleMode] = useState<'fit' | 'stretch'>('fit');

  const [zipMode, setZipMode] = useState<'both' | 'pages' | 'images'>('both');

  // Organize Pages interactive cards
  const [orgCards, setOrgCards] = useState<Array<{ uid: string; page: number; rotation: number }>>([]);

  useEffect(() => {
    if (initialFile) {
      setFiles([initialFile]);
    }
  }, [initialFile?.id]);

  // Populate organize cards & auto-analyze when a file is loaded
  useEffect(() => {
    const primary = files[0];
    if (!primary) {
      setOrgCards([]);
      setSizeReport(null);
      return;
    }
    if (toolId === 'organize-pages' && primary.pageCount) {
      setOrgCards(
        Array.from({ length: primary.pageCount }, (_, i) => ({
          uid: `${primary.id}-${i + 1}`,
          page: i + 1,
          rotation: 0,
        }))
      );
    }
    if (toolId === 'size-analyzer') {
      setBusy(true);
      setError(null);
      pdfEngine
        .analyzePdfSize(primary.bytes)
        .then(setSizeReport)
        .catch((e) => setError(e.message))
        .finally(() => setBusy(false));
    }
  }, [files[0]?.id, files[0]?.pageCount, toolId]);

  const addRawFiles = async (list: File[]) => {
    setError(null);
    const loaded: UploadedFile[] = [];
    for (const f of list) {
      const buf = new Uint8Array(await f.arrayBuffer());
      let pageCount: number | undefined;
      try {
        const info = await pdfEngine.inspectPdf(buf);
        pageCount = info.page_count;
      } catch {
        // Let actual op show specific error if invalid
      }
      loaded.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: f.name,
        bytes: buf,
        size: buf.length,
        pageCount,
      });
    }
    setFiles((prev) => (isMulti ? [...prev, ...loaded] : loaded.slice(0, 1)));
    if (loaded[0]) onFileChange?.(loaded[0]);
  };

  const loadSample = async () => {
    setError(null);
    try {
      const bytes = await pdfEngine.createSamplePdf(isMulti ? 3 : 4, false);
      const info = await pdfEngine.inspectPdf(bytes);
      const item: UploadedFile = {
        id: `sample-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: isMulti ? `sample-part-${files.length + 1}.pdf` : 'sample-document.pdf',
        bytes,
        size: bytes.length,
        pageCount: info.page_count,
      };
      if (isMulti && files.length === 0) {
        const bytes2 = await pdfEngine.createSamplePdf(3, false);
        const item2: UploadedFile = {
          id: `sample-2-${Date.now()}`,
          name: 'sample-part-2.pdf',
          bytes: bytes2,
          size: bytes2.length,
          pageCount: 3,
        };
        setFiles([item, item2]);
        onFileChange?.(item);
      } else {
        setFiles((prev) => (isMulti ? [...prev, item] : [item]));
        onFileChange?.(item);
      }
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleMoveFile = (idx: number, delta: -1 | 1) => {
    setFiles((prev) => {
      const next = [...prev];
      const target = idx + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const runTool = async () => {
    if (files.length === 0) {
      setError('Please upload a PDF file (or click Load Sample PDF) first.');
      return;
    }
    setBusy(true);
    setError(null);
    setCompressStats(null);
    try {
      const baseName = files[0].name.replace(/\.pdf$/i, '');
      switch (toolId) {
        case 'merge': {
          const ranges = files.map((f) => pageRanges[f.id] || '');
          const out = await pdfEngine.mergePdfs(
            files.map((f) => f.bytes),
            { page_ranges: ranges }
          );
          onOutputReady({ bytes: out, filename: 'merged.pdf', mimeType: 'application/pdf', message: `Merged ${files.length} PDF files` });
          break;
        }
        case 'compress': {
          const res = await pdfEngine.compressPdf(files[0].bytes, {
            preset: compressPreset,
            max_image_dim: customDpiDim,
            jpeg_quality: customQuality,
            strip_metadata: stripMeta,
            reencode_images: true,
            compress_streams: true,
          });
          let finalBytes = res.data;
          let finalStats = res.stats;
          if (linearizeOutput) {
            finalBytes = await pdfEngine.linearizePdf(res.data, {
              compress: true,
              garbageCollect: true,
              linearize: true,
            });
            const savedBytes = files[0].bytes.length - finalBytes.length;
            finalStats = {
              ...res.stats,
              compressed_bytes: finalBytes.length,
              saved_bytes: savedBytes,
              savings_percent:
                files[0].bytes.length > 0 ? (savedBytes / files[0].bytes.length) * 100 : 0,
            };
          }
          setCompressStats(finalStats);
          onOutputReady({
            bytes: finalBytes,
            filename: `${baseName}-compressed.pdf`,
            mimeType: 'application/pdf',
            stats: finalStats,
            message: `Saved ${finalStats.savings_percent.toFixed(1)}% (${formatBytes(finalStats.saved_bytes)})${linearizeOutput ? ' · optimized for fast opening' : ''}`,
          });
          break;
        }
        case 'size-analyzer': {
          const report = await pdfEngine.analyzePdfSize(files[0].bytes);
          setSizeReport(report);
          break;
        }
        case 'delete-pages': {
          const out = await pdfEngine.deletePages(files[0].bytes, pageSpec);
          onOutputReady({ bytes: out, filename: `${baseName}-trimmed.pdf`, mimeType: 'application/pdf', message: `Deleted pages: ${pageSpec}` });
          break;
        }
        case 'extract-pages': {
          const out = await pdfEngine.extractPages(files[0].bytes, pageSpec);
          onOutputReady({ bytes: out, filename: `${baseName}-extracted.pdf`, mimeType: 'application/pdf', message: `Extracted pages: ${pageSpec}` });
          break;
        }
        case 'split': {
          const out = await pdfEngine.splitPdf(files[0].bytes, {
            mode: splitMode,
            every_n: splitEveryN,
            ranges: splitRanges,
            prefix: baseName,
          });
          onOutputReady({ bytes: out, filename: `${baseName}-split.zip`, mimeType: 'application/zip', message: 'Created split ZIP archive' });
          break;
        }
        case 'alternate-mix': {
          if (files.length < 2) throw new Error('Upload at least 2 PDFs to alternate & mix.');
          const rev = files.map((f) => !!reverseFlags[f.id]);
          const out = await pdfEngine.alternateMixPdfs(
            files.map((f) => f.bytes),
            { reverse_flags: rev, step: mixStep }
          );
          onOutputReady({ bytes: out, filename: 'alternated-mix.pdf', mimeType: 'application/pdf', message: `Interleaved ${files.length} PDFs` });
          break;
        }
        case 'pages-per-sheet': {
          const out = await pdfEngine.pagesPerSheet(files[0].bytes, {
            pages_per_sheet: nup,
            paper_size: nupPaper,
            orientation: nupOrient,
            margin: nupMargin,
            gutter: nupGutter,
            draw_border: nupBorder,
          });
          onOutputReady({ bytes: out, filename: `${baseName}-${nup}up.pdf`, mimeType: 'application/pdf', message: `Created ${nup}-up vector sheet layout` });
          break;
        }
        case 'flip-mirror': {
          const out = await pdfEngine.flipPages(files[0].bytes, {
            direction: flipDir,
            page_range: targetRange,
          });
          onOutputReady({ bytes: out, filename: `${baseName}-flipped-${flipDir}.pdf`, mimeType: 'application/pdf', message: `Mirrored (${flipDir})` });
          break;
        }
        case 'organize-pages': {
          if (orgCards.length === 0) throw new Error('Add at least one page to keep.');
          const out = await pdfEngine.organizePages(
            files[0].bytes,
            orgCards.map((c) => ({ page: c.page, rotation: c.rotation }))
          );
          onOutputReady({ bytes: out, filename: `${baseName}-organized.pdf`, mimeType: 'application/pdf', message: `Organized ${orgCards.length} pages` });
          break;
        }
        case 'rotate': {
          const out = await pdfEngine.rotatePdf(files[0].bytes, rotateDeg, targetRange);
          onOutputReady({ bytes: out, filename: `${baseName}-rotated.pdf`, mimeType: 'application/pdf', message: `Rotated ${rotateDeg}°` });
          break;
        }
        case 'crop-resize': {
          const out = await pdfEngine.cropResizePdf(files[0].bytes, {
            page_range: targetRange,
            crop_top: cropTop,
            crop_right: cropRight,
            crop_bottom: cropBottom,
            crop_left: cropLeft,
            crop_unit: cropUnit,
            target_size: resizePaper,
            custom_width: customW,
            custom_height: customH,
            scale_mode: scaleMode,
          });
          onOutputReady({ bytes: out, filename: `${baseName}-resized.pdf`, mimeType: 'application/pdf', message: 'Applied crop & resize' });
          break;
        }
        case 'pdf-to-zip': {
          const out = await pdfEngine.pdfToZip(files[0].bytes, {
            mode: zipMode,
            prefix: baseName,
          });
          onOutputReady({ bytes: out, filename: `${baseName}-bundle.zip`, mimeType: 'application/zip', message: 'Packaged PDF into ZIP archive' });
          break;
        }
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Controls */}
      <div className="lg:col-span-5 space-y-5">
        <DropZone
          files={files}
          multiple={isMulti}
          onFilesAdded={addRawFiles}
          onRemove={(id) => {
            setFiles((p) => {
              const next = p.filter((f) => f.id !== id);
              onFileChange?.(next[0] ?? null);
              return next;
            });
          }}
          onMove={isMulti ? handleMoveFile : undefined}
          label={isMulti ? 'Drop 2 or more PDFs here' : 'Drop your PDF file here'}
          onLoadSample={loadSample}
          sampleLabel={isMulti ? 'Load 2 Sample PDFs' : 'Load Sample PDF'}
        />

        {/* Tool-specific options */}
        <Card padding={4}>
        <div className="space-y-4">
          {toolId === 'merge' && files.length > 0 && (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-primary">Optional Page Ranges Per File</p>
              {files.map((f, idx) => (
                <div key={f.id} className="flex items-center gap-2 text-xs">
                  <span className="font-mono text-secondary w-5">{idx + 1}.</span>
                  <span className="truncate flex-1 text-primary font-medium">{f.name}</span>
                  <input
                    type="text"
                    placeholder="all (e.g. 1-2)"
                    value={pageRanges[f.id] || ''}
                    onChange={(e) => setPageRanges((p) => ({ ...p, [f.id]: e.target.value }))}
                    className="w-32 px-2.5 py-1.5 rounded-lg border border-border text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                  />
                </div>
              ))}
            </div>
          )}

          {toolId === 'alternate-mix' && (
            <div className="space-y-3">
              <p className="text-xs text-secondary">
                Interleave pages from multiple PDFs. Enable <strong>Reverse</strong> on the second PDF for duplex back-side scans!
              </p>
              {files.map((f, idx) => (
                <label key={f.id} className="flex items-center justify-between text-xs p-2 rounded-lg bg-muted border border-border">
                  <span className="truncate font-medium text-primary">
                    {idx + 1}. {f.name}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0 ml-2 text-secondary">
                    <input
                      type="checkbox"
                      checked={!!reverseFlags[f.id]}
                      onChange={(e) => setReverseFlags((p) => ({ ...p, [f.id]: e.target.checked }))}
                      className="accent-indigo-600 rounded"
                    />
                    Reverse order
                  </span>
                </label>
              ))}
              <label className="block text-xs">
                <span className="font-medium text-primary">Pages per turn (step)</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={mixStep}
                  onChange={(e) => setMixStep(Math.max(1, Number(e.target.value)))}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-border text-sm"
                />
              </label>
            </div>
          )}

          {toolId === 'compress' && (
            <div className="space-y-3">
              <p className="text-xs font-semibold text-primary">Compression Level</p>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['low', 'Light', 'High quality (85%)'],
                    ['medium', 'Balanced', 'Recommended (72%)'],
                    ['high', 'Maximum', 'Smallest size (55%)'],
                    ['custom', 'Custom', 'Manual DPI & JPEG'],
                  ] as const
                ).map(([val, title, sub]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setCompressPreset(val)}
                    className={`p-2.5 rounded-lg border text-left transition-all ${
                      compressPreset === val
                        ? 'border-blue-ring bg-blue-subtle ring-1 ring-indigo-500'
                        : 'border-border hover:border-border-strong'
                    }`}
                  >
                    <p className="text-xs font-semibold text-primary">{title}</p>
                    <p className="text-[11px] text-secondary">{sub}</p>
                  </button>
                ))}
              </div>
              {compressPreset === 'custom' && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <label className="text-xs">
                    <span className="text-secondary">Max Image Dim (px)</span>
                    <input
                      type="number"
                      value={customDpiDim}
                      onChange={(e) => setCustomDpiDim(Number(e.target.value))}
                      className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono"
                    />
                  </label>
                  <label className="text-xs">
                    <span className="text-secondary">JPEG Quality ({customQuality}%)</span>
                    <input
                      type="range"
                      min={25}
                      max={95}
                      value={customQuality}
                      onChange={(e) => setCustomQuality(Number(e.target.value))}
                      className="mt-2 w-full accent-indigo-600"
                    />
                  </label>
                </div>
              )}
              <label className="flex items-center gap-2 text-xs text-primary pt-1">
                <input
                  type="checkbox"
                  checked={stripMeta}
                  onChange={(e) => setStripMeta(e.target.checked)}
                  className="accent-indigo-600"
                />
                Strip XML/Info metadata for extra savings
              </label>
              <label className="flex items-center gap-2 text-xs text-primary">
                <input
                  type="checkbox"
                  checked={linearizeOutput}
                  onChange={(e) => setLinearizeOutput(e.target.checked)}
                  className="accent-indigo-600"
                />
                Optimize for fast web viewing
              </label>

              {compressStats && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-3 text-xs space-y-1">
                  <div className="flex justify-between font-semibold text-emerald-900">
                    <span>Compression Result</span>
                    <span className="font-mono">
                      {compressStats.savings_percent >= 0 ? '-' : '+'}
                      {Math.abs(compressStats.savings_percent).toFixed(1)}%
                    </span>
                  </div>
                  <p className="font-mono text-emerald-800">
                    {formatBytes(compressStats.original_bytes)} → {formatBytes(compressStats.compressed_bytes)}
                  </p>
                  <p className="text-[11px] text-emerald-700">
                    {compressStats.images_reencoded} images re-encoded · {compressStats.streams_compressed} streams compressed · {compressStats.objects_removed} orphan objects pruned
                  </p>
                </div>
              )}
            </div>
          )}

          {toolId === 'size-analyzer' && (
            <p className="text-xs text-secondary">
              Upload any PDF above to inspect its exact object-by-object storage footprint across Images, Fonts, Content Streams, Annotations, and Metadata.
            </p>
          )}

          {(toolId === 'delete-pages' || toolId === 'extract-pages') && (
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-primary">
                {toolId === 'delete-pages' ? 'Pages to Delete' : 'Pages to Extract'}
              </label>
              <input
                type="text"
                value={pageSpec}
                onChange={(e) => setPageSpec(e.target.value)}
                placeholder="e.g. 1, 3-5, last"
                className="w-full px-3 py-2 rounded-lg border border-border font-mono text-sm"
              />
              <p className="text-[11px] text-secondary">
                Supports ranges (<code className="font-mono">2-4</code>), lists (<code className="font-mono">1, 3, 5</code>), <code className="font-mono">odd</code>, <code className="font-mono">even</code>, <code className="font-mono">last</code>.
              </p>
            </div>
          )}

          {toolId === 'split' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ['single_pages', 'Single Pages'],
                    ['every_n', 'Every N Pages'],
                    ['ranges', 'Custom Ranges'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSplitMode(m)}
                    className={`px-2.5 py-2 rounded-lg border text-xs font-medium ${
                      splitMode === m
                        ? 'border-blue-ring bg-blue-subtle text-blue-vivid'
                        : 'border-border text-primary'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {splitMode === 'every_n' && (
                <label className="block text-xs">
                  <span className="font-medium text-primary">Pages per chunk</span>
                  <input
                    type="number"
                    min={1}
                    value={splitEveryN}
                    onChange={(e) => setSplitEveryN(Math.max(1, Number(e.target.value)))}
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono"
                  />
                </label>
              )}
              {splitMode === 'ranges' && (
                <label className="block text-xs">
                  <span className="font-medium text-primary">Range groups (semicolon-separated)</span>
                  <input
                    type="text"
                    value={splitRanges}
                    onChange={(e) => setSplitRanges(e.target.value)}
                    placeholder="1-2; 3-4; 5"
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono"
                  />
                </label>
              )}
            </div>
          )}

          {toolId === 'pages-per-sheet' && (
            <div className="space-y-3">
              <div>
                <span className="text-xs font-semibold text-primary">Pages Per Sheet (N-up)</span>
                <div className="grid grid-cols-5 gap-1.5 mt-1.5">
                  {[2, 4, 6, 9, 16].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setNup(n)}
                      className={`py-2 rounded-lg border font-mono text-xs font-bold ${
                        nup === n ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs">
                  <span className="text-secondary">Sheet Size</span>
                  <select
                    value={nupPaper}
                    onChange={(e) => setNupPaper(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface"
                  >
                    <option value="a4">A4</option>
                    <option value="letter">US Letter</option>
                    <option value="legal">US Legal</option>
                    <option value="a3">A3</option>
                    <option value="auto">Match Input</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Orientation</span>
                  <select
                    value={nupOrient}
                    onChange={(e) => setNupOrient(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface"
                  >
                    <option value="auto">Auto</option>
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs">
                  <span className="text-secondary">Margin (pt)</span>
                  <input
                    type="number"
                    value={nupMargin}
                    onChange={(e) => setNupMargin(Number(e.target.value))}
                    className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono"
                  />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Gutter (pt)</span>
                  <input
                    type="number"
                    value={nupGutter}
                    onChange={(e) => setNupGutter(Number(e.target.value))}
                    className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs text-primary">
                <input
                  type="checkbox"
                  checked={nupBorder}
                  onChange={(e) => setNupBorder(e.target.checked)}
                  className="accent-indigo-600"
                />
                Draw light cut/cell borders around each page
              </label>
            </div>
          )}

          {toolId === 'flip-mirror' && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                {(['horizontal', 'vertical', 'both'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setFlipDir(d)}
                    className={`py-2 rounded-lg border text-xs font-medium capitalize ${
                      flipDir === d ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <label className="block text-xs">
                <span className="text-secondary">Page Range</span>
                <input
                  type="text"
                  value={targetRange}
                  onChange={(e) => setTargetRange(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono"
                />
              </label>
            </div>
          )}

          {toolId === 'rotate' && (
            <div className="space-y-3">
              <div className="grid grid-cols-4 gap-2">
                {[90, 180, 270, -90].map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setRotateDeg(d)}
                    className={`py-2 rounded-lg border font-mono text-xs font-bold ${
                      rotateDeg === d ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                    }`}
                  >
                    {d > 0 ? `+${d}°` : `${d}°`}
                  </button>
                ))}
              </div>
              <label className="block text-xs">
                <span className="text-secondary">Page Range (all, odd, even, 1-3)</span>
                <input
                  type="text"
                  value={targetRange}
                  onChange={(e) => setTargetRange(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-border font-mono"
                />
              </label>
            </div>
          )}

          {toolId === 'crop-resize' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-primary">Crop Margins</span>
                <select
                  value={cropUnit}
                  onChange={(e) => setCropUnit(e.target.value as any)}
                  className="text-xs px-2 py-1 rounded border border-border bg-surface"
                >
                  <option value="pt">Points (pt)</option>
                  <option value="percent">Percent (%)</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['Top', cropTop, setCropTop],
                  ['Bottom', cropBottom, setCropBottom],
                  ['Left', cropLeft, setCropLeft],
                  ['Right', cropRight, setCropRight],
                ].map(([lbl, val, setter]: any) => (
                  <label key={lbl} className="text-xs">
                    <span className="text-secondary">{lbl}</span>
                    <input
                      type="number"
                      value={val}
                      onChange={(e) => setter(Number(e.target.value))}
                      className="mt-0.5 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono"
                    />
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="text-xs">
                  <span className="font-semibold text-primary">Resize To Paper</span>
                  <select
                    value={resizePaper}
                    onChange={(e) => setResizePaper(e.target.value)}
                    className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface"
                  >
                    <option value="none">Keep Cropped Size</option>
                    <option value="a4">A4 (595×842 pt)</option>
                    <option value="letter">US Letter (612×792 pt)</option>
                    <option value="legal">US Legal (612×1008 pt)</option>
                    <option value="a3">A3 (842×1191 pt)</option>
                    <option value="a5">A5 (420×595 pt)</option>
                    <option value="custom">Custom Dimensions</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="font-semibold text-primary">Scaling Mode</span>
                  <select
                    value={scaleMode}
                    onChange={(e) => setScaleMode(e.target.value as any)}
                    className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface"
                  >
                    <option value="fit">Fit (Keep Aspect)</option>
                    <option value="stretch">Stretch to Fill</option>
                  </select>
                </label>
              </div>
              {resizePaper === 'custom' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs">
                    <span className="text-secondary">Width (pt)</span>
                    <input type="number" value={customW} onChange={(e) => setCustomW(Number(e.target.value))} className="mt-0.5 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                  </label>
                  <label className="text-xs">
                    <span className="text-secondary">Height (pt)</span>
                    <input type="number" value={customH} onChange={(e) => setCustomH(Number(e.target.value))} className="mt-0.5 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
                  </label>
                </div>
              )}
              <label className="block text-xs">
                <span className="text-secondary">Page Range</span>
                <input type="text" value={targetRange} onChange={(e) => setTargetRange(e.target.value)} className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-border font-mono" />
              </label>
            </div>
          )}

          {toolId === 'pdf-to-zip' && (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-primary">ZIP Contents</p>
              {(
                [
                  ['both', 'Pages + Embedded Images + Manifest', 'Each page as standalone PDF plus extracted JPG/PNG images'],
                  ['pages', 'Individual Page PDFs Only', 'Clean 1-page PDF per page in pages/'],
                  ['images', 'Embedded Images Only', 'Extract all embedded raster images to images/'],
                ] as const
              ).map(([m, title, desc]) => (
                <label
                  key={m}
                  className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer ${
                    zipMode === m ? 'border-blue-ring bg-blue-subtle' : 'border-border'
                  }`}
                >
                  <input
                    type="radio"
                    name="zipMode"
                    checked={zipMode === m}
                    onChange={() => setZipMode(m)}
                    className="mt-0.5 accent-indigo-600"
                  />
                  <div>
                    <p className="text-xs font-semibold text-primary">{title}</p>
                    <p className="text-[11px] text-secondary">{desc}</p>
                  </div>
                </label>
              ))}
            </div>
          )}

          {toolId === 'organize-pages' && (
            <p className="text-xs text-secondary">
              Use the interactive visual thumbnail board on the right to reorder, rotate, duplicate, or delete pages, then click <strong>Apply &amp; Build PDF</strong>.
            </p>
          )}

          {error && <Banner status="error" title="Error" description={error} />}

          {toolId !== 'size-analyzer' && (
            <Button
              label={busy ? 'Processing...' : 'Apply & Build Output'}
              variant="primary"
              size="md"
              width="100%"
              isLoading={busy}
              isDisabled={busy || files.length === 0}
              icon={<Play className="w-4 h-4" />}
              onClick={runTool}
            />
          )}
        </div>
        </Card>
      </div>

      {/* Right Preview / Interactive Board */}
      <div className="lg:col-span-7 space-y-4">
        {toolId === 'size-analyzer' ? (
          sizeReport ? (
            <SizeAnalyzerView
              report={sizeReport}
              onCompressClick={() => onSwitchTool('compress', files[0])}
            />
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-surface p-12 text-center text-sm text-secondary">
              {busy ? 'Analyzing your PDF…' : 'Upload a PDF to inspect its size breakdown'}
            </div>
          )
        ) : toolId === 'organize-pages' && files[0] ? (
          <div className="rounded-xl bg-surface border border-border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-primary">
                Page Board ({orgCards.length} pages in output)
              </h3>
              <span className="text-xs text-secondary">Reorder · Rotate · Duplicate · Remove</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[540px] overflow-y-auto p-1">
              {orgCards.map((card, idx) => (
                <div
                  key={card.uid}
                  className="rounded-xl border border-border bg-muted/70 p-2.5 flex flex-col items-center gap-2"
                >
                  <div className="h-36 flex items-center justify-center">
                    <PdfPageThumb
                      bytes={files[0].bytes}
                      pageNumber={card.page}
                      rotationDelta={card.rotation}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-secondary">
                    #{idx + 1} (src p.{card.page}{card.rotation ? ` · ${card.rotation}°` : ''})
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() =>
                        setOrgCards((prev) => {
                          const next = [...prev];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          return next;
                        })
                      }
                      className="p-1 rounded bg-surface border border-border hover:bg-muted disabled:opacity-30"
                      title="Move left"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === orgCards.length - 1}
                      onClick={() =>
                        setOrgCards((prev) => {
                          const next = [...prev];
                          [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                          return next;
                        })
                      }
                      className="p-1 rounded bg-surface border border-border hover:bg-muted disabled:opacity-30"
                      title="Move right"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOrgCards((prev) =>
                          prev.map((c, i) =>
                            i === idx ? { ...c, rotation: (c.rotation + 90) % 360 } : c
                          )
                        )
                      }
                      className="p-1 rounded bg-surface border border-border hover:bg-indigo-50 text-indigo-600"
                      title="Rotate 90°"
                    >
                      <RotateCw className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOrgCards((prev) => [
                          ...prev.slice(0, idx + 1),
                          { ...card, uid: `${card.uid}-dup-${Date.now()}` },
                          ...prev.slice(idx + 1),
                        ])
                      }
                      className="p-1 rounded bg-surface border border-border hover:bg-emerald-50 text-emerald-600"
                      title="Duplicate page"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={orgCards.length <= 1}
                      onClick={() => setOrgCards((prev) => prev.filter((_, i) => i !== idx))}
                      className="p-1 rounded bg-surface border border-border hover:bg-rose-50 text-rose-600 disabled:opacity-30"
                      title="Delete page"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : output && output.mimeType === 'application/pdf' ? (
          <PdfPreview bytes={output.bytes} title={`Output: ${output.filename}`} />
        ) : output && output.mimeType === 'application/zip' ? (
          <div className="rounded-xl bg-surface border border-emerald-200 p-8 text-center space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Download className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-primary">{output.filename} Ready</h3>
            <p className="text-xs text-secondary font-mono">
              ZIP Archive · {formatBytes(output.bytes.length)}
            </p>
            <p className="text-xs text-secondary">{output.message}</p>
          </div>
        ) : (
          <PdfPreview
            bytes={files[0]?.bytes ?? null}
            title={files[0] ? `Input: ${files[0].name}` : 'PDF Preview'}
          />
        )}
      </div>
    </div>
  );
}
