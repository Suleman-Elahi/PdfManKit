import React, { useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Card } from '@astryxdesign/core/Card';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Upload, FileText, X, ArrowUp, ArrowDown, Sparkles } from 'lucide-react';
import type { UploadedFile } from '../types';
import { formatBytes } from '../worker/client';

interface DropZoneProps {
  files: UploadedFile[];
  onFilesAdded: (newFiles: File[]) => void;
  onRemove?: (id: string) => void;
  onMove?: (index: number, delta: -1 | 1) => void;
  multiple?: boolean;
  accept?: string;
  label?: string;
  hint?: string;
  onLoadSample?: () => void;
  sampleLabel?: string;
}

export function DropZone({
  files,
  onFilesAdded,
  onRemove,
  onMove,
  multiple = false,
  accept = '.pdf,application/pdf',
  label = 'Drop PDF file here or click to browse',
  hint = 'Processed 100% locally in your browser via Rust WebAssembly — nothing leaves your device.',
  onLoadSample,
  sampleLabel = 'Load Sample PDF',
}: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const list = Array.from(e.dataTransfer.files);
    if (list.length > 0) onFilesAdded(multiple ? list : [list[0]]);
  };

  return (
    <VStack gap={3}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        className={`group cursor-pointer rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
          dragging
            ? 'border-blue-ring bg-blue-subtle'
            : 'border-border-strong bg-surface hover:bg-muted/60'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple={multiple}
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files || []);
            if (list.length > 0) onFilesAdded(multiple ? list : [list[0]]);
            e.target.value = '';
          }}
        />
        <VStack gap={2} hAlign="center">
          <div className="w-11 h-11 rounded-md bg-muted text-primary border border-border flex items-center justify-center group-hover:scale-105 transition-transform">
            <Upload className="w-5 h-5" />
          </div>
          <Text weight="semibold" size="sm">
            {label}
          </Text>
          <Text type="supporting" size="xsm" color="secondary" justify="center">
            {hint}
          </Text>
          {onLoadSample && (
            <div
              className="pt-2"
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              <Button
                label={sampleLabel}
                variant="primary"
                size="sm"
                icon={<Sparkles className="w-3.5 h-3.5" />}
                onClick={onLoadSample}
              />
            </div>
          )}
        </VStack>
      </div>

      {files.length > 0 && (
        <VStack gap={1.5}>
          {files.map((f, idx) => (
            <Card key={f.id} padding={2} variant="default">
              <HStack hAlign="between" vAlign="center" gap={2}>
                <HStack gap={2} vAlign="center" className="min-w-0">
                  <div className="w-7 h-7 rounded-sm bg-blue-subtle text-blue-vivid border border-blue-ring flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <VStack gap={0} className="min-w-0">
                    <Text size="xsm" weight="semibold" maxLines={1}>
                      {f.name}
                    </Text>
                    <Text type="code" size="2xs" color="secondary">
                      {formatBytes(f.size)}
                      {f.pageCount !== undefined
                        ? ` · ${f.pageCount} page${f.pageCount === 1 ? '' : 's'}`
                        : ''}
                    </Text>
                  </VStack>
                </HStack>

                <HStack gap={1} vAlign="center">
                  {multiple && onMove && (
                    <>
                      <IconButton
                        label="Move up"
                        variant="ghost"
                        size="sm"
                        isDisabled={idx === 0}
                        icon={<ArrowUp className="w-3.5 h-3.5" />}
                        onClick={() => onMove(idx, -1)}
                      />
                      <IconButton
                        label="Move down"
                        variant="ghost"
                        size="sm"
                        isDisabled={idx === files.length - 1}
                        icon={<ArrowDown className="w-3.5 h-3.5" />}
                        onClick={() => onMove(idx, 1)}
                      />
                    </>
                  )}
                  {onRemove && (
                    <IconButton
                      label="Remove file"
                      variant="ghost"
                      size="sm"
                      icon={<X className="w-3.5 h-3.5" />}
                      onClick={() => onRemove(f.id)}
                    />
                  )}
                </HStack>
              </HStack>
            </Card>
          ))}
        </VStack>
      )}
    </VStack>
  );
}
