/**
 * The freshness guard's check, in isolation.
 *
 * The wiring (an approval re-checks a stored predicate, a moved one re-opens the
 * row) is proved end to end in `decisions.canary.test.ts` against a real bus and
 * a real Postgres. What is proved HERE is the part that is easiest to get subtly
 * wrong and impossible to see from the outside: every way of not being able to
 * read the world counts as "it changed".
 */
import { createLogger, HookBus, makeAgentContext, PluginError, type AgentContext } from '@ax/core';
import { describe, expect, it } from 'vitest';
import {
  checkFreshness,
  freshnessCheckHook,
  UNREADABLE_SENTENCE,
  UNREADABLE_VALUE,
} from '../freshness.js';
import type { FreshnessPredicate } from '../types.js';

const TOOL = 'request_connector';

/** A context whose log lines are captured instead of printed. */
function ctxWithLog(): { ctx: AgentContext; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const ctx = makeAgentContext({
    sessionId: 's1',
    agentId: 'a1',
    userId: 'u1',
    logger: createLogger({
      reqId: 'r1',
      writer: (line) => lines.push(JSON.parse(line) as Record<string, unknown>),
    }),
  });
  return { ctx, lines };
}

function messages(lines: Record<string, unknown>[]): string[] {
  return lines.map((l) => String(l.msg));
}

function busWith(
  hooks: Record<string, (ctx: AgentContext, input: unknown) => Promise<unknown>>,
): HookBus {
  const bus = new HookBus();
  for (const [name, handler] of Object.entries(hooks)) {
    bus.registerService(name, '@ax/decisions/test/producer', handler);
  }
  return bus;
}

/** As an older release stored it. */
const PREDICATE: FreshnessPredicate = {
  kind: 'catalog-skill',
  value: 'linear@abc123',
  label: 'the "linear" entry in the capability catalog',
};

describe('checkFreshness — fails CLOSED', () => {
  it('reports the current value when the producer answers', async () => {
    const bus = busWith({
      [freshnessCheckHook(TOOL)]: async () => ({ value: 'linear@abc123' }),
    });
    const { ctx } = ctxWithLog();
    expect(await checkFreshness(bus, ctx, TOOL, PREDICATE)).toEqual({
      value: 'linear@abc123',
    });
  });

  it('carries the producer sentence through, fenced', async () => {
    const bus = busWith({
      [freshnessCheckHook(TOOL)]: async () => ({
        value: 'linear@def456',
        changed: 'The "linear" capability\u202E changed.',
      }),
    });
    const { ctx } = ctxWithLog();
    const out = await checkFreshness(bus, ctx, TOOL, PREDICATE);
    expect(out.value).toBe('linear@def456');
    expect(out.changed).toBe('The "linear" capability changed.');
  });

  /**
   * An unreadable world is a CHANGED world. Every one of these has to come back
   * as something the captured value cannot match, or the guard silently
   * approves a world nobody looked at.
   */
  it('treats a producer that throws as changed', async () => {
    const bus = busWith({
      [freshnessCheckHook(TOOL)]: async () => {
        throw new PluginError({ code: 'not-found', plugin: 'p', message: 'gone' });
      },
    });
    const { ctx, lines } = ctxWithLog();
    const out = await checkFreshness(bus, ctx, TOOL, PREDICATE);
    expect(out.value).toBe(UNREADABLE_VALUE);
    expect(out.value).not.toBe(PREDICATE.value);
    expect(out.changed).toBe(UNREADABLE_SENTENCE);
    expect(messages(lines)).toContain('decision_freshness_check_failed');
  });

  it('treats a producer that HANGS as changed, rather than waiting on it forever', async () => {
    const bus = busWith({
      [freshnessCheckHook(TOOL)]: () => new Promise(() => {}),
    });
    const { ctx, lines } = ctxWithLog();
    const out = await checkFreshness(bus, ctx, TOOL, PREDICATE);
    expect(out.value).toBe(UNREADABLE_VALUE);
    expect(out.value).not.toBe(PREDICATE.value);
    expect(messages(lines)).toContain('decision_freshness_check_timeout');
  }, 30_000);

  it('treats a missing check hook as changed', async () => {
    const { ctx, lines } = ctxWithLog();
    const out = await checkFreshness(new HookBus(), ctx, TOOL, PREDICATE);
    expect(out.value).toBe(UNREADABLE_VALUE);
    expect(messages(lines)).toContain('decision_freshness_check_missing');
  });

  it('treats an unreadable answer as changed', async () => {
    const bus = busWith({
      [freshnessCheckHook(TOOL)]: async () => ({ value: 42 }),
    });
    const { ctx, lines } = ctxWithLog();
    const out = await checkFreshness(bus, ctx, TOOL, PREDICATE);
    expect(out.value).toBe(UNREADABLE_VALUE);
    expect(messages(lines)).toContain('decision_freshness_check_unreadable');
  });

  /**
   * The sentinel is a value like any other, and that is the point: a second
   * approval with the check STILL broken observes the same token, matches, and
   * proceeds. The human was told once. Bouncing forever is the alternative the
   * acceptance criteria rule out by name.
   */
  it('is stable across repeats, so a re-captured unreadable world stops bouncing', async () => {
    const { ctx } = ctxWithLog();
    const first = await checkFreshness(new HookBus(), ctx, TOOL, PREDICATE);
    const recaptured: FreshnessPredicate = { ...PREDICATE, value: first.value, label: null };
    const second = await checkFreshness(new HookBus(), ctx, TOOL, recaptured);
    expect(second.value).toBe(recaptured.value);
  });
});
