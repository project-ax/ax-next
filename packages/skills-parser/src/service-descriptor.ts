import { z } from 'zod';

// ---------------------------------------------------------------------------
// ServiceDescriptor — the neutral, transport/storage-agnostic description of a
// dev SERVICE a unit of work wants alongside its sandbox (a database, a cache,
// a vector store, …). It is the canonical capability shape: defined ONCE here
// in the dependency-free @ax/skills-parser parser package, then re-validated at
// the wire boundary in @ax/sandbox-protocol and round-tripped through the
// @ax/connectors store — exactly the way `McpServerSpec` is the interface here
// and `McpServerSchema` is re-declared in @ax/sandbox-protocol (I2/I12: both
// packages are eslint-allow-listed pure schema packages, no cross-plugin
// runtime coupling).
//
// I1/I2 — the descriptor is BACKEND-agnostic. It names WHAT the service is
// (image, ports, env, healthcheck, writable scratch paths), never HOW a backend
// schedules it. No `pod` / `container` / `securityContext` / `runtimeClassName`
// / `volume` / `emptyDir` / `initContainers` / `restartPolicy` vocabulary leaks
// across this boundary. `.strict()` makes that structural: any extra key —
// including a smuggled k8s field — fails the parse. (@ax/validator-service
// re-asserts the forbidden-vocab rejection with a named reason, defense in
// depth.)
//
// I8 — `image` MUST be digest-pinned (`…@sha256:<64 hex>`). A floating tag
// (`postgres:16`) is mutable: the bytes behind it can change under us, which is
// both a reproducibility hole and a supply-chain hole. We pin to the immutable
// content digest and re-validate it at every hop.
// ---------------------------------------------------------------------------

/** Service name shape — lowercase, digit/hyphen, ≤64 chars. Doubles as the
 *  container name a backend derives, and the diagnostics label. */
const SERVICE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** Digest-pinned image reference: any repository ref ending in `@sha256:<64 hex>`
 *  (I8). Floating tags are rejected — the digest is the immutable identity.
 *  One `.` before the `@`, not `.+`: unanchored, the two accept exactly the same
 *  strings, but `.+` was retried from every start position, so a long image that
 *  doesn't match cost O(n²) (seconds for 40 KB, at every hop that checks it).
 *  Don't anchor it with `^.+` either: `.` stops at a line break, so that would
 *  refuse images accepted today, and stored rows must keep opening (TASK-945).
 *  @ax/connectors, @ax/sandbox-protocol and @ax/sandbox-subprocess keep
 *  identical copies: the golden vectors pin the two schema copies both ways
 *  (accept and reject), and sandbox-subprocess's compose test pins its re-check.
 *  No flags: /g or /y keeps `lastIndex`, and /m would accept a trailing line. */
const DIGEST_PINNED_IMAGE_RE = /.@sha256:[0-9a-f]{64}$/;

/** Whether `image` passes the descriptor's digest-pin check (I8). Linear in
 *  `image.length`. It doesn't trim: a caller that shows a hint trims first. */
export function isDigestPinnedImage(image: string): boolean {
  return DIGEST_PINNED_IMAGE_RE.test(image);
}

// Caps — bounded so an oversize descriptor can't become a resource/abuse vector
// at any hop (the same posture as the MCP env caps in @ax/sandbox-protocol).
// `image` has no length cap: its one check is linear, so length costs only
// memory, and a cap here would also refuse rows already stored, at every read
// (TASK-945). A connector write is at most 64 KiB (connectors' ADMIN_BODY_MAX_BYTES).
/** Most `env` entries a descriptor may carry. Exported within the package (not
 *  from `index.ts`) so the known-image fit stays inside it. */
export const ENV_MAX = 32;
const ENV_KEY_LEN_MAX = 256;
/** Longest `env` value. Exported within the package (not from `index.ts`) so the
 *  known-image fit bounds a pasted `PGDATA` before reading it. */
export const ENV_VAL_LEN_MAX = 2048;
const PORTS_MAX = 16;
/** Most `writablePaths` a descriptor may carry. Exported within the package (not
 *  from `index.ts`) so the known-image fit stays inside it. */
export const WRITABLE_PATHS_MAX = 16;
/** Most parts an exec health check may have. Exported within the package (not
 *  from `index.ts`) so the known-image fit leaves room for the user it adds. */
export const HEALTHCHECK_CMD_MAX = 16;
/** Longest `writablePaths` entry. Exported within the package (not from
 *  `index.ts`) so the known-image fit bounds its search for a PGDATA. */
export const PATH_LEN_MAX = 256;
const ARGV_MAX = 32;
const ARGV_LEN_MAX = 4096;
const HEALTHCHECK_ARG_LEN_MAX = 256;

/** A scratch path a backend may mount: absolute, never `/`, no `.`/`..`
 *  segments, nothing under /proc, /sys or /dev. Kept identical in the
 *  @ax/connectors and @ax/sandbox-protocol copies. */
function isSafeWritablePath(p: string): boolean {
  if (!p.startsWith('/')) return false;
  const segs = p.split('/').slice(1);
  const real = segs.filter((s) => s !== '');
  if (real.length === 0) return false; // bare "/"
  if (segs.some((s) => s === '.' || s === '..')) return false;
  return !['proc', 'sys', 'dev'].includes(real[0]!);
}

/** One `writablePaths` entry: length-bounded and checked with
 *  {@link isSafeWritablePath}. Exported within the package (not from
 *  `index.ts`) so the compose importer can drop just the entries it refuses. */
export const WritablePathSchema = z
  .string()
  .max(PATH_LEN_MAX)
  .refine(
    isSafeWritablePath,
    'writablePaths entries must be absolute, not / or under /proc /sys /dev, with no . or .. segments',
  );

const PortSchema = z.number().int().min(1).max(65535);

/** argv override (command / entrypoint) — bounded so it can't be an abuse vector. */
const ArgvSchema = z.array(z.string().max(ARGV_LEN_MAX)).max(ARGV_MAX);

const positiveInt = z.number().int().positive();

/** A request/limit pair; a request above its limit is meaningless. */
const SizeRangeSchema = z
  .object({ request: positiveInt, limit: positiveInt })
  .strict()
  .refine((r) => r.request <= r.limit, { message: 'request must not exceed limit' });

/** Healthcheck — a TCP port probe or an in-container exec probe. Discriminated
 *  on `kind` so a backend maps it onto whatever readiness mechanism it has
 *  without the descriptor naming that mechanism. */
export const HealthcheckSchema = z.union([
  z.object({ kind: z.literal('tcp'), port: PortSchema }).strict(),
  z
    .object({
      kind: z.literal('exec'),
      command: z.array(z.string().max(HEALTHCHECK_ARG_LEN_MAX)).min(1).max(HEALTHCHECK_CMD_MAX),
    })
    .strict(),
]);
export type Healthcheck = z.infer<typeof HealthcheckSchema>;

/** The canonical neutral service descriptor. `.strict()` rejects any key not
 *  named here — including smuggled backend vocabulary (I2). */
export const ServiceDescriptorSchema = z
  .object({
    name: z.string().regex(SERVICE_NAME_RE, 'invalid service name shape'),
    image: z
      .string()
      .regex(DIGEST_PINNED_IMAGE_RE, 'image must be digest-pinned (…@sha256:<64 hex>)'),
    ports: z.array(PortSchema).max(PORTS_MAX),
    // env keys/values are length-capped via the record schemas; the entry-count
    // cap (z.record has no `.max`) is enforced by the `.superRefine` so the
    // failure carries a clear, field-pathed issue.
    env: z
      .record(z.string().max(ENV_KEY_LEN_MAX), z.string().max(ENV_VAL_LEN_MAX))
      .superRefine((rec, ctx) => {
        const count = Object.keys(rec).length;
        if (count > ENV_MAX) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `env may declare at most ${ENV_MAX} entries, got ${count}`,
          });
        }
      }),
    healthcheck: HealthcheckSchema.optional(),
    // Scratch paths the service may write to (e.g. a data dir). Absolute only —
    // a relative path is meaningless to a backend and a `../` escape vector.
    writablePaths: z.array(WritablePathSchema).max(WRITABLE_PATHS_MAX).default([]),
    // Optional overrides of the image's argv. Array order is argv order.
    command: ArgvSchema.optional(),
    entrypoint: ArgvSchema.optional(),
    // Run once to exit 0 (a one-shot init step) instead of staying up.
    job: z.boolean().optional(),
    // Host-visible port -> in-service port mappings.
    publishedPorts: z
      .array(z.object({ published: PortSchema, target: PortSchema }).strict())
      .max(PORTS_MAX)
      .optional(),
    resources: z
      .object({ cpuMillis: SizeRangeSchema.optional(), memoryMiB: SizeRangeSchema.optional() })
      .strict()
      .optional(),
    // Size of each writable path, in MiB.
    storageMiB: positiveInt.optional(),
  })
  .strict();

export type ServiceDescriptor = z.infer<typeof ServiceDescriptorSchema>;

/** Carrier cap — at most this many services per unit of work. */
export const SERVICES_MAX = 16;

/** Cap on always-on (non-on-demand) services. */
export const ALWAYS_ON_SERVICES_MAX = 8;

/** The `services` array as it rides on a `Capabilities` / `OpenSessionInput`.
 *  Defaults to `[]` so an absent block round-trips as "no services". */
export const ServicesArraySchema = z
  .array(ServiceDescriptorSchema)
  .max(SERVICES_MAX)
  .default([]);
