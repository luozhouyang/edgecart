export type PaymentCollectionStatus =
  | "not_paid"
  | "awaiting"
  | "authorized"
  | "partially_authorized"
  | "canceled"
  | "failed"
  | "partially_captured"
  | "completed";

export type PaymentSessionStatus =
  | "pending"
  | "requires_more"
  | "authorized"
  | "error"
  | "canceled"
  | "pending_authorization";

export type RefundStatus = "pending" | "succeeded" | "failed" | "canceled";
