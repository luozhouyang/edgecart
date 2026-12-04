import type { Metadata } from "../common/metadata";

export interface SalesChannelDTO {
  id: string;
  name: string;
  description: string | null;
  is_disabled: boolean;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
