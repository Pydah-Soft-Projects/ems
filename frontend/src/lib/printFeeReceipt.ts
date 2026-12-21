/**
 * Print an HTML receipt document returned by the Fee Management Portal's
 * print service API using a hidden iframe (no popup window required).
 */
export function printReceiptFromHtml(html: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const iframeId = 'ems-fee-receipt-print-frame';
  const existing = document.getElementById(iframeId);
  if (existing) {
    existing.remove();
  }

  const iframe = document.createElement('iframe');
  iframe.id = iframeId;
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none;';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument || win?.document;
  if (!win || !doc) {
    throw new Error('Unable to prepare print document. Please try again.');
  }

  let printed = false;
  const cleanup = () => {
    setTimeout(() => {
      const el = document.getElementById(iframeId);
      if (el) el.remove();
    }, 1500);
  };

  const triggerPrint = () => {
    if (printed) return;
    printed = true;
    try {
      win.focus();
      win.print();
    } finally {
      cleanup();
    }
  };

  iframe.onload = () => {
    setTimeout(triggerPrint, 250);
  };

  doc.open();
  doc.write(html);
  doc.close();

  // Safety fallback in case onload doesn't fire after document.write
  setTimeout(triggerPrint, 2500);
}
