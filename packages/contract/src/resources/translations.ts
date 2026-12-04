import type { DeletedResponse } from "../common/pagination";
import type { TranslationDTO } from "../dto/translation";
import type { TranslationRequest } from "../dto/catalog-requests";

export interface TranslationListQuery {
  entity_type?: string;
  entity_id?: string;
  locale?: string;
}

export interface AdminTranslationsResource {
  list(query?: TranslationListQuery): Promise<TranslationDTO[]>;
  create(input: TranslationRequest): Promise<TranslationDTO[]>;
  delete(id: string): Promise<DeletedResponse>;
}
