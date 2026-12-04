import type { AdminTranslationsResource, DeletedResponse, TranslationDTO, TranslationRequest, TranslationsEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createTranslationsResource(
  request: AdminRequest
): AdminTranslationsResource {
  return {
    async list(query) {
      const body = await request<{ translations: TranslationDTO[] }>(
        withQuery("/translations", {
          entity_type: query?.entity_type,
          entity_id: query?.entity_id,
          locale: query?.locale,
        })
      );
      return body.translations;
    },

    async create(input: TranslationRequest) {
      const body = await request<
        TranslationsEntityResponse
      >("/translations", { method: "POST", body: input });
      return body.translations;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/translations/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
