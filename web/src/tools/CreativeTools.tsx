import React, { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Banner } from '@astryxdesign/core/Banner';
import {
  Dices,
  Download,
  FilePlus2,
  Fingerprint,
  Loader2,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import type { UploadedFile } from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import { DrawingCanvas, type StrokeData } from '../components/DrawingCanvas';
import { PdfPreview } from '../components/PdfPreview';
import { downloadBytes, pdfEngine } from '../worker/client';

const INK_PRESETS = [
  { name: 'Royal Blue', hex: '#1d4ed8' },
  { name: 'Midnight Ink', hex: '#1e293b' },
  { name: 'Stamp Navy', hex: '#1e3a8a' },
  { name: 'Emerald', hex: '#065f46' },
  { name: 'Crimson', hex: '#991b1b' },
  { name: 'Violet', hex: '#4c1d95' },
];

export function CreativeTools({
  toolId,
  initialFile,
  onOutputReady,
  onFileChange,
  output,
}: ToolPanelProps) {
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Text / PDF to Handwriting state
  const [textInput, setTextInput] = useState(
    `PdfManKit Study Notes — December 2026\n\nEvery letter on this page is drawn as smooth handwritten strokes, right in your browser.\n\nKey highlights:\n- Everything runs on your device\n- No uploads, no accounts, no watermarks\n- Realistic human slant, wobble, and ruled notebook margins\n\nEdit this text or switch styles to preview live!`
  );
  const [hwStyle, setHwStyle] = useState<'casual_cursive' | 'neat_print' | 'architect'>('casual_cursive');
  const [paperStyle, setPaperStyle] = useState<'ruled' | 'grid' | 'dotted' | 'cream' | 'plain'>('ruled');
  const [pageSize, setPageSize] = useState<'a4' | 'letter'>('a4');
  const [inkColor, setInkColor] = useState('#1d4ed8');
  const [fontSize, setFontSize] = useState(15);
  const [penWidth, setPenWidth] = useState(1.15);
  const [wobble, setWobble] = useState(0.55);
  const [hwSeed, setHwSeed] = useState(42);
  const [showPageNums, setShowPageNums] = useState(true);

  // Thumbmark Maker state
  const [tmPattern, setTmPattern] = useState<'whorl' | 'loop' | 'arch'>('whorl');
  const [tmColor, setTmColor] = useState('#1e3a8a');
  const [tmSeed, setTmSeed] = useState(2026);
  const [tmDensity, setTmDensity] = useState(1.0);
  const [tmPressure, setTmPressure] = useState(0.84);
  const [tmLabel, setTmLabel] = useState('Right Thumb Impression');
  const [tmPngUrl, setTmPngUrl] = useState<string | null>(null);
  const [tmPngBytes, setTmPngBytes] = useState<Uint8Array | null>(null);
  const [tmStampBox, setTmStampBox] = useState({ x: 430, y: 74, width: 92, height: 120 });
  const [tmPageRange, setTmPageRange] = useState('last');
  const [tmShowBox, setTmShowBox] = useState(true);
  const [tmPreviewPage, setTmPreviewPage] = useState(1);

  // Handwriting to PDF state
  const [scanImages, setScanImages] = useState<UploadedFile[]>([]);
  const [enhanceMode, setEnhanceMode] = useState<'clean_scan' | 'high_contrast_bw' | 'blue_ink' | 'none'>('clean_scan');
  const [h2pPaper, setH2pPaper] = useState<'ruled' | 'grid' | 'dotted' | 'cream' | 'plain'>('ruled');
  const [h2pSize, setH2pSize] = useState<'a4' | 'letter' | 'fit'>('a4');
  const [drawnPages, setDrawnPages] = useState<StrokeData[][]>([[]]);
  const [activeCanvasIdx, setActiveCanvasIdx] = useState(0);

  useEffect(() => {
    if (initialFile) setFiles([initialFile]);
  }, [initialFile?.id]);

  // Live preview generation for Thumbmark Maker
  useEffect(() => {
    if (toolId !== 'thumbmark-maker') return;
    let cancelled = false;
    let url: string | null = null;
    pdfEngine
      .generateThumbmarkPng({
        pattern: tmPattern,
        ink_color: tmColor,
        seed: tmSeed,
        ridge_density: tmDensity,
        pressure: tmPressure,
        pixel_width: 280,
        pixel_height: 360,
      })
      .then((png) => {
        if (cancelled) return;
        setTmPngBytes(png);
        const copy = new Uint8Array(png.byteLength);
        copy.set(png);
        url = URL.createObjectURL(new Blob([copy], { type: 'image/png' }));
        setTmPngUrl(url);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [toolId, tmPattern, tmColor, tmSeed, tmDensity, tmPressure]);

  const addPdfFile = async (list: File[]) => {
    setError(null);
    const f = list[0];
    if (!f) return;
    const buf = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(buf)).page_count;
    } catch {}
    const uploaded: UploadedFile = { id: `${Date.now()}`, name: f.name, bytes: buf, size: buf.length, pageCount };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const addImageFiles = async (list: File[]) => {
    setError(null);
    const loaded: UploadedFile[] = [];
    for (const f of list) {
      const buf = new Uint8Array(await f.arrayBuffer());
      loaded.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: f.name,
        bytes: buf,
        size: buf.length,
      });
    }
    setScanImages((prev) => [...prev, ...loaded]);
  };

  const loadSamplePdf = async () => {
    const bytes = await pdfEngine.createSamplePdf(2, false);
    const uploaded: UploadedFile = { id: `sample-${Date.now()}`, name: 'sample-document.pdf', bytes, size: bytes.length, pageCount: 2 };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const runTool = async (overrideAction?: 'card' | 'stamp') => {
    setBusy(true);
    setError(null);
    try {
      if (toolId === 'text-to-handwriting') {
        const out = await pdfEngine.textToHandwriting(textInput, {
          style: hwStyle,
          paper_style: paperStyle,
          page_size: pageSize,
          ink_color: inkColor,
          font_size: fontSize,
          pen_width: penWidth,
          human_variance: wobble,
          seed: hwSeed,
          show_margin_line: paperStyle === 'ruled',
          show_page_numbers: showPageNums,
        });
        onOutputReady({ bytes: out, filename: 'handwritten-notes.pdf', mimeType: 'application/pdf', message: 'Generated vector handwriting PDF' });
      } else if (toolId === 'pdf-to-handwriting') {
        if (!files[0]) throw new Error('Upload a PDF or click Load Sample PDF first.');
        const out = await pdfEngine.pdfToHandwriting(files[0].bytes, {
          style: hwStyle,
          paper_style: paperStyle,
          page_size: pageSize,
          ink_color: inkColor,
          font_size: fontSize,
          pen_width: penWidth,
          human_variance: wobble,
          seed: hwSeed,
          show_margin_line: paperStyle === 'ruled',
          show_page_numbers: showPageNums,
        });
        const base = files[0].name.replace(/\.pdf$/i, '');
        onOutputReady({ bytes: out, filename: `${base}-handwritten.pdf`, mimeType: 'application/pdf', message: 'Converted PDF text into vector handwriting' });
      } else if (toolId === 'thumbmark-maker') {
        const tmOpts = {
          pattern: tmPattern,
          ink_color: tmColor,
          seed: tmSeed,
          ridge_density: tmDensity,
          pressure: tmPressure,
          label: tmLabel,
          pixel_width: 340,
          pixel_height: 440,
        };
        if (overrideAction === 'stamp' && files[0]) {
          const out = await pdfEngine.stampThumbmarkOnPdf(files[0].bytes, {
            ...tmOpts,
            page_range: tmPageRange,
            ...tmStampBox,
            show_box: tmShowBox,
          });
          const base = files[0].name.replace(/\.pdf$/i, '');
          onOutputReady({ bytes: out, filename: `${base}-thumbmarked.pdf`, mimeType: 'application/pdf', message: 'Stamped thumbmark onto PDF' });
        } else {
          const out = await pdfEngine.createThumbmarkPdf(tmOpts);
          onOutputReady({ bytes: out, filename: `thumbmark-${tmPattern}-${tmSeed}.pdf`, mimeType: 'application/pdf', message: 'Created Thumbmark PDF Card' });
        }
      } else if (toolId === 'handwriting-to-pdf') {
        const nonEmptyDrawn = drawnPages
          .filter((strokes) => strokes.length > 0)
          .map((strokes) => ({ width: 520, height: 340, strokes }));
        if (scanImages.length === 0 && nonEmptyDrawn.length === 0) {
          throw new Error('Upload handwritten page image(s) or write on the drawing canvas below.');
        }
        const out = await pdfEngine.handwritingToPdf(
          scanImages.map((s) => s.bytes),
          {
            page_size: h2pSize,
            enhance_mode: enhanceMode,
            paper_style: h2pPaper,
            add_page_numbers: showPageNums,
            drawn_pages: nonEmptyDrawn,
          }
        );
        onOutputReady({ bytes: out, filename: 'handwriting-compiled.pdf', mimeType: 'application/pdf', message: `Compiled ${scanImages.length + nonEmptyDrawn.length} page(s) to PDF` });
      }
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  // Shared Handwriting Style Controls
  const renderHandwritingControls = () => (
    <div className="space-y-3">
      <div>
        <span className="text-xs font-semibold text-primary">Handwriting Style</span>
        <div className="grid grid-cols-3 gap-1.5 mt-1">
          {(
            [
              ['casual_cursive', 'Casual Cursive'],
              ['neat_print', 'Neat Print'],
              ['architect', 'Architect'],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setHwStyle(id)}
              className={`py-2 rounded-lg border text-xs font-medium ${
                hwStyle === id ? 'border-pink-ring bg-pink-subtle text-pink-vivid' : 'border-border text-primary'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">
          <span className="text-secondary">Paper Style</span>
          <select value={paperStyle} onChange={(e) => setPaperStyle(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
            <option value="ruled">Ruled Notebook</option>
            <option value="grid">Graph Grid</option>
            <option value="dotted">Dot Grid</option>
            <option value="cream">Cream Stationery</option>
            <option value="plain">Plain White</option>
          </select>
        </label>
        <label className="text-xs">
          <span className="text-secondary">Page Size</span>
          <select value={pageSize} onChange={(e) => setPageSize(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
            <option value="a4">A4</option>
            <option value="letter">US Letter</option>
          </select>
        </label>
      </div>

      <div>
        <span className="text-xs text-secondary">Ink Color</span>
        <div className="flex items-center gap-2 mt-1">
          {INK_PRESETS.map((p) => (
            <button
              key={p.hex}
              type="button"
              onClick={() => setInkColor(p.hex)}
              style={{ backgroundColor: p.hex }}
              title={p.name}
              className={`w-6 h-6 rounded-full border-2 ${inkColor === p.hex ? 'border-slate-900 scale-110' : 'border-white shadow-xs'}`}
            />
          ))}
          <input type="color" value={inkColor} onChange={(e) => setInkColor(e.target.value)} className="w-7 h-7 rounded border border-border ml-auto" />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <label className="text-xs">
          <span className="text-secondary">Size ({fontSize}pt)</span>
          <input type="range" min={10} max={24} value={fontSize} onChange={(e) => setFontSize(Number(e.target.value))} className="mt-1 w-full accent-rose-600" />
        </label>
        <label className="text-xs">
          <span className="text-secondary">Pen ({penWidth.toFixed(1)})</span>
          <input type="range" min={0.6} max={2.4} step={0.1} value={penWidth} onChange={(e) => setPenWidth(Number(e.target.value))} className="mt-1 w-full accent-rose-600" />
        </label>
        <label className="text-xs">
          <span className="text-secondary">Wobble ({Math.round(wobble * 100)}%)</span>
          <input type="range" min={0} max={1} step={0.05} value={wobble} onChange={(e) => setWobble(Number(e.target.value))} className="mt-1 w-full accent-rose-600" />
        </label>
      </div>

      <div className="flex items-center justify-between pt-1">
        <label className="flex items-center gap-2 text-xs text-primary">
          <input type="checkbox" checked={showPageNums} onChange={(e) => setShowPageNums(e.target.checked)} className="accent-rose-600" />
          Handwritten page numbers
        </label>
        <button
          type="button"
          onClick={() => setHwSeed(Math.floor(Math.random() * 100000))}
          className="inline-flex items-center gap-1 text-xs text-secondary hover:text-primary px-2 py-1 rounded-lg border border-border"
        >
          <Dices className="w-3.5 h-3.5" /> Variation #{hwSeed}
        </button>
      </div>
    </div>
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <div className="lg:col-span-5 space-y-5">
        {toolId === 'pdf-to-handwriting' && (
          <DropZone
            files={files}
            onFilesAdded={addPdfFile}
            onRemove={() => {
              setFiles([]);
              onFileChange?.(null);
            }}
            onLoadSample={loadSamplePdf}
          />
        )}

        {toolId === 'text-to-handwriting' && (
          <div className="rounded-xl bg-surface border border-border p-4 space-y-2 shadow-2xs">
            <label className="block text-xs font-semibold text-primary">Your Text</label>
            <textarea
              rows={8}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Type or paste notes to convert into realistic vector handwriting…"
              className="w-full px-3 py-2.5 rounded-lg border border-border text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-rose-500/30"
            />
          </div>
        )}

        {toolId === 'handwriting-to-pdf' && (
          <DropZone
            files={scanImages}
            multiple
            accept="image/png,image/jpeg,image/webp"
            onFilesAdded={addImageFiles}
            onRemove={(id) => setScanImages((p) => p.filter((x) => x.id !== id))}
            label="Drop handwritten photos / scans (PNG or JPEG)"
            hint="Optional: upload photos of handwritten pages, or draw directly on the interactive notebook canvas on the right."
          />
        )}

        {toolId === 'thumbmark-maker' && (
          <DropZone
            files={files}
            onFilesAdded={addPdfFile}
            onRemove={() => {
              setFiles([]);
              onFileChange?.(null);
            }}
            label="Optional: Drop a PDF to stamp your thumbmark onto"
            hint="Leave empty to export a standalone transparent PNG or Official Thumbmark PDF Card."
            onLoadSample={loadSamplePdf}
            sampleLabel="Load Sample PDF to Stamp"
          />
        )}

        <Card padding={4}>
        <div className="space-y-4">
          {(toolId === 'text-to-handwriting' || toolId === 'pdf-to-handwriting') &&
            renderHandwritingControls()}

          {toolId === 'thumbmark-maker' && (
            <div className="space-y-3">
              <div>
                <span className="text-xs font-semibold text-primary">Dermatoglyphic Ridge Pattern</span>
                <div className="grid grid-cols-3 gap-1.5 mt-1">
                  {(['whorl', 'loop', 'arch'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setTmPattern(p)}
                      className={`py-2 rounded-lg border text-xs font-semibold capitalize ${
                        tmPattern === p ? 'border-blue-ring bg-blue-subtle text-blue-vivid' : 'border-border text-primary'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="text-xs text-secondary">Stamp Pad Ink</span>
                <div className="flex items-center gap-2 mt-1">
                  {INK_PRESETS.map((p) => (
                    <button
                      key={p.hex}
                      type="button"
                      onClick={() => setTmColor(p.hex)}
                      style={{ backgroundColor: p.hex }}
                      title={p.name}
                      className={`w-6 h-6 rounded-full border-2 ${tmColor === p.hex ? 'border-slate-900 scale-110' : 'border-white shadow-xs'}`}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={() => setTmSeed(Math.floor(Math.random() * 99999))}
                    className="ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border text-xs font-medium text-primary hover:bg-muted"
                  >
                    <Dices className="w-3.5 h-3.5" /> New Print
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs">
                  <span className="text-secondary">Ridge Density ({tmDensity.toFixed(2)})</span>
                  <input type="range" min={0.7} max={1.45} step={0.05} value={tmDensity} onChange={(e) => setTmDensity(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Ink Pressure ({Math.round(tmPressure * 100)}%)</span>
                  <input type="range" min={0.45} max={1.0} step={0.03} value={tmPressure} onChange={(e) => setTmPressure(Number(e.target.value))} className="mt-1 w-full accent-indigo-600" />
                </label>
              </div>

              <label className="block text-xs">
                <span className="text-secondary">Caption / Label</span>
                <input type="text" value={tmLabel} onChange={(e) => setTmLabel(e.target.value)} className="mt-1 w-full px-3 py-1.5 rounded-lg border border-border text-xs" />
              </label>

              {files[0] && (
                <div className="pt-2 border-t border-border space-y-2">
                  <p className="text-xs font-semibold text-primary">PDF Stamp Placement (click preview to move)</p>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="text-xs">
                      <span className="text-secondary">Pages</span>
                      <input type="text" value={tmPageRange} onChange={(e) => setTmPageRange(e.target.value)} className="mt-0.5 w-full px-2 py-1 rounded border border-border font-mono" />
                    </label>
                    <label className="text-xs">
                      <span className="text-secondary">X (pt)</span>
                      <input type="number" value={tmStampBox.x} onChange={(e) => setTmStampBox((b) => ({ ...b, x: Number(e.target.value) }))} className="mt-0.5 w-full px-2 py-1 rounded border border-border font-mono" />
                    </label>
                    <label className="text-xs">
                      <span className="text-secondary">Y (pt)</span>
                      <input type="number" value={tmStampBox.y} onChange={(e) => setTmStampBox((b) => ({ ...b, y: Number(e.target.value) }))} className="mt-0.5 w-full px-2 py-1 rounded border border-border font-mono" />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-primary">
                    <input type="checkbox" checked={tmShowBox} onChange={(e) => setTmShowBox(e.target.checked)} className="accent-indigo-600" />
                    Draw box frame around thumbmark
                  </label>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={!tmPngBytes}
                  onClick={() =>
                    tmPngBytes &&
                    downloadBytes(tmPngBytes, `thumbmark-${tmPattern}-${tmSeed}.png`, 'image/png')
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-border-strong bg-surface hover:bg-muted text-primary text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" /> Download PNG
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runTool('card')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                >
                  <FilePlus2 className="w-3.5 h-3.5" /> Export PDF Card
                </button>
              </div>
              {files[0] && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => runTool('stamp')}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                >
                  {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Fingerprint className="w-4 h-4" />}
                  Stamp Thumbmark onto PDF
                </button>
              )}
            </div>
          )}

          {toolId === 'handwriting-to-pdf' && (
            <div className="space-y-3">
              <label className="block text-xs">
                <span className="font-semibold text-primary">Scan Enhancement (for uploaded photos)</span>
                <select value={enhanceMode} onChange={(e) => setEnhanceMode(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                  <option value="clean_scan">Clean Scan (Whiten paper, keep ink color)</option>
                  <option value="high_contrast_bw">High-Contrast B&amp;W Document</option>
                  <option value="blue_ink">Blue Ballpoint Ink Enhance</option>
                  <option value="none">Original Image (No processing)</option>
                </select>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs">
                  <span className="text-secondary">Output Page Size</span>
                  <select value={h2pSize} onChange={(e) => setH2pSize(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="a4">A4</option>
                    <option value="letter">US Letter</option>
                    <option value="fit">Fit to Image</option>
                  </select>
                </label>
                <label className="text-xs">
                  <span className="text-secondary">Canvas Paper Style</span>
                  <select value={h2pPaper} onChange={(e) => setH2pPaper(e.target.value as any)} className="mt-1 w-full px-2.5 py-2 rounded-lg border border-border bg-surface">
                    <option value="ruled">Ruled Notebook</option>
                    <option value="grid">Graph Grid</option>
                    <option value="dotted">Dot Grid</option>
                    <option value="cream">Cream Paper</option>
                    <option value="plain">Plain White</option>
                  </select>
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs text-primary">
                <input type="checkbox" checked={showPageNums} onChange={(e) => setShowPageNums(e.target.checked)} className="accent-rose-600" />
                Add page numbers at bottom
              </label>
            </div>
          )}

          {error && <Banner status="error" title="Error" description={error} />}

          {toolId !== 'thumbmark-maker' && (
            <Button
              label={busy ? 'Rendering...' : 'Generate Handwritten PDF'}
              variant="primary"
              size="md"
              width="100%"
              isLoading={busy}
              isDisabled={busy || (toolId === 'pdf-to-handwriting' && files.length === 0)}
              icon={<Play className="w-4 h-4" />}
              onClick={() => runTool()}
            />
          )}
        </div>
        </Card>
      </div>

      {/* Right Interactive Canvas / Preview */}
      <div className="lg:col-span-7 space-y-4">
        {toolId === 'thumbmark-maker' ? (
          <div className="space-y-4">
            <div className="rounded-xl bg-surface border border-border p-6 flex flex-col items-center justify-center gap-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-secondary">
                Live Procedural Thumbmark Preview
              </p>
              <div className="w-60 h-72 rounded-2xl border border-border bg-[radial-gradient(#e2e8f0_1px,transparent_1px)] [background-size:10px_10px] flex items-center justify-center p-4">
                {tmPngUrl ? (
                  <img src={tmPngUrl} alt="Generated thumbmark" className="max-h-full max-w-full object-contain drop-shadow-xs" />
                ) : (
                  <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                )}
              </div>
              <p className="text-xs text-secondary font-mono">
                {tmPattern.toUpperCase()} · Seed #{tmSeed} · Transparent RGBA PNG
              </p>
            </div>
            {(output?.mimeType === 'application/pdf' || files[0]) && (
              <PdfPreview
                bytes={output?.mimeType === 'application/pdf' ? output.bytes : files[0]?.bytes ?? null}
                title={output ? `Output: ${output.filename}` : 'Click to position Thumbmark Stamp'}
                controlledPage={tmPreviewPage}
                onPageChange={setTmPreviewPage}
                overlayRects={
                  output
                    ? []
                    : [{ page: tmPreviewPage, ...tmStampBox, color: 'rgba(30, 58, 138, 0.22)', label: 'Thumbmark' }]
                }
                onPageClick={
                  !output && files[0]
                    ? ({ x, y }) =>
                        setTmStampBox((b) => ({
                          ...b,
                          x: Math.max(0, Math.round(x - b.width / 2)),
                          y: Math.max(0, Math.round(y - b.height / 2)),
                        }))
                    : undefined
                }
              />
            )}
          </div>
        ) : toolId === 'handwriting-to-pdf' && !output ? (
          <div className="rounded-xl bg-surface border border-border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-primary">Interactive Handwriting Pad</h3>
                <p className="text-xs text-secondary">Write with mouse, trackpad, touch, or stylus — converted to vector PDF pages.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDrawnPages((p) => [...p, []]);
                  setActiveCanvasIdx(drawnPages.length);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-slate-200 text-xs font-semibold text-primary"
              >
                <Plus className="w-3.5 h-3.5" /> Add Page
              </button>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {drawnPages.map((st, idx) => (
                <div key={idx} className="inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => setActiveCanvasIdx(idx)}
                    className={`px-3 py-1 rounded-lg text-xs font-medium border ${
                      activeCanvasIdx === idx
                        ? 'bg-pink-subtle border-pink-ring text-pink-vivid'
                        : 'bg-surface border-border text-secondary'
                    }`}
                  >
                    Sheet {idx + 1} ({st.length})
                  </button>
                  {drawnPages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setDrawnPages((p) => p.filter((_, i) => i !== idx));
                        setActiveCanvasIdx(0);
                      }}
                      className="p-1 text-secondary hover:text-rose-600"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <DrawingCanvas
              key={activeCanvasIdx}
              width={520}
              height={340}
              background={h2pPaper === 'ruled' ? 'ruled' : 'plain'}
              onChange={(strokes) =>
                setDrawnPages((prev) => prev.map((p, i) => (i === activeCanvasIdx ? strokes : p)))
              }
            />
          </div>
        ) : (
          <PdfPreview
            bytes={output?.mimeType === 'application/pdf' ? output.bytes : files[0]?.bytes ?? null}
            title={output ? `Output: ${output.filename}` : 'Preview'}
          />
        )}
      </div>
    </div>
  );
}
