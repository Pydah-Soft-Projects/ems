'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  api,
  ApiError,
  type FeePrintSettingsResponse,
  type ReceiptPrintSelection,
} from '@/lib/api';
import { Payment } from '@/types/fee';
import { FeeReceipt } from '@/components/fees/FeeReceipt';
import { PrintTypeModal } from '@/components/fees/PrintTypeModal';
import { Button } from '@/components/ui/Button';
import { LoadingBlock } from '@/components/ui/Spinner';
import { printReceiptFromHtml } from '@/lib/printFeeReceipt';

export default function FeeReceiptByReferencePage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  const { reference } = use(params);
  const searchParams = useSearchParams();
  const router = useRouter();

  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [printHtml, setPrintHtml] = useState<string | null>(null);
  const [printLoading, setPrintLoading] = useState(false);
  const [printError, setPrintError] = useState('');
  const [printSettings, setPrintSettings] =
    useState<FeePrintSettingsResponse | null>(null);
  const [selectedType, setSelectedType] =
    useState<ReceiptPrintSelection | null>(null);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [applyingType, setApplyingType] = useState(false);
  const verifyingRef = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const loadPrintHtml = useCallback(
    async (id: number, selection?: Partial<ReceiptPrintSelection>) => {
      setPrintLoading(true);
      setPrintError('');
      try {
        const html = await api.getPaymentPrintHtml(id, selection);
        setPrintHtml(html);
        return html;
      } catch (err) {
        setPrintError(
          err instanceof ApiError
            ? err.message
            : 'Failed to load receipt from Fee Management print service.',
        );
        return null;
      } finally {
        setPrintLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    api
      .getFeePrintSettings()
      .then(setPrintSettings)
      .catch(() => {});

    if (verifyingRef.current) return;
    verifyingRef.current = true;
    let active = true;

    async function resolveReceipt() {
      setLoading(true);
      setError('');
      try {
        const paymentIdParam = searchParams.get('paymentId');
        const bizRef = searchParams.get('businessReference') || reference;

        const match = bizRef.match(/EMS-FEE-(\d+)/);
        const feeRecordId = match ? parseInt(match[1], 10) : undefined;

        const verification = await api.verifyRazorpayPayment({
          businessReference: bizRef,
          feeRecordId,
          razorpayOrderId: paymentIdParam || bizRef,
          razorpayPaymentId: paymentIdParam || bizRef,
          razorpaySignature: 'ppg_return',
        });

        if (active && verification?.payment) {
          setPayment(verification.payment);
          setShowPrintModal(true);
          router.replace(`/dashboard/fees/receipt/${verification.payment.id}`);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof ApiError ? err.message : 'Failed to verify payment and load receipt.',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void resolveReceipt();

    return () => {
      active = false;
    };
  }, [reference, searchParams, router]);

  const handleConfirmPrintType = async (selection: ReceiptPrintSelection) => {
    if (!payment || applyingType) return;
    setApplyingType(true);
    setSelectedType(selection);
    try {
      const html = await loadPrintHtml(payment.id, selection);
      if (html) {
        setShowPrintModal(false);
      }
    } finally {
      setApplyingType(false);
    }
  };

  const handlePrint = () => {
    if (!printHtml) {
      setShowPrintModal(true);
      return;
    }
    if (iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.focus();
      iframeRef.current.contentWindow.print();
      return;
    }
    printReceiptFromHtml(printHtml);
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-center">
        <LoadingBlock label="Verifying payment and generating receipt…" />
        <p className="mt-2 text-xs text-[var(--muted)]">Please wait while we confirm your transaction…</p>
      </div>
    );
  }

  if (error || !payment) {
    return (
      <div className="space-y-3 p-6">
        <p className="text-sm font-medium text-[var(--danger)]">{error || 'Receipt not found'}</p>
        <Link href="/dashboard/fees" className="text-sm text-[var(--primary)] hover:underline">
          ← Back to Fee Collection Desk
        </Link>
      </div>
    );
  }

  const roll = payment.feeRecord?.studentRollNumber;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href={
              roll
                ? `/dashboard/fees/collect/${encodeURIComponent(roll)}`
                : '/dashboard/fees'
            }
            className="text-xs font-medium text-[var(--primary)]"
          >
            ← Back to collection
          </Link>
          <h1 className="mt-1 text-xl font-bold text-slate-900">Fee receipt</h1>
          <p className="text-sm text-[var(--muted)]">
            Synced with Fee Management print settings · {payment.receiptNumber}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setShowPrintModal(true)}
            disabled={printLoading}
          >
            Change print type
          </Button>
          <Button
            type="button"
            onClick={handlePrint}
            disabled={printLoading || !printHtml}
          >
            Print receipt
          </Button>
        </div>
      </div>

      <div className="overflow-auto rounded-xl border border-[var(--border)] bg-slate-100 p-4">
        <div className="mx-auto w-[210mm] max-w-full">
          <FeeReceipt
            html={printHtml}
            loading={printLoading}
            error={printError}
            onRetry={() =>
              void loadPrintHtml(payment.id, selectedType || undefined)
            }
            onSelectPrintType={() => setShowPrintModal(true)}
            iframeRef={iframeRef}
          />
        </div>
      </div>

      <PrintTypeModal
        open={showPrintModal}
        onClose={() => setShowPrintModal(false)}
        settings={printSettings}
        printing={applyingType}
        confirmLabel="Show Preview"
        onConfirm={handleConfirmPrintType}
      />
    </div>
  );
}
