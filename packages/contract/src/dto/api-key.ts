export type ApiKeyType = "publishable" | "secret";

export interface ApiKeyDTO {
  id: string;
  title: string;
  type: ApiKeyType;
  redacted: string;
  lastUsedAt: string | null;
  createdBy: string;
  revokedAt: string | null;
  salesChannelIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyCreatedDTO extends ApiKeyDTO {
  /** Raw token. Returned only once, at creation time. */
  token: string;
}
