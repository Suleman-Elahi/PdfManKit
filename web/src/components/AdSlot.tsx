import React from 'react';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/Stack';

export type AdSlotVariant = 'leaderboard' | 'rectangle' | 'in-feed' | 'sidebar';

const VARIANT_META: Record<
  AdSlotVariant,
  { size: string; minHeight: string; note: string }
> = {
  leaderboard: {
    size: '728 × 90',
    minHeight: 'min-h-[90px]',
    note: 'Top-of-page banner',
  },
  rectangle: {
    size: '300 × 250',
    minHeight: 'min-h-[250px]',
    note: 'Sidebar card',
  },
  'in-feed': {
    size: 'Responsive',
    minHeight: 'min-h-[120px]',
    note: 'Between content sections',
  },
  sidebar: {
    size: '300 × 600',
    minHeight: 'min-h-[600px]',
    note: 'Sticky side rail',
  },
};

/**
 * Advertising placeholder.
 *
 * Drop your ad network snippet (or a direct sponsor link) inside `children`
 * and the reserved space is replaced automatically. Keep the outer frame so
 * layout does not shift when a real ad loads.
 */
export function AdSlot({
  id,
  variant = 'in-feed',
  label = 'Advertisement',
  children,
}: {
  id: string;
  variant?: AdSlotVariant;
  label?: string;
  children?: React.ReactNode;
}) {
  const meta = VARIANT_META[variant];
  return (
    <div
      data-ad-slot={id}
      data-ad-variant={variant}
      role="complementary"
      aria-label={label}
      className={`${meta.minHeight} w-full rounded-xl border border-dashed border-border bg-muted/40 flex items-center justify-center overflow-hidden`}
    >
      {children ?? (
        <VStack gap={1} hAlign="center" vAlign="center" padding={4}>
          <Text type="supporting" size="2xs" color="secondary">
            {label.toUpperCase()}
          </Text>
          <Text size="sm" weight="semibold" color="secondary">
            {meta.size}
          </Text>
          <Text type="supporting" size="2xs" color="secondary">
            {meta.note} · Sponsorship keeps every tool free
          </Text>
        </VStack>
      )}
    </div>
  );
}
