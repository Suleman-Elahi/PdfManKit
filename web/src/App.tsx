import React, { useEffect, useMemo, useState } from 'react';
import { Theme, type ThemeMode } from '@astryxdesign/core/theme';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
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
  Heart,
  Lock,
  Monitor,
  Moon,
  PenLine,
  Search,
  Sparkles,
  Sun,
} from 'lucide-react';
import { defaultThemeSlug, themes } from './astryx-themes';
import { CATEGORY_META, TOOLS } from './toolsRegistry';
import type { OutputArtifact, ToolCategory, ToolId, UploadedFile } from './types';
import { ToolIcon } from './components/IconMap';
import { OrganizeTools } from './tools/OrganizeTools';
import { EditAndStampTools } from './tools/EditAndStampTools';
import { CreativeTools } from './tools/CreativeTools';
import { OxideTools } from './tools/OxideTools';
import { AiChatTool } from './tools/AiChatTool';
import { WebRtcShareTool } from './tools/WebRtcShareTool';
import { LiteParseTool } from './tools/LiteParseTool';
import { downloadBytes, formatBytes, pdfEngine } from './worker/client';
import { OverviewPage } from './pages/OverviewPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { TermsPage } from './pages/TermsPage';
import { SITE, type AppPage } from './site';
import {
  clearWorkspacePdf,
  loadWorkspacePdf,
  saveWorkspacePdf,
} from './utils/workspaceStore';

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

const OXIDE_IDS = new Set<ToolId>([
  'protect-pdf',
  'unlock-pdf',
  'pdf-to-markdown',
  'markup-to-pdf',
  'office-converter',
  'split-bookmarks',
  'search-extract',
  'compliance-check',
]);

function parseHashRoute(): { page: AppPage; toolId: ToolId | null } {
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw || raw === 'overview') return { page: 'overview', toolId: null };
  if (raw === 'privacy' || raw === 'terms') return { page: raw, toolId: null };
  if (raw === 'studio') return { page: 'studio', toolId: null };
  if (raw.startsWith('studio/')) {
    const maybeId = decodeURIComponent(raw.slice('studio/'.length).split('?')[0]) as ToolId;
    const valid = TOOLS.some((t) => t.id === maybeId);
    return { page: 'studio', toolId: valid ? maybeId : null };
  }
  return { page: 'overview', toolId: null };
}

export function App() {
  const initialRoute = useMemo(() => parseHashRoute(), []);
  const [themeMode, setThemeMode] = useState<ThemeMode>('light');
  const [page, setPage] = useState<AppPage>(initialRoute.page);
  const [activeToolId, setActiveToolId] = useState<ToolId | null>(initialRoute.toolId);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ToolCategory | 'all'>('all');
  const [engineReady, setEngineReady] = useState<{ version: string; features: number } | null>(null);
  const [output, setOutput] = useState<OutputArtifact | null>(null);
  const [workspaceFile, setWorkspaceFile] = useState<UploadedFile | null>(null);
  const [chainTarget, setChainTarget] = useState<ToolId>('edit-pdf');

  useEffect(() => {
    pdfEngine
      .engineInfo()
      .then((info) => setEngineReady({ version: info.version, features: info.features }))
      .catch(() => {});
  }, []);

  // Hydrate last active PDF from local IndexedDB so page reloads never lose your document
  useEffect(() => {
    let cancelled = false;
    loadWorkspacePdf().then((saved) => {
      if (!cancelled && saved) {
        setWorkspaceFile((prev) => prev ?? saved);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = parseHashRoute();
      setPage(next.page);
      setActiveToolId(next.toolId);
      setOutput(null);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const syncHash = (nextPage: AppPage, nextToolId: ToolId | null = null) => {
    const target =
      nextPage === 'studio' && nextToolId ? `#/studio/${nextToolId}` : `#/${nextPage}`;
    if (window.location.hash !== target) {
      window.location.hash = target;
    }
  };

  const navigate = (next: AppPage) => {
    setPage(next);
    if (next !== 'studio') {
      setActiveToolId(null);
      setOutput(null);
    }
    syncHash(next, next === 'studio' ? activeToolId : null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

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
      TOOLS.filter(
        (t) =>
          t.id !== activeTool?.id &&
          t.id !== 'text-to-handwriting' &&
          t.id !== 'markup-to-pdf'
      ).map((t) => ({
        value: t.id,
        label: `Send to ${t.name}`,
        description: CATEGORY_META[t.category].label,
      })),
    [activeTool?.id]
  );

  // Keep chainTarget valid whenever the active tool changes
  useEffect(() => {
    if (chainTarget === activeToolId || !chainOptions.some((o) => o.value === chainTarget)) {
      const preferred =
        chainOptions.find((o) => o.value === 'edit-pdf')?.value ??
        chainOptions.find((o) => o.value === 'sign-pdf')?.value ??
        chainOptions[0]?.value;
      if (preferred) setChainTarget(preferred);
    }
  }, [activeToolId, chainOptions, chainTarget]);

  const persistWorkspaceFile = (file: UploadedFile | null) => {
    setWorkspaceFile(file);
    if (file) {
      void saveWorkspacePdf(file);
    } else {
      void clearWorkspacePdf();
    }
  };

  const handleOutputReady = (artifact: OutputArtifact) => {
    setOutput(artifact);
    if (artifact.mimeType === 'application/pdf') {
      const freshPdf: UploadedFile = {
        id: `out-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: artifact.filename,
        bytes: artifact.bytes,
        size: artifact.bytes.length,
      };
      void pdfEngine
        .inspectPdf(artifact.bytes)
        .then((info) => {
          freshPdf.pageCount = info.page_count;
          void saveWorkspacePdf(freshPdf);
        })
        .catch(() => {
          void saveWorkspacePdf(freshPdf);
        });
    }
  };

  const openTool = (id: ToolId | null, carry?: UploadedFile | null) => {
    setPage('studio');
    setActiveToolId(id);
    setOutput(null);
    if (carry !== undefined) {
      persistWorkspaceFile(carry);
    }
    syncHash('studio', id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const buildFileFromOutput = async (artifact: OutputArtifact): Promise<UploadedFile> => {
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(artifact.bytes)).page_count;
    } catch {}
    const copy = new Uint8Array(artifact.bytes.byteLength);
    copy.set(artifact.bytes);
    return {
      id: `pipe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: artifact.filename,
      bytes: copy,
      size: copy.byteLength,
      pageCount,
    };
  };

  const handleChainOutput = async (targetOverride?: ToolId) => {
    const dest = targetOverride ?? chainTarget;
    if (!dest) return;
    if (output && output.mimeType === 'application/pdf') {
      const piped = await buildFileFromOutput(output);
      openTool(dest, piped);
      return;
    }
    if (workspaceFile) {
      openTool(dest, workspaceFile);
    }
  };

  const handleSwitchTool = async (nextId: ToolId) => {
    if (nextId === activeToolId) return;
    // Automatically pipe the latest generated PDF output when switching tools
    if (output && output.mimeType === 'application/pdf') {
      const piped = await buildFileFromOutput(output);
      openTool(nextId, piped);
      return;
    }
    openTool(nextId);
  };

  const browseCategory = (category: ToolCategory) => {
    setCategoryFilter(category);
    setActiveToolId(null);
    setOutput(null);
    setPage('studio');
    syncHash('studio', null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <Theme theme={themes[defaultThemeSlug]} mode={themeMode}>
      <div className="min-h-screen flex flex-col bg-body text-primary">
        {/* Top Studio Header */}
        <header className="sticky top-0 z-30 bg-surface/95 backdrop-blur-md border-b border-border">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => navigate('overview')}
              className="flex items-center gap-3 text-left group cursor-pointer"
            >
              <div className="w-9 h-9 rounded-md bg-accent-bg text-on-accent flex items-center justify-center font-bold text-sm tracking-tight shadow-sm group-hover:scale-105 transition-transform">
                PM
              </div>
              <VStack gap={0}>
                <HStack gap={2} vAlign="center">
                  <Text weight="bold" size="base">
                    {SITE.name}
                  </Text>
                  <span className="hidden sm:inline-flex">
                    <Badge variant="neutral" label={`v${engineReady?.version ?? '0.1.0'}`} />
                  </span>
                </HStack>
                <span className="hidden sm:block">
                  <Text type="supporting" size="xsm" color="secondary">
                    Private PDF tools · In your browser · No uploads
                  </Text>
                </span>
              </VStack>
            </button>

            <HStack gap={2} vAlign="center">
              <HStack gap={1} vAlign="center" className="hidden md:flex">
                <Button
                  label="Overview"
                  variant={page === 'overview' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => navigate('overview')}
                />
                <Button
                  label="Studio"
                  variant={page === 'studio' ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => navigate('studio')}
                />
              </HStack>

              <div className="hidden lg:flex items-center gap-2 px-2.5 py-1 rounded-full bg-muted border border-border">
                <StatusDot
                  variant={engineReady ? 'success' : 'warning'}
                  label={engineReady ? 'Engine ready' : 'Starting engine'}
                  isPulsing={!engineReady}
                />
                <Text size="xsm" weight="medium" color="secondary">
                  {engineReady ? 'Engine ready' : 'Starting engine...'}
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
            </HStack>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
          {page === 'overview' ? (
            <OverviewPage
              onOpenTool={(id) => openTool(id)}
              onOpenStudio={() => navigate('studio')}
              onBrowseCategory={browseCategory}
              onNavigate={navigate}
            />
          ) : page === 'privacy' ? (
            <PrivacyPage onNavigate={navigate} />
          ) : page === 'terms' ? (
            <TermsPage onNavigate={navigate} />
          ) : !activeTool ? (
            <VStack gap={6}>
              {/* Hero Card */}
              <Card padding={6} elevation="low">
                <VStack gap={4} maxWidth={820}>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Badge
                      variant="green"
                      icon={<Lock className="w-3 h-3" />}
                      label="100% in your browser"
                    />
                    <Badge variant="neutral" label="No uploads" />
                    <Badge variant="blue" label="Works offline" />
                  </HStack>

                  <Heading level={1} type="display-3">
                    Every PDF tool you need, right in your browser.
                  </Heading>

                  <Text type="body" color="secondary">
                    Edit existing PDF text directly on the page, place and drag text, shapes,
                    or images freely, merge, compress, inspect file structure, redact hidden
                    content, sign, fill forms, stamp Bates numbers, generate handwriting, and
                    craft thumbmarks. Everything happens on your device.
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
                    placeholder={`Search ${TOOLS.length} PDF tools...`}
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
                      if (val) void handleSwitchTool(val as ToolId);
                    }}
                    width="100%"
                  />
                </div>
              </div>

              <Divider variant="subtle" />

              {/* Output Action & PDF Piping Card */}
              {output && (
                <Card padding={4} elevation="low">
                  <VStack gap={3}>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <HStack gap={2} vAlign="center" wrap="wrap">
                        <Badge variant="green" label="Ready" />
                        <VStack gap={0}>
                          <Text size="sm" weight="semibold">
                            {output.filename} ({formatBytes(output.bytes.length)})
                          </Text>
                          {output.message && (
                            <Text type="supporting" size="xsm" color="secondary">
                              {output.message}
                            </Text>
                          )}
                        </VStack>
                      </HStack>

                      <Button
                        label="Download"
                        variant="primary"
                        size="sm"
                        icon={<Download className="w-4 h-4" />}
                        onClick={() => downloadBytes(output.bytes, output.filename, output.mimeType)}
                      />
                    </div>

                    {output.mimeType === 'application/pdf' && (
                      <>
                        <Divider variant="subtle" />
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                          <HStack gap={1.5} vAlign="center" wrap="wrap">
                            <Text size="xsm" weight="medium" color="secondary">
                              Pipe this PDF to:
                            </Text>
                            {activeTool.id !== 'edit-pdf' && (
                              <Button
                                label="Edit PDF"
                                variant="secondary"
                                size="sm"
                                icon={<PenLine className="w-3.5 h-3.5" />}
                                onClick={() => void handleChainOutput('edit-pdf')}
                              />
                            )}
                            {activeTool.id !== 'sign-pdf' && (
                              <Button
                                label="Sign PDF"
                                variant="secondary"
                                size="sm"
                                onClick={() => void handleChainOutput('sign-pdf')}
                              />
                            )}
                            {activeTool.id !== 'compress' && (
                              <Button
                                label="Compress"
                                variant="secondary"
                                size="sm"
                                onClick={() => void handleChainOutput('compress')}
                              />
                            )}
                          </HStack>

                          <HStack gap={1.5} vAlign="center">
                            <div className="w-56">
                              <Selector
                                label="Pipe PDF to any tool"
                                isLabelHidden
                                size="sm"
                                hasSearch
                                options={chainOptions}
                                value={chainTarget}
                                onChange={(val: string | null) => {
                                  if (val) setChainTarget(val as ToolId);
                                }}
                                width="100%"
                              />
                            </div>
                            <Button
                              label="Pipe PDF"
                              variant="secondary"
                              size="sm"
                              icon={<ArrowRightLeft className="w-3.5 h-3.5" />}
                              onClick={() => void handleChainOutput()}
                            />
                          </HStack>
                        </div>
                      </>
                    )}
                  </VStack>
                </Card>
              )}

              {/* Render Active Tool Panel */}
              {activeTool.id === 'ai-chat' ? (
                <AiChatTool
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : activeTool.id === 'webrtc-share' ? (
                <WebRtcShareTool
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : activeTool.id === 'liteparse-ocr' ? (
                <LiteParseTool
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : OXIDE_IDS.has(activeTool.id) ? (
                <OxideTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : ORGANIZE_IDS.has(activeTool.id) ? (
                <OrganizeTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : CREATIVE_IDS.has(activeTool.id) ? (
                <CreativeTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              ) : (
                <EditAndStampTools
                  key={activeTool.id}
                  toolId={activeTool.id}
                  initialFile={workspaceFile}
                  onOutputReady={handleOutputReady}
                  onFileChange={persistWorkspaceFile}
                  onSwitchTool={openTool}
                  output={output}
                />
              )}
            </VStack>
          )}
        </main>

        {/* Footer */}
        <footer className="border-t border-border bg-surface mt-10">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-3">
            <HStack gap={3} vAlign="center" wrap="wrap">
              <Text type="supporting" size="xsm" color="secondary">
                © 2026 {SITE.name}
              </Text>
              <Link
                href={SITE.donateUrl}
                isExternalLink
                type="supporting"
                size="xsm"
                tooltip="Support PdfManKit"
              >
                <HStack gap={1} vAlign="center">
                  <Heart className="w-3.5 h-3.5" />
                  Donate
                </HStack>
              </Link>
              <Link onClick={() => navigate('privacy')} type="supporting" size="xsm">
                Privacy Policy
              </Link>
              <Link onClick={() => navigate('terms')} type="supporting" size="xsm">
                Terms of Service
              </Link>
            </HStack>

            <HStack gap={3} vAlign="center" wrap="wrap">
              <Link onClick={() => navigate('overview')} type="supporting" size="xsm">
                Overview
              </Link>
              <Link onClick={() => navigate('studio')} type="supporting" size="xsm">
                Studio
              </Link>
            </HStack>
          </div>
        </footer>
      </div>
    </Theme>
  );
}

export default App;
