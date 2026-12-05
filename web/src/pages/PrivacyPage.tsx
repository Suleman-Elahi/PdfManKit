import React from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { SITE } from '../site';

function Bullets({ items }: { items: string[] }) {
  return (
    <VStack gap={1.5}>
      {items.map((item) => (
        <HStack key={item} gap={2} vAlign="start">
          <Text size="sm" color="secondary">
            •
          </Text>
          <Text type="supporting" size="sm" color="secondary">
            {item}
          </Text>
        </HStack>
      ))}
    </VStack>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <VStack gap={2}>
      <Heading level={2}>{title}</Heading>
      {children}
    </VStack>
  );
}

export function PrivacyPage({ onNavigate }: { onNavigate: (page: 'terms' | 'overview') => void }) {
  return (
    <VStack gap={6} maxWidth={820}>
      <VStack gap={2}>
        <Heading level={1} type="display-3">
          Privacy Policy
        </Heading>
        <Text type="supporting" size="xsm" color="secondary">
          Last updated {SITE.updatedLabel}
        </Text>
      </VStack>

      <Text type="body" color="secondary">
        PdfManKit is built so your documents never leave your device. This page explains
        what that means in plain language.
      </Text>

      <Section title="The short version">
        <Bullets
          items={[
            'We do not upload, store or inspect your files.',
            'All PDF processing runs locally in your browser.',
            'File sharing is peer-to-peer and encrypted.',
            'No account is required.',
          ]}
        />
      </Section>

      <Section title="File processing">
        <Text type="supporting" size="sm" color="secondary">
          When you open a PDF, your browser reads it and the work happens on your device.
          PdfManKit does not send the file or its contents to us or to anyone else. Files
          stay in your browser memory and are discarded when you close or reload the tab,
          unless you download an output file.
        </Text>
      </Section>

      <Section title="Sharing files">
        <Text type="supporting" size="sm" color="secondary">
          The P2P Share tool uses WebRTC to send a file directly from one browser to
          another with end-to-end encryption. The file does not pass through PdfManKit
          servers. To establish a connection, browsers may contact public connection
          servers that see network address information needed to connect the two peers,
          but never your file contents. You choose the recipient through the offer and
          answer handshake.
        </Text>
      </Section>

      <Section title="On-device AI and optional downloads">
        <Text type="supporting" size="sm" color="secondary">
          AI features use models built into your browser, available in Chrome and Edge,
          and run on your device. They are off by default. Optional OCR and parsing
          features download model files only after you explicitly enable them. Those
          downloads come from the provider&apos;s servers and are subject to that
          provider&apos;s terms. We never receive your documents.
        </Text>
      </Section>

      <Section title="Ads and sponsorships">
        <Text type="supporting" size="sm" color="secondary">
          PdfManKit is free and may show ads or sponsorships. Ad spaces are clearly
          marked. If third-party ad partners are enabled, they may use cookies or similar
          technologies and collect device or browser information under their own privacy
          policies. You can block ads with your browser or an extension.
        </Text>
      </Section>

      <Section title="Offline use">
        <Text type="supporting" size="sm" color="secondary">
          The app can cache its own files on your device so it keeps working offline.
          That cache contains app code and assets, never your documents.
        </Text>
      </Section>

      <Section title="Third-party links">
        <Text type="supporting" size="sm" color="secondary">
          Some pages link to third-party sites, such as donation or source-code pages.
          Their privacy practices are governed by their own policies.
        </Text>
      </Section>

      <Section title="Children">
        <Text type="supporting" size="sm" color="secondary">
          PdfManKit is a general-purpose tool and is not directed to children under 13.
        </Text>
      </Section>

      <Section title="Changes">
        <Text type="supporting" size="sm" color="secondary">
          We may update this policy. The date at the top changes when we do.
        </Text>
      </Section>

      <Section title="Contact">
        <Text type="supporting" size="sm" color="secondary">
          Questions or requests? Open an issue at{' '}
          <Link href={SITE.contactUrl} isExternalLink type="supporting" size="sm">
            the PdfManKit project page
          </Link>
          .
        </Text>
      </Section>

      <HStack gap={4} wrap="wrap" paddingBlockStart={2}>
        <Link onClick={() => onNavigate('terms')} type="label">
          Terms of Service
        </Link>
        <Link onClick={() => onNavigate('overview')} type="label">
          Back to Overview
        </Link>
      </HStack>
    </VStack>
  );
}
