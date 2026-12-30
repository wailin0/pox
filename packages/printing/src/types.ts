/**
 * Receipt printing types shared across browser thermal printing and future
 * desktop ESC/POS integrations.
 *
 * All monetary amounts are integer minor units; quantities are thousandths (qtyMilli).
 */

export type PaperWidth = '58mm' | '80mm';

export type ReceiptLanguage = 'en' | 'my';

export type ReceiptVerificationStatus =
  'NOT_REQUIRED' | 'UNVERIFIED' | 'CASHIER_CONFIRMED' | 'GATEWAY_VERIFIED';

export interface ReceiptLineItem {
  readonly productName: string;
  readonly variantName?: string | null | undefined;
  readonly unitName: string;
  /** Quantity in thousandths (1000 = 1 unit). */
  readonly qtyMilli: number;
  /** Unit price in integer minor units. */
  readonly unitPrice: number;
  /** Gross line amount before discounts, in minor units. */
  readonly grossAmount: number;
  /** Line discount amount, in minor units. */
  readonly discountAmount: number;
  /** Tax amount for this line, in minor units. */
  readonly taxAmount: number;
  /** Final line net total, in minor units. */
  readonly netTotal: number;
}

export interface ReceiptPaymentLine {
  readonly method: string;
  /** Applied payment amount in minor units. */
  readonly amount: number;
  /** Cash tendered by customer in minor units (cash payments). */
  readonly tendered?: number | undefined;
  /** Change returned to customer in minor units (cash payments). */
  readonly changeGiven?: number | undefined;
  readonly verificationStatus: ReceiptVerificationStatus;
  /** Optional transaction reference (e.g. wallet or bank reference). */
  readonly reference?: string | null | undefined;
}

export interface ReceiptData {
  readonly shopName: string;
  readonly branchName: string;
  readonly branchAddress?: string | null | undefined;
  readonly branchPhone?: string | null | undefined;
  readonly receiptNumber: string;
  /** UTC ISO 8601 timestamp of the sale. */
  readonly occurredAt: string;
  /** Branch-local business date (YYYY-MM-DD). */
  readonly businessDate: string;
  /** IANA time zone for branch display; defaults to Asia/Yangon. */
  readonly timeZone?: string | undefined;
  readonly cashierName: string;
  readonly customerName?: string | null | undefined;
  readonly currencyCode: string;
  readonly currencyExponent: number;
  readonly headerText?: string | null | undefined;
  readonly footerText?: string | null | undefined;
  readonly items: readonly ReceiptLineItem[];
  readonly subtotal: number;
  readonly lineDiscountTotal: number;
  readonly orderDiscountTotal: number;
  readonly taxTotal: number;
  readonly taxAdded: number;
  readonly roundingAmount: number;
  readonly total: number;
  readonly paidTotal: number;
  readonly creditAmount: number;
  readonly payments: readonly ReceiptPaymentLine[];
  readonly isReprint?: boolean | undefined;
  readonly savedLocallyOnly?: boolean | undefined;
  readonly language?: ReceiptLanguage | undefined;
}

export interface PrintReceiptResult {
  readonly ok: boolean;
  readonly error?: string;
}
