import type { MerchantRule } from "../common/merchant-rules";
import type {
  PluginManifestDocument,
  PluginSettings,
} from "../common/data";

export interface PluginReleaseDTO {
  id: string;
  plugin_id: string;
  version: string;
  manifest: PluginManifestDocument;
  trust_hash: string;
  bundle_key: string;
  bundle_hash: string;
  signature: string | null;
  publisher_id: string | null;
  review_status: string;
  published_at: string;
  yanked_at: string | null;
}

export interface PluginInstallationDTO {
  id: string;
  store_id: string;
  release_id: string;
  plugin_id: string;
  version: string;
  status: string;
  granted_capabilities: string[];
  trust_hash: string;
  settings: PluginSettings;
  installed_by: string | null;
  last_error: string | null;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PluginInvocationDTO {
  id: string;
  request_id: string | null;
  store_id: string;
  install_id: string;
  plugin_id: string;
  plugin_version: string;
  hook: string;
  status: string;
  duration_ms: number | null;
  cpu_ms: number | null;
  sub_requests: number | null;
  error_code: string | null;
  created_at: string;
}

export interface PluginDeliveryDTO {
  id: string;
  store_id: string;
  installation_id: string;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  last_attempt_at: string | null;
  delivered_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PluginPublisherDTO {
  id: string;
  name: string;
  email: string | null;
  homepage: string | null;
  public_key: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface PluginPublisherKeyDTO {
  id: string;
  publisher_id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface PluginReviewDTO {
  id: string;
  release_id: string;
  status: string;
  reviewer_id: string | null;
  note: string | null;
  created_at: string;
}

export interface MerchantRuleSetDTO {
  id: string;
  store_id: string;
  version: number;
  status: string;
  rules: MerchantRule[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PluginUsageDTO {
  install_id: string;
  store_id: string;
  period: string;
  invocations: number;
  errors: number;
  updated_at: string;
}
