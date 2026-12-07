import { CommerceError, ID_PREFIX, appliedRowCount, isUniqueViolation, newId, pluginPublisher, pluginRelease, pluginReview, toPluginPublisherDTO, toPluginReleaseDTO, toPluginReviewDTO, type CommerceDatabase, type PluginReleaseRow } from "@edgecart/commerce-core";
import { PLUGIN_REVIEW_STATUSES } from "@edgecart/contract";
import type { PluginReviewStatus } from "@edgecart/contract";
import type { PluginPublisherDTO, PluginManifestDocument, PluginReleaseDTO, PluginReviewDTO } from "@edgecart/contract";
import {
  computePluginTrustHash,
  parsePluginManifest,
} from "@edgecart/plugin-sdk";
import { and, count, desc, eq } from "drizzle-orm";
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
