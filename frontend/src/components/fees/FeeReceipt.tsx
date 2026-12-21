'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { LoadingBlock } from '@/components/ui/Spinner';

interface FeeReceiptProps {
  html: string | null;
  loading: boolean;
  error?: string;
  onRetry?: () => void;
  onSelectPrintType?: () => void;
  iframeRef?: React.RefObject<HTMLIFrameElement | null>;
}

/**
 * Renders the receipt HTML returned by the Fee Management Portal's print service
 * so the on-screen preview matches the exact Fee Management print configuration
 * (Normal A4/A5 or Thermal 58mm/80mm, copies per page, masked heads, etc.).
 */
export function FeeReceipt({
  html,
  loading,
  error,
  onRetry,
  onSelectPrintType,
  iframeRef,
}: FeeReceiptProps) {
  const [frameHeight, setFrameHeight] = useState<number>(620);

  if (loading) {
    return (
      <div className="flex min-h-[320px] items-center justify-center rounded-lg bg-white p-8">
        <LoadingBlock label="Loading receipt from Fee Management print service…" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-lg bg-white p-8 text-center">
        <p className="text-sm font-medium text-[var(--danger)]">{error}</p>
        {onRetry ? (
          <Button type="button" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    );
  }

  if (!html) {
    return (
      <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-lg bg-white p-8 text-center text-sm text-[var(--muted)]">
        <p>Select a print type from Fee Management to load the receipt preview.</p>
        {onSelectPrintType ? (
          <Button type="button" onClick={onSelectPrintType}>
            Select Print Type
          </Button>
        ) : null}
      </div>
    );
  }

  const handleLoad = (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const iframe = e.currentTarget;
    const measure = () => {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow?.document;
        if (!doc) return;
        const nextHeight = Math.max(
          doc.documentElement?.scrollHeight || 0,
          doc.body?.scrollHeight || 0,
          400,
        );
        setFrameHeight(nextHeight + 24);
      } catch {
        // ignore cross-frame measurement errors
      }
    };
    measure();
    // Re-measure after Tailwind CDN / images finish laying out
    setTimeout(measure, 350);
  };

  return (
    <div className="mx-auto w-full overflow-hidden rounded-lg bg-white shadow-sm">
      <iframe
        ref={iframeRef}
        title="Fee Receipt Preview"
        srcDoc={html}
        onLoad={handleLoad}
        style={{ width: '100%', height: `${frameHeight}px`, border: 0 }}
        className="block bg-white"
      />
    </div>
  );
}
