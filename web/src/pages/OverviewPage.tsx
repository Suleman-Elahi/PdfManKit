import React from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import {
  ArrowRight,
  Check,
  CloudOff,
  Gift,
  Heart,
  Lock,
  MonitorSmartphone,
  Share2,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { CATEGORY_META, TOOLS } from '../toolsRegistry';
import type { ToolCategory, ToolId } from '../types';
import { ToolIcon } from '../components/IconMap';
import { AdSlot } from '../components/AdSlot';
import { SITE } from '../site';

const FEATURED: ToolId[] = ['merge', 'compress', 'edit-pdf', 'sign-pdf', 'protect-pdf', 'webrtc-share'];

const PRIVACY_POINTS = [
  'Files are processed on your device, not on a server.',
  'Nothing is uploaded, stored, or shared by PdfManKit.',
  'Works offline after the first page load.',
];

const STEPS = [
  {
    title: 'Pick a tool',
    body: 'Choose from organizing, editing, security, conversion, handwriting and more.',
  },
  {
    title: 'Add your PDF',
    body: 'Drag a file in. It stays in your browser the whole time.',
  },
  {
    title: 'Download the result',
    body: 'Save the finished file, or chain it straight into another tool.',
  },
];

export function OverviewPage({
  onOpenTool,
  onOpenStudio,
  onBrowseCategory,
  onNavigate,
}: {
  onOpenTool: (id: ToolId) => void;
  onOpenStudio: () => void;
  onBrowseCategory: (category: ToolCategory) => void;
  onNavigate: (page: 'privacy' | 'terms') => void;
}) {
  const featured = FEATURED.map((id) => TOOLS.find((t) => t.id === id)).filter(
    (t): t is NonNullable<typeof t> => Boolean(t)
  );

  return (
    <VStack gap={6}>
      {/* Hero */}
      <Card padding={6} elevation="low">
        <VStack gap={4} maxWidth={860}>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Badge variant="green" icon={<Lock className="w-3 h-3" />} label="100% in your browser" />
            <Badge variant="neutral" label="No uploads" />
            <Badge variant="blue" label="Works offline" />
            <Badge variant="purple" label={`${TOOLS.length} tools`} />
          </HStack>

          <Heading level={1} type="display-3">
            Your private PDF workspace.
          </Heading>

          <Text type="body" color="secondary">
            Every tool runs on your device inside your browser. Merge, edit, sign, protect,
            compress, convert and share files without sending them anywhere. No account, no
            upload, no limits.
          </Text>

          <HStack gap={2} wrap="wrap" paddingBlockStart={1}>
            <Button
              label="Open the Studio"
              variant="primary"
              size="md"
              icon={<ArrowRight className="w-4 h-4" />}
              onClick={onOpenStudio}
            />
            <Button
              label="Share a file privately"
              variant="secondary"
              size="md"
              icon={<Share2 className="w-4 h-4" />}
              onClick={() => onOpenTool('webrtc-share')}
            />
            <Link
              href={SITE.donateUrl}
              isExternalLink
              isStandalone
              type="label"
              tooltip="Support PdfManKit"
            >
              <HStack gap={1} vAlign="center">
                <Heart className="w-4 h-4" />
                Support the project
              </HStack>
            </Link>
          </HStack>
        </VStack>
      </Card>

      {/* Top banner ad */}
      <AdSlot id="overview-top-leaderboard" variant="leaderboard" />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main column */}
        <VStack gap={6} className="lg:col-span-8">
          <VStack gap={3}>
            <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
              <VStack gap={0}>
                <Heading level={2}>Essentials</Heading>
                <Text type="supporting" size="xsm" color="secondary">
                  The tools people reach for most.
                </Text>
              </VStack>
              <Button label="All tools" variant="ghost" size="sm" onClick={onOpenStudio} />
            </HStack>

            <Grid columns={{ minWidth: 210, max: 3 }} gap={4}>
              {featured.map((tool) => {
                const cat = CATEGORY_META[tool.category];
                return (
                  <ClickableCard
                    key={tool.id}
                    label={`Open ${tool.name}`}
                    padding={4}
                    elevation="none"
                    onClick={() => onOpenTool(tool.id)}
                  >
                    <VStack gap={3} height="100%" vAlign="between">
                      <VStack gap={3}>
                        <div
                          className={`w-10 h-10 rounded-md ${cat.bg} ${cat.text} border ${cat.border} flex items-center justify-center`}
                        >
                          <ToolIcon name={tool.icon} className="w-5 h-5" />
                        </div>
                        <VStack gap={1}>
                          <Heading level={3}>{tool.name}</Heading>
                          <Text type="supporting" size="xsm" color="secondary">
                            {tool.shortDesc}
                          </Text>
                        </VStack>
                      </VStack>
                      <HStack hAlign="between" vAlign="center">
                        <Text type="supporting" size="xsm" color="secondary">
                          {cat.label}
                        </Text>
                        <Text size="xsm" weight="semibold" color="accent">
                          Open →
                        </Text>
                      </HStack>
                    </VStack>
                  </ClickableCard>
                );
              })}
            </Grid>
          </VStack>

          <AdSlot id="overview-in-feed" variant="in-feed" />

          <VStack gap={3}>
            <VStack gap={0}>
              <Heading level={2}>Browse by category</Heading>
              <Text type="supporting" size="xsm" color="secondary">
                Jump straight into a workspace.
              </Text>
            </VStack>
            <Grid columns={{ minWidth: 220, max: 2 }} gap={3}>
              {(Object.keys(CATEGORY_META) as ToolCategory[]).map((cat) => {
                const meta = CATEGORY_META[cat];
                const count = TOOLS.filter((t) => t.category === cat).length;
                return (
                  <ClickableCard
                    key={cat}
                    label={`Browse ${meta.label}`}
                    padding={4}
                    elevation="none"
                    onClick={() => onBrowseCategory(cat)}
                  >
                    <HStack gap={3} vAlign="center" hAlign="between">
                      <HStack gap={3} vAlign="center">
                        <div
                          className={`w-9 h-9 rounded-md ${meta.bg} ${meta.text} border ${meta.border} flex items-center justify-center`}
                        >
                          <Sparkles className="w-4 h-4" />
                        </div>
                        <VStack gap={0}>
                          <Text weight="semibold" size="sm">
                            {meta.label}
                          </Text>
                          <Text type="supporting" size="xsm" color="secondary">
                            {count} tool{count === 1 ? '' : 's'}
                          </Text>
                        </VStack>
                      </HStack>
                      <ArrowRight className="w-4 h-4 opacity-60" />
                    </HStack>
                  </ClickableCard>
                );
              })}
            </Grid>
          </VStack>

          <VStack gap={3}>
            <Heading level={2}>How it works</Heading>
            <Grid columns={{ minWidth: 200, max: 3 }} gap={4}>
              {STEPS.map((step, index) => (
                <Card key={step.title} padding={4}>
                  <VStack gap={2}>
                    <Badge variant="neutral" label={`Step ${index + 1}`} />
                    <Text weight="semibold">{step.title}</Text>
                    <Text type="supporting" size="xsm" color="secondary">
                      {step.body}
                    </Text>
                  </VStack>
                </Card>
              ))}
            </Grid>
          </VStack>
        </VStack>

        {/* Side rail */}
        <VStack gap={4} className="lg:col-span-4">
          <AdSlot id="overview-sidebar-rectangle" variant="rectangle" />

          <Card padding={5} variant="muted">
            <VStack gap={3}>
              <HStack gap={2} vAlign="center">
                <Gift className="w-5 h-5" />
                <Heading level={3}>Keep it free</Heading>
              </HStack>
              <Text type="supporting" size="xsm" color="secondary">
                PdfManKit is free to use. Ads and optional donations pay for hosting,
                development and new tools.
              </Text>
              <Link href={SITE.donateUrl} isExternalLink isStandalone type="label">
                <HStack gap={1} vAlign="center">
                  <Heart className="w-4 h-4" />
                  Donate
                </HStack>
              </Link>
            </VStack>
          </Card>

          <Card padding={5}>
            <VStack gap={3}>
              <HStack gap={2} vAlign="center">
                <ShieldCheck className="w-5 h-5" />
                <Heading level={3}>Private by design</Heading>
              </HStack>
              <VStack gap={2}>
                {PRIVACY_POINTS.map((point) => (
                  <HStack key={point} gap={2} vAlign="start">
                    <Check className="w-4 h-4 shrink-0 mt-0.5" />
                    <Text type="supporting" size="xsm" color="secondary">
                      {point}
                    </Text>
                  </HStack>
                ))}
              </VStack>
              <Divider variant="subtle" />
              <HStack gap={2} wrap="wrap">
                <Badge variant="green" icon={<CloudOff className="w-3 h-3" />} label="No cloud" />
                <Badge variant="blue" icon={<WifiOff className="w-3 h-3" />} label="Offline ready" />
                <Badge
                  variant="purple"
                  icon={<MonitorSmartphone className="w-3 h-3" />}
                  label="Desktop & mobile"
                />
              </HStack>
              <HStack gap={3} wrap="wrap">
                <Link onClick={() => onNavigate('privacy')} type="supporting" size="xsm">
                  Privacy Policy
                </Link>
                <Link onClick={() => onNavigate('terms')} type="supporting" size="xsm">
                  Terms of Service
                </Link>
              </HStack>
            </VStack>
          </Card>

          <AdSlot id="overview-sidebar-second" variant="rectangle" />
        </VStack>
      </div>

      <AdSlot id="overview-footer-in-feed" variant="in-feed" />
    </VStack>
  );
}
