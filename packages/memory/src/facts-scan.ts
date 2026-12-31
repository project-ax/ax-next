import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import type { ExportFact } from './export-render.js';
import { PLUGIN_NAME } from './plugin-name.js';

export const FACTS_SCAN_HOOK = 'memory:facts:scan';

const SCAN_PAGE_LIMIT = 200;

interface EngineScanOutput {
  statements?: unknown;
  nextAfter?: unknown;
}

function invalidReturn(message: string): PluginError {
  return new PluginError({
    code: 'invalid-return',
    plugin: PLUGIN_NAME,
    hookName: FACTS_SCAN_HOOK,
    message: `${FACTS_SCAN_HOOK} ${message}; refusing a partial read`,
  });
}

/**
 * Every row in `scope`, open and closed, page by page. With `retracted`, only
 * those somebody took back. All or nothing: a page that can't be read throws,
 * so nobody acts on half a store.
 *
 * The rows are the engine's word: each reader checks the fields it uses.
 */
export async function scanFacts(
  bus: HookBus,
  ctx: AgentContext,
  scope: { ownerUserId?: string; retracted?: true },
): Promise<ExportFact[]> {
  const rows: ExportFact[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const input: { ownerUserId?: string; retracted?: true; after?: string; limit: number } = {
      ...scope,
      limit: SCAN_PAGE_LIMIT,
    };
    if (after !== undefined) input.after = after;
    const page = await bus.call<typeof input, EngineScanOutput | null>(FACTS_SCAN_HOOK, ctx, input);
    if (page == null || typeof page !== 'object' || !Array.isArray(page.statements)) {
      throw invalidReturn('returned no statements page');
    }
    if (page.nextAfter !== undefined) {
      if (typeof page.nextAfter !== 'string' || page.nextAfter === '') {
        throw invalidReturn('returned a malformed cursor');
      }
      if (seen.has(page.nextAfter)) throw invalidReturn('repeated a cursor');
      seen.add(page.nextAfter);
    }
    for (const row of page.statements) rows.push(row as ExportFact);
    if (page.nextAfter === undefined) return rows;
    after = page.nextAfter;
  }
}
