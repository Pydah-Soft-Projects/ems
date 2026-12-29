/** UPI online convenience / bank charges — 2.2% of exam fee */
export const UPI_CONVENIENCE_FEE_RATE = 0;

export function isDuplicateHallTicketFeeRecord(
  feeBreakdown?: Array<{ subjectCode?: string | null }> | null,
) {
  return (feeBreakdown ?? []).some((item) => {
    const code = String(item?.subjectCode ?? '').trim().toUpperCase();
    return code === 'DHT' || code.includes('DUPLICATE');
  });
}

export function feeRecordDisplayName(
  feeRecord?:
    | {
        feeLabel?: string | null;
        feeBreakdown?: Array<{
          subjectCode?: string | null;
          subjectName?: string | null;
          feeHeadName?: string | null;
        }> | null;
        exam?: { name?: string | null } | null;
      }
    | null,
) {
  if (isDuplicateHallTicketFeeRecord(feeRecord?.feeBreakdown)) {
    return 'Duplicate hall ticket fee';
  }
  if (feeRecord?.exam?.name) {
    return feeRecord.exam.name;
  }
  if (feeRecord?.feeLabel) {
    return feeRecord.feeLabel;
  }
  const headNames = (feeRecord?.feeBreakdown ?? [])
    .map((item) => item?.feeHeadName || item?.subjectName)
    .filter(Boolean);
  if (headNames.length > 0) {
    return headNames.join(' + ');
  }
  return 'Exam fee';
}

export function calcUpiConvenienceFee(
  baseAmount: number | string,
  _paymentMethod?: string,
) {
  const base = Math.round(Number(baseAmount) * 100) / 100;
  return {
    base,
    convenienceFee: 0,
    total: base,
    applies: false as const,
    rate: 0,
  };
}

export function paymentLineLabel(payment: {
  remarks?: string | null;
  gatewayResponse?: string | null;
  feeRecord?: {
    exam?: { name?: string } | null;
    feeBreakdown?: Array<{ subjectCode?: string | null }> | null;
  };
}) {
  const gw = payment.gatewayResponse ?? '';
  if (
    gw.includes('convenience_fee') ||
    payment.remarks?.toLowerCase().includes('convenience')
  ) {
    return 'UPI convenience / bank charges (2.2%)';
  }
  return feeRecordDisplayName(payment.feeRecord);
}
