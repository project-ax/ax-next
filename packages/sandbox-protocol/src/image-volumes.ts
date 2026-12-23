import { z } from 'zod';
import { PINNED_IMAGE_RE } from './schemas.js';

// ---------------------------------------------------------------------------
// sandbox:image-volumes (TASK-1275) — the folders a service image marks as
// volumes: the keys of its OCI image config's `Volumes`, which a Dockerfile
// `VOLUME` sets.
//
// containerd gives each of those folders a writable mount of its own, under the
// container's directory on the node. It has no size limit, the kubelet doesn't
// count it, and the service can write there whenever the folder's mode lets its
// user, even though it declared no writable path there. containerd skips a
// folder only when another mount already sits at that exact cleaned path. So a
// sandbox backend asks this hook for an image's folders before it runs the
// service, and mounts something of its own at each one.
//
// A service hook, host-internal only, never an IPC action: `{ image }` in,
// `{ paths }` out, nothing else. A registry reader answers it (today
// @ax/connectors, reading the image's config by digest), and a sandbox backend
// calls it (today @ax/sandbox-k8s, at open). They share only this module and
// the hook. I1: `image` is an OCI reference and `paths` are folders. "volumes"
// names the image-config field every OCI runtime reads, not a scheduler's
// volume object.
//
// The paths come from a registry, so they're untrusted. They become mount paths
// only through `cleanImageVolumePath`, which the output schema applies to every
// answer the bus checks.
// ---------------------------------------------------------------------------

/** The service hook: `{ image }` → `{ paths }`. Host-internal, never an IPC action. */
export const IMAGE_VOLUMES_HOOK = 'sandbox:image-volumes';

/** The most folders one image may mark as volumes. A provider refuses an image with more. */
export const MAX_IMAGE_VOLUME_PATHS = 16;

/** Longest volume path we'll cover (the `writablePaths` cap). */
const MAX_PATH_CHARS = 256;
/** C0 control characters and DEL. */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
/** Kernel filesystems: the first segments `writablePaths` refuses too (schemas.ts). */
const KERNEL_ROOTS: ReadonlySet<string> = new Set(['proc', 'sys', 'dev']);

/**
 * The cleaned path, or null when we won't cover it. Accepted output equals Go's
 * filepath.Clean of the input.
 *
 * containerd skips an image volume only when a mount's path equals the
 * volume's after Go's `filepath.Clean`, so a cover must sit at exactly that
 * path. For a path with no `.` or `..` segment, `Clean` only collapses repeated
 * slashes and drops a trailing slash, and that's all this does. Dot segments
 * are refused rather than resolved: a path we never resolve can't be resolved
 * differently from Go. A relative path can't be matched at all, `/` would cover
 * the whole filesystem, and `/proc`, `/sys` and `/dev` belong to the kernel.
 */
export function cleanImageVolumePath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length > MAX_PATH_CHARS || CONTROL_CHARS_RE.test(raw)) return null;
  if (!raw.startsWith('/')) return null;
  const segments = raw.split('/');
  if (segments.some((s) => s === '.' || s === '..')) return null;
  const parts = segments.filter((s) => s !== '');
  const first = parts[0];
  // No segment at all is `/`.
  if (first === undefined || KERNEL_ROOTS.has(first)) return null;
  return '/' + parts.join('/');
}

export const ImageVolumesInputSchema = z
  .object({
    image: z
      .string()
      // image-pin's reference parser refuses anything longer, so a longer
      // reference could only ever be refused later, at every open.
      .max(255)
      .regex(PINNED_IMAGE_RE, 'image must be digest-pinned (…@sha256:<64 hex>)'),
  })
  .strict();

export const ImageVolumesOutputSchema = z
  .object({
    paths: z
      .array(
        z
          .string()
          .refine(
            (p) => cleanImageVolumePath(p) === p,
            'paths entries must be cleaned absolute paths, not / or under /proc /sys /dev, with no . or .. segments',
          ),
      )
      .max(MAX_IMAGE_VOLUME_PATHS)
      .refine((paths) => new Set(paths).size === paths.length, 'paths must be unique'),
  })
  .strict();

export type ImageVolumesInput = z.infer<typeof ImageVolumesInputSchema>;
export type ImageVolumesOutput = z.infer<typeof ImageVolumesOutputSchema>;
