import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Slider } from '@astryxdesign/core/Slider';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Undo2, Trash2 } from 'lucide-react';

export interface StrokeData {
  points: [number, number][];
  color: string;
  stroke_width: number;
}

interface DrawingCanvasProps {
  width?: number;
  height?: number;
  defaultColor?: string;
  defaultWidth?: number;
  background?: 'transparent' | 'ruled' | 'plain';
  onChange?: (strokes: StrokeData[], pngBytes: () => Promise<Uint8Array>) => void;
}

const COLORS = ['#1e3a8a', '#111827', '#0f766e', '#991b1b', '#6d28d9'];

export function DrawingCanvas({
  width = 520,
  height = 190,
  defaultColor = '#1e3a8a',
  defaultWidth = 2.6,
  background = 'transparent',
  onChange,
}: DrawingCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [strokes, setStrokes] = useState<StrokeData[]>([]);
  const [color, setColor] = useState(defaultColor);
  const [strokeWidth, setStrokeWidth] = useState(defaultWidth);
  const activeStrokeRef = useRef<StrokeData | null>(null);

  const exportPng = async (): Promise<Uint8Array> => {
    const canvas = canvasRef.current;
    if (!canvas) return new Uint8Array();
    const off = document.createElement('canvas');
    off.width = width * 2;
    off.height = height * 2;
    const ctx = off.getContext('2d')!;
    ctx.scale(2, 2);
    drawStrokes(ctx, strokes);
    const blob = await new Promise<Blob | null>((res) => off.toBlob(res, 'image/png'));
    if (!blob) return new Uint8Array();
    return new Uint8Array(await blob.arrayBuffer());
  };

  const redraw = (list: StrokeData[]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    if (background === 'ruled') {
      ctx.fillStyle = '#fefef9';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      for (let y = 34; y < height; y += 28) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      ctx.strokeStyle = '#fca5a5';
      ctx.beginPath();
      ctx.moveTo(46, 0);
      ctx.lineTo(46, height);
      ctx.stroke();
    } else if (background === 'plain') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    drawStrokes(ctx, list);
  };

  useEffect(() => {
    redraw(strokes);
    onChange?.(strokes, exportPng);
  }, [strokes, background]);

  const getPos = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) / rect.width) * width,
      ((e.clientY - rect.top) / rect.height) * height,
    ];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getPos(e);
    activeStrokeRef.current = { points: [pt], color, stroke_width: strokeWidth };
    redraw([...strokes, activeStrokeRef.current]);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activeStrokeRef.current) return;
    activeStrokeRef.current.points.push(getPos(e));
    redraw([...strokes, activeStrokeRef.current]);
  };

  const onPointerUp = () => {
    if (!activeStrokeRef.current) return;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    if (finished.points.length >= 2) {
      setStrokes((prev) => [...prev, finished]);
    }
  };

  return (
    <VStack gap={2}>
      <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
        <HStack gap={2} vAlign="center">
          <HStack gap={1} vAlign="center">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                style={{ backgroundColor: c }}
                className={`w-5 h-5 rounded-full border-2 transition-transform cursor-pointer ${
                  color === c ? 'border-primary scale-110' : 'border-surface shadow-sm'
                }`}
                title={c}
              />
            ))}
          </HStack>
          <div className="w-28">
            <Slider
              label="Pen width"
              isLabelHidden
              min={1}
              max={6}
              step={0.2}
              value={strokeWidth}
              onChange={(val: number | [number, number]) => setStrokeWidth(Array.isArray(val) ? val[0] : val)}
            />
          </div>
        </HStack>

        <HStack gap={1}>
          <Button
            label="Undo"
            variant="ghost"
            size="sm"
            isDisabled={strokes.length === 0}
            icon={<Undo2 className="w-3.5 h-3.5" />}
            onClick={() => setStrokes((s) => s.slice(0, -1))}
          />
          <Button
            label="Clear"
            variant="ghost"
            size="sm"
            isDisabled={strokes.length === 0}
            icon={<Trash2 className="w-3.5 h-3.5" />}
            onClick={() => setStrokes([])}
          />
        </HStack>
      </HStack>

      <div className="rounded-lg border border-border bg-white overflow-hidden">
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="w-full touch-none cursor-crosshair block"
          style={{ aspectRatio: `${width} / ${height}` }}
        />
      </div>
    </VStack>
  );
}

function drawStrokes(ctx: CanvasRenderingContext2D, list: StrokeData[]) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const s of list) {
    if (s.points.length < 2) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.stroke_width;
    ctx.beginPath();
    ctx.moveTo(s.points[0][0], s.points[0][1]);
    for (let i = 1; i < s.points.length - 1; i++) {
      const mx = (s.points[i][0] + s.points[i + 1][0]) / 2;
      const my = (s.points[i][1] + s.points[i + 1][1]) / 2;
      ctx.quadraticCurveTo(s.points[i][0], s.points[i][1], mx, my);
    }
    const last = s.points[s.points.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
  }
}
