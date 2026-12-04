import type {
  MarketplaceCatalogQuery,
  MarketplaceCatalogResponse,
  MarketplaceInstancePluginDetail,
  MarketplaceVersionsResponse,
} from "@edgecart/marketplace-contract";
import { MARKETPLACE_CATALOG_SORTS } from "@edgecart/marketplace-contract";
import type { CommerceDatabase } from "@edgecart/commerce";
import { CommerceError } from "@edgecart/commerce";
import { marketplaceConnectionClient } from "./connection";
import { marketplaceConfig } from "./config";
import { marketplaceError } from "./errors";

export function parseMarketplaceCatalogQuery(
  url: URL
): MarketplaceCatalogQuery {
  const params = url.searchParams;
  const sort = params.get("sort") ?? undefined;
  if (
    sort !== undefined &&
    !(MARKETPLACE_CATALOG_SORTS as readonly string[]).includes(sort)
  ) {
    throw new CommerceError("invalid_data", "Invalid marketplace sort");
  }
  const channel = params.get("channel") ?? undefined;
  if (channel !== undefined && channel !== "stable" && channel !== "prerelease") {
    throw new CommerceError("invalid_data", "Invalid marketplace channel");
  }
  const limitParam = params.get("limit");
  let limit: number | undefined;
  if (limitParam !== null) {
    limit = Number(limitParam);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new CommerceError("invalid_data", "limit must be between 1 and 50");
    }
  }
  const value = (key: string, max = 200): string | undefined => {
    const entry = params.get(key) ?? undefined;
    if (entry !== undefined && entry.length > max) {
      throw new CommerceError("invalid_data", `${key} is too long`);
    }
    return entry;
  };
  return {
    ...(value("q") ? { q: value("q") } : {}),
    ...(value("category", 64) ? { category: value("category", 64) } : {}),
    ...(value("tag", 64) ? { tag: value("tag", 64) } : {}),
    ...(channel ? { channel } : {}),
    ...(value("compat", 64) ? { compat: value("compat", 64) } : {}),
    ...(sort ? { sort: sort as MarketplaceCatalogQuery["sort"] } : {}),
    ...(value("cursor") ? { cursor: value("cursor") } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

export async function getMarketplaceCatalog(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  query: MarketplaceCatalogQuery;
}): Promise<MarketplaceCatalogResponse> {
  try {
    const { client } = await marketplaceConnectionClient(input);
    const config = marketplaceConfig(input.env);
    return await client.getInstanceCatalog({
      ...input.query,
      // v1 only imports stable releases; filter the list so the UI cannot
      // offer an install the kernel would reject.
      channel: input.query.channel ?? "stable",
      compat: input.query.compat ?? config.edgecartVersion,
    });
  } catch (error) {
    throw marketplaceError(error);
  }
}

export async function getMarketplacePlugin(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  pluginId: string;
}): Promise<MarketplaceInstancePluginDetail> {
  try {
    const { client } = await marketplaceConnectionClient(input);
    return await client.getInstancePlugin(input.pluginId, {
      includeUnavailable: true,
    });
  } catch (error) {
    throw marketplaceError(error);
  }
}

export async function getMarketplaceVersions(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  pluginId: string;
}): Promise<MarketplaceVersionsResponse> {
  try {
    const { client } = await marketplaceConnectionClient(input);
    return await client.getVersions(input.pluginId);
  } catch (error) {
    throw marketplaceError(error);
  }
}
