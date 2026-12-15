import {
  CommerceError,
  cart as cartTable,
  newId,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { CartDTO, Metadata } from "@edgecart/contract";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

/** How long a cart claim is authoritative before a crash retry may reclaim it. */
export const CART_CLAIM_TTL_MS = 5 * 60 * 1000;

export const CONVERSION_CLAIM_KEY = "conversionClaim";
export const CHECKOUT_CLAIM_KEY = "checkoutClaim";

export interface CartClaim {
  /** Epoch milliseconds when the claim was written. */
  at: number;
  /** Opaque owner token scoping finalization/release back to this attempt. */
  token: string;
}

export interface CartClaimPolicy {
  /** Cart metadata key holding the claim marker (never shared across flows). */
  metadataKey: string;
  tokenPrefix?: string;
  inProgressMessage: string;
  completedWithoutClaimMessage: string;
  changedMessage: string;
}

/** Read a claim marker from cart metadata; malformed claims are treated as absent. */
export function readCartClaim(
  metadata: Metadata | null | undefined,
  metadataKey: string
): CartClaim | null {
  const value = metadata?.[metadataKey];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const { at, token } = value as { at?: unknown; token?: unknown };
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof token !== "string"
  ) {
    return null;
  }

  return { at, token };
}

/** Returns a cart snapshot with an internal claim marker stripped from metadata. */
export function withoutCartClaim(cart: CartDTO, metadataKey: string): CartDTO {
  if (!(metadataKey in cart.metadata)) {
    return cart;
  }

  const metadata = { ...cart.metadata };
  delete metadata[metadataKey];
  return { ...cart, metadata };
}

function cartClaimAtSql(metadataKey: string): SQL {
  const path = `$.${metadataKey}.at`;
  return sql`case
    when json_valid(${cartTable.metadata})
      then json_extract(${cartTable.metadata}, ${path})
    else null
  end`;
}

function cartClaimTokenSql(metadataKey: string): SQL {
  const path = `$.${metadataKey}.token`;
  return sql`case
    when json_valid(${cartTable.metadata})
      then json_extract(${cartTable.metadata}, ${path})
    else null
  end`;
}

function removeCartClaimMetadataSql(metadataKey: string): SQL {
  const path = `$.${metadataKey}`;
  return sql`case
    when ${cartTable.metadata} is null then null
    when json_valid(${cartTable.metadata})
      then json_remove(${cartTable.metadata}, ${path})
    else ${cartTable.metadata}
  end`;
}

/**
 * Claims a cart by closing it and writing a recoverable metadata marker in
 * the same guarded UPDATE.
 *
 * Closing the cart is what stops line-item, shipping and promotion edits from
 * landing between the snapshot read and the materialization batch; the marker
 * makes that closed state recoverable:
 *
 * - A live claim (younger than the TTL) conflicts.
 * - A stale claim may be reclaimed. The UPDATE replaces the stale
 *   `completed_at` with the new claim timestamp in one atomic write, but only
 *   when the marker is well formed and its timestamp still matches the closed
 *   cart, so an arbitrary completed cart cannot be reopened.
 * - A malformed claim on an open cart is treated as absent; a completed cart
 *   without a marker is intentionally not auto-reclaimed.
 *
 * The `updated_at` predicate re-checks the header snapshot the caller read,
 * so two callers racing on the same read cannot both win.
 */
export async function claimCart(
  db: CommerceDatabase,
  storeId: string,
  cart: CartDTO,
  policy: CartClaimPolicy
): Promise<CartClaim> {
  const claimAt = new Date();
  const existing = readCartClaim(cart.metadata, policy.metadataKey);
  const existingIsLive =
    existing !== null &&
    claimAt.getTime() - existing.at < CART_CLAIM_TTL_MS;

  if (existingIsLive) {
    throw new CommerceError("conflict", policy.inProgressMessage);
  }

  // A closed cart with no well-formed claim is not reopened automatically.
  if (cart.completedAt && !existing) {
    throw new CommerceError("conflict", policy.completedWithoutClaimMessage);
  }

  const claim: CartClaim = {
    at: claimAt.getTime(),
    token: newId(policy.tokenPrefix ?? "cartclaim"),
  };
  const staleBefore = claim.at - CART_CLAIM_TTL_MS;
  const claimJson = JSON.stringify(claim);
  const claimPath = `$.${policy.metadataKey}`;
  const atSql = cartClaimAtSql(policy.metadataKey);
  const tokenSql = cartClaimTokenSql(policy.metadataKey);

  const [claimed] = await db
    .update(cartTable)
    .set({
      completedAt: claimAt,
      // json_set keeps metadata keys written by other cart operations instead
      // of replacing the whole object from a possibly stale read.
      metadata: sql`json_set(
        case when json_valid(${cartTable.metadata}) then ${cartTable.metadata} else '{}' end,
        ${claimPath},
        json(${claimJson})
      )`,
    })
    .where(
      and(
        eq(cartTable.storeId, storeId),
        eq(cartTable.id, cart.id),
        eq(cartTable.updatedAt, new Date(cart.updatedAt)),
        or(
          // Open cart: absent, stale or malformed claims are claimable.
          and(
            isNull(cartTable.completedAt),
            sql`(
              ${atSql} is null
              or typeof(${atSql}) not in ('integer', 'real')
              or ${atSql} <= ${staleBefore}
            )`
          ),
          // Crashed claim: a well-formed stale marker may reopen its own
          // completed cart in the same statement.
          and(
            isNotNull(cartTable.completedAt),
            sql`(
              typeof(${atSql}) in ('integer', 'real')
              and ${atSql} <= ${staleBefore}
              and typeof(${tokenSql}) = 'text'
              and length(${tokenSql}) > 0
              and ${cartTable.completedAt} = ${atSql}
            )`
          )
        )
      )
    )
    .returning({ id: cartTable.id });

  if (!claimed) {
    throw new CommerceError("conflict", policy.changedMessage);
  }

  return claim;
}

/**
 * Best-effort release of a claim when validation, payment readiness or the
 * snapshot batch fails. It restores the open-cart state and is scoped by the
 * owner token, so a claim taken over after a crash is never cleared by the
 * process that lost it.
 */
export async function releaseCartClaim(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  claim: CartClaim,
  metadataKey: string
): Promise<void> {
  try {
    const tokenSql = cartClaimTokenSql(metadataKey);
    await db
      .update(cartTable)
      .set({
        completedAt: null,
        metadata: removeCartClaimMetadataSql(metadataKey),
      })
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, cartId),
          sql`${tokenSql} = ${claim.token}`
        )
      );
  } catch {
    // The original error matters more; a stuck claim expires after the TTL.
  }
}

/**
 * Finalization statement for the atomic materialization batch. It clears the
 * marker and stamps the completion time, but only while the cart still holds
 * this claim's exact token, `completed_at`, and post-claim snapshot header.
 */
export function buildCartClaimFinalizationStatement(
  db: CommerceDatabase,
  input: {
    storeId: string;
    cartId: string;
    claim: CartClaim;
    cartUpdatedAt: string | Date;
    metadataKey: string;
  }
): BatchItem<"sqlite"> {
  const tokenSql = cartClaimTokenSql(input.metadataKey);
  return db
    .update(cartTable)
    .set({
      completedAt: new Date(),
      metadata: removeCartClaimMetadataSql(input.metadataKey),
    })
    .where(
      and(
        eq(cartTable.storeId, input.storeId),
        eq(cartTable.id, input.cartId),
        eq(cartTable.completedAt, new Date(input.claim.at)),
        eq(cartTable.updatedAt, new Date(input.cartUpdatedAt)),
        sql`${tokenSql} = ${input.claim.token}`
      )
    );
}

/**
 * Direct finalization used when a competing order already exists: keep the
 * cart closed, but remove this attempt's claim marker so it cannot linger.
 */
export async function finalizeCartClaimKeepingClosed(
  db: CommerceDatabase,
  input: {
    storeId: string;
    cartId: string;
    claim: CartClaim;
    cartUpdatedAt: string | Date;
    metadataKey: string;
  }
): Promise<void> {
  try {
    const tokenSql = cartClaimTokenSql(input.metadataKey);
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(),
        metadata: removeCartClaimMetadataSql(input.metadataKey),
      })
      .where(
        and(
          eq(cartTable.storeId, input.storeId),
          eq(cartTable.id, input.cartId),
          eq(cartTable.completedAt, new Date(input.claim.at)),
          eq(cartTable.updatedAt, new Date(input.cartUpdatedAt)),
          sql`${tokenSql} = ${input.claim.token}`
        )
      );
  } catch {
    // The caller is returning an already-committed order; a stale marker is
    // recoverable through the TTL path.
  }
}

/**
 * Verifies the completion guard landed. D1 does not abort a batch on a 0-row
 * UPDATE, so callers re-read the cart after the batch and surface a mismatch
 * instead of reporting success.
 */
export async function assertCartClaimFinalized(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  metadataKey: string,
  message: string
): Promise<void> {
  const [row] = await db
    .select({
      completedAt: cartTable.completedAt,
      metadata: cartTable.metadata,
    })
    .from(cartTable)
    .where(and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId)))
    .limit(1);

  if (!row?.completedAt || readCartClaim(row.metadata, metadataKey) !== null) {
    throw new CommerceError("unexpected_state", message);
  }
}
