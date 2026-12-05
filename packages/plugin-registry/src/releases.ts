import { CommerceError, ID_PREFIX, appliedRowCount, isUniqueViolation, newId, pluginPublisher, pluginInstallation, pluginRelease, pluginReview, toPluginPublisherDTO, toPluginReleaseDTO, toPluginReviewDTO, withPluginStoreLock, type CommerceDatabase, type PluginReleaseRow } from "@edgecart/commerce-core";
import { PLUGIN_REVIEW_STATUSES } from "@edgecart/contract";
import type { PluginReviewStatus } from "@edgecart/contract";
import type { PluginPublisherDTO, PluginManifestDocument, PluginReleaseDTO, PluginReviewDTO } from "@edgecart/contract";
import {
  MAX_SYNC_PLUGINS_PER_HOOK,
  PLUGIN_HOOK_DEFINITIONS,
  computePluginTrustHash,
  parsePluginManifest,
  type PluginHook,
  type PluginManifest,
} from "@edgecart/plugin-sdk";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { getPluginPublisherRow } from "./publishers";
import { releaseSignaturePayload, verifyReleaseSignature } from "./signatures";

const BUNDLE_HASH_PATTERN = /^[a-f0-9]{64}$/;
const BUNDLE_KEY_MAX = 500;
const REVIEW_NOTE_MAX = 1_000;
const REVIEWER_ID_MAX = 200;
const PLUGIN_ID_FILTER_MAX = 128;
const MAX_PAGE_SIZE = 100;

function assertBundleHash(bundleHash: string): void {
  if (!BUNDLE_HASH_PATTERN.test(bundleHash)) {
    throw new CommerceError(
      "invalid_data",
      "bundle_hash must be a SHA-256 hex digest"
    );
  }
}

function assertBundleKey(bundleKey: string): void {
  if (
    typeof bundleKey !== "string" ||
    bundleKey.length === 0 ||
    bundleKey.length > BUNDLE_KEY_MAX
  ) {
    throw new CommerceError(
      "invalid_data",
      `bundle_key must be 1-${BUNDLE_KEY_MAX} characters`
    );
  }
}

function normalizeNote(note: string | null | undefined): string | null {
  if (note === undefined || note === null || note === "") return null;
  if (typeof note !== "string") {
    throw new CommerceError("invalid_data", "note must be a string");
  }
  const trimmed = note.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > REVIEW_NOTE_MAX) {
    throw new CommerceError(
      "invalid_data",
      `note must be at most ${REVIEW_NOTE_MAX} characters`
    );
  }
  return trimmed;
}

function normalizeReviewerId(
  value: string | null | undefined
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0) {
    throw new CommerceError("invalid_data", "reviewer_id must be a string");
  }
  if (value.length > REVIEWER_ID_MAX) {
    throw new CommerceError(
      "invalid_data",
      `reviewer_id must be at most ${REVIEWER_ID_MAX} characters`
    );
  }
  return value;
}

export async function getPluginReleaseRow(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseRow> {
  const [row] = await db
    .select()
    .from(pluginRelease)
    .where(eq(pluginRelease.id, releaseId))
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Plugin release not found");
  }
  return row;
}

export interface PublishRegistryReleaseInput {
  db: CommerceDatabase;
  manifest: PluginManifestDocument;
  bundleKey: string;
  bundleHash: string;
  publisherId: string;
  /** Base64 Ed25519 signature over the canonical release payload. */
  signature: string;
  /**
   * Optional caller-computed trust hash. When present it must equal the hash
   * recomputed from the manifest, which catches a client that signed a hash
   * for a different manifest.
   */
  trustHash?: string;
  actorId?: string;
}

/**
 * Publishes a release submitted by an external publisher.
 *
 * The publisher must be active, the bundle hash must be a SHA-256 digest, and
 * the Ed25519 signature must cover the manifest's trust hash and the bundle
 * hash. Releases enter review as `pending`; installers only see them after an
 * operator approves.
 */
export async function publishRegistryRelease(
  input: PublishRegistryReleaseInput
): Promise<PluginReleaseDTO> {
  const manifest = parsePluginManifest(input.manifest);
  assertBundleHash(input.bundleHash);
  assertBundleKey(input.bundleKey);
  const trustHash = await computePluginTrustHash(manifest);
  if (input.trustHash !== undefined && input.trustHash !== trustHash) {
    throw new CommerceError(
      "conflict",
      "Trust hash does not match the submitted manifest"
    );
  }

  const publisher = await getPluginPublisherRow(input.db, input.publisherId);
  if (publisher.status !== "active") {
    throw new CommerceError("not_allowed", "Plugin publisher is suspended");
  }
  // The install UI displays the manifest publisher name. Without this check
  // any publisher could claim another publisher's identity in the consent
  // dialog; publisher names are unique in the registry.
  if (
    manifest.publisher !== undefined &&
    manifest.publisher.name !== publisher.name
  ) {
    throw new CommerceError(
      "invalid_data",
      "Manifest publisher does not match the authenticated publisher"
    );
  }
  // A plugin id is a global namespace. Without an ownership check, any
  // active publisher could publish the next version of another publisher's
  // plugin and claim its install base. The first release decides the owner;
  // operator (publisherId null) releases are also owned by the operator.
  const [owner] = await input.db
    .select({ publisherId: pluginRelease.publisherId })
    .from(pluginRelease)
    .where(eq(pluginRelease.pluginId, manifest.id))
    .limit(1);
  if (owner && owner.publisherId !== publisher.id) {
    throw new CommerceError(
      "conflict",
      `Plugin id ${manifest.id} is owned by another publisher`
    );
  }
  if (typeof input.signature !== "string" || input.signature.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "A release signature is required for publisher releases"
    );
  }

  const payload = releaseSignaturePayload(
    manifest.id,
    manifest.version,
    trustHash,
    input.bundleHash
  );
  const verified = await verifyReleaseSignature(
    publisher.publicKey,
    payload,
    input.signature
  );
  if (!verified) {
    throw new CommerceError(
      "invalid_data",
      "Release signature verification failed"
    );
  }

  const releaseId = newId(ID_PREFIX.pluginRelease);
  const reviewId = newId(ID_PREFIX.pluginReview);
  try {
    await input.db.batch([
      input.db.insert(pluginRelease).values({
        id: releaseId,
        pluginId: manifest.id,
        version: manifest.version,
        manifest,
        trustHash,
        bundleKey: input.bundleKey,
        bundleHash: input.bundleHash,
        signature: input.signature,
        publisherId: publisher.id,
        reviewStatus: "pending",
      }),
      input.db.insert(pluginReview).values({
        id: reviewId,
        releaseId,
        status: "pending",
        reviewerId: null,
        note: null,
      }),
    ] as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        `Release already exists: ${manifest.id}@${manifest.version}`
      );
    }
    throw error;
  }

  return toPluginReleaseDTO(await getPluginReleaseRow(input.db, releaseId));
}

/** Re-submits a rejected release for review (pending is a no-op conflict). */
export async function submitPluginReleaseForReview(
  db: CommerceDatabase,
  releaseId: string,
  input: { actorId?: string; note?: string | null } = {}
): Promise<PluginReviewDTO> {
  const release = await getPluginReleaseRow(db, releaseId);
  if (release.reviewStatus === "pending") {
    throw new CommerceError("conflict", "Release is already pending review");
  }
  if (release.reviewStatus === "approved") {
    throw new CommerceError(
      "conflict",
      "Approved releases cannot be re-submitted; publish a new version"
    );
  }
  if (release.yankedAt) {
    throw new CommerceError("conflict", "Release is yanked");
  }

  const reviewId = newId(ID_PREFIX.pluginReview);
  const reviewerId = normalizeReviewerId(input.actorId);
  const note = normalizeNote(input.note);
  // The insert is gated on the update having changed a row, so two concurrent
  // submits cannot both append a review row and then report one as a conflict.
  const update = db
    .update(pluginRelease)
    .set({ reviewStatus: "pending" })
    .where(
      and(
        eq(pluginRelease.id, releaseId),
        eq(pluginRelease.reviewStatus, release.reviewStatus)
      )
    )
    .toSQL();
  const client = db.$client;
  const [updateResult, insertResult] = await client.batch([
    client.prepare(update.sql).bind(...update.params),
    client
      .prepare(
        `insert into plugin_review
          (id, release_id, status, reviewer_id, note, created_at)
         select ?, ?, 'pending', ?, ?, ?
         where changes() = 1`
      )
      .bind(reviewId, releaseId, reviewerId, note, Date.now()),
  ]);
  if (
    appliedRowCount(updateResult) !== 1 ||
    appliedRowCount(insertResult) !== 1
  ) {
    throw new CommerceError(
      "conflict",
      "Release review was changed concurrently"
    );
  }

  const [review] = await db
    .select()
    .from(pluginReview)
    .where(eq(pluginReview.id, reviewId))
    .limit(1);
  return toPluginReviewDTO(review);
}

export interface ReviewReleaseInput {
  reviewerId?: string | null;
  note?: string | null;
}

export interface ReviewDecision {
  release: PluginReleaseDTO;
  review: PluginReviewDTO;
}

async function decideReview(
  db: CommerceDatabase,
  releaseId: string,
  status: Exclude<PluginReviewStatus, "pending">,
  input: ReviewReleaseInput
): Promise<ReviewDecision> {
  const release = await getPluginReleaseRow(db, releaseId);
  if (release.reviewStatus !== "pending") {
    throw new CommerceError(
      "conflict",
      `Release review is already ${release.reviewStatus}`
    );
  }
  if (release.yankedAt) {
    throw new CommerceError("conflict", "Release is yanked");
  }

  const reviewId = newId(ID_PREFIX.pluginReview);
  const reviewerId = normalizeReviewerId(input.reviewerId);
  const note = normalizeNote(input.note);
  // Win the conditional transition and write the decision row in one D1
  // batch. `changes()` is scoped to the batch's connection, so a lost CAS
  // (changes() = 0) inserts nothing; checking row counts after the commit can
  // tell the caller it lost without leaving a duplicate review row behind.
  const update = db
    .update(pluginRelease)
    .set({ reviewStatus: status })
    .where(
      and(
        eq(pluginRelease.id, releaseId),
        eq(pluginRelease.reviewStatus, "pending")
      )
    )
    .toSQL();
  const client = db.$client;
  const [updateResult, insertResult] = await client.batch([
    client.prepare(update.sql).bind(...update.params),
    client
      .prepare(
        `insert into plugin_review
          (id, release_id, status, reviewer_id, note, created_at)
         select ?, ?, ?, ?, ?, ?
         where changes() = 1`
      )
      .bind(
        reviewId,
        releaseId,
        status,
        reviewerId,
        note,
        Date.now()
      ),
  ]);
  if (
    appliedRowCount(updateResult) !== 1 ||
    appliedRowCount(insertResult) !== 1
  ) {
    throw new CommerceError(
      "conflict",
      "Release review was decided concurrently"
    );
  }

  const [review] = await db
    .select()
    .from(pluginReview)
    .where(eq(pluginReview.id, reviewId))
    .limit(1);
  return {
    release: toPluginReleaseDTO(await getPluginReleaseRow(db, releaseId)),
    review: toPluginReviewDTO(review),
  };
}

export async function approvePluginRelease(
  db: CommerceDatabase,
  releaseId: string,
  input: ReviewReleaseInput = {}
): Promise<ReviewDecision> {
  return await decideReview(db, releaseId, "approved", input);
}

export async function rejectPluginRelease(
  db: CommerceDatabase,
  releaseId: string,
  input: ReviewReleaseInput = {}
): Promise<ReviewDecision> {
  return await decideReview(db, releaseId, "rejected", input);
}

export async function listPluginReviews(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReviewDTO[]> {
  const rows = await db
    .select()
    .from(pluginReview)
    .where(eq(pluginReview.releaseId, releaseId))
    .orderBy(desc(pluginReview.createdAt));
  return rows.map(toPluginReviewDTO);
}

/**
 * Kill switch: yanked releases immediately stop running for active
 * installations (the runtime filters them in the hook query) and cannot be
 * installed or upgraded to. Idempotent.
 *
 * The update is deliberately immediate and does not wait for store locks: an
 * install already in flight may commit, but the next runtime query excludes
 * the yanked release. A kill switch must not block behind control-plane work.
 */
export async function yankPluginRelease(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseDTO> {
  const row = await getPluginReleaseRow(db, releaseId);
  // Always advance the timestamp, even for an already-yanked release. A
  // concurrent reinstate uses it as a CAS token; an idempotent no-op here
  // would let reinstate clear a yank that landed while it was checking stores.
  // Monotonicity guarantees two yanks in the same millisecond still differ.
  const previous = row.yankedAt?.getTime() ?? 0;
  const yankedAt = new Date(Math.max(Date.now(), previous + 1));
  await db
    .update(pluginRelease)
    .set({
      yankedAt,
      // The operator kill switch always wins the label; marketplace state is
      // tracked separately in marketplaceRevokedAt.
      yankSource: "operator",
      yankReason: null,
    })
    .where(eq(pluginRelease.id, releaseId));
  return toPluginReleaseDTO(await getPluginReleaseRow(db, releaseId));
}

/**
 * Takes every affected store's control lock and checks the final per-hook
 * fan-out before a release becomes effective again.
 *
 * Reinstate (operator or marketplace) makes existing active installations
 * effective, so a store that filled the freed slots in the meantime must not
 * be allowed to exceed the synchronous hook budget. The optional callback runs
 * while all locks are still held, which lets the operator path perform its
 * compare-and-swap without acquiring a second set of locks.
 */
export async function assertPluginReinstateCapacity<T = void>(
  db: CommerceDatabase,
  releaseId: string,
  runWhileLocked?: () => Promise<T>
): Promise<T | undefined> {
  const storeRows = await db
    .select({ storeId: pluginInstallation.storeId })
    .from(pluginInstallation)
    .where(
      and(
        eq(pluginInstallation.releaseId, releaseId),
        eq(pluginInstallation.status, "active"),
        isNull(pluginInstallation.deletedAt)
      )
    );
  const stores = [...new Set(storeRows.map((entry) => entry.storeId))].sort();

  const checkStore = async (storeId: string): Promise<void> => {
    const rows = await db
      .select({
        releaseId: pluginRelease.id,
        yankedAt: pluginRelease.yankedAt,
        manifest: pluginRelease.manifest,
      })
      .from(pluginInstallation)
      .innerJoin(
        pluginRelease,
        eq(pluginInstallation.releaseId, pluginRelease.id)
      )
      .where(
        and(
          eq(pluginInstallation.storeId, storeId),
          eq(pluginInstallation.status, "active"),
          isNull(pluginInstallation.deletedAt)
        )
      );

    const counts = new Map<PluginHook, number>();
    for (const active of rows) {
      // A different yanked release contributes nothing; this release is about
      // to become active again.
      if (active.releaseId !== releaseId && active.yankedAt) continue;
      let manifest: PluginManifest;
      try {
        manifest = parsePluginManifest(active.manifest);
      } catch {
        throw new CommerceError(
          "conflict",
          "A release used by this store has an invalid manifest; cannot safely reinstate",
          "plugin_release_invalid_manifest"
        );
      }
      for (const hook of manifest.hooks) {
        const definition = PLUGIN_HOOK_DEFINITIONS[hook];
        if (
          hook === "storefront:action" ||
          (definition.kind !== "filter" &&
            definition.kind !== "policy" &&
            definition.kind !== "provider")
        ) {
          continue;
        }
        counts.set(hook, (counts.get(hook) ?? 0) + 1);
      }
    }
    for (const [hook, count] of counts) {
      if (count > MAX_SYNC_PLUGINS_PER_HOOK) {
        throw new CommerceError(
          "conflict",
          `Reinstating this release would exceed ${MAX_SYNC_PLUGINS_PER_HOOK} active plugins for ${hook}`,
          "plugin_capacity_exceeded"
        );
      }
    }
  };

  const underLocks = async (index: number): Promise<T | undefined> => {
    if (index < stores.length) {
      return await withPluginStoreLock(db, stores[index], () =>
        underLocks(index + 1)
      );
    }
    for (const storeId of stores) {
      await checkStore(storeId);
    }
    return runWhileLocked ? await runWhileLocked() : undefined;
  };

  return await underLocks(0);
}

export async function reinstatePluginRelease(
  db: CommerceDatabase,
  releaseId: string
): Promise<PluginReleaseDTO> {
  const row = await getPluginReleaseRow(db, releaseId);
  if (!row.yankedAt) return toPluginReleaseDTO(row);
  // A marketplace revocation is authoritative; local reinstate must not
  // resurrect a release the marketplace yanked/took down, even if the
  // operator also yanked it locally.
  if (row.marketplaceRevokedAt || row.yankSource === "marketplace") {
    throw new CommerceError(
      "conflict",
      "Plugin release is revoked by the marketplace and cannot be reinstated locally",
      "marketplace_release_revoked"
    );
  }
  const observedYankedAt = row.yankedAt;

  await assertPluginReinstateCapacity(db, releaseId, async () => {
    const current = await getPluginReleaseRow(db, releaseId);
    if (!current.yankedAt) return;
    if (current.marketplaceRevokedAt || current.yankSource === "marketplace") {
      throw new CommerceError(
        "conflict",
        "Plugin release is revoked by the marketplace and cannot be reinstated locally",
        "marketplace_release_revoked"
      );
    }
    // CAS on the yank observed before the affected stores were locked. A yank
    // that lands during the checks advances the timestamp, so this update
    // matches no row and the fresh yank survives. The marketplace check is
    // repeated in the predicate because a marketplace revoke can land after
    // the re-read and preserves the operator yank timestamp.
    const result = await db
      .update(pluginRelease)
      .set({ yankedAt: null, yankSource: null, yankReason: null })
      .where(
        and(
          eq(pluginRelease.id, releaseId),
          eq(pluginRelease.yankedAt, observedYankedAt),
          isNull(pluginRelease.marketplaceRevokedAt)
        )
      )
      .run();
    if (appliedRowCount(result) !== 1) {
      throw new CommerceError(
        "conflict",
        "Plugin release was yanked while it was being reinstated",
        "plugin_release_yanked_concurrently"
      );
    }
  });

  return toPluginReleaseDTO(await getPluginReleaseRow(db, releaseId));
}

export interface RegistryReleaseDTO extends PluginReleaseDTO {
  publisher: PluginPublisherDTO | null;
}

export interface ListRegistryReleasesInput {
  reviewStatus?: string;
  pluginId?: string;
  limit?: number;
  offset?: number;
}

export interface RegistryReleasePage {
  releases: RegistryReleaseDTO[];
  count: number;
  limit: number;
  offset: number;
}

/** Registry admin listing with the publisher joined in. */
export async function listRegistryReleases(
  db: CommerceDatabase,
  input: ListRegistryReleasesInput = {}
): Promise<RegistryReleasePage> {
  let reviewStatus: PluginReviewStatus | undefined;
  if (input.reviewStatus !== undefined && input.reviewStatus !== "") {
    if (
      !(PLUGIN_REVIEW_STATUSES as readonly string[]).includes(
        input.reviewStatus
      )
    ) {
      throw new CommerceError(
        "invalid_data",
        `review_status must be one of ${PLUGIN_REVIEW_STATUSES.join(", ")}`
      );
    }
    reviewStatus = input.reviewStatus as PluginReviewStatus;
  }
  let pluginId: string | undefined;
  if (input.pluginId !== undefined && input.pluginId !== "") {
    if (input.pluginId.length > PLUGIN_ID_FILTER_MAX) {
      throw new CommerceError(
        "invalid_data",
        `plugin_id must be at most ${PLUGIN_ID_FILTER_MAX} characters`
      );
    }
    pluginId = input.pluginId;
  }
  const rawLimit = input.limit ?? 50;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_PAGE_SIZE)
    : 50;
  const rawOffset = input.offset ?? 0;
  const offset = Number.isFinite(rawOffset)
    ? Math.max(Math.trunc(rawOffset), 0)
    : 0;

  const conditions = [];
  if (reviewStatus) {
    conditions.push(eq(pluginRelease.reviewStatus, reviewStatus));
  }
  if (pluginId) conditions.push(eq(pluginRelease.pluginId, pluginId));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, totals] = await Promise.all([
    db
      .select({ release: pluginRelease, publisher: pluginPublisher })
      .from(pluginRelease)
      .leftJoin(
        pluginPublisher,
        eq(pluginRelease.publisherId, pluginPublisher.id)
      )
      .where(where)
      .orderBy(desc(pluginRelease.publishedAt))
      .limit(limit)
      .offset(offset),
    db.select({ value: count() }).from(pluginRelease).where(where),
  ]);

  return {
    releases: rows.map((row) => ({
      ...toPluginReleaseDTO(row.release),
      publisher: row.publisher
        ? toPluginPublisherDTO(row.publisher)
        : null,
    })),
    count: totals[0]?.value ?? 0,
    limit,
    offset,
  };
}

export async function getRegistryRelease(
  db: CommerceDatabase,
  releaseId: string
): Promise<RegistryReleaseDTO> {
  const [row] = await db
    .select({ release: pluginRelease, publisher: pluginPublisher })
    .from(pluginRelease)
    .leftJoin(
      pluginPublisher,
      eq(pluginRelease.publisherId, pluginPublisher.id)
    )
    .where(eq(pluginRelease.id, releaseId))
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Plugin release not found");
  }
  return {
    ...toPluginReleaseDTO(row.release),
    publisher: row.publisher ? toPluginPublisherDTO(row.publisher) : null,
  };
}
