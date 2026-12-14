import type { EntityResponse, ListResponse } from "../common/pagination";
import type {
  CreateGiftCardRequest,
  ExtendGiftCardExpiryRequest,
  GiftCardDTO,
  GiftCardDetailDTO,
  GiftCardIssuedDTO,
  GiftCardListQuery,
  GiftCardRevealedDTO,
} from "../dto/gift-card";
import type { AdminMutationOptions } from "./payments";

export type GiftCardEntityResponse = EntityResponse<"giftCard", GiftCardDTO>;
export type GiftCardDetailEntityResponse = EntityResponse<
  "giftCard",
  GiftCardDetailDTO
>;
export type GiftCardListResponse = ListResponse<"giftCards", GiftCardDTO>;

export interface AdminGiftCardsResource {
  list(query?: GiftCardListQuery): Promise<GiftCardListResponse>;
  get(id: string): Promise<GiftCardDetailDTO>;
  issue(
    input: CreateGiftCardRequest,
    options?: AdminMutationOptions
  ): Promise<GiftCardIssuedDTO>;
  disable(id: string): Promise<GiftCardDTO>;
  enable(id: string): Promise<GiftCardDTO>;
  extendExpiry(
    id: string,
    input: ExtendGiftCardExpiryRequest
  ): Promise<GiftCardDTO>;
  regenerateCode(id: string): Promise<GiftCardIssuedDTO>;
  revealCode(id: string): Promise<GiftCardRevealedDTO>;
}
