import { describe, expect, it } from 'vitest';
import { lintCapability } from '../capability-lint.js';
import { BUILTIN_RULES } from '../rules.js';
import { evaluate } from '../evaluate.js';
import { capabilityRows, hostProvidedTools } from '../plugin.js';

describe('BUILTIN_RULES', () => {
  it('every rule has a lint-clean capability clause', () => {
    for (const rule of BUILTIN_RULES) {
      expect(lintCapability(rule.capability), rule.id).toEqual([]);
    }
  });

  it('rule ids are unique', () => {
    const ids = BUILTIN_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a narrow rule never sits behind a broad rule for the same tool', () => {
    const seenBroad = new Set<string>();
    for (const rule of BUILTIN_RULES) {
      if (rule.match.when === undefined) {
        seenBroad.add(rule.match.tool);
      } else {
        expect(seenBroad.has(rule.match.tool), `${rule.id} is unreachable`).toBe(false);
      }
    }
  });

  it('no two broad rules share a tool — the second would be dead', () => {
    const broad = BUILTIN_RULES.filter((r) => r.match.when === undefined).map(
      (r) => r.match.tool,
    );
    expect(new Set(broad).size).toBe(broad.length);
  });

  it('contains at least one hold rule — AW-4 cannot be tested without one', () => {
    expect(BUILTIN_RULES.some((r) => r.verdict === 'hold')).toBe(true);
  });

  it('holds request_connector only when nobody is there to answer its card', () => {
    // The call's only effect is a card, and Add on that card is what grants.
    // When someone is there to answer it, the card asks, and `@ax/decisions`
    // lets the call run (TASK-1135). The hold is for a turn nobody is there to
    // answer: a routine's own run, or an outsider's turn. So AW-4's canary no
    // longer builds on this rule: it takes the first hold rule WITHOUT the
    // flag.
    const rule = BUILTIN_RULES.find((r) => r.match.tool === 'request_connector');
    expect(rule).toMatchObject({
      id: 'connectors.request',
      providedBy: 'host',
      verdict: 'hold',
      capability: 'use a connector it doesn\'t have yet',
      holdsOnlyUnattended: true,
    });
  });

  it('lets skill_propose run: it saves nothing, and the card it makes is the question', () => {
    // A hold here would ask twice, the first time without showing the skill.
    expect(BUILTIN_RULES.filter((r) => r.match.tool === 'skill_propose')).toEqual([
      {
        id: 'skills.propose',
        match: { tool: 'skill_propose' },
        providedBy: 'host',
        verdict: 'allow',
        capability: 'offer you a skill to read and save',
        subject: 'agent',
        provenance: 'rule',
      },
    ]);
  });

  it('has no rule for finding or asking for a skill: no agent is offered those tools', () => {
    const tools = BUILTIN_RULES.map((r) => r.match.tool);
    expect(tools).not.toContain('request_capability');
    expect(tools).not.toContain('search_catalog');
  });

  it('holdsOnlyUnattended is on the one card-raising request alone, and only a hold may carry it', () => {
    // The flag RELAXES a hold, so the list of rules carrying it is pinned
    // exactly. A new entry is a new tool whose hold an attended turn skips,
    // and that needs a reviewed change here, not a quiet one-line flag.
    const flagged = BUILTIN_RULES.filter((r) => r.holdsOnlyUnattended === true);
    expect(flagged.map((r) => r.id)).toEqual(['connectors.request']);
    for (const rule of flagged) {
      expect(rule.verdict, rule.id).toBe('hold');
    }
  });

  it('marks the catalog-fact allows as catalog, never as deliberated rules', () => {
    // AW-1 §3.3: today's `allow` rows assert only "this tool is reachable and
    // no rule gates it". Filing one as `provenance: 'rule'` would tell a human
    // we deliberated a permission we did not.
    //
    // Note what this does NOT assert: that `allow` implies `catalog`. A
    // genuinely reviewed allow is legitimate and is the design's own §4.3.2
    // example ("Can reply to scheduling requests — on its own"). The invariant
    // is one-directional: the five catalog facts below must stay `catalog`.
    //
    // `web.extract` USED TO BE ON THIS LIST and is deliberately no longer
    // (TASK-330). Its permission is now a reviewed decision — held unless the
    // person has allowed that host — and `catalog` means precisely "no rule
    // gates it", which stopped being true the moment one did.
    const CATALOG_FACTS = new Set([
      'web.search',
      'memory.note',
      'memory.recall',
      'artifacts.publish',
      'visuals.show',
    ]);
    for (const rule of BUILTIN_RULES) {
      if (CATALOG_FACTS.has(rule.id)) {
        expect(rule.provenance, rule.id).toBe('catalog');
      }
      // Every rule declares provenance explicitly. The type defaults it to
      // 'rule' when omitted, and a silent default on a claim about how much
      // review a permission got is not a default worth having.
      expect(rule.provenance, rule.id).toBeDefined();
    }
  });

  it('declares spend on web calls and a routine firing that invokes an agent', () => {
    // A fire invokes an agent turn whose prompt may call outward tools.
    // The rule must disclose both that spend and its possible outward effects.
    const spending = BUILTIN_RULES.filter((r) => r.effect?.includes('spends') === true).map(
      (r) => r.id,
    );
    expect(spending.sort()).toEqual(['routines.fire-now', 'web.extract', 'web.search']);
  });

  it('declares outward on web.extract and routine firing, and never allows an outward rule', () => {
    // These outward effects require approval by default. Runtime consent
    // applies only to reversible routine management, never to fire-now.
    const outward = BUILTIN_RULES.filter((r) => r.effect?.includes('outward') === true);
    expect(outward.map((r) => r.id)).toEqual(['web.extract', 'routines.fire-now']);

    // The lint's rule, asserted against the shipped table rather than against
    // fixtures. `capability-lint.test.ts` proves the function fires; this
    // proves the table obeys it, and it is NON-VACUOUS now that a member
    // exists — which is exactly what the old version could not claim.
    for (const rule of outward) {
      expect(rule.verdict, rule.id).not.toBe('allow');
    }
  });

  it('gates web.extract on the target host, with the effect and verdict that implies', () => {
    // The TASK-330 decision, pinned where it is enforced. Each line is a
    // separate way the decision could be quietly undone:
    const rule = BUILTIN_RULES.find((r) => r.id === 'web.extract');
    expect(rule).toBeDefined();
    // ...by dropping the contingency and going back to a flat allow;
    expect(rule!.egress).toEqual({ urlField: 'url' });
    // ...by holding without the disclosure that says why;
    expect(rule!.effect).toEqual(['spends', 'outward']);
    // ...or by relaxing the fall-through, which is the verdict for every host
    // nobody has allowed and is the only thing standing between a fresh
    // install and "any public URL the agent names".
    expect(rule!.verdict).toBe('hold');
  });

  it('defers routine fire-now because its agent prompt can cause outward effects', () => {
    expect(BUILTIN_RULES.filter(rule => rule.irreversible === true).map(rule => rule.id)).toEqual(['routines.fire-now']);
    for (const rule of BUILTIN_RULES) {
      if (rule.id !== 'routines.fire-now') expect(rule.irreversible, rule.id).toBeUndefined();
    }
  });

  it('the builtins.* denies name exactly the five SDK built-ins the rail describes', () => {
    // A PIN, so a change to the rail's deny rows is never a silent one-line
    // diff. It is NOT the drift guard: it compares the table with a literal in
    // this same file, so it cannot see a runner's list move. The guard is
    // `scripts/__tests__/disabled-builtin-rail-drift.test.js` (TASK-245,
    // widened in TASK-1207). It reads both runners' sources and fails unless
    // every built-in both of them keep from the agent is one of these rows or
    // has a written reason for having none. CI runs it via `pnpm test:scripts`.
    // If it fails, the rail and this pin move together.
    const denied = BUILTIN_RULES.filter((r) => r.id.startsWith('builtins.')).map(
      (r) => r.match.tool,
    );
    expect([...denied].sort()).toEqual([
      'AskUserQuestion',
      'CronCreate',
      'Task',
      'WebFetch',
      'WebSearch',
    ]);
    for (const rule of BUILTIN_RULES) {
      if (rule.id.startsWith('builtins.')) expect(rule.verdict).toBe('deny');
    }
  });

  it('states the scheduling denial after the four, without moving the first deny', () => {
    // TASK-1207, from the TASK-1192 walk: an agent scheduled a job with the
    // SDK's own CronCreate, which skipped the routine hold and never ran. The
    // runner keeps CronCreate out (TASK-1200). This row is the rail saying so,
    // next to "Can create routines — asks you first".
    //
    // `toEqual`, not `toMatchObject`: a `when` would turn the row into "Cannot
    // … in some cases", and an `effect` would put a badge on a call that never
    // runs. Neither belongs on this row.
    expect(BUILTIN_RULES.find((r) => r.id === 'builtins.cron-create')).toEqual({
      id: 'builtins.cron-create',
      match: { tool: 'CronCreate' },
      providedBy: 'sandbox',
      verdict: 'deny',
      capability: 'schedule things with its built-in timer instead of a routine',
      subject: 'agent',
      provenance: 'rule',
    });
    // Table order is the deny group's order on the rail. The FIRST deny is
    // pinned too: `@ax/decisions`' canary builds on whichever deny rule comes
    // first, so a new row goes after the four, never ahead of them.
    expect(BUILTIN_RULES.filter((r) => r.verdict === 'deny').map((r) => r.id)).toEqual([
      'builtins.web-fetch',
      'builtins.web-search',
      'builtins.task',
      'builtins.ask-user-question',
      'builtins.cron-create',
    ]);
    // Lint the shipped row itself rather than a separate literal of its text,
    // so what the lint checks is exactly the sentence the rail renders.
    const row = BUILTIN_RULES.find((r) => r.id === 'builtins.cron-create');
    expect(lintCapability(row!.capability)).toEqual([]);
  });

  it('answers deny for CronCreate at the evaluator: defence in depth, not the enforcement', () => {
    // The claude-sdk runner refuses CronCreate before `tool:pre-call` fires,
    // so in a healthy session this never runs. If a call ever did reach the
    // evaluator, it used to match no rule and fall through to allow.
    expect(evaluate(BUILTIN_RULES, { name: 'CronCreate', input: {} })).toMatchObject({
      verdict: 'deny',
      ruleId: 'builtins.cron-create',
    });
  });

  it('TASK-329: the two spending rules reach the rail rows as effect: spends', () => {
    // The card's literal complaint ("the rail says 'search the web' without
    // saying it costs money") asserted end-to-end INSIDE the plugin: build the
    // real rail rows off the real built-in table, the same way
    // `tool-policy:list-capabilities` does, and check the two known-spending
    // rules carry the disclosure a caller could render. `plugin.test.ts`
    // proves the mechanism (`indexRules()` copies `effect`) with tiny
    // fixtures; this proves it fires for the actual rules that motivated the
    // card, via `source`, which is how a caller matches a row back to a rule.
    const rows = capabilityRows(BUILTIN_RULES);
    const bySource = new Map(rows.map((r) => [r.source, r]));
    expect(bySource.get('rule:web.search')?.effect).toEqual(['spends']);
    // BOTH members reach the row, in the rule's order. Carrying only the
    // strictest one would stop telling anybody the call costs money; carrying
    // only the first would drop the outward disclosure, which is the direction
    // design H4 forbids.
    expect(bySource.get('rule:web.extract')?.effect).toEqual(['spends', 'outward']);

    // And the negative: a catalog fact that costs nothing must NOT pick up a
    // stray effect key. This is what keeps the test about PROPAGATION rather
    // than "everything on the rail is spends" — if `indexRules()` ever set
    // `effect` unconditionally, this line would catch it even though the two
    // assertions above would still pass.
    const memorySearch = bySource.get('rule:memory.recall');
    expect(memorySearch).toBeDefined();
    expect('effect' in memorySearch!).toBe(false);
  });

  it('TASK-383: an outward rule pairs with irreversible: true — except the one deferral', () => {
    /*
      THIS SLOT USED TO HOLD "no CONDITIONAL rule declares an effect", TASK-329's
      tripwire for a gap that is now CLOSED, and it is reworked rather than
      deleted because the reasoning is worth more than the assertion was.

      THE GAP IT GUARDED. A tool named only by `when`-predicated rules gets a
      MECHANICAL BASE ROW, built by the caller from `evaluate`'s fall-through —
      and `EvaluateResult` carried no `effect`, so that row could not disclose
      one. TASK-383 carries it: a matched rule answers its own set, and a
      fall-through answers the UNION of every rule naming the tool, which is
      precisely the base-row case. Now covered by `evaluate.test.ts`'s
      "unions the declared effects when NO rule matched — the base-row case"
      and "dedupes the union and keeps table order", by
      `tool-policy.canary.test.ts`'s "unions a when-only tool ACROSS THE BUS",
      and end to end by channel-web's rail tests. The old assertion would now
      forbid the very rule shape the fix exists to serve.

      IT ALSO EXECUTED ZERO ASSERTIONS, which its own comment admitted: no
      builtin rule carries a `when`, so the loop body never ran. A green that
      proves nothing is worse than no test, because it reads like coverage in a
      diff. Its replacement runs against real rules today.

      routine_fire_now is the second outward rule: its agent turn can send or
      spend. Unlike web.extract's reviewed exception,
      it declares irreversible so unattended approval offers a real undo window.
    */
    const IRREVERSIBLE_DEFERRED = new Set(['web.extract']);
    const outward = BUILTIN_RULES.filter((r) => r.effect?.includes('outward') === true);
    // NON-VACUITY, stated as an assertion rather than as a hope. The loop below
    // is the whole test, and it runs zero times the moment nothing declares
    // `outward` — the exact way its predecessor went quiet. The count is NOT
    // pinned here (the test above owns the exact list); this only insists the
    // loop has something to say.
    expect(outward.length, 'nothing declares outward — this test went vacuous').toBeGreaterThan(0);
    for (const rule of outward) {
      if (IRREVERSIBLE_DEFERRED.has(rule.id)) {
        // The TASK-409 decision, pinned where somebody would trip over it. If
        // this reds because `web.extract` now sets the flag, a reopen
        // condition in that decision should have fired first. Check it, then
        // delete the id from the set rather than the assertion.
        expect(rule.irreversible, `${rule.id} is the documented deferral`).toBeUndefined();
        continue;
      }
      expect(rule.irreversible, `${rule.id} declares outward`).toBe(true);
    }
  });

  it('TASK-416: every rule says who registers its tool, and the split is exact', () => {
    /*
      `providedBy` is what makes a rule's ABSENCE readable, and it only works if
      every rule declares it. The rail proves "this deployment cannot run that
      tool" by looking the HOST-provided names up in the tool catalog; a rule
      that declares nothing is never subtracted, so an undeclared `allow` goes
      back to advertising a plugin that was never loaded (the TASK-357 walk).

      Not enforced by the TYPE — it is optional there so a third-party table is
      not broken by a field it has never heard of — so it is enforced here, the
      same way `provenance` is.
    */
    for (const rule of BUILTIN_RULES) {
      expect(rule.providedBy, rule.id).toBeDefined();
    }

    /*
      THE SPLIT, PINNED BOTH WAYS, because the two mistakes are not symmetric.

      Marking a sandbox tool `'host'` DELETES its row from every deployment at
      once: the runner registers those six, they are never in the host catalog,
      so the subtraction would "prove" them uninstalled. That is silence about
      the largest thing an agent can do — understating reach, which design H4
      forbids.

      Marking a host tool `'sandbox'` is the quieter failure and the one the
      walk found: the row survives on a deployment that cannot run the tool.

      So the list is spelled out rather than derived. A new rule must be added
      here deliberately, with somebody having answered "who registers this?".
    */
    const by = (who: 'host' | 'sandbox') =>
      BUILTIN_RULES.filter((r) => r.providedBy === who)
        .map((r) => r.match.tool)
        .sort();
    expect(by('host')).toEqual(
      [
        'artifact_publish',
        'connector_propose',
        'memory_fix',
        'memory_forget',
        'memory_note',
        'memory_recall',
        'memory_use',
        'request_connector',
        'show_visual',
        'skill_propose',
        'web_extract',
        'routine_list',
        'routine_get',
        'routine_create',
        'routine_update',
        'routine_delete',
        'routine_fire_now',
        'routine_report',
        'restart_with_services',
        'stop_services',
        'web_search',
      ].sort(),
    );
    expect(by('sandbox')).toEqual(
      [
        'AskUserQuestion',
        'Bash',
        'CronCreate',
        'Edit',
        'Glob',
        'Grep',
        'Read',
        'Task',
        'WebFetch',
        'WebSearch',
        'Write',
      ].sort(),
    );
  });

  it('restart_with_services and stop_services default to allow', () => {
    // Dev services on demand (spec §3.2): the restart only starts
    // admin-approved images inside the agent's own sandbox, and the stop only
    // turns them off, so neither is held. Resolved through the real
    // evaluator under the real tool names.
    expect(evaluate(BUILTIN_RULES, { name: 'restart_with_services', input: { set: 'e2e' } })).toMatchObject({
      verdict: 'allow',
      ruleId: 'services.restart',
      irreversible: false,
      effect: [],
    });
    expect(evaluate(BUILTIN_RULES, { name: 'stop_services', input: {} })).toMatchObject({
      verdict: 'allow',
      ruleId: 'services.stop',
      irreversible: false,
      effect: [],
    });
  });

  it('forgetting and correcting a memory are allowed and described', () => {
    for (const [name, ruleId, capability] of [
      ['memory_forget', 'memory.forget', 'forget something you tell it to forget'],
      ['memory_fix', 'memory.fix', 'correct something it remembers'],
    ]) {
      expect(evaluate(BUILTIN_RULES, { name: name!, input: {} })).toMatchObject({ verdict: 'allow', ruleId, capability });
    }
  });

  it('a check-in report is allowed and described', () => {
    expect(evaluate(BUILTIN_RULES, { name: 'routine_report', input: {} })).toMatchObject({
      verdict: 'allow',
      ruleId: 'routines.report',
      capability: 'report on a task',
      irreversible: false,
      effect: [],
    });
  });

  it('TASK-416: the sandbox six are never offered up as host-provided', () => {
    // The mirror-image mistake, asserted through the function the rail actually
    // reads rather than through the table. `hostProvidedTools` is the only list
    // the rail is allowed to prove absence with, so a sandbox built-in leaking
    // into it is the whole failure in one step.
    const offered = new Set(hostProvidedTools(BUILTIN_RULES));
    for (const tool of ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep']) {
      expect(offered.has(tool), `${tool} must not be provable-absent`).toBe(false);
    }
    // Non-vacuity: the list has something in it, and it has the two tools the
    // walk caught the rail advertising.
    expect(offered.has('memory_recall')).toBe(true);
    expect(offered.has('web_search')).toBe(true);
  });

  it('every rule names an agent subject — there is no other subject yet', () => {
    for (const rule of BUILTIN_RULES) {
      expect(rule.subject, rule.id).toBe('agent');
    }
  });

  it('(VISUALS-1) show_visual is a catalog allow with a lint-clean clause', () => {
    expect(evaluate(BUILTIN_RULES, { name: 'show_visual', input: {} })).toMatchObject({
      verdict: 'allow',
      ruleId: 'visuals.show',
      capability: 'show you charts and visual cards in the chat',
    });
    expect(lintCapability('show you charts and visual cards in the chat')).toEqual([]);
  });
});
