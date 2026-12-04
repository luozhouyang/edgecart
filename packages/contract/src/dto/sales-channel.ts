import type { Metadata } from "../common/metadata";

export interface SalesChannelDTO {
  id: string;
  name: string;
  description: string | null;
  isDisabled: boolean;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
