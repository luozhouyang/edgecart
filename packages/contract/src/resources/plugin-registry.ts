import type {
  PluginInstallationDTO,
  PluginPublisherDTO,
  PluginPublisherKeyDTO,
  PluginReleaseDTO,
  PluginReviewDTO,
  PluginUsageDTO,
} from "../dto/plugin";

export interface PluginPublisherWithKeysDTO extends PluginPublisherDTO {
  keys: PluginPublisherKeyDTO[];
}

export interface PluginRegistryReleaseDTO extends PluginReleaseDTO {
  publisher: PluginPublisherDTO | null;
}

export interface PluginRegistryReleasePageDTO {
  releases: PluginRegistryReleaseDTO[];
  count: number;
  limit: number;
  offset: number;
}

export interface PluginRegistryUsageDTO {
  period: string;
  usage: PluginUsageDTO[];
}

export interface PluginReviewDecisionDTO {
  release: PluginReleaseDTO;
  review: PluginReviewDTO;
}

export interface CreatePluginPublisherRequest {
  name: string;
  email?: string;
  homepage?: string;
  publicKey: string;
}

export interface PluginRegistryReleaseQuery {
  reviewStatus?: string;
  pluginId?: string;
  limit?: number;
  offset?: number;
}

export interface UpgradePluginInstallRequest {
  releaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
}

export interface CreatedPluginPublisherKeyDTO {
  key: string;
  publisherKey: PluginPublisherKeyDTO;
}

export interface AdminPluginRegistryResource {
  listPublishers(): Promise<PluginPublisherWithKeysDTO[]>;
  createPublisher(input: CreatePluginPublisherRequest): Promise<PluginPublisherDTO>;
  createPublisherKey(
    publisherId: string,
    name: string
  ): Promise<CreatedPluginPublisherKeyDTO>;
  suspendPublisher(publisherId: string): Promise<PluginPublisherDTO>;
  revokePublisherKey(
    publisherId: string,
    keyId: string
  ): Promise<PluginPublisherKeyDTO>;
  listReleases(
    query?: PluginRegistryReleaseQuery
  ): Promise<PluginRegistryReleasePageDTO>;
  approveRelease(
    releaseId: string,
    note?: string
  ): Promise<PluginReviewDecisionDTO>;
  rejectRelease(
    releaseId: string,
    note?: string
  ): Promise<PluginReviewDecisionDTO>;
  upgradeInstall(
    installId: string,
    input: UpgradePluginInstallRequest
  ): Promise<PluginInstallationDTO>;
  getUsage(period: string): Promise<PluginRegistryUsageDTO>;
}
