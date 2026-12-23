import { PluginError, type AgentContext, type HookBus, type Logger } from '@ax/core';
import {
  IMAGE_VOLUMES_HOOK,
  ImageVolumesOutputSchema,
  SERVICE_DIAGNOSIS_REASONS,
  type ImageVolumesInput,
  type ServiceDescriptorParsed,
} from '@ax/sandbox-protocol';

// ---------------------------------------------------------------------------
// TASK-1275 — read the folders each dev-service image marks as volumes, before
// a session with services opens.
//
// containerd gives every such folder a writable mount of its own: no size
// limit, and the kubelet doesn't count it. The pod covers each one (pod-spec
// `imageVolumeCovers`), and it can only cover what it knows, so this asks the
// `sandbox:image-volumes` provider (@ax/connectors reads the image's config from
// its registry by digest) once per distinct image. This plugin gains no network
// reach: the registry client and its guards stay with the provider.
//
// Fail closed. No provider, a read that fails, or an answer outside the hook's
// contract refuses the open with the curated `image settings unreadable`
// diagnosis, which the orchestrator already surfaces as `dev-service-failed`.
// The answer came from a registry, so it's checked here too, not trusted
// because a provider declared a `returns` schema.
// ---------------------------------------------------------------------------

const PLUGIN_NAME = '@ax/sandbox-k8s';
const HOOK_NAME = 'sandbox:open-session';

/** Fixed text: nothing from the provider's answer reaches the log. */
const ANSWER_OUTSIDE_CONTRACT = `${IMAGE_VOLUMES_HOOK} answered outside its contract`;

function unreadable(service: string, cause?: unknown): PluginError {
  return new PluginError({
    code: 'service-sidecar-failed',
    plugin: PLUGIN_NAME,
    hookName: HOOK_NAME,
    message: `dev service '${service}': its image's volume folders could not be read`,
    ...(cause !== undefined ? { cause } : {}),
    diagnosis: { service, reason: SERVICE_DIAGNOSIS_REASONS.imageUnreadable },
  });
}

/**
 * One hook call per distinct image, in parallel. Throws PluginError
 * 'service-sidecar-failed' (diagnosis: { service, reason }), naming the first
 * service, in declaration order, whose image couldn't be read.
 */
export async function readServiceImageVolumes(
  bus: HookBus,
  ctx: AgentContext,
  services: readonly ServiceDescriptorParsed[],
  log: Logger,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const first = services[0];
  if (first === undefined) return new Map();
  if (!bus.hasService(IMAGE_VOLUMES_HOOK)) {
    log.error('service_image_volumes_unavailable', { service: first.name });
    throw unreadable(first.name);
  }

  const images = [...new Set(services.map((s) => s.image))];
  const settled = await Promise.allSettled(
    images.map(async (image) => {
      const answer = await bus.call<ImageVolumesInput, unknown>(IMAGE_VOLUMES_HOOK, ctx, { image });
      const parsed = ImageVolumesOutputSchema.safeParse(answer);
      if (!parsed.success) throw new Error(ANSWER_OUTSIDE_CONTRACT);
      return parsed.data.paths;
    }),
  );
  const byImage = new Map(images.map((image, i) => [image, settled[i]!]));

  const paths = new Map<string, readonly string[]>();
  for (const service of services) {
    const result = byImage.get(service.image)!;
    if (result.status === 'rejected') {
      const cause: unknown = result.reason;
      log.error('service_image_volumes_failed', {
        service: service.name,
        image: service.image,
        err: cause instanceof Error ? cause.message : String(cause),
      });
      throw unreadable(service.name, cause);
    }
    paths.set(service.image, result.value);
  }
  return paths;
}
