export interface AdminListQuery {
  limit?: number;
  offset?: number;
  order?: string;
  q?: string;
  fields?: string;
}

export interface AdminCountResponse {
  count: number;
}
