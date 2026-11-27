import type { InferSelectModel } from "drizzle-orm";
import type {
  pluginDelivery,
  pluginInstallation,
  pluginInvocation,
  pluginRelease,
} from "../schema/plugin";

export type PluginReleaseRow = InferSelectModel<typeof pluginRelease>;
export type PluginInstallationRow = InferSelectModel<
  typeof pluginInstallation
>;
export type PluginInvocationRow = InferSelectModel<typeof pluginInvocation>;
export type PluginDeliveryRow = InferSelectModel<typeof pluginDelivery>;

export interface PluginReleaseDTO {
  id: string;
  plugin_id: string;
  version: string;
  manifest: Record<string, unknown>;
  trust_hash: string;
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
  settings: Record<string, unknown>;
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

export function toPluginReleaseDTO(
  row: PluginReleaseRow
): PluginReleaseDTO {
  return {
    id: row.id,
    plugin_id: row.pluginId,
    version: row.version,
    manifest: row.manifest,
    trust_hash: row.trustHash,
    published_at: row.publishedAt.toISOString(),
    yanked_at: row.yankedAt ? row.yankedAt.toISOString() : null,
  };
}

export function toPluginInstallationDTO(
  row: PluginInstallationRow
): PluginInstallationDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    release_id: row.releaseId,
    plugin_id: row.pluginId,
    version: row.version,
    status: row.status,
    granted_capabilities: row.grantedCapabilities,
    trust_hash: row.trustHash,
    settings: row.settings,
    installed_by: row.installedBy ?? null,
    last_error: row.lastError ?? null,
    disabled_at: row.disabledAt ? row.disabledAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPluginInvocationDTO(
  row: PluginInvocationRow
): PluginInvocationDTO {
  return {
    id: row.id,
    request_id: row.requestId ?? null,
    store_id: row.storeId,
    install_id: row.installId,
    plugin_id: row.pluginId,
    plugin_version: row.pluginVersion,
    hook: row.hook,
    status: row.status,
    duration_ms: row.durationMs ?? null,
    cpu_ms: row.cpuMs ?? null,
    sub_requests: row.subRequests ?? null,
    error_code: row.errorCode ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function toPluginDeliveryDTO(
  row: PluginDeliveryRow
): PluginDeliveryDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    installation_id: row.installationId,
    event_id: row.eventId,
    event_type: row.eventType,
    status: row.status,
    attempts: row.attempts,
    next_attempt_at: row.nextAttemptAt.toISOString(),
    last_attempt_at: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    delivered_at: row.deliveredAt
      ? row.deliveredAt.toISOString()
      : null,
    error: row.error ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
