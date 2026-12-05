import React from 'react';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { SITE } from '../site';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <VStack gap={2}>
      <Heading level={2}>{title}</Heading>
      {children}
    </VStack>
  );
}

function Body({ children }: { children: React.ReactNode }) {
  return (
    <Text type="supporting" size="sm" color="secondary">
      {children}
    </Text>
  );
}

export function TermsPage({ onNavigate }: { onNavigate: (page: 'privacy' | 'overview') => void }) {
  return (
    <VStack gap={6} maxWidth={820}>
      <VStack gap={2}>
        <Heading level={1} type="display-3">
          Terms of Service
        </Heading>
        <Text type="supporting" size="xsm" color="secondary">
          Last updated {SITE.updatedLabel}
        </Text>
      </VStack>

      <Section title="Acceptance">
        <Body>
          By using PdfManKit you agree to these terms. If you do not agree, please do not
          use the service.
        </Body>
      </Section>

      <Section title="What PdfManKit is">
        <Body>
          PdfManKit is a free, browser-based PDF toolkit. Every tool runs on your device.
          The service is provided as-is and may change over time.
        </Body>
      </Section>

      <Section title="Your files and content">
        <Body>
          You keep all rights to your documents. Because processing happens on your
          device, we never receive them. You are responsible for having the right to edit
          or share the files you use, and for keeping backups of your originals.
        </Body>
      </Section>

      <Section title="Acceptable use">
        <Body>
          Do not use PdfManKit to break the law, infringe someone else&apos;s rights,
          distribute malware, or harm others. Do not attempt to disrupt, overload or abuse
          the service.
        </Body>
      </Section>

      <Section title="No warranty">
        <Body>
          The tools are provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;,
          without warranties of any kind, express or implied. PDF editing can be
          imperfect, so please check important documents before relying on the output.
        </Body>
      </Section>

      <Section title="Limitation of liability">
        <Body>
          To the maximum extent permitted by law, PdfManKit and its contributors are not
          liable for indirect, incidental, special, consequential or punitive damages, or
          for lost data or profits, arising from your use of the service. Because the
          service is free, our total liability is limited to the fullest extent the law
          allows.
        </Body>
      </Section>

      <Section title="Ads and third-party services">
        <Body>
          PdfManKit may show ads or sponsorships and may link to third-party sites. We do
          not control those third parties, and any interaction with them is between you
          and them, under their own terms and policies.
        </Body>
      </Section>

      <Section title="Intellectual property">
        <Body>
          The PdfManKit name, site design and code are protected by intellectual property
          laws. Open-source components are used under their respective licenses, and
          notices are available in the project repository.
        </Body>
      </Section>

      <Section title="Changes and availability">
        <Body>
          We may modify, suspend or discontinue features at any time. We may update these
          terms; continued use after an update means you accept the new terms.
        </Body>
      </Section>

      <Section title="Consumer rights">
        <Body>
          Nothing in these terms limits rights that mandatory consumer protection law
          gives you in your country.
        </Body>
      </Section>

      <Section title="Contact">
        <Body>
          Questions about these terms? Open an issue at{' '}
          <Link href={SITE.contactUrl} isExternalLink type="supporting" size="sm">
            the PdfManKit project page
          </Link>
          .
        </Body>
      </Section>

      <HStack gap={4} wrap="wrap" paddingBlockStart={2}>
        <Link onClick={() => onNavigate('privacy')} type="label">
          Privacy Policy
        </Link>
        <Link onClick={() => onNavigate('overview')} type="label">
          Back to Overview
        </Link>
      </HStack>
    </VStack>
  );
}
