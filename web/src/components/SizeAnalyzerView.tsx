import React from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { ArrowRight } from 'lucide-react';
import type { SizeAnalysisReport } from '../types';
import { formatBytes } from '../worker/client';

const CAT_COLORS: Record<string, string> = {
  Images: '#6366f1',
  Fonts: '#0ea5e9',
  'Content Streams': '#10b981',
  'Annotations & Forms': '#f59e0b',
  Metadata: '#ec4899',
  'Structure & Other': '#94a3b8',
};

export function SizeAnalyzerView({
  report,
  onCompressClick,
}: {
  report: SizeAnalysisReport;
  onCompressClick?: () => void;
}) {
  const maxPageBytes = Math.max(...report.pages.map((p) => p.bytes), 1);

  return (
    <VStack gap={4}>
      {/* KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Size', val: formatBytes(report.total_bytes) },
          { label: 'Pages', val: String(report.page_count) },
          { label: 'PDF Objects', val: String(report.object_count) },
          { label: 'PDF Version', val: `v${report.pdf_version}` },
        ].map((kpi) => (
          <Card key={kpi.label} padding={3}>
            <VStack gap={1}>
              <Text type="supporting" size="xsm" color="secondary">
                {kpi.label}
              </Text>
              <Text type="code" size="xl" weight="bold" hasTabularNumbers>
                {kpi.val}
              </Text>
            </VStack>
          </Card>
        ))}
      </div>

      {/* Category Stacked Bar */}
      <Card padding={4}>
        <VStack gap={3}>
          <Heading level={4}>Storage Breakdown by Component</Heading>
          <div className="h-4 w-full rounded-full overflow-hidden flex bg-muted">
            {report.categories
              .filter((c) => c.percent > 0.3)
              .map((c) => (
                <div
                  key={c.name}
                  style={{ width: `${c.percent}%`, backgroundColor: CAT_COLORS[c.name] || '#64748b' }}
                  title={`${c.name}: ${formatBytes(c.bytes)} (${c.percent.toFixed(1)}%)`}
                  className="h-full"
                />
              ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {report.categories.map((c) => (
              <div
                key={c.name}
                className="flex items-center justify-between text-xs p-2.5 rounded-md bg-muted/60 border border-border"
              >
                <HStack gap={2} vAlign="center" className="min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: CAT_COLORS[c.name] || '#64748b' }}
                  />
                  <Text size="xsm" weight="medium" maxLines={1}>
                    {c.name}
                  </Text>
                </HStack>
                <Text type="code" size="xsm" weight="semibold" hasTabularNumbers>
                  {formatBytes(c.bytes)} ({c.percent.toFixed(1)}%)
                </Text>
              </div>
            ))}
          </div>
        </VStack>
      </Card>

      {/* Recommendations */}
      <Banner
        status="info"
        title="Optimization Recommendations"
        collapsible={false}
        endContent={
          onCompressClick ? (
            <Button
              label="Compress Now"
              variant="primary"
              size="sm"
              endContent={<ArrowRight className="w-3.5 h-3.5" />}
              onClick={onCompressClick}
            />
          ) : undefined
        }
      >
        <ul className="space-y-1 text-xs text-primary list-disc pl-4">
          {report.recommendations.map((rec, i) => (
            <li key={i}>{rec}</li>
          ))}
        </ul>
      </Banner>

      {/* Per-Page Footprint */}
      {report.pages.length > 0 && (
        <Card padding={4}>
          <VStack gap={3}>
            <Heading level={4}>Per-Page Weight</Heading>
            <VStack gap={2} maxWidth="100%">
              {report.pages.map((p) => (
                <div key={p.page_number} className="grid grid-cols-12 items-center gap-3">
                  <div className="col-span-2">
                    <Text type="code" size="xsm" color="secondary">
                      Page {p.page_number}
                    </Text>
                  </div>
                  <div className="col-span-6">
                    <ProgressBar
                      label={`Page ${p.page_number} size`}
                      isLabelHidden
                      value={p.bytes}
                      max={maxPageBytes}
                    />
                  </div>
                  <div className="col-span-2 text-right">
                    <Text type="code" size="xsm" weight="semibold" hasTabularNumbers>
                      {formatBytes(p.bytes)}
                    </Text>
                  </div>
                  <div className="col-span-2 text-right">
                    <Text type="supporting" size="xsm" color="secondary">
                      {p.image_count} img
                    </Text>
                  </div>
                </div>
              ))}
            </VStack>
          </VStack>
        </Card>
      )}

      {/* Largest Objects Table */}
      {report.largest_objects.length > 0 && (
        <Card padding={0}>
          <div className="px-4 py-3 border-b border-border">
            <Heading level={4}>Largest PDF Objects</Heading>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-muted text-secondary font-medium border-b border-border">
                <tr>
                  <th className="px-3 py-2">Object</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Filter</th>
                  <th className="px-3 py-2 text-right">Stored Size</th>
                  <th className="px-3 py-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {report.largest_objects.slice(0, 12).map((o) => (
                  <tr key={o.object_id} className="hover:bg-muted/40">
                    <td className="px-3 py-2 font-mono text-secondary">{o.object_id}</td>
                    <td className="px-3 py-2 font-medium text-primary">{o.category}</td>
                    <td className="px-3 py-2 text-secondary">{o.subtype}</td>
                    <td className="px-3 py-2 font-mono text-secondary">{o.filter}</td>
                    <td className="px-3 py-2 font-mono font-semibold text-primary text-right">
                      {formatBytes(o.bytes)}
                    </td>
                    <td className="px-3 py-2 text-secondary">{o.details || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </VStack>
  );
}
