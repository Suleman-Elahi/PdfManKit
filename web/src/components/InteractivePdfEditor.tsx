import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { Card } from '@astryxdesign/core/Card';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Slider } from '@astryxdesign/core/Slider';
import { Switch } from '@astryxdesign/core/Switch';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Eye,
  Highlighter,
  ImagePlus,
  Minus,
  MousePointer2,
  Move,
  PenTool,
  RotateCcw,
  Save,
  Square,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { OutputArtifact, UploadedFile } from '../types';
import { DropZone } from './DropZone';
import { pdfEngine } from '../worker/client';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

type EditorMode = 'select' | 'text' | 'shape' | 'ink';
type ShapeKind = 'rect' | 'ellipse' | 'highlight' | 'line' | 'arrow';

interface DetectedTextBlock {
  id: string;
  page: number;
  originalText: string;
  origX: number;
  origY: number; // bottom of box in PDF user space
  origWidth: number;
  origHeight: number;
  baselineY: number;
  fontSize: number;
  font: string;
  color: string;
  bgColor: string;
}

interface TextEditEntry extends DetectedTextBlock {
  x: number;
  y: number; // bottom of box (mirrors origY when unmoved)
  newText: string;
  eraseOriginal: boolean;
}

interface AddedTextItem {
  id: string;
  page: number;
  x: number;
  y: number; // bottom of box in PDF user space
  width: number;
  height: number;
  text: string;
  fontSize: number;
  font: string;
  color: string;
  bgColor: string; // 'transparent' or hex
  opacity: number;
}

interface AddedShapeItem {
  id: string;
  page: number;
  kind: ShapeKind;
  x: number; // for line/arrow: start X; for rect/ellipse/highlight: left X
  y: number; // for line/arrow: start Y; for rect/ellipse/highlight: bottom Y
  width: number; // for line/arrow: dx (can be negative); else positive width
  height: number; // for line/arrow: dy (can be negative); else positive height
  color: string;
  fillColor: string;
  filled: boolean;
  strokeWidth: number;
  opacity: number;
}

interface AddedImageItem {
  id: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  naturalWidth: number;
  naturalHeight: number;
  bytes: Uint8Array;
  previewUrl: string;
  name: string;
  opacity: number;
}

interface DrawnInkStroke {
  id: string;
  page: number;
  points: [number, number][]; // PDF points
  color: string;
  strokeWidth: number;
}

type Selection =
  | { kind: 'textEdit'; id: string }
  | { kind: 'addedText'; id: string }
  | { kind: 'shape'; id: string }
  | { kind: 'image'; id: string }
  | null;

const FONT_OPTIONS = [
  { value: 'Helvetica', label: 'Helvetica (Sans)' },
  { value: 'Helvetica-Bold', label: 'Helvetica Bold' },
  { value: 'Helvetica-Oblique', label: 'Helvetica Italic' },
  { value: 'Times-Roman', label: 'Times Roman (Serif)' },
  { value: 'Times-Bold', label: 'Times Bold' },
  { value: 'Times-Italic', label: 'Times Italic' },
  { value: 'Courier', label: 'Courier (Mono)' },
  { value: 'Courier-Bold', label: 'Courier Bold' },
];

const QUICK_COLORS = [
  '#111827',
  '#1e3a8a',
  '#2563eb',
  '#0f766e',
  '#15803d',
  '#b45309',
  '#dc2626',
  '#7c3aed',
  '#facc15',
  '#ffffff',
];

function cssFontStyle(pdfFont: string): React.CSSProperties {
  const isSerif = pdfFont.startsWith('Times');
  const isMono = pdfFont.startsWith('Courier');
  const isBold = pdfFont.includes('Bold');
  const isItalic = pdfFont.includes('Oblique') || pdfFont.includes('Italic');
  return {
    fontFamily: isMono
      ? 'ui-monospace, "Courier New", monospace'
      : isSerif
      ? 'Georgia, "Times New Roman", serif'
      : 'Helvetica, Arial, sans-serif',
    fontWeight: isBold ? 700 : 400,
    fontStyle: isItalic ? 'italic' : 'normal',
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function sampleCanvasColors(
  canvas: HTMLCanvasElement,
  cssX: number,
  cssY: number,
  cssW: number,
  cssH: number,
  cssTotalW: number,
  cssTotalH: number
): { bgColor: string; textColor: string } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || cssTotalW <= 0 || cssTotalH <= 0) {
    return { bgColor: '#ffffff', textColor: '#111827' };
  }
  const scaleX = canvas.width / cssTotalW;
  const scaleY = canvas.height / cssTotalH;
  const px = Math.max(0, Math.min(canvas.width - 1, Math.floor(cssX * scaleX)));
  const py = Math.max(0, Math.min(canvas.height - 1, Math.floor(cssY * scaleY)));
  const pw = Math.max(2, Math.min(canvas.width - px, Math.ceil(cssW * scaleX)));
  const ph = Math.max(2, Math.min(canvas.height - py, Math.ceil(cssH * scaleY)));

  // Sample 8 points slightly outside the text box to determine background color
  const samplePts: Array<[number, number]> = [
    [Math.max(0, px - 3), Math.max(0, py - 2)],
    [Math.min(canvas.width - 1, px + pw + 2), Math.max(0, py - 2)],
    [Math.max(0, px - 3), Math.min(canvas.height - 1, py + ph + 2)],
    [Math.min(canvas.width - 1, px + pw + 2), Math.min(canvas.height - 1, py + ph + 2)],
    [Math.min(canvas.width - 1, px + Math.floor(pw / 2)), Math.max(0, py - 3)],
    [Math.min(canvas.width - 1, px + Math.floor(pw / 2)), Math.min(canvas.height - 1, py + ph + 3)],
  ];
  let br = 0,
    bg = 0,
    bb = 0,
    bCount = 0;
  for (const [sx, sy] of samplePts) {
    try {
      const d = ctx.getImageData(sx, sy, 1, 1).data;
      br += d[0];
      bg += d[1];
      bb += d[2];
      bCount++;
    } catch {}
  }
  const bgR = bCount ? br / bCount : 255;
  const bgG = bCount ? bg / bCount : 255;
  const bgB = bCount ? bb / bCount : 255;
  const bgColor = rgbToHex(bgR, bgG, bgB);

  // Sample interior pixels to pick the pixel with maximum contrast from background (the text ink!)
  let bestDist = 0;
  let inkR = 17,
    inkG = 24,
    inkB = 39;
  try {
    const data = ctx.getImageData(px, py, pw, ph).data;
    const step = Math.max(1, Math.floor((pw * ph) / 400));
    for (let i = 0; i < data.length; i += 4 * step) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (dist > bestDist) {
        bestDist = dist;
        inkR = r;
        inkG = g;
        inkB = b;
      }
    }
  } catch {}
  const textColor = bestDist > 35 ? rgbToHex(inkR, inkG, inkB) : '#111827';
  return { bgColor, textColor };
}

function guessPdfFont(fontName: string, fontFamily?: string): string {
  const combined = `${fontName} ${fontFamily ?? ''}`.toLowerCase();
  const bold = combined.includes('bold') || combined.includes('black') || combined.includes('heavy') || combined.includes('helvb') || combined.includes('timesb') || combined.includes('courb');
  const italic = combined.includes('italic') || combined.includes('oblique') || combined.includes('helvi') || combined.includes('timesi');
  if (combined.includes('cour') || combined.includes('mono') || combined.includes('consola')) {
    return bold ? 'Courier-Bold' : 'Courier';
  }
  if (combined.includes('times') || combined.includes('serif') || combined.includes('georgia') || combined.includes('garamond')) {
    if (bold) return 'Times-Bold';
    if (italic) return 'Times-Italic';
    return 'Times-Roman';
  }
  if (bold) return 'Helvetica-Bold';
  if (italic) return 'Helvetica-Oblique';
  return 'Helvetica';
}

interface InteractivePdfEditorProps {
  initialFile?: UploadedFile | null;
  onOutputReady: (artifact: OutputArtifact) => void;
  onFileChange?: (file: UploadedFile | null) => void;
  output: OutputArtifact | null;
}

export function InteractivePdfEditor({
  initialFile,
  onOutputReady,
  onFileChange,
  output,
}: InteractivePdfEditorProps) {
  const [file, setFile] = useState<UploadedFile | null>(initialFile ?? null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [scale, setScale] = useState(1.1);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [pageDims, setPageDims] = useState({ w: 595.28, h: 841.89 });
  const [cssDims, setCssDims] = useState({ w: 620, h: 877 });
  const viewportRef = useRef<pdfjsLib.PageViewport | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // Editor state
  const [mode, setMode] = useState<EditorMode>('select');
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rect');
  const [showTextGuides, setShowTextGuides] = useState(true);
  const [activeColor, setActiveColor] = useState('#2563eb');
  const [inkStrokeWidth, setInkStrokeWidth] = useState(2.2);

  // Detected existing text blocks per page
  const [detectedByPage, setDetectedByPage] = useState<Record<number, DetectedTextBlock[]>>({});

  // User edits & added objects
  const [textEdits, setTextEdits] = useState<Record<string, TextEditEntry>>({});
  const [addedTexts, setAddedTexts] = useState<AddedTextItem[]>([]);
  const [addedShapes, setAddedShapes] = useState<AddedShapeItem[]>([]);
  const [addedImages, setAddedImages] = useState<AddedImageItem[]>([]);
  const [inkStrokes, setInkStrokes] = useState<DrawnInkStroke[]>([]);

  const [selection, setSelection] = useState<Selection>(null);
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null);

  // Active drag / draw / resize states
  const dragRef = useRef<{
    type: 'move' | 'resize' | 'endpoint';
    targetKind: 'textEdit' | 'addedText' | 'shape' | 'image';
    id: string;
    handle?: 'nw' | 'ne' | 'sw' | 'se' | 'start' | 'end';
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const [shapeDraft, setShapeDraft] = useState<{
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);
  const [inkDraft, setInkDraft] = useState<[number, number][] | null>(null);

  useEffect(() => {
    if (initialFile) setFile(initialFile);
  }, [initialFile?.id]);

  // Clean up object URLs on unmount
  const addedImagesRef = useRef(addedImages);
  addedImagesRef.current = addedImages;
  useEffect(() => {
    return () => {
      for (const img of addedImagesRef.current) {
        URL.revokeObjectURL(img.previewUrl);
      }
    };
  }, []);

  const resetAllEdits = useCallback(() => {
    for (const img of addedImagesRef.current) {
      URL.revokeObjectURL(img.previewUrl);
    }
    setDetectedByPage({});
    setTextEdits({});
    setAddedTexts([]);
    setAddedShapes([]);
    setAddedImages([]);
    setInkStrokes([]);
    setSelection(null);
    setInlineEditingId(null);
  }, []);

  // Load PDF into pdfjs-dist when file changes
  useEffect(() => {
    let cancelled = false;
    let loaded: pdfjsLib.PDFDocumentProxy | null = null;
    if (!file) {
      setPdfDoc(null);
      setNumPages(0);
      return;
    }
    setLoadingPdf(true);
    setError(null);
    resetAllEdits();

    const copy = new Uint8Array(file.bytes.byteLength);
    copy.set(file.bytes);
    pdfjsLib
      .getDocument({ data: copy })
      .promise.then((doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        loaded = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setPage(1);
      })
      .catch((e) => {
        if (!cancelled) setError(e?.message || 'Unable to load PDF');
      })
      .finally(() => {
        if (!cancelled) setLoadingPdf(false);
      });

    return () => {
      cancelled = true;
      loaded?.destroy();
    };
  }, [file?.id, resetAllEdits]);

  // Render current page + extract readable text blocks
  useEffect(() => {
    let cancelled = false;
    if (!pdfDoc || !canvasRef.current) return;

    const renderAndExtract = async () => {
      try {
        const pageNum = Math.min(page, pdfDoc.numPages);
        const pdfPage = await pdfDoc.getPage(pageNum);
        if (cancelled) return;

        const baseViewport = pdfPage.getViewport({ scale: 1.0 });
        viewportRef.current = baseViewport;
        setPageDims({ w: baseViewport.width, h: baseViewport.height });

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetCssW = Math.min(Math.round(620 * scale), 920);
        const fitScale = targetCssW / baseViewport.width;
        const viewport = pdfPage.getViewport({ scale: fitScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const cssW = Math.floor(viewport.width / dpr);
        const cssH = Math.floor(viewport.height / dpr);
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        setCssDims({ w: cssW, h: cssH });

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
        if (cancelled) return;

        // Extract text blocks once per page
        const textContent = await pdfPage.getTextContent();
        if (cancelled) return;

        interface RawItem {
          str: string;
          x: number;
          baselineY: number;
          width: number;
          height: number;
          fontSize: number;
          fontName: string;
        }
        const rawItems: RawItem[] = [];
        for (const item of textContent.items as any[]) {
          if (!item || typeof item.str !== 'string' || item.str.trim().length === 0) continue;
          const tr: number[] = item.transform || [12, 0, 0, 12, 0, 0];
          const fontSize = Math.hypot(tr[0], tr[1]) || Math.abs(tr[3]) || item.height || 12;
          const w = item.width > 0 ? item.width : item.str.length * fontSize * 0.52;
          const h = item.height > 0 ? item.height : fontSize;
          rawItems.push({
            str: item.str,
            x: tr[4],
            baselineY: tr[5],
            width: w,
            height: h,
            fontSize,
            fontName: item.fontName || '',
          });
        }

        // Sort top-to-bottom (higher PDF Y first), then left-to-right
        rawItems.sort((a, b) => {
          if (Math.abs(a.baselineY - b.baselineY) > Math.max(a.fontSize, b.fontSize) * 0.4) {
            return b.baselineY - a.baselineY;
          }
          return a.x - b.x;
        });

        // Group adjacent text runs on the same baseline into editable text blocks
        const grouped: DetectedTextBlock[] = [];
        for (const it of rawItems) {
          const prev = grouped[grouped.length - 1];
          const sameLine =
            prev &&
            Math.abs(it.baselineY - prev.baselineY) <= Math.max(it.fontSize, prev.fontSize) * 0.42;
          const gap = prev ? it.x - (prev.origX + prev.origWidth) : Infinity;

          if (prev && sameLine && gap >= -it.fontSize * 0.6 && gap <= Math.max(it.fontSize, prev.fontSize) * 2.2) {
            const needsSpace =
              gap > Math.max(it.fontSize, prev.fontSize) * 0.16 &&
              !prev.originalText.endsWith(' ') &&
              !it.str.startsWith(' ');
            prev.originalText = prev.originalText + (needsSpace ? ' ' : '') + it.str;
            const rightEdge = Math.max(prev.origX + prev.origWidth, it.x + it.width);
            prev.origX = Math.min(prev.origX, it.x);
            prev.origWidth = rightEdge - prev.origX;
            prev.origHeight = Math.max(prev.origHeight, it.fontSize * 1.18);
          } else {
            const desc = it.fontSize * 0.22;
            const origY = it.baselineY - desc;
            const origHeight = Math.max(it.height, it.fontSize * 1.18);
            const styleInfo = (textContent.styles as any)?.[it.fontName];
            const pdfFont = guessPdfFont(it.fontName, styleInfo?.fontFamily);

            // Sample exact background & ink colors from the rendered canvas
            const [vx1, vy1] = baseViewport.convertToViewportPoint(it.x, origY + origHeight);
            const [vx2, vy2] = baseViewport.convertToViewportPoint(it.x + it.width, origY);
            const boxCssX = (Math.min(vx1, vx2) / baseViewport.width) * cssW;
            const boxCssY = (Math.min(vy1, vy2) / baseViewport.height) * cssH;
            const boxCssW = (Math.abs(vx2 - vx1) / baseViewport.width) * cssW;
            const boxCssH = (Math.abs(vy2 - vy1) / baseViewport.height) * cssH;
            const { bgColor, textColor } = sampleCanvasColors(
              canvas,
              boxCssX,
              boxCssY,
              boxCssW,
              boxCssH,
              cssW,
              cssH
            );

            grouped.push({
              id: `p${pageNum}-t${grouped.length}-${Math.round(it.x)}-${Math.round(it.baselineY)}`,
              page: pageNum,
              originalText: it.str,
              origX: it.x,
              origY,
              origWidth: Math.max(it.width, 16),
              origHeight,
              baselineY: it.baselineY,
              fontSize: Math.round(it.fontSize * 2) / 2,
              font: pdfFont,
              color: textColor,
              bgColor,
            });
          }
        }

        setDetectedByPage((prev) => ({ ...prev, [pageNum]: grouped }));
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Render error');
      }
    };

    renderAndExtract();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, page, scale]);

  // Coordinate mapping helpers (PDF points <-> CSS pixels on stage)
  const pdfRectToCss = useCallback(
    (x: number, y: number, width: number, height: number) => {
      const vp = viewportRef.current;
      if (vp) {
        const [vx1, vy1] = vp.convertToViewportPoint(x, y + height);
        const [vx2, vy2] = vp.convertToViewportPoint(x + width, y);
        const left = (Math.min(vx1, vx2) / vp.width) * cssDims.w;
        const top = (Math.min(vy1, vy2) / vp.height) * cssDims.h;
        const w = (Math.abs(vx2 - vx1) / vp.width) * cssDims.w;
        const h = (Math.abs(vy2 - vy1) / vp.height) * cssDims.h;
        return { left, top, width: w, height: h };
      }
      return {
        left: (x / pageDims.w) * cssDims.w,
        top: ((pageDims.h - (y + height)) / pageDims.h) * cssDims.h,
        width: (width / pageDims.w) * cssDims.w,
        height: (height / pageDims.h) * cssDims.h,
      };
    },
    [cssDims, pageDims]
  );

  const pdfPointToCss = useCallback(
    (x: number, y: number): [number, number] => {
      const vp = viewportRef.current;
      if (vp) {
        const [vx, vy] = vp.convertToViewportPoint(x, y);
        return [(vx / vp.width) * cssDims.w, (vy / vp.height) * cssDims.h];
      }
      return [(x / pageDims.w) * cssDims.w, ((pageDims.h - y) / pageDims.h) * cssDims.h];
    },
    [cssDims, pageDims]
  );

  const clientToPdf = useCallback(
    (clientX: number, clientY: number): [number, number] => {
      const stage = stageRef.current;
      if (!stage) return [0, 0];
      const rect = stage.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const vp = viewportRef.current;
      if (vp) {
        const [px, py] = vp.convertToPdfPoint(nx * vp.width, ny * vp.height);
        return [px, py];
      }
      return [nx * pageDims.w, (1 - ny) * pageDims.h];
    },
    [pageDims]
  );

  // Keyboard delete support
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!selection || inlineEditingId) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (selection.kind === 'addedText') {
          setAddedTexts((prev) => prev.filter((t) => t.id !== selection.id));
          setSelection(null);
        } else if (selection.kind === 'shape') {
          setAddedShapes((prev) => prev.filter((s) => s.id !== selection.id));
          setSelection(null);
        } else if (selection.kind === 'image') {
          setAddedImages((prev) => prev.filter((im) => im.id !== selection.id));
          setSelection(null);
        } else if (selection.kind === 'textEdit') {
          // Pressing Delete on an active existing text block erases its text
          setTextEdits((prev) => {
            const cur = prev[selection.id];
            if (!cur) return prev;
            return { ...prev, [selection.id]: { ...cur, newText: '' } };
          });
        }
      } else if (e.key === 'Escape') {
        setSelection(null);
        setInlineEditingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, inlineEditingId]);

  // Global pointer move/up for smooth dragging & resizing
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dxPdf = ((e.clientX - drag.startClientX) / Math.max(cssDims.w, 1)) * pageDims.w;
      const dyPdf = -((e.clientY - drag.startClientY) / Math.max(cssDims.h, 1)) * pageDims.h;

      if (drag.type === 'move') {
        const nx = Math.max(0, Math.min(pageDims.w - 10, drag.origX + dxPdf));
        const ny = Math.max(0, Math.min(pageDims.h - 10, drag.origY + dyPdf));
        if (drag.targetKind === 'textEdit') {
          setTextEdits((prev) => {
            const cur = prev[drag.id];
            if (!cur) return prev;
            const dY = ny - cur.y;
            return {
              ...prev,
              [drag.id]: { ...cur, x: nx, y: ny, baselineY: cur.baselineY + dY },
            };
          });
        } else if (drag.targetKind === 'addedText') {
          setAddedTexts((prev) =>
            prev.map((t) => (t.id === drag.id ? { ...t, x: nx, y: ny } : t))
          );
        } else if (drag.targetKind === 'shape') {
          setAddedShapes((prev) =>
            prev.map((s) => (s.id === drag.id ? { ...s, x: drag.origX + dxPdf, y: drag.origY + dyPdf } : s))
          );
        } else if (drag.targetKind === 'image') {
          setAddedImages((prev) =>
            prev.map((im) => (im.id === drag.id ? { ...im, x: nx, y: ny } : im))
          );
        }
      } else if (drag.type === 'resize' && drag.handle) {
        let nx = drag.origX;
        let ny = drag.origY;
        let nw = drag.origW;
        let nh = drag.origH;
        const h = drag.handle;
        if (h.includes('e')) nw = Math.max(18, drag.origW + dxPdf);
        if (h.includes('w')) {
          const clampedDx = Math.min(dxPdf, drag.origW - 18);
          nx = drag.origX + clampedDx;
          nw = drag.origW - clampedDx;
        }
        if (h.includes('n')) nh = Math.max(14, drag.origH + dyPdf);
        if (h.includes('s')) {
          const clampedDy = Math.min(dyPdf, drag.origH - 14);
          ny = drag.origY + clampedDy;
          nh = drag.origH - clampedDy;
        }
        if (drag.targetKind === 'shape') {
          setAddedShapes((prev) =>
            prev.map((s) => (s.id === drag.id ? { ...s, x: nx, y: ny, width: nw, height: nh } : s))
          );
        } else if (drag.targetKind === 'image') {
          setAddedImages((prev) =>
            prev.map((im) => (im.id === drag.id ? { ...im, x: nx, y: ny, width: nw, height: nh } : im))
          );
        } else if (drag.targetKind === 'addedText') {
          setAddedTexts((prev) =>
            prev.map((t) => (t.id === drag.id ? { ...t, x: nx, y: ny, width: nw, height: nh } : t))
          );
        }
      } else if (drag.type === 'endpoint' && drag.targetKind === 'shape') {
        if (drag.handle === 'start') {
          const endX = drag.origX + drag.origW;
          const endY = drag.origY + drag.origH;
          const startX = drag.origX + dxPdf;
          const startY = drag.origY + dyPdf;
          setAddedShapes((prev) =>
            prev.map((s) =>
              s.id === drag.id
                ? { ...s, x: startX, y: startY, width: endX - startX, height: endY - startY }
                : s
            )
          );
        } else if (drag.handle === 'end') {
          setAddedShapes((prev) =>
            prev.map((s) =>
              s.id === drag.id
                ? { ...s, width: drag.origW + dxPdf, height: drag.origH + dyPdf }
                : s
            )
          );
        }
      }
    };

    const onPointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [cssDims, pageDims]);

  const startDrag = (
    e: React.PointerEvent,
    type: 'move' | 'resize' | 'endpoint',
    targetKind: 'textEdit' | 'addedText' | 'shape' | 'image',
    id: string,
    origX: number,
    origY: number,
    origW: number,
    origH: number,
    handle?: 'nw' | 'ne' | 'sw' | 'se' | 'start' | 'end'
  ) => {
    e.stopPropagation();
    e.preventDefault();
    setSelection({ kind: targetKind, id });
    dragRef.current = {
      type,
      targetKind,
      id,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX,
      origY,
      origW,
      origH,
    };
  };

  // Activate an existing PDF text block for editing
  const activateExistingText = (block: DetectedTextBlock) => {
    setTextEdits((prev) => {
      if (prev[block.id]) return prev;
      return {
        ...prev,
        [block.id]: {
          ...block,
          x: block.origX,
          y: block.origY,
          newText: block.originalText,
          eraseOriginal: true,
        },
      };
    });
    setSelection({ kind: 'textEdit', id: block.id });
    setInlineEditingId(block.id);
    setMode('select');
  };

  // Stage pointer handlers (for creating text boxes, drawing shapes, or drawing ink)
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'select' && e.target !== e.currentTarget) return;
    const [px, py] = clientToPdf(e.clientX, e.clientY);

    if (mode === 'select') {
      setSelection(null);
      setInlineEditingId(null);
      return;
    }

    if (mode === 'text') {
      const id = `txt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      const defaultW = 190;
      const defaultH = 34;
      const item: AddedTextItem = {
        id,
        page,
        x: Math.max(12, Math.min(pageDims.w - defaultW - 12, px)),
        y: Math.max(12, Math.min(pageDims.h - defaultH - 12, py - defaultH / 2)),
        width: defaultW,
        height: defaultH,
        text: 'New text note',
        fontSize: 14,
        font: 'Helvetica',
        color: activeColor === '#facc15' || activeColor === '#ffffff' ? '#111827' : activeColor,
        bgColor: 'transparent',
        opacity: 1,
      };
      setAddedTexts((prev) => [...prev, item]);
      setSelection({ kind: 'addedText', id });
      setInlineEditingId(id);
      setMode('select');
      return;
    }

    if (mode === 'shape') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setShapeDraft({ startX: px, startY: py, currX: px, currY: py });
      return;
    }

    if (mode === 'ink') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setInkDraft([[px, py]]);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (shapeDraft) {
      const [px, py] = clientToPdf(e.clientX, e.clientY);
      setShapeDraft((d) => (d ? { ...d, currX: px, currY: py } : null));
    } else if (inkDraft) {
      const [px, py] = clientToPdf(e.clientX, e.clientY);
      setInkDraft((pts) => (pts ? [...pts, [px, py]] : null));
    }
  };

  const handleStagePointerUp = () => {
    if (shapeDraft) {
      const dx = shapeDraft.currX - shapeDraft.startX;
      const dy = shapeDraft.currY - shapeDraft.startY;
      const isClickOnly = Math.hypot(dx, dy) < 8;
      const id = `shp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
      let newShape: AddedShapeItem;

      if (shapeKind === 'line' || shapeKind === 'arrow') {
        newShape = {
          id,
          page,
          kind: shapeKind,
          x: shapeDraft.startX,
          y: shapeDraft.startY,
          width: isClickOnly ? 130 : dx,
          height: isClickOnly ? 0 : dy,
          color: activeColor,
          fillColor: activeColor,
          filled: false,
          strokeWidth: 2.5,
          opacity: 1,
        };
      } else {
        const w = isClickOnly ? (shapeKind === 'highlight' ? 180 : 140) : Math.abs(dx);
        const h = isClickOnly ? (shapeKind === 'highlight' ? 22 : 80) : Math.abs(dy);
        const x = isClickOnly
          ? Math.max(10, shapeDraft.startX - w / 2)
          : Math.min(shapeDraft.startX, shapeDraft.currX);
        const y = isClickOnly
          ? Math.max(10, shapeDraft.startY - h / 2)
          : Math.min(shapeDraft.startY, shapeDraft.currY);
        newShape = {
          id,
          page,
          kind: shapeKind,
          x,
          y,
          width: Math.max(16, w),
          height: Math.max(12, h),
          color: shapeKind === 'highlight' ? '#facc15' : activeColor,
          fillColor: shapeKind === 'highlight' ? '#facc15' : activeColor,
          filled: shapeKind === 'highlight',
          strokeWidth: 2,
          opacity: shapeKind === 'highlight' ? 0.38 : 1,
        };
      }

      setAddedShapes((prev) => [...prev, newShape]);
      setSelection({ kind: 'shape', id });
      setShapeDraft(null);
      setMode('select');
    } else if (inkDraft) {
      if (inkDraft.length >= 2) {
        setInkStrokes((prev) => [
          ...prev,
          {
            id: `ink-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            page,
            points: inkDraft,
            color: activeColor,
            strokeWidth: inkStrokeWidth,
          },
        ]);
      }
      setInkDraft(null);
    }
  };

  // Insert uploaded PNG / JPG / WebP image onto the current page
  const handleImageUpload = async (fileObj: File) => {
    setError(null);
    try {
      const url = URL.createObjectURL(fileObj);
      const imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image file'));
        el.src = url;
      });
      const nw = imgEl.naturalWidth || 200;
      const nh = imgEl.naturalHeight || 200;

      // Keep clean JPEGs direct; normalize PNG/WebP/GIF through offscreen canvas so CRCs & profiles are always valid for Rust image-rs
      let bytes: Uint8Array;
      if (fileObj.type === 'image/jpeg') {
        bytes = new Uint8Array(await fileObj.arrayBuffer());
      } else {
        const off = document.createElement('canvas');
        off.width = nw;
        off.height = nh;
        off.getContext('2d')!.drawImage(imgEl, 0, 0);
        const blob = await new Promise<Blob | null>((res) => off.toBlob(res, 'image/png'));
        if (!blob) throw new Error('Failed to encode image as PNG');
        bytes = new Uint8Array(await blob.arrayBuffer());
      }

      const maxW = Math.min(pageDims.w * 0.42, 240);
      const ratio = nw / Math.max(nh, 1);
      const w = maxW;
      const h = Math.max(24, w / ratio);
      const id = `img-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      setAddedImages((prev) => [
        ...prev,
        {
          id,
          page,
          x: Math.max(20, (pageDims.w - w) / 2),
          y: Math.max(20, (pageDims.h - h) / 2),
          width: w,
          height: h,
          naturalWidth: nw,
          naturalHeight: nh,
          bytes,
          previewUrl: url,
          name: fileObj.name,
          opacity: 1,
        },
      ]);
      setSelection({ kind: 'image', id });
      setMode('select');
    } catch (e: any) {
      setError(e?.message || 'Failed to add image');
    }
  };

  // Add a quick element directly from toolbar buttons
  const quickInsertText = () => {
    const id = `txt-${Date.now()}`;
    setAddedTexts((prev) => [
      ...prev,
      {
        id,
        page,
        x: Math.round(pageDims.w * 0.18),
        y: Math.round(pageDims.h * 0.55),
        width: 210,
        height: 36,
        text: 'Editable text box',
        fontSize: 15,
        font: 'Helvetica-Bold',
        color: '#1e3a8a',
        bgColor: 'transparent',
        opacity: 1,
      },
    ]);
    setSelection({ kind: 'addedText', id });
    setInlineEditingId(id);
    setMode('select');
  };

  // Load PDF file or sample
  const handleFilesAdded = async (list: File[]) => {
    const f = list[0];
    if (!f) return;
    setError(null);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(bytes)).page_count;
    } catch {}
    const uploaded: UploadedFile = { id: `${Date.now()}`, name: f.name, bytes, size: bytes.length, pageCount };
    setFile(uploaded);
    onFileChange?.(uploaded);
  };

  const handleLoadSample = async () => {
    setError(null);
    const bytes = await pdfEngine.createSamplePdf(3, false);
    const uploaded: UploadedFile = {
      id: `sample-${Date.now()}`,
      name: 'sample-document.pdf',
      bytes,
      size: bytes.length,
      pageCount: 3,
    };
    setFile(uploaded);
    onFileChange?.(uploaded);
  };

  // Save all edits back into the PDF via Rust WASM
  const totalChanges = useMemo(() => {
    const editedExisting = Object.values(textEdits).filter(
      (t) => t.newText !== t.originalText || Math.abs(t.x - t.origX) > 1 || Math.abs(t.y - t.origY) > 1
    ).length;
    return editedExisting + addedTexts.length + addedShapes.length + addedImages.length + inkStrokes.length;
  }, [textEdits, addedTexts, addedShapes, addedImages, inkStrokes]);

  const handleSavePdf = async () => {
    if (!file) return;
    setSaving(true);
    setError(null);
    try {
      const activeTextEdits = Object.values(textEdits)
        .filter(
          (t) =>
            t.newText !== t.originalText ||
            Math.abs(t.x - t.origX) > 1 ||
            Math.abs(t.y - t.origY) > 1 ||
            t.fontSize !== detectedByPage[t.page]?.find((b) => b.id === t.id)?.fontSize
        )
        .map((t) => ({
          page: t.page,
          orig_x: t.origX,
          orig_y: t.origY,
          orig_width: t.origWidth,
          orig_height: t.origHeight,
          x: t.x,
          baseline_y: t.baselineY,
          original_text: t.originalText,
          new_text: t.newText,
          font_size: t.fontSize,
          font: t.font,
          color: t.color,
          bg_color: t.bgColor,
          erase_original: t.eraseOriginal,
        }));

      const textsPayload = addedTexts.map((t) => ({
        page: t.page,
        x: t.x + 2,
        y: t.y + t.height - t.fontSize * 0.92,
        text: t.text,
        font_size: t.fontSize,
        font: t.font,
        color: t.color,
        bg_color: t.bgColor === 'transparent' ? null : t.bgColor,
        width: t.width,
        height: t.height,
        opacity: t.opacity,
      }));

      const shapesPayload = addedShapes.map((s) => ({
        page: s.page,
        kind: s.kind,
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        color: s.color,
        fill_color: s.fillColor,
        stroke_width: s.strokeWidth,
        filled: s.filled,
        opacity: s.opacity,
      }));

      const imageBuffers: Uint8Array[] = [];
      const imagesPayload = addedImages.map((im) => {
        const idx = imageBuffers.length;
        imageBuffers.push(im.bytes);
        return {
          page: im.page,
          x: im.x,
          y: im.y,
          width: im.width,
          height: im.height,
          image_index: idx,
          opacity: im.opacity,
        };
      });

      const strokesPayload = inkStrokes.map((st) => ({
        page: st.page,
        points: st.points,
        color: st.color,
        stroke_width: st.strokeWidth,
      }));

      const outBytes = await pdfEngine.editPdf(
        file.bytes,
        {
          text_edits: activeTextEdits,
          texts: textsPayload,
          shapes: shapesPayload,
          images: imagesPayload,
          strokes: strokesPayload,
        },
        imageBuffers
      );

      const base = file.name.replace(/\.pdf$/i, '');
      onOutputReady({
        bytes: outBytes,
        filename: `${base}-edited.pdf`,
        mimeType: 'application/pdf',
        message: `Saved ${activeTextEdits.length} text edit(s), ${textsPayload.length} text box(es), ${shapesPayload.length} shape(s), ${imagesPayload.length} image(s), ${strokesPayload.length} ink stroke(s)`,
      });
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  // Load saved output back into the editor so the user can inspect and continue editing
  const continueEditingSaved = () => {
    if (!output || output.mimeType !== 'application/pdf') return;
    setFile({
      id: `edited-${Date.now()}`,
      name: output.filename,
      bytes: output.bytes,
      size: output.bytes.length,
      pageCount: numPages,
    });
  };

  const pageDetectedBlocks = detectedByPage[page] ?? [];
  const pageAddedTexts = addedTexts.filter((t) => t.page === page);
  const pageAddedShapes = addedShapes.filter((s) => s.page === page);
  const pageAddedImages = addedImages.filter((im) => im.page === page);
  const pageInkStrokes = inkStrokes.filter((st) => st.page === page);

  // Selected object lookup for inspector
  const selectedTextEdit = selection?.kind === 'textEdit' ? textEdits[selection.id] ?? null : null;
  const selectedAddedText =
    selection?.kind === 'addedText' ? addedTexts.find((t) => t.id === selection.id) ?? null : null;
  const selectedShape =
    selection?.kind === 'shape' ? addedShapes.find((s) => s.id === selection.id) ?? null : null;
  const selectedImage =
    selection?.kind === 'image' ? addedImages.find((im) => im.id === selection.id) ?? null : null;

  const scaleFactor = cssDims.w / Math.max(pageDims.w, 1);

  if (!file) {
    return (
      <Card padding={6}>
        <VStack gap={4} maxWidth={640} className="mx-auto">
          <VStack gap={1} hAlign="center">
            <Heading level={3}>Interactive Edit PDF Studio</Heading>
            <Text type="supporting" size="sm" color="secondary" justify="center">
              Click any readable text block on your PDF to edit it in-place, or add and freely drag/resize text boxes, shapes, images, and vector ink.
            </Text>
          </VStack>
          <DropZone
            files={[]}
            onFilesAdded={handleFilesAdded}
            onLoadSample={handleLoadSample}
            sampleLabel="Load Sample PDF to Edit"
            label="Drop any PDF here to open the Interactive Studio"
          />
        </VStack>
      </Card>
    );
  }

  return (
    <VStack gap={4}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleImageUpload(f);
          e.target.value = '';
        }}
      />

      {/* Top Studio Action Toolbar */}
      <Card padding={2}>
        <Toolbar
          label="PDF editor tools"
          size="sm"
          startContent={
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <ToggleButton
                label="Select & Edit Text"
                size="sm"
                icon={<MousePointer2 className="w-3.5 h-3.5" />}
                isPressed={mode === 'select'}
                onPressedChange={() => setMode('select')}
              />
              <ToggleButton
                label="Add Text"
                size="sm"
                icon={<Type className="w-3.5 h-3.5" />}
                isPressed={mode === 'text'}
                onPressedChange={() => setMode('text')}
              />
              <ToggleButton
                label="Shapes"
                size="sm"
                icon={<Square className="w-3.5 h-3.5" />}
                isPressed={mode === 'shape'}
                onPressedChange={() => setMode('shape')}
              />
              <Button
                label="Add Image"
                variant="secondary"
                size="sm"
                icon={<ImagePlus className="w-3.5 h-3.5" />}
                onClick={() => imageInputRef.current?.click()}
              />
              <ToggleButton
                label="Ink"
                size="sm"
                icon={<PenTool className="w-3.5 h-3.5" />}
                isPressed={mode === 'ink'}
                onPressedChange={() => setMode('ink')}
              />

              {mode === 'shape' && (
                <HStack gap={1} vAlign="center" className="pl-2 border-l border-border">
                  {(
                    [
                      ['rect', 'Rect', Square],
                      ['ellipse', 'Ellipse', Circle],
                      ['highlight', 'Highlight', Highlighter],
                      ['line', 'Line', Minus],
                      ['arrow', 'Arrow', ArrowUpRight],
                    ] as const
                  ).map(([k, lbl, Icon]) => (
                    <ToggleButton
                      key={k}
                      label={lbl}
                      size="sm"
                      icon={<Icon className="w-3.5 h-3.5" />}
                      isPressed={shapeKind === k}
                      onPressedChange={() => setShapeKind(k)}
                    />
                  ))}
                </HStack>
              )}
            </HStack>
          }
          endContent={
            <HStack gap={2} vAlign="center" wrap="wrap">
              {output?.mimeType === 'application/pdf' && (
                <Button
                  label="Edit Saved Result"
                  variant="secondary"
                  size="sm"
                  onClick={continueEditingSaved}
                />
              )}
              <Button
                label={saving ? 'Saving...' : `Save Edits to PDF (${totalChanges})`}
                variant="primary"
                size="sm"
                isLoading={saving}
                isDisabled={saving || totalChanges === 0}
                icon={<Save className="w-3.5 h-3.5" />}
                onClick={handleSavePdf}
              />
            </HStack>
          }
        />
      </Card>

      {error && <Banner status="error" title="Editor Error" description={error} />}

      {/* Main Studio Grid: Left Inspector + Right Interactive Page Canvas */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left Contextual Inspector */}
        <div className="xl:col-span-4 space-y-4">
          {/* Active File + Quick Actions */}
          <Card padding={3}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center" gap={2}>
                <VStack gap={0} className="min-w-0">
                  <Text size="xsm" weight="semibold" maxLines={1}>
                    {file.name}
                  </Text>
                  <Text type="supporting" size="2xs" color="secondary">
                    Page {page} of {numPages || 1} · {pageDetectedBlocks.length} editable text block(s)
                  </Text>
                </VStack>
                <Button
                  label="Change PDF"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setFile(null);
                    onFileChange?.(null);
                  }}
                />
              </HStack>

              <HStack hAlign="between" vAlign="center">
                <Switch
                  label="Highlight editable PDF text"
                  size="sm"
                  value={showTextGuides}
                  onChange={setShowTextGuides}
                />
              </HStack>

              <HStack gap={1.5} wrap="wrap">
                <Button
                  label="+ Text Box"
                  variant="secondary"
                  size="sm"
                  icon={<Type className="w-3.5 h-3.5" />}
                  onClick={quickInsertText}
                />
                <Button
                  label="+ Image"
                  variant="secondary"
                  size="sm"
                  icon={<ImagePlus className="w-3.5 h-3.5" />}
                  onClick={() => imageInputRef.current?.click()}
                />
                {pageInkStrokes.length > 0 && (
                  <Button
                    label="Undo Ink"
                    variant="ghost"
                    size="sm"
                    icon={<Undo2 className="w-3.5 h-3.5" />}
                    onClick={() =>
                      setInkStrokes((prev) => {
                        const idx = [...prev].reverse().findIndex((s) => s.page === page);
                        if (idx === -1) return prev;
                        const realIdx = prev.length - 1 - idx;
                        return prev.filter((_, i) => i !== realIdx);
                      })
                    }
                  />
                )}
              </HStack>
            </VStack>
          </Card>

          {/* Contextual Properties Card for Selected Element */}
          {selectedTextEdit && (
            <Card padding={4}>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <HStack gap={2} vAlign="center">
                    <Badge variant="blue" label="Existing PDF Text" />
                  </HStack>
                  <HStack gap={1}>
                    <Button
                      label="Revert"
                      variant="ghost"
                      size="sm"
                      icon={<RotateCcw className="w-3.5 h-3.5" />}
                      onClick={() => {
                        setTextEdits((prev) => {
                          const next = { ...prev };
                          delete next[selectedTextEdit.id];
                          return next;
                        });
                        setSelection(null);
                        setInlineEditingId(null);
                      }}
                    />
                    <Button
                      label="Erase"
                      variant="destructive"
                      size="sm"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={() =>
                        setTextEdits((prev) => ({
                          ...prev,
                          [selectedTextEdit.id]: { ...selectedTextEdit, newText: '' },
                        }))
                      }
                    />
                  </HStack>
                </HStack>

                <TextArea
                  label="Text Content"
                  size="sm"
                  rows={3}
                  value={selectedTextEdit.newText}
                  onChange={(val) =>
                    setTextEdits((prev) => ({
                      ...prev,
                      [selectedTextEdit.id]: { ...selectedTextEdit, newText: val },
                    }))
                  }
                  placeholder="Leave empty to erase this text from the PDF"
                />

                <div className="grid grid-cols-2 gap-2">
                  <Selector
                    label="Font"
                    size="sm"
                    options={FONT_OPTIONS}
                    value={selectedTextEdit.font}
                    onChange={(val) =>
                      val &&
                      setTextEdits((prev) => ({
                        ...prev,
                        [selectedTextEdit.id]: { ...selectedTextEdit, font: val },
                      }))
                    }
                  />
                  <NumberInput
                    label="Font Size (pt)"
                    size="sm"
                    min={5}
                    max={120}
                    step={0.5}
                    value={selectedTextEdit.fontSize}
                    onChange={(val) =>
                      setTextEdits((prev) => ({
                        ...prev,
                        [selectedTextEdit.id]: { ...selectedTextEdit, fontSize: val },
                      }))
                    }
                  />
                </div>

                <VStack gap={1.5}>
                  <Text size="xsm" weight="medium" color="secondary">
                    Text Color &amp; Background Patch
                  </Text>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                      Ink
                      <input
                        type="color"
                        value={selectedTextEdit.color}
                        onChange={(e) =>
                          setTextEdits((prev) => ({
                            ...prev,
                            [selectedTextEdit.id]: { ...selectedTextEdit, color: e.target.value },
                          }))
                        }
                        className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                      Bg Cover
                      <input
                        type="color"
                        value={
                          selectedTextEdit.bgColor === 'transparent'
                            ? '#ffffff'
                            : selectedTextEdit.bgColor
                        }
                        onChange={(e) =>
                          setTextEdits((prev) => ({
                            ...prev,
                            [selectedTextEdit.id]: { ...selectedTextEdit, bgColor: e.target.value },
                          }))
                        }
                        className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                      />
                    </label>
                  </HStack>
                </VStack>

                <Text type="supporting" size="2xs" color="secondary">
                  Original: &ldquo;{selectedTextEdit.originalText}&rdquo;. Drag the top handle on the page to reposition this block.
                </Text>
              </VStack>
            </Card>
          )}

          {selectedAddedText && (
            <Card padding={4}>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <Badge variant="purple" label="Added Text Box" />
                  <HStack gap={1}>
                    <IconButton
                      label="Duplicate text box"
                      variant="ghost"
                      size="sm"
                      icon={<Copy className="w-3.5 h-3.5" />}
                      onClick={() => {
                        const dupId = `txt-${Date.now()}`;
                        setAddedTexts((prev) => [
                          ...prev,
                          { ...selectedAddedText, id: dupId, x: selectedAddedText.x + 18, y: Math.max(10, selectedAddedText.y - 18) },
                        ]);
                        setSelection({ kind: 'addedText', id: dupId });
                      }}
                    />
                    <IconButton
                      label="Delete text box"
                      variant="destructive"
                      size="sm"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={() => {
                        setAddedTexts((prev) => prev.filter((t) => t.id !== selectedAddedText.id));
                        setSelection(null);
                      }}
                    />
                  </HStack>
                </HStack>

                <TextArea
                  label="Text"
                  size="sm"
                  rows={3}
                  value={selectedAddedText.text}
                  onChange={(val) =>
                    setAddedTexts((prev) =>
                      prev.map((t) => (t.id === selectedAddedText.id ? { ...t, text: val } : t))
                    )
                  }
                />

                <div className="grid grid-cols-2 gap-2">
                  <Selector
                    label="Font"
                    size="sm"
                    options={FONT_OPTIONS}
                    value={selectedAddedText.font}
                    onChange={(val) =>
                      val &&
                      setAddedTexts((prev) =>
                        prev.map((t) => (t.id === selectedAddedText.id ? { ...t, font: val } : t))
                      )
                    }
                  />
                  <NumberInput
                    label="Size (pt)"
                    size="sm"
                    min={6}
                    max={144}
                    step={1}
                    value={selectedAddedText.fontSize}
                    onChange={(val) =>
                      setAddedTexts((prev) =>
                        prev.map((t) => (t.id === selectedAddedText.id ? { ...t, fontSize: val } : t))
                      )
                    }
                  />
                </div>

                <HStack gap={2} vAlign="center" wrap="wrap">
                  <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                    Text Color
                    <input
                      type="color"
                      value={selectedAddedText.color}
                      onChange={(e) =>
                        setAddedTexts((prev) =>
                          prev.map((t) =>
                            t.id === selectedAddedText.id ? { ...t, color: e.target.value } : t
                          )
                        )
                      }
                      className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                    />
                  </label>
                  <Switch
                    label="Background Fill"
                    size="sm"
                    value={selectedAddedText.bgColor !== 'transparent'}
                    onChange={(on) =>
                      setAddedTexts((prev) =>
                        prev.map((t) =>
                          t.id === selectedAddedText.id
                            ? { ...t, bgColor: on ? '#fef9c3' : 'transparent' }
                            : t
                        )
                      )
                    }
                  />
                  {selectedAddedText.bgColor !== 'transparent' && (
                    <input
                      type="color"
                      value={selectedAddedText.bgColor}
                      onChange={(e) =>
                        setAddedTexts((prev) =>
                          prev.map((t) =>
                            t.id === selectedAddedText.id ? { ...t, bgColor: e.target.value } : t
                          )
                        )
                      }
                      className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                    />
                  )}
                </HStack>
              </VStack>
            </Card>
          )}

          {selectedShape && (
            <Card padding={4}>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <Badge variant="orange" label={`Shape: ${selectedShape.kind}`} />
                  <HStack gap={1}>
                    <IconButton
                      label="Duplicate shape"
                      variant="ghost"
                      size="sm"
                      icon={<Copy className="w-3.5 h-3.5" />}
                      onClick={() => {
                        const dupId = `shp-${Date.now()}`;
                        setAddedShapes((prev) => [
                          ...prev,
                          { ...selectedShape, id: dupId, x: selectedShape.x + 16, y: Math.max(10, selectedShape.y - 16) },
                        ]);
                        setSelection({ kind: 'shape', id: dupId });
                      }}
                    />
                    <IconButton
                      label="Delete shape"
                      variant="destructive"
                      size="sm"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={() => {
                        setAddedShapes((prev) => prev.filter((s) => s.id !== selectedShape.id));
                        setSelection(null);
                      }}
                    />
                  </HStack>
                </HStack>

                <HStack gap={3} vAlign="center" wrap="wrap">
                  <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                    Stroke
                    <input
                      type="color"
                      value={selectedShape.color}
                      onChange={(e) =>
                        setAddedShapes((prev) =>
                          prev.map((s) =>
                            s.id === selectedShape.id ? { ...s, color: e.target.value } : s
                          )
                        )
                      }
                      className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                    />
                  </label>

                  {(selectedShape.kind === 'rect' || selectedShape.kind === 'ellipse') && (
                    <>
                      <Switch
                        label="Filled"
                        size="sm"
                        value={selectedShape.filled}
                        onChange={(filled) =>
                          setAddedShapes((prev) =>
                            prev.map((s) => (s.id === selectedShape.id ? { ...s, filled } : s))
                          )
                        }
                      />
                      {selectedShape.filled && (
                        <label className="inline-flex items-center gap-1.5 text-xs text-secondary">
                          Fill
                          <input
                            type="color"
                            value={selectedShape.fillColor}
                            onChange={(e) =>
                              setAddedShapes((prev) =>
                                prev.map((s) =>
                                  s.id === selectedShape.id
                                    ? { ...s, fillColor: e.target.value }
                                    : s
                                )
                              )
                            }
                            className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                          />
                        </label>
                      )}
                    </>
                  )}
                </HStack>

                {selectedShape.kind !== 'highlight' && (
                  <NumberInput
                    label="Stroke Width (pt)"
                    size="sm"
                    min={0.5}
                    max={20}
                    step={0.5}
                    value={selectedShape.strokeWidth}
                    onChange={(val) =>
                      setAddedShapes((prev) =>
                        prev.map((s) =>
                          s.id === selectedShape.id ? { ...s, strokeWidth: val } : s
                        )
                      )
                    }
                  />
                )}

                <Slider
                  label={`Opacity (${Math.round(selectedShape.opacity * 100)}%)`}
                  min={10}
                  max={100}
                  step={5}
                  value={Math.round(selectedShape.opacity * 100)}
                  onChange={(val: number | [number, number]) => {
                    const pct = Array.isArray(val) ? val[0] : val;
                    setAddedShapes((prev) =>
                      prev.map((s) =>
                        s.id === selectedShape.id ? { ...s, opacity: pct / 100 } : s
                      )
                    );
                  }}
                />
              </VStack>
            </Card>
          )}

          {selectedImage && (
            <Card padding={4}>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <Badge variant="green" label="Embedded Image" />
                  <IconButton
                    label="Delete image"
                    variant="destructive"
                    size="sm"
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    onClick={() => {
                      URL.revokeObjectURL(selectedImage.previewUrl);
                      setAddedImages((prev) => prev.filter((im) => im.id !== selectedImage.id));
                      setSelection(null);
                    }}
                  />
                </HStack>
                <Text size="xsm" weight="medium" maxLines={1}>
                  {selectedImage.name} ({selectedImage.naturalWidth}×{selectedImage.naturalHeight}px)
                </Text>
                <div className="grid grid-cols-2 gap-2">
                  <NumberInput
                    label="Width (pt)"
                    size="sm"
                    min={16}
                    max={Math.round(pageDims.w)}
                    value={Math.round(selectedImage.width)}
                    onChange={(val) =>
                      setAddedImages((prev) =>
                        prev.map((im) => (im.id === selectedImage.id ? { ...im, width: val } : im))
                      )
                    }
                  />
                  <NumberInput
                    label="Height (pt)"
                    size="sm"
                    min={16}
                    max={Math.round(pageDims.h)}
                    value={Math.round(selectedImage.height)}
                    onChange={(val) =>
                      setAddedImages((prev) =>
                        prev.map((im) => (im.id === selectedImage.id ? { ...im, height: val } : im))
                      )
                    }
                  />
                </div>
                <Slider
                  label={`Opacity (${Math.round(selectedImage.opacity * 100)}%)`}
                  min={10}
                  max={100}
                  step={5}
                  value={Math.round(selectedImage.opacity * 100)}
                  onChange={(val: number | [number, number]) => {
                    const pct = Array.isArray(val) ? val[0] : val;
                    setAddedImages((prev) =>
                      prev.map((im) =>
                        im.id === selectedImage.id ? { ...im, opacity: pct / 100 } : im
                      )
                    );
                  }}
                />
              </VStack>
            </Card>
          )}

          {/* Color & Pen Swatches when drawing shapes / ink / nothing selected */}
          <Card padding={3}>
            <VStack gap={2}>
              <Text size="xsm" weight="semibold">
                Active Color {mode === 'ink' ? '& Pen Size' : ''}
              </Text>
              <HStack gap={1.5} wrap="wrap" vAlign="center">
                {QUICK_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setActiveColor(hex)}
                    style={{ backgroundColor: hex }}
                    className={`w-6 h-6 rounded-full border-2 cursor-pointer transition-transform ${
                      activeColor === hex ? 'border-primary scale-115' : 'border-border'
                    }`}
                    title={hex}
                  />
                ))}
                <input
                  type="color"
                  value={activeColor}
                  onChange={(e) => setActiveColor(e.target.value)}
                  className="w-7 h-7 rounded-sm border border-border cursor-pointer"
                />
              </HStack>
              {mode === 'ink' && (
                <Slider
                  label={`Pen Width (${inkStrokeWidth.toFixed(1)}pt)`}
                  min={1}
                  max={10}
                  step={0.5}
                  value={inkStrokeWidth}
                  onChange={(val: number | [number, number]) => setInkStrokeWidth(Array.isArray(val) ? val[0] : val)}
                />
              )}
            </VStack>
          </Card>

          {/* Detected Existing Text Blocks List on Current Page */}
          <Card padding={3}>
            <VStack gap={2}>
              <HStack hAlign="between" vAlign="center">
                <Text size="xsm" weight="semibold">
                  Readable Text on Page {page}
                </Text>
                <Badge variant="neutral" label={String(pageDetectedBlocks.length)} />
              </HStack>
              {pageDetectedBlocks.length === 0 ? (
                <Text type="supporting" size="xsm" color="secondary">
                  No readable text runs detected on this page (it may be scanned/image-only). You can still add new text, shapes, images, or ink anywhere!
                </Text>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-border border border-border rounded-md">
                  {pageDetectedBlocks.map((b) => {
                    const edited = textEdits[b.id];
                    const isSelected = selection?.kind === 'textEdit' && selection.id === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => activateExistingText(b)}
                        className={`w-full text-left px-2.5 py-2 text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-blue-subtle text-blue-vivid'
                            : 'bg-surface hover:bg-muted/70 text-primary'
                        }`}
                      >
                        <span className="truncate flex-1">
                          {edited
                            ? edited.newText.trim() || '(Erased)'
                            : b.originalText}
                        </span>
                        {edited && <Badge variant="blue" label="Edited" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </VStack>
          </Card>
        </div>

        {/* Right Interactive PDF Page Canvas */}
        <div className="xl:col-span-8">
          <div className="flex flex-col rounded-lg border border-border bg-muted/60 overflow-hidden">
            {/* Page Navigation & Zoom Bar */}
            <div className="bg-surface px-2">
              <Toolbar
                label="Canvas viewport controls"
                size="sm"
                dividers={['bottom']}
                startContent={
                  <HStack gap={2} vAlign="center">
                    <Badge
                      variant={mode === 'select' ? 'blue' : mode === 'ink' ? 'pink' : 'purple'}
                      label={
                        mode === 'select'
                          ? 'Click text to edit · Drag objects to move'
                          : mode === 'text'
                          ? 'Click anywhere on page to add text'
                          : mode === 'shape'
                          ? `Drag on page to draw ${shapeKind}`
                          : 'Draw freehand vector ink on page'
                      }
                    />
                  </HStack>
                }
                endContent={
                  <HStack gap={1} vAlign="center">
                    <IconButton
                      label="Zoom out"
                      variant="ghost"
                      size="sm"
                      icon={<ZoomOut className="w-3.5 h-3.5" />}
                      onClick={() => setScale((s) => Math.max(0.65, +(s - 0.15).toFixed(2)))}
                    />
                    <Text type="code" size="xsm" color="secondary" hasTabularNumbers>
                      {Math.round(scale * 100)}%
                    </Text>
                    <IconButton
                      label="Zoom in"
                      variant="ghost"
                      size="sm"
                      icon={<ZoomIn className="w-3.5 h-3.5" />}
                      onClick={() => setScale((s) => Math.min(1.6, +(s + 0.15).toFixed(2)))}
                    />
                    <Divider orientation="vertical" />
                    <IconButton
                      label="Previous page"
                      variant="ghost"
                      size="sm"
                      isDisabled={page <= 1}
                      icon={<ChevronLeft className="w-4 h-4" />}
                      onClick={() => {
                        setPage((p) => Math.max(1, p - 1));
                        setSelection(null);
                        setInlineEditingId(null);
                      }}
                    />
                    <Text type="code" size="xsm" hasTabularNumbers>
                      {page} / {numPages || 1}
                    </Text>
                    <IconButton
                      label="Next page"
                      variant="ghost"
                      size="sm"
                      isDisabled={page >= numPages}
                      icon={<ChevronRight className="w-4 h-4" />}
                      onClick={() => {
                        setPage((p) => Math.min(numPages || 1, p + 1));
                        setSelection(null);
                        setInlineEditingId(null);
                      }}
                    />
                  </HStack>
                }
              />
            </div>

            {/* Interactive Canvas Stage */}
            <div className="relative overflow-auto p-6 flex items-start justify-center min-h-[620px]">
              {loadingPdf && (
                <div className="absolute inset-0 flex items-center justify-center bg-surface/75 z-30">
                  <Spinner size="lg" label="Loading PDF page..." />
                </div>
              )}

              <div
                ref={stageRef}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                style={{ width: cssDims.w, height: cssDims.h }}
                className={`relative bg-white shadow-lg select-none shrink-0 ${
                  mode === 'select'
                    ? 'cursor-default'
                    : mode === 'text'
                    ? 'cursor-text'
                    : 'cursor-crosshair'
                }`}
              >
                {/* Base PDF Page Canvas */}
                <canvas ref={canvasRef} className="block pointer-events-none" />

                {/* Layer 1: Existing PDF Text Blocks (click to activate & edit in-place!) */}
                {pageDetectedBlocks.map((block) => {
                  const edited = textEdits[block.id];
                  const origCss = pdfRectToCss(
                    block.origX,
                    block.origY,
                    block.origWidth,
                    block.origHeight
                  );

                  if (!edited) {
                    if (mode !== 'select') return null;
                    return (
                      <div
                        key={block.id}
                        role="button"
                        tabIndex={0}
                        title={`Click to edit: "${block.originalText}"`}
                        onClick={(e) => {
                          e.stopPropagation();
                          activateExistingText(block);
                        }}
                        style={{
                          left: origCss.left - 2,
                          top: origCss.top - 2,
                          width: origCss.width + 4,
                          height: origCss.height + 4,
                        }}
                        className={`absolute rounded-xs transition-all cursor-text ${
                          showTextGuides
                            ? 'border border-dashed border-blue-500/35 hover:border-blue-600 hover:bg-blue-500/12'
                            : 'hover:border hover:border-dashed hover:border-blue-600 hover:bg-blue-500/10'
                        }`}
                      />
                    );
                  }

                  // Edited existing text block: mask original location + render editable new text at (edited.x, edited.y)
                  const isSelected = selection?.kind === 'textEdit' && selection.id === block.id;
                  const isInline = inlineEditingId === block.id;
                  const curCss = pdfRectToCss(
                    edited.x,
                    edited.y,
                    Math.max(edited.origWidth, 60),
                    edited.origHeight
                  );
                  const moved =
                    Math.abs(edited.x - edited.origX) > 1 || Math.abs(edited.y - edited.origY) > 1;

                  return (
                    <React.Fragment key={block.id}>
                      {/* Cover original position so user sees clean live WYSIWYG replacement */}
                      <div
                        style={{
                          left: origCss.left - 2,
                          top: origCss.top - 2,
                          width: origCss.width + 5,
                          height: origCss.height + 5,
                          backgroundColor:
                            edited.bgColor === 'transparent' ? '#ffffff' : edited.bgColor,
                        }}
                        className="absolute pointer-events-none"
                      />
                      {/* Active Replacement Block (clickable to edit, draggable via handle/border!) */}
                      <div
                        style={{
                          left: curCss.left - 2,
                          top: curCss.top - 2,
                          minWidth: Math.max(curCss.width + 8, 48),
                          minHeight: curCss.height + 4,
                          backgroundColor: moved
                            ? 'transparent'
                            : edited.bgColor === 'transparent'
                            ? '#ffffff'
                            : edited.bgColor,
                        }}
                        onPointerDown={(e) => {
                          if (isInline && (e.target as HTMLElement).tagName === 'TEXTAREA') {
                            e.stopPropagation();
                            return;
                          }
                          startDrag(
                            e,
                            'move',
                            'textEdit',
                            block.id,
                            edited.x,
                            edited.y,
                            edited.origWidth,
                            edited.origHeight
                          );
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setSelection({ kind: 'textEdit', id: block.id });
                          setInlineEditingId(block.id);
                        }}
                        className={`absolute z-10 cursor-move rounded-xs ${
                          isSelected
                            ? 'ring-2 ring-blue-600 shadow-sm'
                            : 'ring-1 ring-blue-400/60 hover:ring-blue-600'
                        }`}
                      >
                        {isSelected && (
                          <div
                            onPointerDown={(e) =>
                              startDrag(
                                e,
                                'move',
                                'textEdit',
                                block.id,
                                edited.x,
                                edited.y,
                                edited.origWidth,
                                edited.origHeight
                              )
                            }
                            className="absolute -top-6 left-0 flex items-center gap-1 px-1.5 py-0.5 rounded-t bg-blue-600 text-white text-[10px] font-semibold cursor-move whitespace-nowrap shadow-xs"
                          >
                            <Move className="w-3 h-3" /> Drag to move
                          </div>
                        )}
                        {isInline ? (
                          <textarea
                            autoFocus
                            value={edited.newText}
                            onChange={(e) =>
                              setTextEdits((prev) => ({
                                ...prev,
                                [block.id]: { ...edited, newText: e.target.value },
                              }))
                            }
                            onBlur={() => setInlineEditingId(null)}
                            rows={Math.max(1, edited.newText.split('\n').length)}
                            style={{
                              ...cssFontStyle(edited.font),
                              fontSize: `${edited.fontSize * scaleFactor}px`,
                              lineHeight: 1.25,
                              color: edited.color,
                              minWidth: Math.max(curCss.width + 24, 140),
                            }}
                            className="w-full bg-transparent outline-none resize-none p-0 m-0 overflow-hidden"
                          />
                        ) : (
                          <div
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelection({ kind: 'textEdit', id: block.id });
                              setInlineEditingId(block.id);
                            }}
                            style={{
                              ...cssFontStyle(edited.font),
                              fontSize: `${edited.fontSize * scaleFactor}px`,
                              lineHeight: 1.25,
                              color: edited.color,
                            }}
                            className="whitespace-pre-wrap px-0.5"
                          >
                            {edited.newText || (
                              <span className="text-[10px] italic text-rose-500 bg-rose-50 px-1 rounded">
                                [Erased]
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </React.Fragment>
                  );
                })}

                {/* Layer 2: Embedded Images (freely draggable & corner-resizable) */}
                {pageAddedImages.map((im) => {
                  const css = pdfRectToCss(im.x, im.y, im.width, im.height);
                  const isSelected = selection?.kind === 'image' && selection.id === im.id;
                  return (
                    <div
                      key={im.id}
                      style={{
                        left: css.left,
                        top: css.top,
                        width: css.width,
                        height: css.height,
                        opacity: im.opacity,
                      }}
                      onPointerDown={(e) =>
                        startDrag(e, 'move', 'image', im.id, im.x, im.y, im.width, im.height)
                      }
                      className={`absolute z-15 cursor-move ${
                        isSelected ? 'ring-2 ring-blue-600' : 'hover:ring-1 hover:ring-blue-400'
                      }`}
                    >
                      <img
                        src={im.previewUrl}
                        alt={im.name}
                        draggable={false}
                        className="w-full h-full object-fill pointer-events-none block"
                      />
                      {isSelected &&
                        (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                          <div
                            key={corner}
                            onPointerDown={(e) =>
                              startDrag(
                                e,
                                'resize',
                                'image',
                                im.id,
                                im.x,
                                im.y,
                                im.width,
                                im.height,
                                corner
                              )
                            }
                            className={`absolute w-3 h-3 bg-white border-2 border-blue-600 rounded-full ${
                              corner === 'nw'
                                ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                                : corner === 'ne'
                                ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                                : corner === 'sw'
                                ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                                : '-bottom-1.5 -right-1.5 cursor-nwse-resize'
                            }`}
                          />
                        ))}
                    </div>
                  );
                })}

                {/* Layer 3: SVG Vector Layer for Shapes + Ink Strokes + Live Drafts */}
                <svg
                  width={cssDims.w}
                  height={cssDims.h}
                  className="absolute inset-0 pointer-events-none z-20 overflow-visible"
                >
                  {/* Existing Ink Strokes */}
                  {pageInkStrokes.map((st) => {
                    if (st.points.length < 2) return null;
                    const pts = st.points
                      .map(([x, y]) => pdfPointToCss(x, y).join(','))
                      .join(' ');
                    return (
                      <polyline
                        key={st.id}
                        points={pts}
                        fill="none"
                        stroke={st.color}
                        strokeWidth={st.strokeWidth * scaleFactor}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  })}

                  {/* Active Ink Draft */}
                  {inkDraft && inkDraft.length >= 2 && (
                    <polyline
                      points={inkDraft.map(([x, y]) => pdfPointToCss(x, y).join(',')).join(' ')}
                      fill="none"
                      stroke={activeColor}
                      strokeWidth={inkStrokeWidth * scaleFactor}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}

                  {/* Line & Arrow Shapes */}
                  {pageAddedShapes
                    .filter((s) => s.kind === 'line' || s.kind === 'arrow')
                    .map((s) => {
                      const [x1, y1] = pdfPointToCss(s.x, s.y);
                      const [x2, y2] = pdfPointToCss(s.x + s.width, s.y + s.height);
                      const sw = s.strokeWidth * scaleFactor;
                      const dx = x2 - x1;
                      const dy = y2 - y1;
                      const len = Math.hypot(dx, dy) || 1;
                      const ux = dx / len;
                      const uy = dy / len;
                      const headLen = Math.min(Math.max(sw * 4.5, 10), len * 0.45);
                      const headW = headLen * 0.55;
                      const bx = x2 - ux * headLen;
                      const by = y2 - uy * headLen;
                      const px = -uy * headW;
                      const py = ux * headW;
                      return (
                        <g key={s.id} opacity={s.opacity}>
                          <line
                            x1={x1}
                            y1={y1}
                            x2={s.kind === 'arrow' ? bx : x2}
                            y2={s.kind === 'arrow' ? by : y2}
                            stroke={s.color}
                            strokeWidth={sw}
                            strokeLinecap="round"
                          />
                          {s.kind === 'arrow' && (
                            <polygon
                              points={`${x2},${y2} ${bx + px},${by + py} ${bx - px},${by - py}`}
                              fill={s.color}
                            />
                          )}
                        </g>
                      );
                    })}

                  {/* Live Shape Draft */}
                  {shapeDraft &&
                    (() => {
                      const [x1, y1] = pdfPointToCss(shapeDraft.startX, shapeDraft.startY);
                      const [x2, y2] = pdfPointToCss(shapeDraft.currX, shapeDraft.currY);
                      if (shapeKind === 'line' || shapeKind === 'arrow') {
                        return (
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={activeColor}
                            strokeWidth={2.5}
                            strokeDasharray="4 3"
                          />
                        );
                      }
                      const rx = Math.min(x1, x2);
                      const ry = Math.min(y1, y2);
                      const rw = Math.abs(x2 - x1);
                      const rh = Math.abs(y2 - y1);
                      if (shapeKind === 'ellipse') {
                        return (
                          <ellipse
                            cx={rx + rw / 2}
                            cy={ry + rh / 2}
                            rx={rw / 2}
                            ry={rh / 2}
                            fill="none"
                            stroke={activeColor}
                            strokeWidth={2}
                            strokeDasharray="4 3"
                          />
                        );
                      }
                      return (
                        <rect
                          x={rx}
                          y={ry}
                          width={rw}
                          height={rh}
                          fill={shapeKind === 'highlight' ? 'rgba(250, 204, 21, 0.35)' : 'none'}
                          stroke={shapeKind === 'highlight' ? '#eab308' : activeColor}
                          strokeWidth={2}
                          strokeDasharray="4 3"
                        />
                      );
                    })()}
                </svg>

                {/* Layer 4: Interactive Hitboxes & Handles for Shapes */}
                {pageAddedShapes.map((s) => {
                  const isSelected = selection?.kind === 'shape' && selection.id === s.id;
                  if (s.kind === 'line' || s.kind === 'arrow') {
                    const [x1, y1] = pdfPointToCss(s.x, s.y);
                    const [x2, y2] = pdfPointToCss(s.x + s.width, s.y + s.height);
                    const minX = Math.min(x1, x2) - 8;
                    const minY = Math.min(y1, y2) - 8;
                    const boxW = Math.max(Math.abs(x2 - x1) + 16, 18);
                    const boxH = Math.max(Math.abs(y2 - y1) + 16, 18);
                    return (
                      <React.Fragment key={s.id}>
                        <div
                          style={{ left: minX, top: minY, width: boxW, height: boxH }}
                          onPointerDown={(e) =>
                            startDrag(e, 'move', 'shape', s.id, s.x, s.y, s.width, s.height)
                          }
                          className={`absolute z-22 cursor-move ${
                            isSelected ? 'ring-1 ring-dashed ring-blue-500' : ''
                          }`}
                        />
                        {isSelected && (
                          <>
                            <div
                              style={{ left: x1 - 6, top: y1 - 6 }}
                              onPointerDown={(e) =>
                                startDrag(
                                  e,
                                  'endpoint',
                                  'shape',
                                  s.id,
                                  s.x,
                                  s.y,
                                  s.width,
                                  s.height,
                                  'start'
                                )
                              }
                              className="absolute z-25 w-3 h-3 rounded-full bg-white border-2 border-blue-600 cursor-grab"
                            />
                            <div
                              style={{ left: x2 - 6, top: y2 - 6 }}
                              onPointerDown={(e) =>
                                startDrag(
                                  e,
                                  'endpoint',
                                  'shape',
                                  s.id,
                                  s.x,
                                  s.y,
                                  s.width,
                                  s.height,
                                  'end'
                                )
                              }
                              className="absolute z-25 w-3 h-3 rounded-full bg-white border-2 border-blue-600 cursor-grab"
                            />
                          </>
                        )}
                      </React.Fragment>
                    );
                  }

                  const css = pdfRectToCss(s.x, s.y, s.width, s.height);
                  return (
                    <div
                      key={s.id}
                      style={{
                        left: css.left,
                        top: css.top,
                        width: css.width,
                        height: css.height,
                        opacity: s.opacity,
                        borderRadius: s.kind === 'ellipse' ? '9999px' : '0px',
                        backgroundColor:
                          s.kind === 'highlight'
                            ? s.color
                            : s.filled
                            ? s.fillColor
                            : 'transparent',
                        border:
                          s.kind === 'highlight'
                            ? 'none'
                            : `${Math.max(1, s.strokeWidth * scaleFactor)}px solid ${s.color}`,
                      }}
                      onPointerDown={(e) =>
                        startDrag(e, 'move', 'shape', s.id, s.x, s.y, s.width, s.height)
                      }
                      className={`absolute z-22 cursor-move ${
                        isSelected ? 'ring-2 ring-blue-600 ring-offset-1' : 'hover:ring-1 hover:ring-blue-400'
                      }`}
                    >
                      {isSelected &&
                        (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                          <div
                            key={corner}
                            onPointerDown={(e) =>
                              startDrag(
                                e,
                                'resize',
                                'shape',
                                s.id,
                                s.x,
                                s.y,
                                s.width,
                                s.height,
                                corner
                              )
                            }
                            className={`absolute w-3 h-3 bg-white border-2 border-blue-600 rounded-full ${
                              corner === 'nw'
                                ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                                : corner === 'ne'
                                ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                                : corner === 'sw'
                                ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                                : '-bottom-1.5 -right-1.5 cursor-nwse-resize'
                            }`}
                          />
                        ))}
                    </div>
                  );
                })}

                {/* Layer 5: Added Free-Positioned Text Boxes */}
                {pageAddedTexts.map((t) => {
                  const css = pdfRectToCss(t.x, t.y, t.width, t.height);
                  const isSelected = selection?.kind === 'addedText' && selection.id === t.id;
                  const isInline = inlineEditingId === t.id;
                  return (
                    <div
                      key={t.id}
                      style={{
                        left: css.left,
                        top: css.top,
                        width: css.width,
                        minHeight: css.height,
                        backgroundColor:
                          t.bgColor === 'transparent' ? 'transparent' : t.bgColor,
                      }}
                      onPointerDown={(e) => {
                        if (isInline && (e.target as HTMLElement).tagName === 'TEXTAREA') {
                          e.stopPropagation();
                          return;
                        }
                        startDrag(e, 'move', 'addedText', t.id, t.x, t.y, t.width, t.height);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: 'addedText', id: t.id });
                        setInlineEditingId(t.id);
                      }}
                      className={`absolute z-25 cursor-move rounded-xs px-1 ${
                        isSelected
                          ? 'ring-2 ring-blue-600'
                          : 'ring-1 ring-dashed ring-blue-400/50 hover:ring-blue-600'
                      }`}
                    >
                      {isSelected && (
                        <div
                          onPointerDown={(e) =>
                            startDrag(e, 'move', 'addedText', t.id, t.x, t.y, t.width, t.height)
                          }
                          className="absolute -top-6 left-0 flex items-center gap-1 px-1.5 py-0.5 rounded-t bg-blue-600 text-white text-[10px] font-semibold cursor-move whitespace-nowrap"
                        >
                          <Move className="w-3 h-3" /> Move
                        </div>
                      )}
                      {isInline ? (
                        <textarea
                          autoFocus
                          value={t.text}
                          onChange={(e) =>
                            setAddedTexts((prev) =>
                              prev.map((x) => (x.id === t.id ? { ...x, text: e.target.value } : x))
                            )
                          }
                          onBlur={() => setInlineEditingId(null)}
                          rows={Math.max(1, t.text.split('\n').length)}
                          style={{
                            ...cssFontStyle(t.font),
                            fontSize: `${t.fontSize * scaleFactor}px`,
                            lineHeight: 1.25,
                            color: t.color,
                          }}
                          className="w-full bg-transparent outline-none resize-none p-0 m-0"
                        />
                      ) : (
                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelection({ kind: 'addedText', id: t.id });
                            setInlineEditingId(t.id);
                          }}
                          style={{
                            ...cssFontStyle(t.font),
                            fontSize: `${t.fontSize * scaleFactor}px`,
                            lineHeight: 1.25,
                            color: t.color,
                          }}
                          className="whitespace-pre-wrap break-words"
                        >
                          {t.text || 'Empty text'}
                        </div>
                      )}
                      {isSelected &&
                        (['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                          <div
                            key={corner}
                            onPointerDown={(e) =>
                              startDrag(
                                e,
                                'resize',
                                'addedText',
                                t.id,
                                t.x,
                                t.y,
                                t.width,
                                t.height,
                                corner
                              )
                            }
                            className={`absolute w-3 h-3 bg-white border-2 border-blue-600 rounded-full ${
                              corner === 'nw'
                                ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                                : corner === 'ne'
                                ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                                : corner === 'sw'
                                ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                                : '-bottom-1.5 -right-1.5 cursor-nwse-resize'
                            }`}
                          />
                        ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </VStack>
  );
}
