import type { ServiceDescriptorParsed } from '@ax/sandbox-protocol';

// ---------------------------------------------------------------------------
// Where a dev service listens, in the words the agent reads (TASK-1243).
//
// A LEAF module: it imports nothing at runtime, so both `service-sets.ts` (the
// restart note) and `connector-union.ts` (a connector's SKILL.md services line)
// can use it without an import cycle (`service-sets.ts` already imports
// `connectorLabel` from `connector-union.ts`).
//
// Everything here ends up in text the agent reads under AX's voice, so it is
// built ONLY from service names re-checked against SAFE_NAME_RE and integer
// ports. Never a connector's name or description, env values, commands or
// images (design §8). `toServiceSetService` is the one place a declared
// descriptor is narrowed to that.
// ---------------------------------------------------------------------------

/** Set ids and service names that may reach the agent: letters, digits, `.`, `_`, `-`. */
export const SAFE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** What a set's service offers the sandbox: its name and ports. Nothing else. */
export interface ServiceSetService {
  name: string;
  ports: number[];
  publishedPorts: Array<{ published: number; target: number }>;
}

export function isPort(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * A declared service narrowed to what may reach the agent, or null when its
 * name isn't a string or fails SAFE_NAME_RE. Ports that aren't ports are
 * dropped, and a published pair is kept only when both sides are ports.
 */
export function toServiceSetService(
  s: Pick<ServiceDescriptorParsed, 'name' | 'ports' | 'publishedPorts'>,
): ServiceSetService | null {
  if (typeof s.name !== 'string' || !SAFE_NAME_RE.test(s.name)) return null;
  return {
    name: s.name,
    ports: (s.ports ?? []).filter(isPort),
    publishedPorts: (s.publishedPorts ?? []).filter((p) => isPort(p.published) && isPort(p.target)),
  };
}

/** One service's addresses: `name:port` for each port, plus `localhost:N` where one is published. */
export function serviceAddresses(s: ServiceSetService): string | null {
  if (!SAFE_NAME_RE.test(s.name)) return null;
  const inPod = s.ports.filter(isPort).map((p) => `${s.name}:${p}`);
  const local = s.publishedPorts
    .filter((p) => isPort(p.published) && isPort(p.target))
    .map((p) => `localhost:${p.published}`);
  if (inPod.length === 0 && local.length === 0) return `${s.name}`;
  const at = inPod.length > 0 ? inPod.join(', ') : local.join(', ');
  const also = inPod.length > 0 && local.length > 0 ? ` (also ${local.join(', ')})` : '';
  return `${s.name} at ${at}${also}`;
}

/** Kept well under the host-note wire limit (4000), for the note's closing sentence. */
export const SERVICE_LIST_BUDGET = 3_400;

/**
 * The services as one `; `-joined list, in the restart note's words. Services
 * past the budget are counted (`; and N more`), not listed.
 */
export function serviceAddressList(services: readonly ServiceSetService[]): string {
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const s of services) {
    const line = serviceAddresses(s);
    if (line === null) continue;
    if (used + line.length + 2 > SERVICE_LIST_BUDGET) {
      omitted += 1;
      continue;
    }
    parts.push(line);
    used += line.length + 2;
  }
  return parts.join('; ') + (omitted > 0 ? `; and ${omitted} more` : '');
}
