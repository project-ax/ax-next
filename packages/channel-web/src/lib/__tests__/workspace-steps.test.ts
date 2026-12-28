/**
 * The one shaping function both workspace paths call.
 *
 * Everything here is about what a reader ends up believing: that a failed step
 * says it failed, that a held one says it is waiting on them, that the header's
 * number is the number of rows underneath it, and that no MCP wire name ever
 * reaches the screen.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PLUMBING_TOOL_NAMES,
  STEP_DETAIL_MAX_CHARS,
  STEP_NAME_MAX_CHARS,
  UNNAMED_STEP,
  applyToolResult,
  applyToolUse,
  liveStreamHolds,
  nameSkill,
  settleHolds,
  shapeSteps,
  stepDetail,
  stepSkill,
  stepsTitle,
  witnessHolds,
  type WorkspaceToolCall,
} from '../workspace-steps';

const done = (over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall => ({
  id: 'tu1',
  name: 'Bash',
  status: 'done',
  ...over,
});

/**
 * The SENTENCES a panel draws.
 *
 * A row is `{ text, status }` since TASK-419 — the status is what lets the
 * renderer mark a failure in the destructive token instead of leaving it the
 * same grey as a success. Most cases here are about the wording, so they read
 * the wording; the ones about the status say so and read `.steps` directly.
 */
const texts = (panel: { steps: Array<{ text: string }> } | null): string[] =>
  (panel?.steps ?? []).map((s) => s.text);

describe('shapeSteps', () => {
  it("hides the SDK's ToolSearch plumbing row; counts and panel follow what remains", () => {
    const panel = shapeSteps([
      done({ id: 'ts', name: 'ToolSearch', detail: 'select:mcp__ax-sandbox-tools__show_visual' }),
      done({ id: 'v', name: 'mcp__ax-sandbox-tools__show_visual', phrase: 'Making a visual' }),
    ]);
    expect(texts(panel)).toEqual(['Making a visual']);
    expect(panel?.label).toBe('Making a visual');
  });

  it('is null when the only call was ToolSearch, failed or not', () => {
    expect(shapeSteps([done({ name: 'ToolSearch' })])).toBeNull();
    expect(shapeSteps([done({ name: 'ToolSearch', status: 'failed' })])).toBeNull();
  });

  it('hides only the exact name: a connector tool called tool_search still shows', () => {
    const panel = shapeSteps([done({ name: 'mcp__docs__ToolSearch' }), done({ id: 'b', name: 'toolsearch' })]);
    expect(texts(panel)).toHaveLength(2);
  });

  it('is null for a turn that ran nothing, so no empty disclosure appears', () => {
    expect(shapeSteps([])).toBeNull();
  });

  it('names a call by its host-authored phrase, never by the mcp wire name', () => {
    const panel = shapeSteps([
      done({ name: 'mcp__linear__create_issue', phrase: 'Filing a Linear issue' }),
    ]);
    expect(texts(panel)).toEqual(['Filing a Linear issue']);
  });

  it('falls back to the STRIPPED tool name when there is no phrase', () => {
    const panel = shapeSteps([done({ name: 'mcp__ax-sandbox-tools__artifact_publish' })]);
    expect(texts(panel)).toEqual(['artifact_publish']);
  });

  it('keeps a row, named, when nothing legible survives fencing', () => {
    // A tool name made entirely of the characters that rewrite a surface. The
    // row still appears: a shorter list would disagree with what happened.
    const panel = shapeSteps([done({ name: '\u202E\u200B' })]);
    expect(texts(panel)).toEqual([UNNAMED_STEP]);
  });

  it('flattens a name that tries to rewrite the line it sits on', () => {
    const panel = shapeSteps([done({ phrase: 'Reading\u202Egnp.dorp-eteled' })]);
    expect(texts(panel)[0]).toBe('Reading gnp.dorp-eteled');
    expect(texts(panel)[0]).not.toContain('\u202E');
  });

  it('bounds a name that arrived without one', () => {
    const panel = shapeSteps([done({ phrase: 'x'.repeat(500) })]);
    expect(texts(panel)[0]?.length).toBeLessThanOrEqual(STEP_NAME_MAX_CHARS);
    expect(texts(panel)[0]?.endsWith('…')).toBe(true);
  });

  it('titles a one-step panel whose step failed by that row, status and all (TASK-1259)', () => {
    const panel = shapeSteps([done({ status: 'failed', phrase: 'Restarting with dev services' })]);
    expect(texts(panel)).toEqual(["Restarting with dev services — didn't finish"]);
    expect(panel?.label).toBe("Restarting with dev services — didn't finish");
    // Any lone failed step, not only a host tool's.
    expect(shapeSteps([done({ status: 'failed', detail: 'pnpm test' })])?.label).toBe("Ran a command — didn't finish");
  });

  it('keeps a failure out of the title of a panel of two or more steps, even when every step failed', () => {
    expect(shapeSteps([done({ id: 'a', name: 'Read', detail: 'src/a.ts' }), done({ id: 'b', status: 'failed', detail: 'ls' })])?.label)
      .toBe('Read a file, ran a command');
    const allFailed = shapeSteps([
      done({ id: 'a', status: 'failed', phrase: 'Restarting with dev services' }),
      done({ id: 'b', status: 'failed', phrase: 'Restarting with dev services' }),
    ]);
    expect(allFailed?.label).toBe('Restarting with dev services');
  });

  it('a live one-step panel whose step failed still reads in the present tense', () => {
    const { steps } = shapeSteps([done({ status: 'failed', phrase: 'Restarting with dev services' })])!;
    expect(stepsTitle(steps, { live: true })).toBe('Restarting with dev services…');
  });

  it('says a held step is waiting on the reader', () => {
    const panel = shapeSteps([done({ status: 'waiting', phrase: 'Sending the email' })]);
    expect(texts(panel)).toEqual(['Sending the email — waiting for you']);
    expect(panel?.label).toBe('Sending the email, 1 waiting for you');
  });

  it('says a step still in flight is in progress', () => {
    const panel = shapeSteps([done({ status: 'running', phrase: 'Searching the web' })]);
    expect(texts(panel)).toEqual(['Searching the web — in progress']);
    // Shut, the panel says what is happening NOW, in the present tense.
    expect(panel?.label).toBe('Searching the web…');
  });

  it('raises the hold, not the failure, when a panel holds both', () => {
    /*
      Only the hold needs the reader to act, so only the hold reaches the
      title. Both still say what happened on their own rows.
    */
    const panel = shapeSteps([
      done({ id: 'a', status: 'waiting', phrase: 'Sending the email' }),
      done({ id: 'b', status: 'failed', phrase: 'Reading the calendar' }),
    ]);
    expect(panel?.label).toBe('Used 2 tools, 1 waiting for you');
    expect(texts(panel)).toEqual([
      'Sending the email — waiting for you',
      "Reading the calendar — didn't finish",
    ]);
  });

  it('titles a panel by counting what it did, kind by kind, in order', () => {
    const panel = shapeSteps([
      done({ id: 'a', name: 'Read', detail: 'src/a.ts' }),
      done({ id: 'b', name: 'Grep', detail: 'TODO' }),
      done({ id: 'c', name: 'Read', detail: 'src/b.ts' }),
      done({ id: 'd', name: 'Bash', detail: 'ls' }),
    ])!;
    expect(panel.label).toBe('Read 2 files, ran a search, ran a command');
    expect(panel.steps).toHaveLength(4);
  });

  it('titles a one-step panel by that step', () => {
    expect(shapeSteps([done({ name: 'Read', detail: 'src/app.ts' })])?.label).toBe('Read app.ts');
  });

  it('titles a panel of one repeated tool by what that tool did', () => {
    const panel = shapeSteps([
      done({ id: 'a', phrase: 'Searching memory' }),
      done({ id: 'b', phrase: 'Searching memory' }),
    ]);
    expect(panel?.label).toBe('Searching memory');
  });

  it('a LIVE title holds on the latest step between one result and the next call', () => {
    // The flicker: the first call's result is in, the next call has not
    // started. Without `live` the title snapped to the summary for that beat.
    const steps = shapeSteps([
      done({ id: 'a', name: 'Read', detail: 'src/a.ts' }),
      done({ id: 'b', name: 'Bash', detail: 'ls' }),
    ])!.steps;
    expect(stepsTitle(steps, { live: true })).toBe('Running a command…');
    // Once the turn has ended, the same steps read as the summary.
    expect(stepsTitle(steps)).toBe('Read a file, ran a command');
  });

  it('a live title still says when a step is waiting for the reader', () => {
    const steps = shapeSteps([
      done({ id: 'a', name: 'Read', detail: 'src/a.ts' }),
      done({ id: 'b', status: 'waiting', phrase: 'Sending the email' }),
    ])!.steps;
    expect(stepsTitle(steps, { live: true })).toBe('Read a file, sending the email, 1 waiting for you');
  });

  it('while a step is running, the title is that step in the present tense', () => {
    const panel = shapeSteps([
      done({ id: 'a', name: 'Read', detail: 'src/a.ts' }),
      { id: 'b', name: 'Read', detail: 'src/index.ts', status: 'running' },
    ]);
    expect(panel?.label).toBe('Reading index.ts…');
  });
});

describe('the live accumulator', () => {
  it('starts a fresh call as running — a call made is not a call finished', () => {
    // `running` is the internal status word; the rendered row says "in progress".
    const calls = applyToolUse([], {
      toolCallId: 'tu1',
      toolName: 'Bash',
      activityPhrase: 'Running a command',
    });
    expect(calls).toEqual([
      { id: 'tu1', name: 'Bash', phrase: 'Running a command', status: 'running' },
    ]);
  });

  it('does not double-count a replayed tool-use', () => {
    const frame = { toolCallId: 'tu1', toolName: 'Bash', activityPhrase: undefined };
    const once = applyToolUse([], frame);
    const twice = applyToolUse(once, frame);
    expect(twice).toHaveLength(1);
  });

  it('does not walk a settled row back to running on a replay', () => {
    const frame = { toolCallId: 'tu1', toolName: 'Bash', activityPhrase: undefined };
    const settled = applyToolResult(applyToolUse([], frame), {
      toolCallId: 'tu1',
      isError: true,
    });
    expect(applyToolUse(settled, frame)[0]?.status).toBe('failed');
  });

  it('revises the row a result answers, rather than adding a second one', () => {
    const calls = applyToolResult(
      applyToolUse([], { toolCallId: 'tu1', toolName: 'Bash' }),
      { toolCallId: 'tu1' },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe('done');
  });

  it('reads a held result as waiting even when it also carries an error', () => {
    // The runners omit `is_error` on a hold, but a stale or foreign row
    // carrying both must still read as waiting on a person, not as a failure.
    const calls = applyToolResult(
      applyToolUse([], { toolCallId: 'tu1', toolName: 'Bash' }),
      { toolCallId: 'tu1', isError: true, held: true },
    );
    expect(calls[0]?.status).toBe('waiting');
  });

  it('drops a result for a call it never saw rather than inventing a row', () => {
    const calls = applyToolResult([], { toolCallId: 'ghost' });
    expect(calls).toEqual([]);
  });

  it('keeps call order, so the panel reads in the order things happened', () => {
    let calls = applyToolUse([], { toolCallId: 'a', toolName: 'First' });
    calls = applyToolUse(calls, { toolCallId: 'b', toolName: 'Second' });
    calls = applyToolResult(calls, { toolCallId: 'b' });
    calls = applyToolResult(calls, { toolCallId: 'a' });
    expect(texts(shapeSteps(calls))).toEqual(['First', 'Second']);
  });
});

/**
 * TASK-419: the rows have to tell two calls to the SAME tool apart.
 *
 * The walk found a panel reading `Write`, `Bash`, `Bash` — a list that reports
 * a count and nothing else. The count was right and the rows were useless, so
 * the defect is in what a row SAYS, not in whether it appears.
 */
describe('plain words for built-in tools', () => {
  it('names a built-in by what it did, and keeps the raw input as detail', () => {
    const panel = shapeSteps([
      done({ id: 'a', name: 'Read', detail: '/tmp/repo/src/index.js' }),
      done({ id: 'b', name: 'Edit', detail: 'src/app.ts' }),
      done({ id: 'c', name: 'Write', detail: 'notes/plan.md' }),
      done({ id: 'd', name: 'Grep', detail: 'path:' }),
      done({ id: 'e', name: 'WebFetch', detail: 'https://example.com/docs?x=1' }),
      done({ id: 'f', name: 'WebSearch', detail: 'vue 3 migration' }),
    ])!;
    expect(texts(panel)).toEqual([
      'Read index.js',
      'Edited app.ts',
      'Wrote plan.md',
      'Searched files',
      'Opened example.com',
      'Searched the web',
    ]);
    expect(panel.steps.map((s) => s.kind)).toEqual(['read', 'edit', 'edit', 'search', 'web', 'web']);
    expect(panel.steps[0]?.detail).toBe('/tmp/repo/src/index.js');
  });

  it('does not treat a connector tool that shares a built-in name as the built-in', () => {
    const panel = shapeSteps([done({ name: 'mcp__docs__Read', detail: 'x' })]);
    expect(panel?.steps[0]?.kind).toBe('other');
    expect(texts(panel)).toEqual(['Read']);
  });
});

describe('telling one call from the next', () => {
  it('draws two Bash calls as two DIFFERENT rows', () => {
    const rows = shapeSteps([
      done({ id: 'a', detail: stepDetail({ command: 'pnpm build' }) }),
      done({ id: 'b', detail: stepDetail({ command: 'pnpm test' }) }),
    ])!.steps.map((step) => step.text);
    // The words read like a person's; "which one" moved out of the sentence
    // into `detail`, which the panel shows when a row is opened.
    expect(rows).toEqual(['Ran a command', 'Ran a command']);
    const details = shapeSteps([
      done({ id: 'a', detail: stepDetail({ command: 'pnpm build' }) }),
      done({ id: 'b', detail: stepDetail({ command: 'pnpm test' }) }),
    ])!.steps.map((step) => step.detail);
    // The assertion the card is actually about: they do not read the same.
    expect(details).toEqual(['pnpm build', 'pnpm test']);
  });

  it('still says which one when the call is mid-flight or failed', () => {
    // The status suffix keeps its em dash, and the detail keeps its colon, so
    // the two halves cannot be mistaken for each other.
    const panel = shapeSteps([
      { id: 'a', name: 'Bash', detail: 'pnpm build', status: 'running' },
      { id: 'b', name: 'Bash', detail: 'pnpm test', status: 'failed' },
    ]);
    expect(texts(panel)).toEqual([
      'Ran a command — in progress',
      'Ran a command — didn\'t finish',
    ]);
    expect(panel?.steps.map((s) => s.detail)).toEqual(['pnpm build', 'pnpm test']);
  });

  it('leaves a row bare rather than ending it in a dangling separator', () => {
    // A tool whose input has no string in it at all (`TodoWrite` takes a list).
    // There is no "which one" to show, so the row is just the name.
    expect(stepDetail({ todos: [] })).toBeUndefined();
    const panel = shapeSteps([done({ name: 'TodoWrite', detail: stepDetail({ todos: [] }) })]);
    expect(texts(panel)).toEqual(['TodoWrite']);
    expect(panel?.steps[0]).not.toHaveProperty('detail');
  });

  it('hands the renderer the STATE of each row, not just its words', () => {
    /*
      TASK-419 again, the third half of it. A failed step used to arrive as a
      plain string, so the renderer had nothing to mark it with and drew it in
      the same grey as a success — the difference lived entirely in three
      trailing words. Anything that wanted to colour the row would have had to
      match our own copy back out of it, which is two modules owning one
      sentence. The status rides along instead.
    */
    const panel = shapeSteps([
      done({ id: 'a' }),
      { id: 'b', name: 'Bash', status: 'failed' },
      { id: 'c', name: 'Bash', status: 'waiting' },
      { id: 'd', name: 'Bash', status: 'running' },
    ]);
    expect(panel?.steps.map((s) => s.status)).toEqual([
      'done',
      'failed',
      'waiting',
      'running',
    ]);
  });

  it('qualifies a host-authored phrase too, not only a bare tool name', () => {
    const panel = shapeSteps([
      done({
        name: 'mcp__linear__create_issue',
        phrase: 'Filing a Linear issue',
        detail: stepDetail({ title: 'Login is broken' }),
      }),
    ]);
    expect(texts(panel)).toEqual(['Filing a Linear issue']);
    expect(panel?.steps[0]?.detail).toBe('Login is broken');
  });
});

describe('stepDetail', () => {
  it('does not show memory attribution bookkeeping IDs in activity steps', () => {
    expect(stepDetail({ recallId: 'internal-recall-id', ids: ['evidence-id'] })).toBeUndefined();
  });

  it('picks the argument a person would ask about first', () => {
    // `command` over everything, then the path, then what was searched for.
    expect(stepDetail({ description: 'run the build', command: 'pnpm build' })).toBe(
      'pnpm build',
    );
    expect(stepDetail({ content: 'the whole file', file_path: 'src/app.ts' })).toBe(
      'src/app.ts',
    );
    expect(stepDetail({ pattern: 'TODO', output_mode: 'files' })).toBe('TODO');
    expect(stepDetail({ url: 'https://example.com/x' })).toBe('https://example.com/x');
  });

  it('never picks the file BODY over the file path', () => {
    // The one mistake that would turn a step list back into a wall of text.
    expect(stepDetail({ file_path: 'src/app.ts', content: 'x'.repeat(5000) })).toBe(
      'src/app.ts',
    );
  });

  it('falls back to the first string an unknown tool carries', () => {
    // MCP servers name their arguments whatever they like; a fixed list cannot
    // enumerate them, and a row with no qualifier at all is the thing we are
    // fixing.
    expect(stepDetail({ issueId: 'LIN-4', teamKey: 'ENG' })).toBe('LIN-4');
  });

  it('has nothing to say about an input that is not an object of arguments', () => {
    expect(stepDetail(undefined)).toBeUndefined();
    expect(stepDetail(null)).toBeUndefined();
    expect(stepDetail('pnpm build')).toBeUndefined();
    expect(stepDetail(['pnpm build'])).toBeUndefined();
    expect(stepDetail({ limit: 5, deep: true })).toBeUndefined();
  });

  it('fences the model\'s own words before they reach a row', () => {
    // This string is authored by the MODEL — it is whatever it decided to put
    // in the tool's arguments. React escapes markup, so the risk was never
    // script; it is a row that reorders what the reader sees (`fence-line.ts`).
    const fenced = stepDetail({ command: 'rm\u202Egnp.dorp-eteled' })!;
    expect(fenced).not.toContain('\u202E');
    expect(fenced).toBe('rm gnp.dorp-eteled');
  });

  it('bounds a detail that arrived without a bound, and marks the cut', () => {
    const long = stepDetail({ command: 'x'.repeat(5000) })!;
    expect([...long]).toHaveLength(STEP_DETAIL_MAX_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  it('keeps the qualifier cap BELOW the name cap, so a secret that slipped the name guard stays masked', () => {
    /*
      REVIEW FINDING on this card. The first draft collapsed both caps into one
      200, which is a widening dressed up as a simplification: `namesASecret`
      filters key NAMES, so a credential under an innocent one (`value`, `arg`)
      still reaches the fallback — and `fenceLine` returns a value UNCHANGED
      when it fits. At 200 a 148-character token came out entire; at 120 it is
      a masked prefix. The ordering is the invariant, not the numbers.
    */
    expect(STEP_DETAIL_MAX_CHARS).toBeLessThan(STEP_NAME_MAX_CHARS);
    const token = `sk-live-${'a'.repeat(140)}`;
    const drawn = stepDetail({ value: token })!;
    expect(drawn.endsWith('…')).toBe(true);
    expect(drawn).not.toContain(token);
  });

  it('keeps a realistic deep path whole rather than cutting it (TASK-436)', () => {
    /*
      THE REGRESSION THIS CARD EXISTS FOR. The detail cap was 60, which is
      shorter than an ordinary path inside an agent's workspace — so the row
      read `/permanent/projects/quarterly-review/…` and the rest of the path
      existed NOWHERE on the surface. It was not hidden; it was gone.

      This asserts the value SURVIVES, not that it is visually clamped: the
      clamp is CSS now, and jsdom has neither CSS nor layout, so an assertion
      about the clamp would be vacuous by construction.
    */
    const path =
      '/permanent/projects/quarterly-review/2026-Q3/attachments/regional-breakdown-emea.csv';
    expect(path.length).toBeGreaterThan(60);
    expect(path.length).toBeLessThanOrEqual(STEP_DETAIL_MAX_CHARS);
    expect(stepDetail({ file_path: path })).toBe(path);
  });

  it('puts the whole row in the step text, uncut, for a long call', () => {
    const path = '/permanent/notes/' + 'a'.repeat(80) + '.md';
    const panel = shapeSteps([
      { id: 'c1', name: 'Read', detail: stepDetail({ file_path: path }), status: 'done' },
    ])!;
    expect(panel.steps[0]!.text).toBe(`Read ${'a'.repeat(80)}.md`);
    expect(panel.steps[0]!.detail).toBe(path);
    expect(panel.steps[0]!.detail).not.toContain('…');
  });

  it('never lets an argument that names a secret qualify the row', () => {
    /*
      Review finding on this card. The fallback takes the first string an
      unknown tool carries, and MCP servers name their arguments whatever they
      like — so `{ token: 'sk-live-…' }` drew a row that was the leading
      characters of a live token. The guard is on the NAME, matched word by
      word, and a skipped key hands the choice to the next candidate.
    */
    expect(stepDetail({ token: 'sk-live-abcdef', resource: 'issues' })).toBe('issues');
    expect(stepDetail({ apiKey: 'sk-live-abcdef', project: 'ax' })).toBe('ax');
    expect(stepDetail({ API_KEY: 'sk-live-abcdef', project: 'ax' })).toBe('ax');
    expect(stepDetail({ 'x-auth-token': 'sk-live-abcdef', q: 'ax' })).toBe('ax');
    // Nothing else to fall back to: the row keeps its bare name rather than
    // showing the secret, which is where it was before this card.
    expect(stepDetail({ password: 'hunter2' })).toBeUndefined();
  });

  it.each([
    // The smushed spellings. The splitter cannot break these apart, so they
    // have to be in the set by name — and the first version of this guard
    // leaked on every one of them while catching `apiKey` / `api_key` /
    // `API_KEY`. `apikey` is the smushed form of the guard's own motivating
    // example, which is the part that made this worth a second pass.
    'apikey',
    'APIKEY',
    'apitoken',
    'APITOKEN',
    'authtoken',
    'accesskey',
    'accesstoken',
    'secretkey',
    'privatekey',
    'sessiontoken',
    'clientsecret',
    'refreshtoken',
    // The abbreviations. Whole-word matching means `pass` does not eat
    // `passenger` any more than `key` eats `keyword`, so leaving these out was
    // never required by the anti-substring rule — and `pwd` and `pass` are
    // among the commonest secret field names there are.
    'pwd',
    'pass',
    'pat',
    'creds',
    'cred',
    'sig',
  ])('refuses to qualify a row from an argument named %s', (key) => {
    expect(stepDetail({ [key]: 'sk-live-abcdef', resource: 'issues' })).toBe('issues');
    // With nothing else to fall back to the row keeps its bare name. It must
    // never be the secret, and it must never be a PREFIX of the secret.
    expect(stepDetail({ [key]: 'sk-live-abcdef' })).toBeUndefined();
  });

  it('still shows a session id, which is a handle and not a credential', () => {
    /*
      Deliberate: `session` is NOT in the set. A session TOKEN is covered by
      `token` in every spelling with a boundary and by `sessiontoken` in the
      one without, while `session` on its own would blank `sessionId` — a
      correlation handle, and a genuinely useful qualifier on the one surface
      whose job is to say which call this was.
    */
    expect(stepDetail({ sessionId: 'sess_9f2a' })).toBe('sess_9f2a');
    expect(stepDetail({ sessionToken: 'sk-live-abcdef', q: 'ax' })).toBe('ax');
    expect(stepDetail({ session_token: 'sk-live-abcdef', q: 'ax' })).toBe('ax');
    expect(stepDetail({ sessiontoken: 'sk-live-abcdef', q: 'ax' })).toBe('ax');
  });

  it('does not mistake an ordinary word for a secret', () => {
    /*
      Word by word, not substring: these are all legitimate qualifiers, and a
      guard that ate them would quietly take rows back to saying nothing.

      This case passes whether or not `namesASecret` runs, so it does not
      exercise the guard — it is kept deliberately, as the thing that fails if
      somebody ever "generalises" the rule into a substring or suffix match.
      `monkey` is the one that matters: "ends with `key`" would catch `apikey`
      and `monkey` alike, which is why the smushed forms are enumerated instead.
    */
    expect(stepDetail({ keyword: 'invoice' })).toBe('invoice');
    expect(stepDetail({ passenger: 'Ada' })).toBe('Ada');
    expect(stepDetail({ authored: 'yes' })).toBe('yes');
    expect(stepDetail({ monkey: 'Bobo' })).toBe('Bobo');
    expect(stepDetail({ path: '/tmp/x' })).toBe('/tmp/x');
    expect(stepDetail({ sigma: '3' })).toBe('3');
  });

  it('skips a key whose value fences down to nothing', () => {
    // An all-invisible command is the same absence as a missing one, so the
    // next candidate gets its turn rather than the row ending in a colon.
    expect(stepDetail({ command: '\u200B\u202E', file_path: 'src/app.ts' })).toBe(
      'src/app.ts',
    );
  });
});

describe('settleHolds — a hold the person has since answered (TASK-517)', () => {
  const held = (over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall =>
    done({ status: 'waiting', phrase: 'Reading a web page', ...over });
  const none = { callIds: new Set<string>(), toolNames: new Set<string>() };

  it('a settled hold does not render the waiting qualifier', () => {
    const panel = shapeSteps(settleHolds([held()], none));
    expect(texts(panel)).toEqual(['Reading a web page — no longer waiting for you']);
    expect(panel?.steps[0]?.status).toBe('settled');
    // And the title stops saying it is waiting.
    expect(panel?.label).toBe('Reading a web page');
  });

  it('a hold whose call id is still open stays waiting', () => {
    const calls = settleHolds([held({ id: 'tu1' })], {
      callIds: new Set(['tu1']),
      toolNames: new Set(),
    });
    expect(calls[0]?.status).toBe('waiting');
  });

  it('a hold whose TOOL still has an open decision stays waiting, prefix or not', () => {
    // The re-held call (TASK-254) carries a different id from the row's.
    const calls = settleHolds([held({ id: 'tu2', name: 'mcp__ax-host-tools__web_extract' })], {
      callIds: new Set(['tu1']),
      toolNames: new Set(['web_extract']),
    });
    expect(calls[0]?.status).toBe('waiting');
  });

  it('a held CONNECTOR tool matches its open decision across the two spellings (TASK-744)', () => {
    // The transcript stores the SDK wire name; the decision stores the
    // canonical toolKey. Stripping only `mcp__…__` compared `create_issue`
    // with `mcp.c5e0235982f.create_issue` — never equal — so a re-held
    // connector call read "no longer waiting" while its question was open.
    const calls = settleHolds(
      [held({ id: 'tu2', name: 'mcp__c5e0235982f__create_issue' })],
      { callIds: new Set(['tu1']), toolNames: new Set(['mcp.c5e0235982f.create_issue']) },
    );
    expect(calls[0]?.status).toBe('waiting');
    // ...and a DIFFERENT connector's same-named tool is a different tool.
    const other = settleHolds(
      [held({ id: 'tu3', name: 'mcp__c0123456789__create_issue' })],
      { callIds: new Set(['tu1']), toolNames: new Set(['mcp.c5e0235982f.create_issue']) },
    );
    expect(other[0]?.status).toBe('settled');
  });

  it('an UNKNOWN set of open decisions settles nothing', () => {
    // A failed read is not "nothing is open"; the old reading stands.
    expect(settleHolds([held()], null)[0]?.status).toBe('waiting');
  });

  it('touches only held rows', () => {
    const calls = settleHolds(
      [done({ id: 'a' }), done({ id: 'b', status: 'failed' }), done({ id: 'c', status: 'running' })],
      none,
    );
    expect(calls.map((c) => c.status)).toEqual(['done', 'failed', 'running']);
  });
});

describe('liveStreamHolds + witnessHolds — the live panel (TASK-532)', () => {
  const held = (over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall =>
    done({ status: 'waiting', phrase: 'Sending the email', ...over });
  const status = (
    calls: WorkspaceToolCall[],
    open: number | null,
    witnessed: ReadonlySet<string>,
  ): string[] =>
    settleHolds(calls, liveStreamHolds(calls, open, witnessed)).map((c) => c.status);

  it('settles a witnessed hold once nothing in the conversation is open', () => {
    const calls = [held()];
    const seen = witnessHolds(calls, 1, new Set());
    expect(status(calls, 1, seen)).toEqual(['waiting']);
    expect(status(calls, 0, seen)).toEqual(['settled']);
  });

  it('keeps a hold waiting that was never seen with its question open', () => {
    // The held result beats the queue re-read that brings its decision back.
    // "Nothing open" in that window means "not arrived yet", not "answered".
    expect(status([held()], 0, new Set())).toEqual(['waiting']);
  });

  it('keeps every hold waiting while anything in the conversation is open', () => {
    const calls = [held({ id: 'a' }), held({ id: 'b' })];
    const seen = witnessHolds(calls, 2, new Set());
    expect(status(calls, 1, seen)).toEqual(['waiting', 'waiting']);
  });

  it('is COARSER than reload: an answered hold waits while a different one is open', () => {
    // Reload would settle `a` here (its own decision is gone). Live cannot see
    // which decision is whose, so it errs toward waiting — pinned so a change
    // to this is a decision, not an accident.
    const calls = [held({ id: 'a', name: 'send' }), held({ id: 'b', name: 'delete' })];
    const seen = witnessHolds(calls, 2, new Set());
    expect(status(calls, 1, seen)).toEqual(['waiting', 'waiting']);
  });

  it('a hold raised after the first was answered waits for its own question', () => {
    const first = [held({ id: 'a' })];
    const seen = witnessHolds(first, 1, new Set());
    const both = [...first, held({ id: 'b' })];
    // `a` was answered; `b`'s decision is not in the queue yet.
    expect(status(both, 0, witnessHolds(both, 0, seen))).toEqual(['settled', 'waiting']);
  });

  it('an unknown read settles nothing and witnesses nothing', () => {
    const calls = [held()];
    const seen = witnessHolds(calls, 1, new Set());
    expect(status(calls, null, seen)).toEqual(['waiting']);
    expect(witnessHolds(calls, null, new Set()).size).toBe(0);
  });

  it('witnessHolds returns the same set when nothing new was seen', () => {
    const calls = [held(), done({ id: 'x' })];
    const seen = witnessHolds(calls, 1, new Set());
    expect(seen).toEqual(new Set(['tu1']));
    expect(witnessHolds(calls, 1, seen)).toBe(seen);
    expect(witnessHolds(calls, 0, seen)).toBe(seen);
  });
});

describe('stepSkill: the skill a call opens', () => {
  it('is the id either runner was given', () => {
    expect(stepSkill('Skill', { skill: 'friday-client-update', args: 'x' })).toBe('friday-client-update');
    expect(stepSkill('Skill', { name: 'ticket-triage' })).toBe('ticket-triage');
    // The CLI takes a command's slash too, and opens the same skill.
    expect(stepSkill('Skill', { skill: ' /ticket-triage ' })).toBe('ticket-triage');
  });

  it('is nothing when it doesn’t look like an id, or isn’t the runner’s own tool', () => {
    for (const odd of ['', '/', '//a', 'Ticket Triage', '9-lives', 'a/b', '../etc', 'a\u202Eb', '<b>x</b>', 'a'.repeat(65), 42, null, ['a'], undefined]) {
      expect(stepSkill('Skill', { skill: odd }), String(odd)).toBeUndefined();
    }
    expect(stepSkill('Skill', 'ticket-triage')).toBeUndefined();
    expect(stepSkill('Skill', null)).toBeUndefined();
    // A connector may call a tool of its own Skill.
    expect(stepSkill('mcp__c5e0235982f__Skill', { skill: 'ticket-triage' })).toBeUndefined();
    expect(stepSkill('Read', { name: 'ticket-triage' })).toBeUndefined();
    expect(stepSkill('Skill', { skill: 'a'.repeat(64) })).toBe('a'.repeat(64));
  });
});

const skill = (id: string, over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall =>
  done({ id: `call-${id}`, name: 'Skill', skill: id, detail: id, ...over });
const command = (id: string, over: Partial<WorkspaceToolCall> = {}): WorkspaceToolCall => done({ id, detail: 'ls', ...over });

describe('a step that opened a skill', () => {
  it('says which, in words made from its id, and carries the id for the page to name it by', () => {
    expect(shapeSteps([skill('friday-client-update')])!.steps).toEqual([
      { text: 'Used Friday client update', doing: 'Using Friday client update', status: 'done', kind: 'other', skill: 'friday-client-update' },
    ]);
  });

  it('is only "used" once it opened', () => {
    const says = (status: WorkspaceToolCall['status']) => texts(shapeSteps([skill('ticket-triage', { status })]));
    expect(says('running')).toEqual(['Using Ticket triage — in progress']);
    expect(says('failed')).toEqual(["Using Ticket triage — didn't finish"]);
    expect(says('waiting')).toEqual(['Using Ticket triage — waiting for you']);
    expect(says('settled')).toEqual(['Using Ticket triage — no longer waiting for you']);
  });

  it('gets the name the page has for it, in the same words', () => {
    const named = (status: WorkspaceToolCall['status']) => nameSkill(shapeSteps([skill('ticket-triage', { status })])!.steps[0]!, 'Triage — urgent first');
    expect(named('done')).toMatchObject({ text: 'Used Triage — urgent first', doing: 'Using Triage — urgent first', status: 'done', skill: 'ticket-triage' });
    expect(named('failed').text).toBe("Using Triage — urgent first — didn't finish");
    expect(stepsTitle([named('running')])).toBe('Using Triage — urgent first…');
    expect(stepsTitle([named('waiting')])).toBe('Using Triage — urgent first, 1 waiting for you');
  });

  it('with no id it could be known by stays the step it was', () => {
    const panel = shapeSteps([done({ name: 'Skill', detail: 'Ticket Triage' })])!;
    expect(panel.label).toBe('Skill');
    expect(panel.steps).toEqual([{ text: 'Skill', doing: 'Skill', status: 'done', kind: 'other', detail: 'Ticket Triage' }]);
  });
});

describe('the closed line, with skills', () => {
  const title = (...calls: WorkspaceToolCall[]) => shapeSteps(calls)!.label;

  it('counts them first, then the rest as before', () => {
    expect(title(command('1'), skill('a'), command('2'), skill('b'), command('3'))).toBe('Used 2 skills, ran 3 commands');
    expect(title(command('1'), skill('a'))).toBe('Used a skill, ran a command');
    expect(title(skill('a'), done({ id: 'n', name: 'mcp__x__save', phrase: 'Saved notes' }))).toBe('Used a skill, saved notes');
    expect(title(skill('a'), done({ id: 'n', name: 'one' }), done({ id: 'm', name: 'two' }))).toBe('Used a skill, used 2 tools');
  });

  it('says only that when there is nothing else', () => {
    expect(title(skill('a'))).toBe('Used a skill');
    expect(title(skill('a'), skill('b'), skill('c'), skill('d'))).toBe('Used 4 skills');
  });

  it('counts one once, however often it was opened', () => {
    expect(title(skill('a'), skill('a', { id: '2' }), skill('b'), skill('a', { id: '3' }))).toBe('Used 2 skills');
    expect(title(skill('a'), skill('a', { id: '2' }))).toBe('Used a skill');
  });

  it('counts none that didn’t open', () => {
    expect(title(skill('a', { status: 'failed' }), command('1'))).toBe('Ran a command');
    expect(title(skill('a', { status: 'failed' }), skill('a', { id: '2' }))).toBe('Used a skill');
    expect(title(skill('a', { status: 'settled' }), skill('b'), command('1'))).toBe('Used a skill, ran a command');
  });

  it('never sounds as if one opened when none did', () => {
    const [failed, settled] = [{ status: 'failed' }, { status: 'settled' }] as const;
    expect(title(skill('a', failed))).toBe("Using A — didn't finish");
    expect(title(skill('a', failed), skill('a', { id: '2', ...failed }))).toBe("Using A — didn't finish");
    expect(title(skill('a', failed), skill('b', failed))).toBe("Using B — didn't finish");
    expect(title(skill('a', settled))).toBe('Using A — no longer waiting for you');
    expect(title(skill('a', failed), skill('b', settled))).toBe('Using B — no longer waiting for you');
  });

  it('has a call that named no skill and opened none as a row, and says nothing of it beside other things', () => {
    // Asked for by its title, which isn't how one is opened.
    const byTitle = (status: WorkspaceToolCall['status']) => done({ id: `t-${status}`, name: 'Skill', detail: 'Ticket Triage', status });
    expect(title(byTitle('failed'), skill('ticket-triage'))).toBe('Used a skill');
    expect(texts(shapeSteps([byTitle('failed'), skill('ticket-triage')]))).toEqual(["Skill — didn't finish", 'Used Ticket triage']);
    expect(title(byTitle('failed'), command('1'))).toBe('Ran a command');
    expect(title(byTitle('settled'), skill('a'), command('1'))).toBe('Used a skill, ran a command');
    expect(title(byTitle('waiting'), skill('a'))).toBe('Used a skill, 1 waiting for you');
    // One of AX's own is known by no name either.
    expect(title(skill('cx-help-desk', { status: 'failed' }), skill('a'))).toBe('Used a skill');
    // One we can name isn't counted for its name, and needs no mark.
    expect(shapeSteps([skill('a', { status: 'failed' })])!.steps[0]).not.toHaveProperty('uncounted');
    // On its own it is all there is to say.
    expect(title(byTitle('failed'))).toBe("Skill — didn't finish");
    expect(title(byTitle('waiting'))).toBe('Skill, 1 waiting for you');
    expect(title(byTitle('settled'))).toBe('Skill');
    expect(title(byTitle('failed'), skill('a', { status: 'failed' }))).toBe("Using A — didn't finish");
  });

  it('still says that one is waiting', () => {
    expect(title(skill('a'), skill('b', { status: 'waiting' }), command('1'))).toBe('Used a skill, ran a command, 1 waiting for you');
    expect(title(skill('a'), command('1', { status: 'waiting' }))).toBe('Used a skill, ran a command, 1 waiting for you');
    expect(title(skill('a', { status: 'waiting' }))).toBe('Using A, 1 waiting for you');
    expect(title(skill('b', { status: 'waiting' }), skill('a', { status: 'failed' }))).toBe('Using B, 1 waiting for you');
  });

  it('names it while the agent works, unless the agent says so itself', () => {
    const { steps } = shapeSteps([command('1'), skill('friday-client-update', { status: 'running' })])!;
    expect(stepsTitle(steps, { live: true })).toBe('Using Friday client update…');
    expect(stepsTitle(steps, { live: true, note: 'Getting the client’s week together.' })).toBe('Getting the client’s week together.');
  });
});

describe('steps that have no row', () => {
  const hidden = (...calls: WorkspaceToolCall[]) => shapeSteps(calls)!.steps.map((s) => s.hidden === true);
  const HOST = 'mcp__ax-host-tools__';
  const SANDBOX = 'mcp__ax-sandbox-tools__';

  it('memories, once they are found', () => {
    for (const name of ['memory_recall', 'memory_use', `${HOST}memory_recall`, `${HOST}memory_use`]) {
      const recall = (status: WorkspaceToolCall['status']) => done({ name, phrase: 'Searching memory', detail: 'what Noor likes', status });
      expect(hidden(recall('done'))).toEqual([true]);
      expect(shapeSteps([recall('done')])!.label).toBe('');
      expect(shapeSteps([recall('done'), command('1')])!.label).toBe('Ran a command');
      // What was asked of memory stays behind with it.
      expect(shapeSteps([recall('done')])!.steps[0]).not.toHaveProperty('detail');
      for (const status of ['running', 'failed', 'waiting', 'settled'] as const) expect(hidden(recall(status)), status).toEqual([false]);
      expect(shapeSteps([recall('running')])!.label).toBe('Searching memory…');
      expect(shapeSteps([recall('failed')])!.label).toBe("Searching memory — didn't finish");
    }
  });

  it('forgetting and fixing a memory have no step row once done, and do have one when they failed', () => {
    const tools = [
      ['memory_forget', 'Forgetting a memory'],
      ['memory_fix', 'Correcting a memory'],
    ] as const;
    for (const [tool, phrase] of tools) {
      for (const name of [tool, `${HOST}${tool}`]) {
        const call = (status: WorkspaceToolCall['status']) => done({ name, phrase, status });
        expect(hidden(call('done')), name).toEqual([true]);
        expect(shapeSteps([call('done')])!.label).toBe('');
        // A refusal (`ok: false`) comes through as a failed result, live and on reload.
        const refused = applyToolResult([call('running')], { toolCallId: 'tu1', isError: true });
        expect(hidden(...refused), name).toEqual([false]);
        expect(shapeSteps(refused)!.label).toBe(`${phrase} — didn't finish`);
        for (const status of ['running', 'waiting', 'settled'] as const) expect(hidden(call(status)), status).toEqual([false]);
      }
      expect(hidden(done({ name: `mcp__docs__${tool}` }))).toEqual([false]);
    }
  });

  it('not a saved note: one that the agent saved by itself is told nowhere else', () => {
    for (const name of ['memory_note', `${HOST}memory_note`]) {
      const note = done({ name, phrase: 'Saving a note to memory' });
      expect(hidden(note)).toEqual([false]);
      expect(shapeSteps([note])!.label).toBe('Saving a note to memory');
    }
  });

  it('AX’s own skills and connectors’, unless something went wrong or waits', () => {
    for (const id of ['ax-sandbox', 'cx-help-desk']) {
      for (const status of ['done', 'running'] as const) expect(hidden(skill(id, { status })), status).toEqual([true]);
      const failed = shapeSteps([skill(id, { status: 'failed' })])!;
      // The page has no name for one, so it says what it always did.
      expect(failed.steps).toEqual([{ text: "Skill — didn't finish", doing: 'Skill', status: 'failed', kind: 'other', detail: id, uncounted: true }]);
      expect(hidden(skill(id, { status: 'waiting' }))).toEqual([false]);
    }
    expect(shapeSteps([skill('ax-sandbox'), skill('a')])!.label).toBe('Used a skill');
    // `axe-care` and `cxo-brief` are people's.
    expect(hidden(skill('axe-care'), skill('cxo-brief'))).toEqual([false, false]);
  });

  it('the offer of a skill, which has a card', () => {
    for (const name of ['skill_propose', `${SANDBOX}skill_propose`]) {
      const offer = (status: WorkspaceToolCall['status']) => done({ name, phrase: 'Working', status });
      for (const status of ['done', 'failed', 'running'] as const) expect(hidden(offer(status)), status).toEqual([true]);
      for (const status of ['waiting', 'settled'] as const) expect(hidden(offer(status)), status).toEqual([false]);
    }
  });

  it('but not a connector’s tool that has the same name', () => {
    expect(hidden(
      done({ name: 'mcp__c5e0235982f__memory_recall' }),
      done({ id: '2', name: 'mcp__docs__skill_propose' }),
      done({ id: '3', name: 'mcp__docs__memory_use' }),
    )).toEqual([false, false, false]);
  });
});

describe('applyToolUse, with a skill', () => {
  it('keeps the id, also when the frame is replayed after its result', () => {
    const frame = { toolCallId: 'a', toolName: 'Skill', skill: 'ticket-triage' };
    const once = applyToolResult(applyToolUse([], frame), { toolCallId: 'a' });
    expect(once).toMatchObject([{ skill: 'ticket-triage', status: 'done' }]);
    expect(applyToolUse(once, frame)).toMatchObject([{ skill: 'ticket-triage', status: 'done' }]);
  });
});

/** channel-slack's PLUMBING_TOOL_NAMES as its source spells it: read from the file, never imported (no cross-plugin import). */
function slackPlumbingToolNames(): string[] {
  // A path, not `new URL(…, import.meta.url)`: under jsdom that `URL` is jsdom's, which `fileURLToPath` refuses.
  const file = join(dirname(fileURLToPath(import.meta.url)), '../../../../channel-slack/src/turn.ts');
  const found = /^[ \t]*(?:export[ \t]+)?const[ \t]+PLUMBING_TOOL_NAMES\b[^=\n]*=[ \t]*new Set\(\[([^\]]*)\]\)/m.exec(
    readFileSync(file, 'utf8'),
  );
  if (found === null) {
    throw new Error('channel-slack/src/turn.ts no longer spells PLUMBING_TOOL_NAMES the way this test reads it');
  }
  // Only quoted names, commas and whitespace: a spread or a constant (`...BASE`) would be skipped silently.
  // Strip the names, then look at what's left (one nested-quantifier regex here backtracks exponentially).
  if (!/^[\s,]*$/.test(found[1]!.replace(/'[^']*'|"[^"]*"/g, ''))) {
    throw new Error("channel-slack's PLUMBING_TOOL_NAMES holds something besides quoted names; this test can't read it");
  }
  const names = [...found[1]!.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2]!);
  if (names.length === 0) throw new Error("read no names from channel-slack's PLUMBING_TOOL_NAMES");
  return names;
}

// TASK-1130: CI runs a package's tests only when it (or a dependency) changes, and
// channel-web doesn't depend on channel-slack, so each side carries the comparison.
describe("PLUMBING_TOOL_NAMES: channel-slack's twin (TASK-1130)", () => {
  it('names exactly the calls a Slack reply keeps off its status line', () => {
    expect([...PLUMBING_TOOL_NAMES].sort()).toEqual(slackPlumbingToolNames().sort());
  });
});
