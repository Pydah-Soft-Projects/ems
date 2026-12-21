'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import type {
  FeePrintSettingsResponse,
  ReceiptPrintSelection,
} from '@/lib/api';

const DEFAULT_SETTINGS: FeePrintSettingsResponse = {
  defaults: {
    printType: 'NORMAL',
    paperSize: 'A4',
    thermalPaperWidth: '80mm',
    copiesPerPage: 2,
  },
  options: {
    printTypes: [
      { value: 'NORMAL', label: 'Normal Print (A4 / A5)' },
      { value: 'THERMAL', label: 'Thermal Print (Receipt Roll)' },
    ],
    paperSizes: ['A4', 'A5'],
    thermalPaperWidths: [
      { value: '80mm', label: '80mm (Standard)' },
      { value: '58mm', label: '58mm (Compact)' },
    ],
    copiesPerPage: [1, 2],
  },
};

interface PrintTypeModalProps {
  open: boolean;
  onClose: () => void;
  settings: FeePrintSettingsResponse | null;
  printing?: boolean;
  confirmLabel?: string;
  onConfirm: (selection: ReceiptPrintSelection) => void | Promise<void>;
}

export function PrintTypeModal({
  open,
  onClose,
  settings,
  printing = false,
  confirmLabel = 'Apply & Preview',
  onConfirm,
}: PrintTypeModalProps) {
  const effective = settings || DEFAULT_SETTINGS;
  const [selection, setSelection] = useState<ReceiptPrintSelection>(
    effective.defaults,
  );

  useEffect(() => {
    if (open) {
      setSelection((settings || DEFAULT_SETTINGS).defaults);
    }
  }, [open, settings]);

  const { printTypes, paperSizes, thermalPaperWidths, copiesPerPage } =
    effective.options;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Select Print Type"
      description="Choose a print format defined in Fee Management."
      size="md"
    >
      <div className="space-y-5">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Print Type
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {printTypes.map((opt) => {
              const active = selection.printType === opt.value;
              return (
                <label
                  key={opt.value}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm font-medium transition ${
                    active
                      ? 'border-[var(--primary)] bg-red-50/50 text-slate-900'
                      : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="emsPrintType"
                    value={opt.value}
                    checked={active}
                    onChange={() =>
                      setSelection((s) => ({ ...s, printType: opt.value }))
                    }
                    className="h-4 w-4 accent-[var(--primary)]"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {selection.printType === 'THERMAL' ? (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Thermal Roll Width
              </p>
              <div className="space-y-2">
                {thermalPaperWidths.map((w) => {
                  const active = selection.thermalPaperWidth === w.value;
                  return (
                    <label
                      key={w.value}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition ${
                        active
                          ? 'border-[var(--primary)] bg-red-50/50 font-medium text-slate-900'
                          : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="emsThermalWidth"
                        value={w.value}
                        checked={active}
                        onChange={() =>
                          setSelection((s) => ({
                            ...s,
                            thermalPaperWidth: w.value,
                          }))
                        }
                        className="h-4 w-4 accent-[var(--primary)]"
                      />
                      <span>{w.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          ) : (
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Paper Size
              </p>
              <div className="space-y-2">
                {paperSizes.map((size) => {
                  const active = selection.paperSize === size;
                  return (
                    <label
                      key={size}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition ${
                        active
                          ? 'border-[var(--primary)] bg-red-50/50 font-medium text-slate-900'
                          : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="emsPaperSize"
                        value={size}
                        checked={active}
                        onChange={() =>
                          setSelection((s) => ({ ...s, paperSize: size }))
                        }
                        className="h-4 w-4 accent-[var(--primary)]"
                      />
                      <span>{size} Size</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              {selection.printType === 'THERMAL'
                ? 'Receipt Copies'
                : 'Copies Per Page'}
            </p>
            <div className="space-y-2">
              {copiesPerPage.map((count) => {
                const active = selection.copiesPerPage === count;
                return (
                  <label
                    key={count}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition ${
                      active
                        ? 'border-[var(--primary)] bg-red-50/50 font-medium text-slate-900'
                        : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="emsCopiesPerPage"
                      value={count}
                      checked={active}
                      onChange={() =>
                        setSelection((s) => ({ ...s, copiesPerPage: count }))
                      }
                      className="h-4 w-4 accent-[var(--primary)]"
                    />
                    <span>
                      {count} {count === 1 ? 'Copy' : 'Copies'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-4">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={printing}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void onConfirm(selection)}
            disabled={printing}
          >
            {printing ? 'Loading preview…' : confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
