import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Text } from '@astryxdesign/core/Text';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Banner } from '@astryxdesign/core/Banner';
import { HStack } from '@astryxdesign/core/Stack';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export interface PdfOverlayRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  label?: string;
}

interface PdfPreviewProps {
  bytes: Uint8Array | null;
  title?: string;
  heightClass?: string;
  overlayRects?: PdfOverlayRect[];
  interactiveRectMode?: boolean;
  onAddRect?: (rect: PdfOverlayRect) => void;
  onPageClick?: (info: { page: number; x: number; y: number; pageWidth: number; pageHeight: number }) => void;
  controlledPage?: number;
  onPageChange?: (page: number) => void;
}

export function PdfPreview({
  bytes,
  title,
  heightClass = 'min-h-[420px]',
  overlayRects = [],
  interactiveRectMode = false,
  onAddRect,
  onPageClick,
  controlledPage,
  onPageChange,
}: PdfPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [internalPage, setInternalPage] = useState(1);
  const [scale, setScale] = useState(1.0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageDims, setPageDims] = useState<{ w: number; h: number }>({ w: 595.28, h: 841.89 });
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurr, setDragCurr] = useState<{ x: number; y: number } | null>(null);

  const page = controlledPage ?? internalPage;
  const setPage = (p: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, p));
    setInternalPage(clamped);
    onPageChange?.(clamped);
  };

  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    if (!bytes || bytes.length === 0) {
      setPdfDoc(null);
      setNumPages(0);
      return;
    }
    setLoading(true);
    setError(null);

    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const task = pdfjsLib.getDocument({ data: copy });
    task.promise
      .then((doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setInternalPage((prev) => Math.min(prev, doc.numPages) || 1);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Unable to render PDF preview');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      loadedDoc?.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    let cancelled = false;
    if (!pdfDoc || !canvasRef.current) return;
    const renderPage = async () => {
      try {
        const pdfPage = await pdfDoc.getPage(Math.min(page, pdfDoc.numPages));
        if (cancelled) return;
        const baseViewport = pdfPage.getViewport({ scale: 1.0 });
        setPageDims({ w: baseViewport.width, h: baseViewport.height });

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetCssWidth = Math.min(540 * scale, 820);
        const fitScale = targetCssWidth / baseViewport.width;
        const viewport = pdfPage.getViewport({ scale: fitScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await pdfPage.render({ canvasContext: ctx, viewport, canvas }).promise;
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Render error');
      }
    };
    renderPage();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, page, scale]);

  const toPdfPoint = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    return {
      x: Math.max(0, Math.min(pageDims.w, nx * pageDims.w)),
      y: Math.max(0, Math.min(pageDims.h, (1 - ny) * pageDims.h)),
    };
  };

  if (!bytes) {
    return (
      <div className={`flex items-center justify-center rounded-lg border border-dashed border-border-strong bg-muted/50 text-secondary text-sm ${heightClass}`}>
        PDF preview will appear here
      </div>
    );
  }

  const pageRects = overlayRects.filter((r) => r.page === page);

  return (
    <div className="flex flex-col rounded-lg border border-border bg-muted/60 overflow-hidden">
      <div className="bg-surface px-2">
        <Toolbar
          label="PDF preview controls"
          size="sm"
          dividers={['bottom']}
          startContent={
            <Text size="xsm" weight="semibold" maxLines={1}>
              {title || 'PDF Preview'}
            </Text>
          }
          endContent={
            <HStack gap={1} vAlign="center">
              <IconButton
                label="Zoom out"
                variant="ghost"
                size="sm"
                icon={<ZoomOut className="w-3.5 h-3.5" />}
                onClick={() => setScale((s) => Math.max(0.6, +(s - 0.15).toFixed(2)))}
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
              <IconButton
                label="Previous page"
                variant="ghost"
                size="sm"
                isDisabled={page <= 1}
                icon={<ChevronLeft className="w-4 h-4" />}
                onClick={() => setPage(page - 1)}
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
                onClick={() => setPage(page + 1)}
              />
            </HStack>
          }
        />
      </div>

      <div className={`relative flex-1 overflow-auto p-4 flex items-start justify-center ${heightClass}`}>
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface/70 z-10">
            <Spinner size="lg" label="Rendering PDF..." />
          </div>
        )}
        {error ? (
          <Banner status="error" title="Preview Error" description={error} />
        ) : (
          <div
            className={`relative shadow-md bg-white select-none ${
              interactiveRectMode || onPageClick ? 'cursor-crosshair' : ''
            }`}
            onMouseDown={(e) => {
              if (!interactiveRectMode) return;
              const pt = toPdfPoint(e);
              setDragStart({ x: pt.x, y: pt.y });
              setDragCurr({ x: pt.x, y: pt.y });
            }}
            onMouseMove={(e) => {
              if (!interactiveRectMode || !dragStart) return;
              const pt = toPdfPoint(e);
              setDragCurr({ x: pt.x, y: pt.y });
            }}
            onMouseUp={(e) => {
              if (interactiveRectMode && dragStart && dragCurr) {
                const x = Math.min(dragStart.x, dragCurr.x);
                const y = Math.min(dragStart.y, dragCurr.y);
                const width = Math.abs(dragCurr.x - dragStart.x);
                const height = Math.abs(dragCurr.y - dragStart.y);
                if (width > 8 && height > 8) {
                  onAddRect?.({
                    page,
                    x: Math.round(x),
                    y: Math.round(y),
                    width: Math.round(width),
                    height: Math.round(height),
                  });
                }
                setDragStart(null);
                setDragCurr(null);
              } else if (onPageClick) {
                const pt = toPdfPoint(e);
                onPageClick({
                  page,
                  x: Math.round(pt.x),
                  y: Math.round(pt.y),
                  pageWidth: pageDims.w,
                  pageHeight: pageDims.h,
                });
              }
            }}
          >
            <canvas ref={canvasRef} className="block" />
            {pageRects.map((r, idx) => {
              const left = (r.x / pageDims.w) * 100;
              const top = ((pageDims.h - (r.y + r.height)) / pageDims.h) * 100;
              const w = (r.width / pageDims.w) * 100;
              const h = (r.height / pageDims.h) * 100;
              return (
                <div
                  key={idx}
                  style={{
                    left: `${left}%`,
                    top: `${top}%`,
                    width: `${w}%`,
                    height: `${h}%`,
                    backgroundColor: r.color || 'rgba(15, 23, 42, 0.78)',
                  }}
                  className="absolute pointer-events-none border border-error flex items-center justify-center text-[10px] font-bold text-white truncate px-1"
                >
                  {r.label || ''}
                </div>
              );
            })}
            {dragStart && dragCurr && (
              <div
                style={{
                  left: `${(Math.min(dragStart.x, dragCurr.x) / pageDims.w) * 100}%`,
                  top: `${((pageDims.h - Math.max(dragStart.y, dragCurr.y)) / pageDims.h) * 100}%`,
                  width: `${(Math.abs(dragCurr.x - dragStart.x) / pageDims.w) * 100}%`,
                  height: `${(Math.abs(dragCurr.y - dragStart.y) / pageDims.h) * 100}%`,
                }}
                className="absolute pointer-events-none bg-error-muted/60 border-2 border-dashed border-error"
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function PdfPageThumb({
  bytes,
  pageNumber,
  rotationDelta = 0,
}: {
  bytes: Uint8Array;
  pageNumber: number;
  rotationDelta?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    pdfjsLib.getDocument({ data: copy }).promise.then(async (doc) => {
      if (cancelled) {
        doc.destroy();
        return;
      }
      loadedDoc = doc;
      if (pageNumber < 1 || pageNumber > doc.numPages) return;
      const p = await doc.getPage(pageNumber);
      if (cancelled || !canvasRef.current) return;
      const base = p.getViewport({ scale: 1 });
      const scale = 140 / base.width;
      const vp = p.getViewport({ scale, rotation: (p.rotate + rotationDelta) % 360 });
      const canvas = canvasRef.current;
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await p.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    }).catch(() => {});

    return () => {
      cancelled = true;
      loadedDoc?.destroy();
    };
  }, [bytes, pageNumber, rotationDelta]);

  return (
    <canvas
      ref={canvasRef}
      className="max-w-full max-h-36 object-contain rounded-sm border border-border bg-white shadow-sm"
    />
  );
}
