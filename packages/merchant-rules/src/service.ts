import { CommerceError, ID_PREFIX, isUniqueViolation, merchantRuleSet, newId, pluginAuditLog, toMerchantRuleSetDTO, type CommerceDatabase } from "@edgecart/commerce-core";
import type { AuditData, CartDTO, MerchantRuleSetDTO } from "@edgecart/contract";
import { and, desc, eq, max, ne, sql } from "drizzle-orm";
import { evaluateMerchantRules, parseMerchantRuleList, type MerchantRuleEvaluation } from "./dsl";
import type { MerchantRuleDocumentInput, MerchantRuleInput } from "@edgecart/contract";

/** Control-plane audit; merchant pricing changes are attributable. */
async function recordRuleAudit(
  db: CommerceDatabase,
  storeId: string,
  ruleSetId: string,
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
      detail: { rule_set_id: ruleSetId, ...detail },
    });
  } catch (error) {
    console.error("Failed to record merchant rule audit", error);
  }
}

async function getRuleSetRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(merchantRuleSet)
    .where(
      and(eq(merchantRuleSet.storeId, storeId), eq(merchantRuleSet.id, id))
    )
    .limit(1);
  if (!row) {
    throw new CommerceError(
      "not_found",
      `Merchant rule set ${id} was not found`
    );
  }
  return row;
}

async function nextVersion(
  db: CommerceDatabase,
  storeId: string
): Promise<number> {
  const [row] = await db
    .select({ version: max(merchantRuleSet.version) })
    .from(merchantRuleSet)
    .where(eq(merchantRuleSet.storeId, storeId));
  return (row?.version ?? 0) + 1;
}

/** All versions for a store, newest first. */
export async function listMerchantRuleSets(
  db: CommerceDatabase,
  storeId: string
): Promise<MerchantRuleSetDTO[]> {
  const rows = await db
    .select()
    .from(merchantRuleSet)
    .where(eq(merchantRuleSet.storeId, storeId))
    .orderBy(desc(merchantRuleSet.version));
  return rows.map(toMerchantRuleSetDTO);
}

/**
 * The active rule set, or null when the store has none. Activation keeps at
 * most one active row; if storage ever holds several, the newest wins so
 * evaluation stays deterministic.
 */
export async function getActiveMerchantRuleSet(
  db: CommerceDatabase,
  storeId: string
): Promise<MerchantRuleSetDTO | null> {
  const [row] = await db
    .select()
    .from(merchantRuleSet)
    .where(
      and(
        eq(merchantRuleSet.storeId, storeId),
        eq(merchantRuleSet.status, "active")
      )
    )
    .orderBy(desc(merchantRuleSet.version))
    .limit(1);
  return row ? toMerchantRuleSetDTO(row) : null;
}

export async function getMerchantRuleSet(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<MerchantRuleSetDTO> {
  return toMerchantRuleSetDTO(await getRuleSetRow(db, storeId, id));
}

/**
 * Creates the next draft version. The rules are parsed before insert so a
 * malformed document can never become an active rule set by accident.
 *
 * `version` has a unique `(store_id, version)` index; two concurrent creates
 * may compute the same version, so the loser recomputes once and retries.
 */
export async function createMerchantRuleSet(
  db: CommerceDatabase,
  storeId: string,
  rules: MerchantRuleDocumentInput | MerchantRuleInput[],
  actorId?: string | null
): Promise<MerchantRuleSetDTO> {
  const parsed = parseMerchantRuleList(rules);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const version = await nextVersion(db, storeId);
    const id = newId(ID_PREFIX.merchantRuleSet);
    try {
      await db.insert(merchantRuleSet).values({
        id,
        storeId,
        version,
        status: "draft",
        rules: parsed,
        createdBy: actorId ?? null,
      });
      const created = toMerchantRuleSetDTO(
        await getRuleSetRow(db, storeId, id)
      );
      await recordRuleAudit(
        db,
        storeId,
        id,
        actorId,
        "merchant.rules.create",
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
 * Activates a draft and archives whatever was active. The batch is atomic and
 * the target update is conditional on no other active row existing, so two
 * concurrent activations cannot leave two active rule sets behind. The state
 * is verified afterwards and repaired if an external writer raced us.
 */
export async function activateMerchantRuleSet(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  actorId?: string | null
): Promise<MerchantRuleSetDTO> {
  const target = await getRuleSetRow(db, storeId, id);
  if (target.status !== "draft") {
    throw new CommerceError(
      "conflict",
      `Only draft merchant rule sets can be activated (${target.status})`
    );
  }
  // Revalidate stored content: activation must never publish a document that
  // could not be evaluated at checkout.
  parseMerchantRuleList(target.rules);

  const now = new Date();
  await db.batch([
    db
      .update(merchantRuleSet)
      .set({ status: "archived", updatedAt: now })
      .where(
        and(
          eq(merchantRuleSet.storeId, storeId),
          eq(merchantRuleSet.status, "active"),
          ne(merchantRuleSet.id, id)
        )
      ),
    db
      .update(merchantRuleSet)
      .set({ status: "active", updatedAt: now })
      .where(
        and(
          eq(merchantRuleSet.storeId, storeId),
          eq(merchantRuleSet.id, id),
          eq(merchantRuleSet.status, "draft"),
          sql`not exists (select 1 from ${merchantRuleSet} where ${merchantRuleSet.storeId} = ${storeId} and ${merchantRuleSet.status} = 'active')`
        )
      ),
  ]);

  const activated = await getRuleSetRow(db, storeId, id);
  if (activated.status !== "active") {
    throw new CommerceError(
      "conflict",
      "Merchant rule set activation lost a concurrent race; retry the activation"
    );
  }

  const actives = await db
    .select({ id: merchantRuleSet.id })
    .from(merchantRuleSet)
    .where(
      and(
        eq(merchantRuleSet.storeId, storeId),
        eq(merchantRuleSet.status, "active")
      )
    );
  if (actives.length > 1) {
    // Restore the invariant before reporting the conflict: keep the rule set
    // this caller activated, archive every other active row.
    await db
      .update(merchantRuleSet)
      .set({ status: "archived", updatedAt: now })
      .where(
        and(
          eq(merchantRuleSet.storeId, storeId),
          eq(merchantRuleSet.status, "active"),
          ne(merchantRuleSet.id, id)
        )
      );
    throw new CommerceError(
      "conflict",
      "Another merchant rule set was activated concurrently"
    );
  }

  await recordRuleAudit(
    db,
    storeId,
    id,
    actorId,
    "merchant.rules.activate",
    { version: activated.version }
  );
  return toMerchantRuleSetDTO(activated);
}

/**
 * Archives a draft or active rule set. Archiving an active set leaves the
 * store with no active rules. Already-archived rows are returned unchanged so
 * retries are idempotent.
 */
export async function archiveMerchantRuleSet(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  actorId?: string | null
): Promise<MerchantRuleSetDTO> {
  const row = await getRuleSetRow(db, storeId, id);
  if (row.status === "archived") {
    return toMerchantRuleSetDTO(row);
  }

  await db
    .update(merchantRuleSet)
    .set({ status: "archived", updatedAt: new Date() })
    .where(
      and(eq(merchantRuleSet.storeId, storeId), eq(merchantRuleSet.id, id))
    );

  await recordRuleAudit(db, storeId, id, actorId, "merchant.rules.archive", {
    version: row.version,
  });
  return toMerchantRuleSetDTO(await getRuleSetRow(db, storeId, id));
}

/**
 * Validates and evaluates a candidate rule set without touching the database.
 * Used by the admin simulator, which then applies the adjustments through the
 * same host validator as real cart reads.
 */
export function simulateMerchantRules(
  rules: MerchantRuleDocumentInput | MerchantRuleInput[],
  cart: CartDTO
): MerchantRuleEvaluation {
  return evaluateMerchantRules(parseMerchantRuleList(rules), cart);
}
