export interface StorefrontListQuery {
  limit?: number;
  offset?: number;
  order?: string;
  q?: string;
}

export interface StorefrontMutationOptions {
  idempotencyKey?: string;
}
