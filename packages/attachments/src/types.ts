/**
 * @ax/attachments public types.
 *
 * Per Invariant I1, no field name encodes a particular backend (no `pg_`,
 * `bucket_`, `lfs_oid`, `sha`, etc.). The canonical alternate impl we keep
 * in mind is a future `@ax/attachments-pg-bytea-only` (i.e., no LFS — pure
 * Postgres) that would register the same hooks with the same shapes.
 */

import { z, type ZodType } from 'zod';
import { AttachmentIdSchema } from '@ax/ipc-protocol';

// The artifact owner hooks' I/O and returns contracts.
export * from './artifacts/types.js';

// Service hook payloads.

export interface StoreTempInput {
  bytes: Buffer;
  displayName: string;
  mediaType: string;
}

export interface StoreTempOutput {
  attachmentId: string;
  sizeBytes: number;
  /** ISO 8601 expiry timestamp. */
  expiresAt: string;
}

export interface CommitInput {
  attachmentId: string;
  conversationId: string;
}

/**
 * What a committed upload is, as the transcript's `attachment` block carries
 * it: the same `attachmentId` the upload was staged under, plus display
 * metadata. No path — downloads and the runner's copy both address it by id.
 */
export interface CommitOutput {
  attachmentId: string;
  /** The name the person uploaded it under. Display text, never a path. */
  filename: string;
  sha256: string;
  mediaType: string;
  sizeBytes: number;
}

export interface DownloadInput {
  /** An upload's or a published artifact's id. */
  attachmentId: string;
  /**
   * The conversation being read. An upload must belong to it; an artifact must
   * belong to its agent.
   */
  conversationId: string;
  /**
   * Caller-supplied userId. Must equal ctx.userId, and the hook re-validates it
   * against `conversations:get({ conversationId, userId })` — the conversation
   * gate is the load-bearing ACL.
   */
  userId: string;
}

export interface DownloadOutput {
  bytes: Buffer;
  mediaType: string;
  sizeBytes: number;
  displayName: string;
}

/**
 * `attachments:download-copy` (TASK-1300): the guard-page copy of a web page the caller already holds, for a person to
 * take away (the Files tab, a chat file chip, `/api/files`). Host-internal: not an IPC action. The hook reads nothing
 * stored, so it checks no access: every caller runs its own first. There is deliberately no content key here: the hook
 * hashes the bytes itself, so one page's copy, or its refusal, can never answer for other bytes.
 */
export interface DownloadCopyInput {
  /** The page as stored. Untrusted (an agent's HTML, a person's upload). Over 4 MiB is refused before it is hashed. */
  bytes: Uint8Array;
  /**
   * The name the copy is saved under, 1-1024 characters. Untrusted: it becomes the copy's title and its frame's,
   * escaped, and goes nowhere else (not the log, not the cache key).
   */
  filename: string;
}

export interface DownloadCopyOutput {
  /** The guard-page copy. Never the bytes the hook was given: a page that can't be copied is an error, never a fallback. */
  bytes: Uint8Array;
}

// TASK-68 (out-of-git Part C): host-side metadata hooks.

/**
 * `attachments:list-for-conversation` — the IPC `attachments.list` action calls
 * this when a runner starts (and when a later message brings an upload it has
 * not seen). Returns the conversation's committed uploads, owned by ctx.userId,
 * oldest first, so the runner can pull each blob and keep a working copy. The
 * runner matches a turn's `attachment` block to its copy by `attachmentId`.
 */
export interface AttachmentsListForConversationInput {
  conversationId: string;
}
export interface AttachmentsListForConversationOutput {
  files: Array<{
    attachmentId: string;
    filename: string;
    sha256: string;
    mediaType: string;
    sizeBytes: number;
  }>;
}

// ---------------------------------------------------------------------------
// Runtime `returns` contracts for the `attachments:*` service hooks (ARCH-13).
//
// Storage-agnostic by construction (I1): `attachmentId` is an opaque id,
// `expiresAt` is an ISO-8601 string, `sizeBytes` a byte count. `sha256` is the
// attachment's OWN content digest (the storage-agnostic identity the alternate
// `@ax/attachments-pg-bytea-only` impl would compute identically), NOT a git
// sha / backend pointer — so it stays. An id that comes back from commit or
// list must be a well-formed attachment id: it lands verbatim in transcript
// blocks. `DownloadOutput.bytes` is a Node `Buffer`, which is a `Uint8Array`
// subclass, so `z.instanceof(Uint8Array)` accepts it and lets the bytes ride
// through by reference. Cast to `ZodType<…>` because the interface declares
// `Buffer` (a structural superset of the schema's inferred `Uint8Array`); the
// drift-guard test enforces field-for-field agreement.
// ---------------------------------------------------------------------------
export const StoreTempOutputSchema = z.object({
  attachmentId: z.string(),
  sizeBytes: z.number(),
  expiresAt: z.string(),
}) as unknown as ZodType<StoreTempOutput>;

export const CommitOutputSchema = z.object({
  attachmentId: AttachmentIdSchema,
  filename: z.string(),
  sha256: z.string(),
  mediaType: z.string(),
  sizeBytes: z.number(),
}) as unknown as ZodType<CommitOutput>;

export const DownloadOutputSchema = z.object({
  bytes: z.instanceof(Uint8Array),
  mediaType: z.string(),
  sizeBytes: z.number(),
  displayName: z.string(),
}) as unknown as ZodType<DownloadOutput>;

// TASK-1300: the copy rides through by reference, like DownloadOutput's bytes.
export const DownloadCopyOutputSchema: ZodType<DownloadCopyOutput> = z.object({
  bytes: z.instanceof(Uint8Array),
});

// TASK-68 returns contracts. Storage-agnostic: `artifactId`/`attachmentId`
// opaque ids, `sha256` the file's own content digest (not a backend pointer).
export const AttachmentsListForConversationOutputSchema = z.object({
  files: z.array(
    z.object({
      attachmentId: AttachmentIdSchema,
      filename: z.string(),
      sha256: z.string(),
      mediaType: z.string(),
      sizeBytes: z.number(),
    }),
  ),
}) as unknown as ZodType<AttachmentsListForConversationOutput>;

// Plugin config.

export interface AttachmentsConfig {
  /**
   * Per-file size cap in bytes. Enforced inside `attachments:store-temp`
   * (the HTTP route layer enforces the same cap up front, but this is the
   * defense-in-depth check). Default 25 MiB.
   */
  maxFileBytes?: number;

  /**
   * Per-user pending-attachment quota in bytes. Sum of `size_bytes` across
   * all not-yet-committed temp rows for the same user. Default 200 MiB.
   */
  maxPendingBytesPerUser?: number;

  /**
   * Temp-store TTL in seconds. Default 600 (10 minutes).
   */
  tempTtlSeconds?: number;

  /**
   * Janitor sweep interval in seconds. Default 300 (5 minutes).
   */
  janitorIntervalSeconds?: number;

  /**
   * Allowed MIME types (exact match or `<top>/*` wildcard like `image/*`).
   * Default is an explicit narrow list — image/png, image/jpeg, image/gif,
   * image/webp, application/pdf, text/plain, text/csv, text/markdown,
   * application/json, application/zip, application/octet-stream — chosen
   * over `image/*` / `text/*` wildcards so that `image/svg+xml` (which can
   * carry script) and other long-tail subtypes don't admit by accident.
   * Override via `allowedMediaTypes` if you want broader admission.
   */
  allowedMediaTypes?: string[];

  /**
   * The content origin (§6.5): a second listener, on a different site from
   * the app, that serves artifact bytes against short-lived view tokens.
   * Omitted: no listener starts and `artifacts:mint-view-token` answers
   * `unavailable`.
   */
  contentOrigin?: ContentOriginConfig;
}

export interface ContentOriginConfig {
  /** Bind address. */
  host: string;
  /** Bind port; 0 picks a free one (tests). */
  port: number;
  /** The URL the browser reaches it at. Defaults to `http://127.0.0.1:<bound port>` (tests). */
  publicOrigin?: string;
  /** The app origins allowed to frame artifact HTML. */
  frameAncestors: string[];
}

export const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_PENDING_BYTES_PER_USER = 200 * 1024 * 1024;
export const DEFAULT_TEMP_TTL_SECONDS = 600;
export const DEFAULT_JANITOR_INTERVAL_SECONDS = 300;
export const DEFAULT_ALLOWED_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'application/zip',
  'application/octet-stream',
];
