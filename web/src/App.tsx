import React, { useEffect, useMemo, useState } from 'react';
import { Theme, type ThemeMode } from '@astryxdesign/core/theme';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import {
  ArrowLeft,
  ArrowRightLeft,
  Download,
  Lock,
  Monitor,
  Moon,
  PenLine,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import { defaultThemeSlug, themes } from './astryx-themes';
import { CATEGORY_META, TOOLS } from './toolsRegistry';
import type { OutputArtifact, ToolCategory, ToolId, UploadedFile } from './types';
import { ToolIcon } from './components/IconMap';
import { LicensesModal } from './components/LicensesModal';
import { OrganizeTools } from './tools/OrganizeTools';
import { EditAndStampTools } from './tools/EditAndStampTools';
import { CreativeTools } from './tools/CreativeTools';
import { downloadBytes, formatBytes, pdfEngine } from './worker/client';

const ORGANIZE_IDS = new Set<ToolId>([
  'merge',
  'compress',
  'size-analyzer',
  'delete-pages',
  'extract-pages',
  'split',
  'alternate-mix',
  'pages-per-sheet',
  'flip-mirror',
  'organize-pages',
  'rotate',
  'crop-resize',
  'pdf-to-zip',
]);

const CREATIVE_IDS = new Set<ToolId>([
  'pdf-to-handwriting',
  'text-to-handwriting',
  'thumbmark-maker',
  'handwriting-to-pdf',
]);

export function App() {
  const [themeMode, setThemeMode] = useState<ThemeMode>('light');
  const [activeToolId, setActiveToolId] = useState<ToolId | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ToolCategory | 'all'>('all');
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [wasmReady, setWasmReady] = useState<{ version: string; features: number } | null>(null);
  const [output, setOutput] = useState<OutputArtifact | null>(null);
  const [carriedFile, setCarriedFile] = useState<UploadedFile | null>(null);
  const [chainTarget, setChainTarget] = useState<ToolId>('compress');

  useEffect(() => {
    pdfEngine
      .engineInfo()
      .then((info) => setWasmReady({ version: info.version, features: info.features }))
      .catch(() => {});
  }, []);

  const activeTool = useMemo(
    () => TOOLS.find((t) => t.id === activeToolId) ?? null,
    [activeToolId]
  );

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return TOOLS.filter((t) => {
      if (categoryFilter !== 'all' && t.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.shortDesc.toLowerCase().includes(q) ||
        CATEGORY_META[t.category].label.toLowerCase().includes(q)
      );
    });
  }, [search, categoryFilter]);

  const toolOptions = useMemo(
    () =>
      TOOLS.map((t) => ({
        value: t.id,
        label: t.name,
        description: CATEGORY_META[t.category].label,
      })),
    []
  );

  const chainOptions = useMemo(
    () =>
      TOOLS.filter((t) => t.id !== activeTool?.id && t.id !== 'text-to-handwriting').map((t) => ({
        value: t.id,
        label: `Send to ${t.name}`,
      })),
    [activeTool?.id]
  );

  const openTool = (id: ToolId | null, carry?: UploadedFile | null) => {
    setActiveToolId(id);
    setOutput(null);
    setCarriedFile(carry ?? null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleChainOutput = async () => {
    if (!output || output.mimeType !== 'application/pdf') return;
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(output.bytes)).page_count;
    } catch {}
    openTool(chainTarget, {
      id: `chain-${Date.now()}`,
      name: output.filename,
      bytes: output.bytes,
      size: output.bytes.length,
      pageCount,
    });
  };

  return (
    <Theme theme={themes[defaultThemeSlug]} mode={themeMode}>
      <div className="min-h-screen flex flex-col bg-body text-primary">
        {/* Top Studio Header */}
        <header className="sticky top-0 z-30 bg-surface/95 backdrop-blur-md border-b border-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => openTool(null)}
              className="flex items-center gap-3 text-left group cursor-pointer"
            >
              <div className="w-9 h-9 rounded-md bg-accent-bg text-on-accent flex items-center justify-center font-bold text-sm tracking-tight shadow-sm group-hover:scale-105 transition-transform">
                PM
              </div>
              <VStack gap={0}>
                <HStack gap={2} vAlign="center">
                  <Text weight="bold" size="base">
                    PdfManKit
                  </Text>
                  <span className="hidden sm:inline-flex">
                    <Badge
                      variant="neutral"
                      label={`WASM v${wasmReady?.version ?? '0.1.0'}`}
                    />
                  </span>
                </HStack>
                <span className="hidden sm:block">
                  <Text type="supporting" size="xsm" color="secondary">
                    100% Local Rust + WebAssembly PDF Toolkit · Astryx UI · Zero GPL/AGPL
                  </Text>
                </span>
              </VStack>
            </button>

            <HStack gap={2} vAlign="center">
              <div className="hidden lg:flex items-center gap-2 px-2.5 py-1 rounded-full bg-muted border border-border">
                <StatusDot
                  variant={wasmReady ? 'success' : 'warning'}
                  label={wasmReady ? 'Rust WASM Active' : 'Loading WASM'}
                  isPulsing={!wasmReady}
                />
                <Text size="xsm" weight="medium" color="secondary">
                  {wasmReady ? 'Rust WASM Active' : 'Loading WASM...'}
                </Text>
              </div>

              <SegmentedControl
                label="Color mode"
                size="sm"
                value={themeMode}
                onChange={(val) => setThemeMode(val as ThemeMode)}
              >
                <SegmentedControlItem
                  value="light"
                  label="Light"
                  isLabelHidden
                  icon={<Sun className="w-3.5 h-3.5" />}
                />
                <SegmentedControlItem
                  value="dark"
                  label="Dark"
                  isLabelHidden
                  icon={<Moon className="w-3.5 h-3.5" />}
                />
                <SegmentedControlItem
                  value="system"
                  label="System"
                  isLabelHidden
                  icon={<Monitor className="w-3.5 h-3.5" />}
                />
              </SegmentedControl>

              <Button
                label="Licenses"
                variant="secondary"
                size="sm"
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                onClick={() => setLicensesOpen(true)}
              />
            </HStack>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
          {!activeTool ? (
            <VStack gap={6}>
              {/* Hero Card */}
              <Card padding={6} elevation="low">
                <VStack gap={4} maxWidth={820}>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Badge
                      variant="green"
                      icon={<Lock className="w-3 h-3" />}
                      label="100% Client-Side WebAssembly"
                    />
                    <Badge variant="neutral" label="No Server Uploads" />
                    <Badge variant="blue" label="Zero Ghostscript or GPL" />
                  </HStack>

                  <Heading level={1} type="display-3">
                    Every PDF tool you need, built from scratch in Rust &amp; WebAssembly.
                  </Heading>

                  <Text type="body" color="secondary">
                    Edit existing PDF text directly on the page, place and drag text, shapes, or images freely, merge, compress, inspect byte structure, redact streams, sign, fill AcroForms, stamp Bates numbers, generate vector handwriting, and craft thumbmarks inside a dedicated browser Web Worker.
                  </Text>

                  <HStack gap={2} wrap="wrap" paddingBlockStart={1}>
                    <Button
                      label="Open Interactive Edit PDF"
                      variant="primary"
                      size="md"
                      icon={<PenLine className="w-4 h-4" />}
                      onClick={() => openTool('edit-pdf')}
                    />
                    <Button
                      label="Inspect a PDF"
                      variant="secondary"
                      size="md"
                      icon={<Sparkles className="w-4 h-4" />}
                      onClick={() => openTool('size-analyzer')}
                    />
                    <Button
                      label="Text to Handwriting"
                      variant="secondary"
                      size="md"
                      onClick={() => openTool('text-to-handwriting')}
                    />
                    <Button
                      label="Thumbmark Maker"
                      variant="ghost"
                      size="md"
                      onClick={() => openTool('thumbmark-maker')}
                    />
                  </HStack>
                </VStack>
              </Card>

              {/* Search & Category Filter Bar */}
              <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
                <div className="overflow-x-auto pb-1 lg:pb-0">
                  <SegmentedControl
                    label="Filter PDF tools by category"
                    size="sm"
                    value={categoryFilter}
                    onChange={(val) => setCategoryFilter(val as ToolCategory | 'all')}
                  >
                    <SegmentedControlItem value="all" label={`All (${TOOLS.length})`} />
                    {(Object.keys(CATEGORY_META) as ToolCategory[]).map((cat) => (
                      <SegmentedControlItem
                        key={cat}
                        value={cat}
                        label={CATEGORY_META[cat].label}
                      />
                    ))}
                  </SegmentedControl>
                </div>

                <div className="w-full lg:w-72">
                  <TextInput
                    label="Search PDF tools"
                    isLabelHidden
                    size="sm"
                    value={search}
                    onChange={setSearch}
                    placeholder="Search 28 PDF tools..."
                    startIcon={<Search className="w-4 h-4" />}
                    hasClear
                    width="100%"
                  />
                </div>
              </div>

              {/* Tool Bento Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredTools.map((tool) => {
                  const cat = CATEGORY_META[tool.category];
                  return (
                    <ClickableCard
                      key={tool.id}
                      label={`Open ${tool.name}`}
                      padding={4}
                      elevation="none"
                      onClick={() => openTool(tool.id)}
                    >
                      <VStack gap={3} height="100%" vAlign="between">
                        <VStack gap={3}>
                          <HStack hAlign="between" vAlign="center" gap={2}>
                            <div
                              className={`w-10 h-10 rounded-md ${cat.bg} ${cat.text} border ${cat.border} flex items-center justify-center`}
                            >
                              <ToolIcon name={tool.icon} className="w-5 h-5" />
                            </div>
                            {tool.badge && (
                              <Badge variant={cat.badgeVariant} label={tool.badge} />
                            )}
                          </HStack>
                          <VStack gap={1}>
                            <Heading level={3}>{tool.name}</Heading>
                            <Text type="supporting" size="xsm" color="secondary">
                              {tool.shortDesc}
                            </Text>
                          </VStack>
                        </VStack>

                        <VStack gap={2}>
                          <Divider variant="subtle" />
                          <HStack hAlign="between" vAlign="center">
                            <Text type="supporting" size="xsm" color="secondary">
                              {cat.label}
                            </Text>
                            <Text size="xsm" weight="semibold" color="accent">
                              Open →
                            </Text>
                          </HStack>
                        </VStack>
                      </VStack>
                    </ClickableCard>
                  );
                })}
              </div>
            </VStack>
          ) : (
            /* Active Tool Workspace */
            <VStack gap={5}>
              {/* Workspace Top Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <HStack gap={3} vAlign="center">
                  <Button
                    label="All Tools"
                    variant="secondary"
                    size="sm"
                    icon={<ArrowLeft className="w-4 h-4" />}
                    onClick={() => openTool(null)}
                  />
                  <HStack gap={2} vAlign="center">
                    <div
                      className={`w-9 h-9 rounded-md ${CATEGORY_META[activeTool.category].bg} ${CATEGORY_META[activeTool.category].text} border ${CATEGORY_META[activeTool.category].border} flex items-center justify-center shrink-0`}
                    >
                      <ToolIcon name={activeTool.icon} className="w-5 h-5" />
                    </div>
                    <VStack gap={0}>
                      <Heading level={2}>{activeTool.name}</Heading>
                      <Text type="supporting" size="xsm" color="secondary">
                        {activeTool.shortDesc}
                      </Text>
                    </VStack>
                  </HStack>
                </HStack>

                <div className="w-full sm:w-64">
                  <Selector
                    label="Switch tool"
                    isLabelHidden
                    size="sm"
                    hasSearch
                    options={toolOptions}
                    value={activeTool.id}
                    onChange={(val: string | null) => {
                      if (val) openTool(val as ToolId);
                    }}
                    width="100%"
                  />
                </div>
              </div>

              <Divider variant="subtle" />

              {/* Output Action Banner */}
              {output && (
                <Banner
                  status="success"
                  title={`${output.filename} (${formatBytes(output.bytes.length)})`}
                  description={output.message}
                  endContent={
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      {output.mimeType === 'application/pdf' && (
                        <HStack gap={1.5} vAlign="center">
                          <div className="w-52">
                            <Selector
                              label="Next tool"
                              isLabelHidden
                              size="sm"
                              options={chainOptions}
                              value={chainTarget}
                              onChange={(val: string | null) => {
                                if (val) setChainTarget(val as ToolId);
                              }}
                              width="100%"
                            />
                          </div>
                          <Button
                            label="Chain"
                            variant="secondary"
                            size="sm"
                            icon={<ArrowRightLeft className="w-3.5 h-3.5" />}
                            onClick={handleChainOutput}
                          />
                        </HStack>
                      )}
                      <Button
                        label="Download"
                        variant="primary"
                        size="sm"
                        icon={<Download className="w-4 h-4" />}
                        onClick={() => downloadBytes(output.bytes, output.filename, output.mimeType)}
                      />
                    </HStack>
                  }
                />
              )}

              {/* Render Active Tool Panel */}
              {ORGANIZE_IDS.has(activeTool.id) ? (
                <OrganizeTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={carriedFile}
                  onOutputReady={setOutput}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : CREATIVE_IDS.has(activeTool.id) ? (
                <CreativeTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={carriedFile}
                  onOutputReady={setOutput}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : (
                <EditAndStampTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={carriedFile}
                  onOutputReady={setOutput}
                  onSwitchTool={openTool}
                  output={output}
                />
              )}
            </VStack>
          )}
        </main>

        {/* Footer */}
        <footer className="border-t border-border bg-surface mt-10">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2">
            <Text type="supporting" size="xsm" color="secondary">
              PdfManKit — Built from scratch with Rust + WebAssembly (MIT) and Astryx UI (MIT). Zero server uploads.
            </Text>
            <Button
              label="View Third-Party Permissive Licenses"
              variant="ghost"
              size="sm"
              onClick={() => setLicensesOpen(true)}
            />
          </div>
        </footer>

        <LicensesModal open={licensesOpen} onClose={() => setLicensesOpen(false)} />
      </div>
    </Theme>
  );
}

export default App;
