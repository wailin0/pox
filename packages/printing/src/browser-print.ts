/**
 * Browser thermal receipt printing via a hidden iframe using `srcdoc`.
 * Never uses `dangerouslySetInnerHTML` or `document.write`.
 * Print failures return `{ ok: false, error }` so checkout is never disrupted
 * (OFFLINE_ARCHITECTURE.md §3.2).
 */
import { renderReceiptHtml } from './formatter.js';
import type { PaperWidth, PrintReceiptResult, ReceiptData } from './types.js';

const LOAD_TIMEOUT_MS = 5_000;
const CLEANUP_DELAY_MS = 1_000;

/**
 * Renders `receipt` as standalone HTML inside a hidden `iframe` (`srcdoc`),
 * invokes `contentWindow.print()`, and removes the frame after printing.
 */
export async function printReceipt(
  receipt: ReceiptData,
  width: PaperWidth,
): Promise<PrintReceiptResult> {
  if (typeof document === 'undefined' || !document.body) {
    return { ok: false, error: 'Browser print is unavailable outside a DOM environment' };
  }

  let html: string;
  try {
    html = renderReceiptHtml(receipt, width);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.title = 'Receipt print frame';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    try {
      iframe.remove();
    } catch {
      // Ignore cleanup errors if the frame was already detached.
    }
  };

  return new Promise<PrintReceiptResult>((resolve) => {
    let settled = false;
    const finish = (result: PrintReceiptResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    const loadTimer = setTimeout(() => {
      cleanup();
      finish({ ok: false, error: 'Timed out waiting for print frame to load' });
    }, LOAD_TIMEOUT_MS);

    iframe.addEventListener(
      'load',
      () => {
        clearTimeout(loadTimer);
        const frameWindow = iframe.contentWindow;
        if (!frameWindow) {
          cleanup();
          finish({ ok: false, error: 'Print frame window is unavailable' });
          return;
        }

        const scheduleCleanup = (): void => {
          setTimeout(cleanup, CLEANUP_DELAY_MS);
        };

        try {
          frameWindow.addEventListener('afterprint', cleanup, { once: true });
        } catch {
          // Some environments do not support afterprint listeners on iframe windows.
        }

        try {
          frameWindow.focus();
          frameWindow.print();
          scheduleCleanup();
          finish({ ok: true });
        } catch (err) {
          cleanup();
          finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      },
      { once: true },
    );

    iframe.addEventListener(
      'error',
      () => {
        clearTimeout(loadTimer);
        cleanup();
        finish({ ok: false, error: 'Failed to load receipt print frame' });
      },
      { once: true },
    );

    try {
      iframe.srcdoc = html;
      document.body.appendChild(iframe);
    } catch (err) {
      clearTimeout(loadTimer);
      cleanup();
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
