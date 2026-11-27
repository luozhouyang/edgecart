/** Transport-agnostic contract between the delivery queue and a mail provider. */

export interface OutboundEmail {
  to: string;
  /** Display name for the sender, usually the store name. */
  fromName?: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailTransport {
  /** Stable identifier persisted on the delivery row (`cloudflare_email`, `smtp`). */
  readonly provider: string;
  send(message: OutboundEmail): Promise<{ messageId?: string }>;
}
