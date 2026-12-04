export type ApiKeyType = "publishable" | "secret";

export interface ApiKeyDTO {
  id: string;
  title: string;
  type: ApiKeyType;
  redacted: string;
  last_used_at: string | null;
  created_by: string;
  revoked_at: string | null;
  sales_channel_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface ApiKeyCreatedDTO extends ApiKeyDTO {
  /** Raw token. Returned only once, at creation time. */
  token: string;
}
