import { CommerceError, ID_PREFIX, isUniqueViolation, commerceRuleSet, newId, pluginAuditLog, toCommerceRuleSetDTO, type CommerceDatabase } from "@edgecart/commerce-core";
import type {
  AuditData,
  CartDTO,
  CommerceRule,
  CommerceRuleKind,
  CommerceRuleSetDTO,
} from "@edgecart/contract";
import type {
  SimulateCheckoutRulesInput,
  SimulateDiscountRulesInput,
} from "@edgecart/api-schemas";
import { and, desc, eq, max, ne, sql } from "drizzle-orm";
import {
  evaluateCheckoutRules,
  evaluateDiscountRules,
  type CheckoutRuleEvaluation,
  type DiscountRuleEvaluation,
} from "./dsl";

/** Control-plane audit; pricing and checkout policy changes are attributable. */
async function recordRuleAudit(
  db: CommerceDatabase,
  storeId: string,
  ruleSetId: string,
  kind: CommerceRuleKind,
  actorId: string | null | undefined,
  action: string,
  detail: AuditData = {}
): Promise<void> {
  try {
    await db.insert(pluginAuditLog).values({
      id: newId(ID_PREFIX.pluginAudit),
      storeId,
      installId: null,
      actorId: actorId ?? null,
      action,
      capability: null,
      detail: { ruleSetId, kind, ...detail },
    });
  } catch (error) {
    console.error("Failed to record commerce rule audit", error);
  }
}

async function getRuleSetRow(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind,
  id: string
) {
  const [row] = await db
    .select()
    .from(commerceRuleSet)
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind),
        eq(commerceRuleSet.id, id)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError(
      "not_found",
      `Commerce rule set ${id} was not found`
    );
  }
  return row;
}

async function nextVersion(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind
): Promise<number> {
  const [row] = await db
    .select({ version: max(commerceRuleSet.version) })
    .from(commerceRuleSet)
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind)
      )
    );
  return (row?.version ?? 0) + 1;
}

/** All versions for a store and rule kind, newest first. */
export async function listCommerceRuleSets(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind
): Promise<CommerceRuleSetDTO[]> {
  const rows = await db
    .select()
    .from(commerceRuleSet)
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind)
      )
    )
    .orderBy(desc(commerceRuleSet.version));
  return rows.map(toCommerceRuleSetDTO);
}

/**
 * The active rule set for a store and kind, or null when that kind has none.
 * Activation keeps at most one active row per store and kind; if storage ever
 * holds several, the newest wins so evaluation stays deterministic.
 */
export async function getActiveCommerceRuleSet(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind
): Promise<CommerceRuleSetDTO | null> {
  const [row] = await db
    .select()
    .from(commerceRuleSet)
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind),
        eq(commerceRuleSet.status, "active")
      )
    )
    .orderBy(desc(commerceRuleSet.version))
    .limit(1);
  return row ? toCommerceRuleSetDTO(row) : null;
}

export async function getCommerceRuleSet(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind,
  id: string
): Promise<CommerceRuleSetDTO> {
  return toCommerceRuleSetDTO(await getRuleSetRow(db, storeId, kind, id));
}

/**
 * Creates the next draft version from an already validated rule document.
 * The caller (`@edgecart/api-schemas`) owns request validation, so malformed
 * input cannot reach this function.
 *
 * `version` has a unique `(store_id, kind, version)` index; two concurrent
 * creates may compute the same version, so the loser recomputes once and
 * retries.
 */
export async function createCommerceRuleSet(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind,
  input: { rules: CommerceRule[] },
  actorId?: string | null
): Promise<CommerceRuleSetDTO> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const version = await nextVersion(db, storeId, kind);
    const id = newId(ID_PREFIX.commerceRuleSet);
    try {
      await db.insert(commerceRuleSet).values({
        id,
        storeId,
        kind,
        version,
        status: "draft",
        rules: input.rules,
        createdBy: actorId ?? null,
      });
      const created = toCommerceRuleSetDTO(
        await getRuleSetRow(db, storeId, kind, id)
      );
      await recordRuleAudit(
        db,
        storeId,
        id,
        kind,
        actorId,
        "commerce.rules.create",
        { version }
      );
      return created;
    } catch (error) {
      if (attempt === 0 && isUniqueViolation(error)) {
        continue;
      }
      throw error;
    }
  }

  // Unreachable: the loop either returns or throws.
  throw new CommerceError("conflict", "Could not allocate a rule set version");
}

/**
 * Activates a draft and archives whatever was active for the same store and
 * kind. The batch is atomic and the target update is conditional on no other
 * active row existing for that kind, so two concurrent activations cannot
 * leave two active rule sets behind. The state is verified afterwards and
 * repaired if an external writer raced us.
 */
export async function activateCommerceRuleSet(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind,
  id: string,
  actorId?: string | null
): Promise<CommerceRuleSetDTO> {
  const target = await getRuleSetRow(db, storeId, kind, id);
  if (target.status !== "draft") {
    throw new CommerceError(
      "conflict",
      `Only draft commerce rule sets can be activated (${target.status})`
    );
  }

  const now = new Date();
  await db.batch([
    db
      .update(commerceRuleSet)
      .set({ status: "archived", updatedAt: now })
      .where(
        and(
          eq(commerceRuleSet.storeId, storeId),
          eq(commerceRuleSet.kind, kind),
          eq(commerceRuleSet.status, "active"),
          ne(commerceRuleSet.id, id)
        )
      ),
    db
      .update(commerceRuleSet)
      .set({ status: "active", updatedAt: now })
      .where(
        and(
          eq(commerceRuleSet.storeId, storeId),
          eq(commerceRuleSet.kind, kind),
          eq(commerceRuleSet.id, id),
          eq(commerceRuleSet.status, "draft"),
          sql`not exists (select 1 from ${commerceRuleSet} where ${commerceRuleSet.storeId} = ${storeId} and ${commerceRuleSet.kind} = ${kind} and ${commerceRuleSet.status} = 'active')`
        )
      ),
  ]);

  const activated = await getRuleSetRow(db, storeId, kind, id);
  if (activated.status !== "active") {
    throw new CommerceError(
      "conflict",
      "Commerce rule set activation lost a concurrent race; retry the activation"
    );
  }

  const actives = await db
    .select({ id: commerceRuleSet.id })
    .from(commerceRuleSet)
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind),
        eq(commerceRuleSet.status, "active")
      )
    );
  if (actives.length > 1) {
    // Restore the invariant before reporting the conflict: keep the rule set
    // this caller activated, archive every other active row of this kind.
    await db
      .update(commerceRuleSet)
      .set({ status: "archived", updatedAt: now })
      .where(
        and(
          eq(commerceRuleSet.storeId, storeId),
          eq(commerceRuleSet.kind, kind),
          eq(commerceRuleSet.status, "active"),
          ne(commerceRuleSet.id, id)
        )
      );
    throw new CommerceError(
      "conflict",
      "Another commerce rule set was activated concurrently"
    );
  }

  await recordRuleAudit(
    db,
    storeId,
    id,
    kind,
    actorId,
    "commerce.rules.activate",
    { version: activated.version }
  );
  return toCommerceRuleSetDTO(activated);
}

/**
 * Archives a draft or active rule set. Archiving an active set leaves the
 * store with no active rules of that kind. Already-archived rows are returned
 * unchanged so retries are idempotent.
 */
export async function archiveCommerceRuleSet(
  db: CommerceDatabase,
  storeId: string,
  kind: CommerceRuleKind,
  id: string,
  actorId?: string | null
): Promise<CommerceRuleSetDTO> {
  const row = await getRuleSetRow(db, storeId, kind, id);
  if (row.status === "archived") {
    return toCommerceRuleSetDTO(row);
  }

  await db
    .update(commerceRuleSet)
    .set({ status: "archived", updatedAt: new Date() })
    .where(
      and(
        eq(commerceRuleSet.storeId, storeId),
        eq(commerceRuleSet.kind, kind),
        eq(commerceRuleSet.id, id)
      )
    );

  await recordRuleAudit(
    db,
    storeId,
    id,
    kind,
    actorId,
    "commerce.rules.archive",
    { version: row.version }
  );
  return toCommerceRuleSetDTO(await getRuleSetRow(db, storeId, kind, id));
}

/** Evaluates an already validated inline discount document against a cart. */
export function simulateDiscountRules(
  input: SimulateDiscountRulesInput,
  cart: CartDTO
): DiscountRuleEvaluation {
  if (input.rules === undefined) {
    throw new CommerceError(
      "invalid_data",
      "rules are required to simulate a discount rule set"
    );
  }
  return evaluateDiscountRules(input.rules, cart);
}

/** Evaluates an already validated inline checkout document against a cart. */
export function simulateCheckoutRules(
  input: SimulateCheckoutRulesInput,
  cart: CartDTO
): CheckoutRuleEvaluation {
  if (input.rules === undefined) {
    throw new CommerceError(
      "invalid_data",
      "rules are required to simulate a checkout rule set"
    );
  }
  return evaluateCheckoutRules(input.rules, cart);
}
