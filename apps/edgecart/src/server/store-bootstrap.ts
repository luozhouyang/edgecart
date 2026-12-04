import { CommerceError, assertStoreMembership, createStoreForUser, findDeploymentStore, getStoreById, type CommerceDatabase } from "@edgecart/commerce";
import { createStoreSchema } from "@edgecart/api-schemas";
import type { StoreRole } from "@edgecart/contract";
import type { StoreDTO } from "@edgecart/contract";

export interface AdminBootstrapResult {
  store: StoreDTO;
  role: StoreRole;
  created: boolean;
}

/**
 * Single-store deployments have no tenant picker: the first signed-in admin
 * owns the deployment's only store. The store is created lazily here instead
 * of during sign-up so unverified accounts cannot claim it.
 */
const DEFAULT_STORE = createStoreSchema.parse({
  name: "My Store",
  handle: "my-store",
  currency_code: "usd",
  locale_code: "en-US",
  timezone: "UTC",
});

export async function ensureDeploymentStoreForUser(
  db: CommerceDatabase,
  userId: string
): Promise<AdminBootstrapResult> {
  const existing = await findDeploymentStore(db, { activeOnly: false });
  if (existing) {
    return resolveExistingStore(db, userId, existing.id);
  }

  try {
    const store = await createStoreForUser(db, userId, DEFAULT_STORE);
    return { store, role: "owner", created: true };
  } catch (error) {
    // Two first visits can race before either inserts. The unique handle
    // makes one batch win; the loser re-reads the deployment store.
    if (error instanceof CommerceError && error.type === "duplicate_error") {
      const raced = await findDeploymentStore(db, { activeOnly: false });
      if (raced) {
        return resolveExistingStore(db, userId, raced.id);
      }
    }
    throw error;
  }
}

async function resolveExistingStore(
  db: CommerceDatabase,
  userId: string,
  storeId: string
): Promise<AdminBootstrapResult> {
  try {
    const membership = await assertStoreMembership(
      db,
      userId,
      storeId,
      "viewer"
    );
    const store = await getStoreById(db, storeId);
    return { store, role: membership.role, created: false };
  } catch (error) {
    // `assertStoreMembership` deliberately hides store existence. Admin
    // bootstrap is the one place where the distinction matters, so a
    // non-member gets a recoverable "ask the owner" state instead.
    if (error instanceof CommerceError && error.type === "not_found") {
      throw new CommerceError(
        "not_allowed",
        "This deployment already has a store. Ask its owner to add you as a member.",
        "store_membership_required"
      );
    }
    throw error;
  }
}
