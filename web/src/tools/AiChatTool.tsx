import React, { useEffect, useRef, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import {
  ChatComposer,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
} from '@astryxdesign/core/Chat';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { Markdown } from '@astryxdesign/core/Markdown';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import {
  Bot,
  Cpu,
  FileOutput,
  FileText,
  Languages,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type { OxideExtractResult, UploadedFile } from '../types';
import type { ToolPanelProps } from './OrganizeTools';
import { DropZone } from '../components/DropZone';
import {
  hasPromptApiGlobal,
  LocalPromptSession,
  probeBuiltInAi,
  selectRelevantContext,
  summarizeLocally,
  translateLocally,
  type BuiltInAiCapabilities,
  type DownloadProgressInfo,
  type ModelAvailability,
} from '../ai/browserAi';
import { pdfEngine } from '../worker/client';

interface ChatTurn {
  id: string;
  sender: 'user' | 'assistant' | 'system';
  content: string;
  meta?: string;
  exportableTranslation?: { text: string; langLabel: string };
}

const TARGET_LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish (Español)' },
  { value: 'fr', label: 'French (Français)' },
  { value: 'de', label: 'German (Deutsch)' },
  { value: 'hi', label: 'Hindi (हिन्दी)' },
  { value: 'ja', label: 'Japanese (日本語)' },
  { value: 'zh', label: 'Chinese (中文)' },
  { value: 'pt', label: 'Portuguese (Português)' },
  { value: 'ar', label: 'Arabic (العربية)' },
];

const QUICK_PROMPTS = [
  'What are the key takeaways of this document?',
  'List all important dates, numbers, and action items.',
  'Explain this PDF in simple, plain language.',
];

function availBadgeVariant(a: ModelAvailability): 'green' | 'orange' | 'neutral' {
  if (a === 'available') return 'green';
  if (a === 'downloadable' || a === 'downloading') return 'orange';
  return 'neutral';
}

export function AiChatTool({ initialFile, onOutputReady, onFileChange }: ToolPanelProps) {
  const [files, setFiles] = useState<UploadedFile[]>(initialFile ? [initialFile] : []);
  const [extracting, setExtracting] = useState(false);
  const [extracted, setExtracted] = useState<OxideExtractResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Strictly opt-in Browser AI state
  const [caps, setCaps] = useState<BuiltInAiCapabilities | null>(null);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [composerValue, setComposerValue] = useState('');
  const [targetLang, setTargetLang] = useState('es');
  const [summaryType, setSummaryType] = useState<'key-points' | 'tldr'>('key-points');
  const [messages, setMessages] = useState<ChatTurn[]>([]);

  const sessionRef = useRef<LocalPromptSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    probeBuiltInAi().then(setCaps).catch(() => {});
    return () => {
      abortRef.current?.abort();
      sessionRef.current?.destroy();
      sessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (initialFile) {
      setFiles([initialFile]);
    }
  }, [initialFile?.id]);

  // Extract structured per-page Markdown via lazy PDF Oxide worker whenever a PDF is loaded
  useEffect(() => {
    const primary = files[0];
    if (!primary) {
      setExtracted(null);
      return;
    }
    let cancelled = false;
    setExtracting(true);
    setError(null);
    pdfEngine
      .extractContent(primary.bytes, {
        format: 'markdown',
        detectHeadings: true,
        includeImages: false,
        includeFormFields: true,
      })
      .then((res) => {
        if (!cancelled) {
          setExtracted(res);
          // Reset prior document's session cleanly
          sessionRef.current?.destroy();
          sessionRef.current = null;
          setMessages([
            {
              id: `sys-${Date.now()}`,
              sender: 'system',
              content: `Indexed **${primary.name}** (${res.pageCount} page${res.pageCount === 1 ? '' : 's'}, ${res.content.length.toLocaleString()} chars extracted locally in ${res.durationMs} ms).`,
            },
          ]);
        }
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || String(e));
      })
      .finally(() => {
        if (!cancelled) setExtracting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [files[0]?.id]);

  const addRawFiles = async (list: File[]) => {
    const f = list[0];
    if (!f) return;
    setError(null);
    const bytes = new Uint8Array(await f.arrayBuffer());
    let pageCount: number | undefined;
    try {
      pageCount = (await pdfEngine.inspectPdf(bytes)).page_count;
    } catch {
      // Encrypted / edge-case PDFs fall through to Oxide
    }
    const uploaded: UploadedFile = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: f.name,
      bytes,
      size: bytes.length,
      pageCount,
    };
    setFiles([uploaded]);
    onFileChange?.(uploaded);
  };

  const loadSample = async () => {
    setError(null);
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
    }
  };

  const handleEnableLocalAi = async () => {
    setError(null);

    // If LanguageModel is already exposed on self, create the session immediately inside
    // this click handler so Chrome's transient user activation is never lost awaiting probes.
    if (hasPromptApiGlobal()) {
      try {
        setDownloadProgress({ percent: 0 });
        sessionRef.current?.destroy();
        sessionRef.current = await LocalPromptSession.create({
          systemPrompt:
            'You are a private, on-device PDF assistant inside PdfManKit. Answer strictly from the provided PDF excerpts, cite page numbers like [Page 1], and be concise and accurate.',
          onDownloadProgress: (p) => setDownloadProgress(p),
        });
        setDownloadProgress(null);
        setAiEnabled(true);
        setCaps(await probeBuiltInAi());
        return;
      } catch (createErr: any) {
        setDownloadProgress(null);
        // Fall through to full capability probe to check Summarizer/Translator or report exact reason
        const fresh = await probeBuiltInAi();
        setCaps(fresh);
        if (fresh.summarizerApi !== 'unavailable' || fresh.translatorApi !== 'unavailable') {
          setAiEnabled(true);
          setError(
            `Prompt API could not start (${createErr?.message || String(createErr)}), but Summary/Translation APIs are available.`
          );
          return;
        }
        setError(
          `Chrome/Edge exposed LanguageModel, but session creation failed: ${createErr?.message || String(createErr)}${
            fresh.diagnostics.rawPromptAvailability
              ? ` (availability: "${fresh.diagnostics.rawPromptAvailability}")`
              : ''
          }`
        );
        return;
      }
    }

    const fresh = await probeBuiltInAi();
    setCaps(fresh);
    if (!fresh.anyAvailable) {
      if (!fresh.diagnostics.isSecureContext) {
        setError(
          'Built-in Browser AI requires a secure context (https:// or http://localhost). Open PdfManKit over localhost or HTTPS.'
        );
      } else if (fresh.vendor === 'chrome') {
        setError(
          'LanguageModel is not exposed on this origin yet. Note: chrome.dev demos use an origin-specific Origin Trial token. To enable Built-in AI on localhost or your own site in Chrome, enable chrome://flags/#prompt-api-for-gemini-nano (and chrome://flags/#optimization-guide-on-device-model → Enabled BypassPerfRequirement) and relaunch Chrome, or update to Chrome 148+.'
        );
      } else if (fresh.vendor === 'edge') {
        setError(
          'LanguageModel is not exposed on this origin yet in Edge. Update to the latest desktop Edge and enable edge://flags/#prompt-api-for-phi-mini (or Built-in AI features) and relaunch Edge.'
        );
      } else {
        setError(
          'Built-in AI requires desktop Chrome or Edge with the WebML Prompt API enabled.'
        );
      }
      return;
    }
    setAiEnabled(true);
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  };

  const handleResetChat = () => {
    handleStop();
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setMessages(
      extracted && files[0]
        ? [
            {
              id: `sys-${Date.now()}`,
              sender: 'system',
              content: `Conversation cleared. Still indexed: **${files[0].name}** (${extracted.pageCount} pages).`,
            },
          ]
        : []
    );
  };

  const handleSendPrompt = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || isStreaming) return;
    if (!aiEnabled) {
      setError('Click "Enable Local Browser AI" first to opt into on-device inference.');
      return;
    }
    if (!extracted) {
      setError('Upload a PDF (or load the sample PDF) before chatting.');
      return;
    }

    setError(null);
    setComposerValue('');
    const userTurn: ChatTurn = {
      id: `u-${Date.now()}`,
      sender: 'user',
      content: question,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const { context, citedPages } = selectRelevantContext(extracted.pages, question, 9500);

    setMessages((prev) => [
      ...prev,
      userTurn,
      {
        id: assistantId,
        sender: 'assistant',
        content: '',
        meta: `Context: Page${citedPages.length === 1 ? '' : 's'} ${citedPages.join(', ')}`,
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    try {
      if (!sessionRef.current) {
        sessionRef.current = await LocalPromptSession.create({
          systemPrompt:
            'You are a private, on-device PDF assistant inside PdfManKit. Answer strictly from the provided PDF excerpts, cite page numbers like [Page 1], and be concise and accurate.',
          signal: controller.signal,
          onDownloadProgress: (p) => setDownloadProgress(p),
        });
        setDownloadProgress(null);
      }

      const fullPrompt = `PDF Excerpts (${files[0]?.name ?? 'document.pdf'}):\n${context}\n\nUser Question: ${question}`;
      await sessionRef.current.promptStreaming(
        fullPrompt,
        (streamed) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: streamed } : m))
          );
        },
        controller.signal
      );
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        setError(e?.message || String(e));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId && !m.content
              ? { ...m, content: `Error: ${e?.message || String(e)}` }
              : m
          )
        );
      }
    } finally {
      setDownloadProgress(null);
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleSummarize = async () => {
    if (!aiEnabled || !extracted || isStreaming) return;
    setError(null);
    const assistantId = `sum-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: `u-sum-${Date.now()}`,
        sender: 'user',
        content:
          summaryType === 'key-points'
            ? 'Summarize this PDF as key bullet points.'
            : 'Give me a concise TL;DR summary of this PDF.',
      },
      {
        id: assistantId,
        sender: 'assistant',
        content: '',
        meta: 'Running on-device summarization...',
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    try {
      const res = await summarizeLocally({
        text: extracted.content,
        type: summaryType,
        length: 'medium',
        context: `PDF document named ${files[0]?.name ?? 'document.pdf'}`,
        signal: controller.signal,
        onDownloadProgress: (p) => setDownloadProgress(p),
        onUpdate: (streamed) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: streamed } : m))
          );
        },
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: res.text, meta: 'On-device' } : m
        )
      );
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(e?.message || String(e));
    } finally {
      setDownloadProgress(null);
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleTranslate = async () => {
    if (!aiEnabled || !extracted || isStreaming) return;
    setError(null);
    const langObj = TARGET_LANGUAGES.find((l) => l.value === targetLang) ?? TARGET_LANGUAGES[0];
    const assistantId = `tr-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      {
        id: `u-tr-${Date.now()}`,
        sender: 'user',
        content: `Translate this PDF to ${langObj.label}.`,
      },
      {
        id: assistantId,
        sender: 'assistant',
        content: '',
        meta: `Translating on-device to ${langObj.label}...`,
      },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    setIsStreaming(true);

    try {
      const res = await translateLocally({
        text: extracted.content,
        targetLanguage: langObj.value,
        targetLanguageLabel: langObj.label,
        signal: controller.signal,
        onDownloadProgress: (p) => setDownloadProgress(p),
        onUpdate: (streamed) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: streamed } : m))
          );
        },
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: res.text,
                meta: `On-device${res.detectedSource ? ` (${res.detectedSource} → ${langObj.value})` : ''}`,
                exportableTranslation: { text: res.text, langLabel: langObj.label },
              }
            : m
        )
      );
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(e?.message || String(e));
    } finally {
      setDownloadProgress(null);
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const exportTranslationAsPdf = async (markdownText: string, langLabel: string) => {
    try {
      const baseName = (files[0]?.name || 'document').replace(/\.pdf$/i, '');
      const bytes = await pdfEngine.createPdfFromMarkup({
        kind: 'markdown',
        content: markdownText,
        title: `${baseName} (${langLabel})`,
        author: 'PdfManKit Local AI',
      });
      onOutputReady({
        bytes,
        filename: `${baseName}-${targetLang}.pdf`,
        mimeType: 'application/pdf',
        message: `Generated translated PDF (${langLabel}) locally`,
      });
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  const modelLabel =
    caps?.vendor === 'edge'
      ? 'Microsoft Edge on-device AI'
      : caps?.vendor === 'chrome'
      ? 'Google Chrome on-device AI'
      : 'Browser on-device AI';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Sidebar: Opt-in AI Status, PDF Loader, and Quick Tasks */}
      <div className="lg:col-span-4 space-y-4">
        <Card padding={4}>
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" gap={2}>
              <HStack gap={2} vAlign="center">
                <Cpu className="w-4 h-4 text-primary" />
                <Heading level={3}>On-Device Browser AI</Heading>
              </HStack>
              <Badge
                variant={aiEnabled ? 'green' : caps?.anyAvailable ? 'blue' : 'neutral'}
                label={aiEnabled ? 'Enabled' : 'Opt-in Only'}
              />
            </HStack>

            <Text type="supporting" size="xsm" color="secondary">
              Runs locally inside <strong>Chrome</strong> or <strong>Edge</strong>. Disabled by default — nothing loads or downloads unless you enable it. Zero cloud uploads.
            </Text>

            {caps && (
              <VStack gap={1.5}>
                <HStack hAlign="between" vAlign="center">
                  <Text size="2xs" color="secondary">
                    Chat
                  </Text>
                  <Badge variant={availBadgeVariant(caps.promptApi)} label={caps.promptApi} />
                </HStack>
                <HStack hAlign="between" vAlign="center">
                  <Text size="2xs" color="secondary">
                    Summary
                  </Text>
                  <Badge variant={availBadgeVariant(caps.summarizerApi)} label={caps.summarizerApi} />
                </HStack>
                <HStack hAlign="between" vAlign="center">
                  <Text size="2xs" color="secondary">
                    Translation
                  </Text>
                  <Badge variant={availBadgeVariant(caps.translatorApi)} label={caps.translatorApi} />
                </HStack>
              </VStack>
            )}

            {downloadProgress && (
              <ProgressBar
                label="Downloading browser AI model"
                value={downloadProgress.percent}
                hasValueLabel
                variant="accent"
              />
            )}

            <HStack gap={2}>
              {!aiEnabled ? (
                <Button
                  label="Enable Local Browser AI"
                  variant="primary"
                  size="sm"
                  width="100%"
                  icon={<Sparkles className="w-3.5 h-3.5" />}
                  onClick={handleEnableLocalAi}
                />
              ) : (
                <Button
                  label="Disable / Unload Session"
                  variant="secondary"
                  size="sm"
                  width="100%"
                  onClick={() => {
                    handleStop();
                    sessionRef.current?.destroy();
                    sessionRef.current = null;
                    setAiEnabled(false);
                  }}
                />
              )}
              <Button
                label="Re-check"
                variant="ghost"
                size="sm"
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                onClick={async () => setCaps(await probeBuiltInAi())}
              />
            </HStack>
          </VStack>
        </Card>

        <DropZone
          files={files}
          onFilesAdded={addRawFiles}
          onRemove={() => {
            setFiles([]);
            setExtracted(null);
            setMessages([]);
            onFileChange?.(null);
          }}
          onLoadSample={loadSample}
          label="Drop PDF to chat, summarize, or translate"
        />

        {/* Quick Local AI Actions */}
        <Card padding={4}>
          <VStack gap={3}>
            <Heading level={3}>Quick Document Actions</Heading>

            <VStack gap={2}>
              <Text size="xsm" weight="semibold">
                Summarize PDF
              </Text>
              <HStack gap={2}>
                <Button
                  label="Key Points"
                  variant={summaryType === 'key-points' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setSummaryType('key-points')}
                />
                <Button
                  label="TL;DR"
                  variant={summaryType === 'tldr' ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setSummaryType('tldr')}
                />
                <Button
                  label="Run"
                  variant="secondary"
                  size="sm"
                  icon={<Wand2 className="w-3.5 h-3.5" />}
                  isDisabled={!aiEnabled || !extracted || isStreaming}
                  onClick={handleSummarize}
                />
              </HStack>
            </VStack>

            <Divider variant="subtle" />

            <VStack gap={2}>
              <Text size="xsm" weight="semibold">
                Translate PDF On-Device
              </Text>
              <HStack gap={2} vAlign="center">
                <div className="flex-1 min-w-0">
                  <Selector
                    label="Target language"
                    isLabelHidden
                    size="sm"
                    options={TARGET_LANGUAGES}
                    value={targetLang}
                    onChange={(v: string | null) => {
                      if (v) setTargetLang(v);
                    }}
                    width="100%"
                  />
                </div>
                <Button
                  label="Translate"
                  variant="secondary"
                  size="sm"
                  icon={<Languages className="w-3.5 h-3.5" />}
                  isDisabled={!aiEnabled || !extracted || isStreaming}
                  onClick={handleTranslate}
                />
              </HStack>
            </VStack>
          </VStack>
        </Card>

        {error && <Banner status="error" title="Local AI Notice" description={error} />}
      </div>

      {/* Right Column: Astryx Chat UI */}
      <div className="lg:col-span-8">
        <Card padding={0}>
          <VStack gap={0}>
            {/* Chat Header */}
            <HStack hAlign="between" vAlign="center" padding={3} gap={2} wrap="wrap">
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={aiEnabled ? 'success' : 'neutral'}
                  isPulsing={isStreaming || extracting}
                  label="Local AI chat status"
                />
                <VStack gap={0}>
                  <Text size="sm" weight="semibold">
                    {modelLabel}
                  </Text>
                  <Text type="supporting" size="2xs" color="secondary">
                    {extracting
                      ? 'Extracting PDF text locally...'
                      : extracted
                      ? `${files[0]?.name} · ${extracted.pageCount} pages indexed locally`
                      : 'Upload a PDF to start a private on-device conversation'}
                  </Text>
                </VStack>
              </HStack>
              <Button
                label="Clear Chat"
                variant="ghost"
                size="sm"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                isDisabled={messages.length === 0}
                onClick={handleResetChat}
              />
            </HStack>
            <Divider variant="subtle" />

            {/* Astryx ChatLayout */}
            <div className="h-[580px] flex flex-col">
              <ChatLayout
                density="compact"
                composer={
                  <ChatComposer
                    density="compact"
                    value={composerValue}
                    onChange={setComposerValue}
                    onSubmit={handleSendPrompt}
                    onStop={handleStop}
                    isStopShown={isStreaming}
                    isDisabled={!aiEnabled || !extracted}
                    placeholder={
                      !aiEnabled
                        ? 'Enable Local Browser AI on the left to chat with your PDF...'
                        : !extracted
                        ? 'Upload a PDF first...'
                        : 'Ask a question about this PDF (runs 100% locally)...'
                    }
                    headerContext={
                      extracted ? (
                        <Text size="2xs" color="secondary">
                          {extracted.pageCount} pages ready · 100% local
                        </Text>
                      ) : undefined
                    }
                  />
                }
                emptyState={
                  <VStack gap={3} hAlign="center" padding={6} maxWidth={480}>
                    <div className="w-11 h-11 rounded-full bg-blue-subtle text-blue-vivid border border-blue-ring flex items-center justify-center">
                      <Bot className="w-5 h-5" />
                    </div>
                    <Heading level={3}>Private On-Device PDF Chat</Heading>
                    <Text type="supporting" size="xsm" color="secondary" justify="center">
                      Opt into your browser&apos;s built-in AI (Chrome or Edge) and drop a PDF to ask questions, summarize, or translate completely offline.
                    </Text>
                    {aiEnabled && extracted && (
                      <HStack gap={1.5} wrap="wrap" hAlign="center">
                        {QUICK_PROMPTS.map((q) => (
                          <Button
                            key={q}
                            label={q}
                            variant="secondary"
                            size="sm"
                            icon={<FileText className="w-3 h-3" />}
                            onClick={() => handleSendPrompt(q)}
                          />
                        ))}
                      </HStack>
                    )}
                  </VStack>
                }
              >
                <ChatMessageList isStreaming={isStreaming} density="compact" align="top">
                  {messages.map((msg) => (
                    <ChatMessage key={msg.id} sender={msg.sender}>
                      <ChatMessageBubble
                        name={
                          msg.sender === 'assistant'
                            ? modelLabel
                            : msg.sender === 'user'
                            ? 'You'
                            : 'PdfManKit Local Index'
                        }
                        metadata={msg.meta}
                        variant={msg.sender === 'system' ? 'ghost' : 'filled'}
                      >
                        <VStack gap={2}>
                          <Markdown
                            density="compact"
                            isStreaming={
                              isStreaming &&
                              msg.sender === 'assistant' &&
                              msg.id === messages[messages.length - 1]?.id
                            }
                          >
                            {msg.content || (isStreaming ? '_Thinking locally..._' : '')}
                          </Markdown>
                          {msg.exportableTranslation && !isStreaming && (
                            <HStack gap={2}>
                              <Button
                                label={`Export ${msg.exportableTranslation.langLabel} as PDF`}
                                variant="secondary"
                                size="sm"
                                icon={<FileOutput className="w-3.5 h-3.5" />}
                                onClick={() =>
                                  exportTranslationAsPdf(
                                    msg.exportableTranslation!.text,
                                    msg.exportableTranslation!.langLabel
                                  )
                                }
                              />
                            </HStack>
                          )}
                        </VStack>
                      </ChatMessageBubble>
                    </ChatMessage>
                  ))}
                </ChatMessageList>
              </ChatLayout>
            </div>
          </VStack>
        </Card>
      </div>
    </div>
  );
}
