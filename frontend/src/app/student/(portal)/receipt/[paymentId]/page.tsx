'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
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
import { Alert } from '@/components/ui/Alert';
import { LoadingBlock } from '@/components/ui/Spinner';
import { printReceiptFromHtml } from '@/lib/printFeeReceipt';

export default function StudentReceiptPage({
  params,
}: {
  params: Promise<{ paymentId: string }>;
}) {
  const { paymentId } = use(params);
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
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const loadPrintHtml = useCallback(
    async (id: number, selection?: Partial<ReceiptPrintSelection>) => {
      setPrintLoading(true);
      setPrintError('');
      try {
        const html = await api.getStudentPaymentPrintHtml(id, selection);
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
      .getStudentPrintSettings()
      .then(setPrintSettings)
      .catch(() => {});

    api
      .getStudentPayment(parseInt(paymentId, 10))
      .then((p) => {
        setPayment(p);
        setShowPrintModal(true);
      })
      .catch((err) =>
        setError(
          err instanceof ApiError ? err.message : 'Failed to load receipt.',
        ),
      )
      .finally(() => setLoading(false));
  }, [paymentId]);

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

  if (loading) return <LoadingBlock label="Loading receipt…" />;

  if (error || !payment) {
    return (
      <div className="space-y-3">
        <Alert tone="danger">{error || 'Not found'}</Alert>
        <Link href="/student/documents" className="text-sm text-[var(--primary)]">
          ← Documents
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden no-print">
        <div>
          <Link
            href="/student/documents"
            className="text-xs font-medium text-[var(--primary)]"
          >
            ← Documents
          </Link>
          <h1 className="mt-1 text-xl font-bold text-slate-900">Fee receipt</h1>
          <p className="text-sm text-[var(--muted)]">
            Synced with Fee Management print settings · {payment.receiptNumber}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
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

      <div className="overflow-auto rounded-xl border border-[var(--border)] bg-slate-100 p-4 print:border-0 print:bg-white print:p-0">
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
