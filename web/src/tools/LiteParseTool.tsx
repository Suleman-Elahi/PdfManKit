import React, { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  Check,
  CloudDownload,
  Copy,
  FileCode2,
  FileOutput,
  Play,
  ScanText,
  Trash2,
} from 'lucide-react';
import type {
  ArtifactMimeType,
  LiteParseResult,
  OxideEngineStatus,
  UploadedFile,
} from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import { DEFAULT_LITEPARSE_CDN_URL } from '../worker/liteparse.worker';
import { pdfEngine } from '../worker/client';

export function LiteParseTool({ initialFile, onOutputReady }: ToolPanelProps) {
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [lpStatus, setLpStatus] = useState<OxideEngineStatus>(pdfEngine.getLiteParseStatus());
  const [optedInWasm, setOptedInWasm] = useState(false);
  const [cdnUrl, setCdnUrl] = useState(DEFAULT_LITEPARSE_CDN_URL);

  // Parsing options
  const [outputFormat, setOutputFormat] = useState<'markdown' | 'text' | 'json'>('markdown');
  const [targetPages, setTargetPages] = useState('');
  const [keepHeadersFooters, setKeepHeadersFooters] = useState(false);
  const [extractLinks, setExtractLinks] = useState(true);
  const [password, setPassword] = useState('');

  // Opt-in OCRia-nano-1 (modified OpenRAIL — personal & research use)
  const [enableOcr, setEnableOcr] = useState(false);
  const [ackOpenRail, setAckOpenRail] = useState(false);
  const [ocrLayout, setOcrLayout] = useState(true);
  const [ocrCjk, setOcrCjk] = useState(false);
  const [ocrRtl, setOcrRtl] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LiteParseResult | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    return pdfEngine.subscribeLiteParseStatus(setLpStatus);
  }, []);

  useEffect(() => {
    if (initialFile) setFiles([initialFile]);
  }, [initialFile?.id]);

  const addRawFiles = async (list: File[]) => {
    const f = list[0];
    if (!f) return;
    setError(null);
    setResult(null);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(bytes)).page_count;
    } catch {}
    setFiles([
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: f.name,
        bytes,
        size: bytes.length,
        pageCount,
      },
    ]);
  };

  const loadSample = async () => {
    setError(null);
    setResult(null);
    try {
      const bytes = await pdfEngine.createSamplePdf(3, false);
      const info = await pdfEngine.inspectPdf(bytes);
      setFiles([
        {
          id: `sample-${Date.now()}`,
          name: 'sample-document.pdf',
          bytes,
          size: bytes.length,
          pageCount: info.page_count,
        },
      ]);
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  const runParse = async () => {
    const primary = files[0];
    if (!primary) {
      setError('Upload a PDF file (or load the sample PDF) first.');
      return;
    }
    if (!optedInWasm) {
      setError('Enable on-demand document parsing first.');
      return;
    }
    if (enableOcr && !ackOpenRail) {
      setError(
        'Please accept the OCR model license before downloading OCR data.'
      );
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const scripts = ['latin'];
      if (ocrCjk) scripts.push('cjk');
      if (ocrRtl) scripts.push('rtl');

      const res = await pdfEngine.parseWithLiteParse(primary.bytes, {
        moduleUrl: cdnUrl.trim() || DEFAULT_LITEPARSE_CDN_URL,
        outputFormat,
        targetPages: targetPages.trim() || undefined,
        ocrEnabled: enableOcr,
        ocrScripts: scripts,
        ocrLayout,
        keepHeadersFooters,
        extractLinks,
        password: password || undefined,
      });
      setResult(res);

      const baseName = primary.name.replace(/\.pdf$/i, '');
      const ext = outputFormat === 'markdown' ? 'md' : outputFormat === 'json' ? 'json' : 'txt';
      const mime: ArtifactMimeType =
        outputFormat === 'markdown'
          ? 'text/markdown'
          : 'text/plain';
      onOutputReady({
        bytes: new TextEncoder().encode(res.text),
        filename: `${baseName}-parsed.${ext}`,
        mimeType: mime,
        message: `Parsed ${res.totalPages} page${res.totalPages === 1 ? '' : 's'}${res.ocrUsed ? ' with OCR' : ''} in ${res.durationMs} ms`,
      });
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const convertResultToPdf = async () => {
    if (!result?.text) return;
    setBusy(true);
    setError(null);
    try {
      const baseName = (files[0]?.name || 'ocr-output').replace(/\.pdf$/i, '');
      const bytes = await pdfEngine.createPdfFromMarkup({
        kind: outputFormat === 'markdown' ? 'markdown' : 'text',
        content: result.text,
        title: `${baseName} (OCR / Parsed)`,
        author: 'PdfManKit',
      });
      onOutputReady({
        bytes,
        filename: `${baseName}-searchable.pdf`,
        mimeType: 'application/pdf',
        message: 'Created a clean, searchable PDF from the parsed text',
      });
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyResult = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Clipboard access was blocked by the browser.');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Controls */}
      <div className="lg:col-span-5 space-y-4">
        <Card padding={4}>
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={
                    lpStatus === 'ready'
                      ? 'success'
                      : lpStatus === 'loading'
                      ? 'warning'
                      : lpStatus === 'error'
                      ? 'error'
                      : 'neutral'
                  }
                  isPulsing={lpStatus === 'loading'}
                  label="Document parser status"
                />
                <Heading level={3}>On-Demand Parsing &amp; OCR</Heading>
              </HStack>
              <Badge variant="orange" label="Opt-In" />
            </HStack>

            <Text type="supporting" size="xsm" color="secondary">
              Nothing is bundled upfront. Enabling this downloads the parser only when you
              ask for it, and optional OCR data downloads only after you accept its license.
              Everything runs on your device.
            </Text>

            <Switch
              label="Enable on-demand document parsing"
              size="sm"
              value={optedInWasm}
              onChange={setOptedInWasm}
            />

            {optedInWasm && (
              <TextInput
                label="Parser source URL"
                size="sm"
                value={cdnUrl}
                onChange={setCdnUrl}
                startIcon={<CloudDownload className="w-4 h-4" />}
                width="100%"
              />
            )}

            {lpStatus === 'ready' && (
              <Button
                label="Unload parser & free memory"
                variant="ghost"
                size="sm"
                icon={<Trash2 className="w-3.5 h-3.5" />}
                onClick={() => pdfEngine.terminateLiteParseWorker()}
              />
            )}
          </VStack>
        </Card>

        <DropZone
          files={files}
          onFilesAdded={addRawFiles}
          onRemove={() => {
            setFiles([]);
            setResult(null);
          }}
          onLoadSample={loadSample}
          label="Drop a scanned or complex PDF to parse"
        />

        <Card padding={4}>
          <VStack gap={3}>
            <VStack gap={1.5}>
              <Text size="xsm" weight="semibold">
                Output Format
              </Text>
              <SegmentedControl
                label="Output format"
                size="sm"
                value={outputFormat}
                onChange={(v) => setOutputFormat(v as 'markdown' | 'text' | 'json')}
              >
                <SegmentedControlItem value="markdown" label="Markdown" />
                <SegmentedControlItem value="text" label="Plain Text" />
                <SegmentedControlItem value="json" label="Structured JSON" />
              </SegmentedControl>
            </VStack>

            <div className="grid grid-cols-2 gap-2">
              <TextInput
                label="Target Pages"
                isOptional
                size="sm"
                value={targetPages}
                onChange={setTargetPages}
                placeholder="e.g. 1-5, 8"
                width="100%"
              />
              <TextInput
                label="PDF Password"
                isOptional
                type="password"
                size="sm"
                value={password}
                onChange={setPassword}
                placeholder="If encrypted"
                width="100%"
              />
            </div>

            <Switch
              label="Extract hyperlinks in Markdown"
              size="sm"
              value={extractLinks}
              onChange={setExtractLinks}
            />
            <Switch
              label="Keep running headers & footers"
              size="sm"
              value={keepHeadersFooters}
              onChange={setKeepHeadersFooters}
            />

            <Divider variant="subtle" />

            <Switch
              label="Enable OCR for scanned PDFs"
              description="Downloads the OCR model on first use, after you accept its license."
              size="sm"
              value={enableOcr}
              onChange={setEnableOcr}
            />

            {enableOcr && (
              <VStack gap={2}>
                <Banner
                  status="warning"
                  title="OCR Model License"
                  description="The optional OCR model is licensed separately for personal and research use. Enable it only if you accept those terms."
                />
                <Switch
                  label="I accept the OCR model license"
                  size="sm"
                  value={ackOpenRail}
                  onChange={setAckOpenRail}
                />
                <Switch
                  label="Include table & layout detection (+17 MB)"
                  size="sm"
                  value={ocrLayout}
                  onChange={setOcrLayout}
                />
                <HStack gap={3} wrap="wrap">
                  <Switch label="CJK scripts" size="sm" value={ocrCjk} onChange={setOcrCjk} />
                  <Switch label="RTL (Arabic/Hebrew)" size="sm" value={ocrRtl} onChange={setOcrRtl} />
                </HStack>
              </VStack>
            )}

            {error && <Banner status="error" title="Parsing Error" description={error} />}

            <Button
              label={
                busy
                  ? lpStatus === 'loading'
                    ? 'Downloading parser...'
                    : enableOcr
                    ? 'Running parsing and OCR...'
                    : 'Parsing...'
                  : enableOcr
                  ? 'Run parsing and OCR'
                  : 'Parse PDF'
              }
              variant="primary"
              size="md"
              width="100%"
              icon={<Play className="w-4 h-4" />}
              isLoading={busy}
              isDisabled={busy || !optedInWasm || files.length === 0}
              onClick={runParse}
            />
          </VStack>
        </Card>
      </div>

      {/* Right Output Panel */}
      <div className="lg:col-span-7 space-y-4">
        <Card padding={4}>
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <HStack gap={2} vAlign="center">
                {result?.ocrUsed ? (
                  <ScanText className="w-4 h-4 text-primary" />
                ) : (
                  <FileCode2 className="w-4 h-4 text-primary" />
                )}
                <Heading level={3}>Parsed Output</Heading>
              </HStack>

              {result && (
                <HStack gap={1.5} wrap="wrap">
                  <Badge variant="green" label={`${result.totalPages} pages · ${result.durationMs} ms`} />
                  {result.isComplex !== null && (
                    <Badge
                      variant={result.isComplex ? 'orange' : 'blue'}
                      label={result.isComplex ? 'Complex Layout' : 'Standard Layout'}
                    />
                  )}
                  <Button
                    label={copied ? 'Copied' : 'Copy'}
                    variant="secondary"
                    size="sm"
                    icon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    onClick={copyResult}
                  />
                  {outputFormat !== 'json' && (
                    <Button
                      label="Make Searchable PDF"
                      variant="secondary"
                      size="sm"
                      icon={<FileOutput className="w-3.5 h-3.5" />}
                      isDisabled={busy}
                      onClick={convertResultToPdf}
                    />
                  )}
                </HStack>
              )}
            </HStack>

            {result ? (
              <pre className="w-full max-h-[600px] overflow-auto rounded-lg border border-border bg-muted p-4 text-xs font-mono text-primary whitespace-pre-wrap break-words">
                {result.text || '(No text extracted. Try enabling OCR for scanned image PDFs.)'}
              </pre>
            ) : (
              <VStack gap={2} padding={6} hAlign="center">
                <ScanText className="w-8 h-8 text-secondary" />
                <Text size="sm" weight="semibold">
                  Ready for on-demand parsing &amp; OCR
                </Text>
                <Text type="supporting" size="xsm" color="secondary" justify="center">
                  Enable on-demand parsing on the left, drop a complex or scanned PDF, and everything runs locally in your browser.
                </Text>
              </VStack>
            )}
          </VStack>
        </Card>
      </div>
    </div>
  );
}
