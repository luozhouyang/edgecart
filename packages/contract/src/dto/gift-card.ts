import type { Metadata } from "../common/metadata";

/** Only active cards can be spent; disabled cards keep their balance. */
export type GiftCardStatus = "active" | "disabled";

export type GiftCardTransactionType =
  | "issue"
  | "redeem"
  | "refund"
  | "adjust"
  | "disable"
  | "enable"
  | "extend_expiry";

/**
 * Admin-facing card summary. The code hash and optional ciphertext never leave
 * the database: callers see the last four digits and must reveal the code when
 * encryption is configured.
 */
export interface GiftCardDTO {
  id: string;
  codeLast4: string;
  currencyCode: string;
  initialAmount: number;
  balance: number;
  status: GiftCardStatus;
  expiresAt: string | null;
  customerId: string | null;
  orderId: string | null;
  /**
   * True when the server has a decryption key and this card stored an
   * encrypted copy, so the reveal action can succeed.
   */
  revealAvailable: boolean;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface GiftCardTransactionDTO {
  id: string;
  giftCardId: string;
  orderId: string | null;
  paymentId: string | null;
  type: GiftCardTransactionType;
  /** Signed minor units: negative debits, positive credits. */
  amount: number;
  balanceAfter: number;
  idempotencyKey: string | null;
  metadata: Metadata;
  createdAt: string;
}

export interface GiftCardDetailDTO extends GiftCardDTO {
  transactions: GiftCardTransactionDTO[];
}

/**
 * The full code is only returned when it can be recovered: at issue time, on
 * regeneration, or through an explicit reveal. `null` means the code was
 * already issued and cannot be shown again without a reveal.
 */
export interface GiftCardIssuedDTO {
  giftCard: GiftCardDTO;
  code: string | null;
}

export interface GiftCardRevealedDTO {
  giftCard: GiftCardDTO;
  code: string;
}

/**
 * Buyer-facing list of the cards purchased by one order. Codes are not part
 * of the list; the buyer reveals them individually.
 */
export interface OrderGiftCardsResponse {
  giftCards: GiftCardDTO[];
}

export interface CreateGiftCardRequest {
  /** Positive integer minor units. */
  amount: number;
  currencyCode: string;
  customerId?: string;
  /** ISO timestamp; omitted or null means the card never expires. */
  expiresAt?: string | null;
  orderId?: string;
  lineItemId?: string;
  /** Zero-based unit index when the card came from a purchased line item. */
  sequence?: number;
  idempotencyKey?: string;
  metadata?: Metadata;
}

export interface ExtendGiftCardExpiryRequest {
  /** New expiry timestamp; must be in the future and later than the current one. */
  expiresAt: string;
}

export interface GiftCardListQuery {
  status?: GiftCardStatus;
  customerId?: string;
  orderId?: string;
  limit?: number;
  offset?: number;
  order?: string;
}
