export type ListResponse<K extends string, T> = {
  [P in K]: T[];
} & {
  count: number;
  offset: number;
  limit: number;
};

export type EntityResponse<K extends string, T> = { [P in K]: T };

export interface DeletedResponse {
  id: string;
  object: string;
  deleted: true;
}
