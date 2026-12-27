/**
 * "Advanced" on an agent's settings: whether it suggests skills
 * (`SuggestSkills`, which saves at once), how long a reply may run, how long
 * the workspace stays ready afterwards, and how big a machine the agent gets.
 *
 * Empty means "use the default" and saves `null`. Typing more than your admin
 * allows is fine: it saves, and the agent runs at the admin's limit. The host
 * doesn't tell the page its limits, so the hint names no numbers.
 *
 * The server stores CPU in millicores and memory in MiB; people see cores and
 * GB. The body mounts only while the section is open, so a closed section
 * costs no request.
 */
import { useEffect, useRef, useState } from 'react';
import { AsyncState, Disclosure, Notice, SaveBar, Section, Stack, Text, TextField, toast } from '@project-ax/ui';
import { getAdminAgent, patchAgent, type RunnerSize } from '@/lib/admin';
import { SuggestSkills } from './SuggestSkills';

type Key = 'turn' | 'idle' | 'cpu' | 'mem';
type Form = Record<Key, string>;

const show = (n: number | undefined, per: number): string =>
  n === undefined ? '' : String(Math.round((n / per) * 100) / 100);

// One box per resource. A stored pair with request != limit shows its limit;
// the pair is only rewritten if the person edits that box.
function toForm(a: {
  turnLimitMinutes?: number | null;
  idleMinutes?: number | null;
  runnerSize?: RunnerSize | null;
}): Form {
  const s = a.runnerSize ?? {};
  return {
    turn: a.turnLimitMinutes == null ? '' : String(a.turnLimitMinutes),
    idle: a.idleMinutes == null ? '' : String(a.idleMinutes),
    cpu: show(s.cpuMillis?.limit, 1000),
    mem: show(s.memoryMiB?.limit, 1024),
  };
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function minutes(raw: string, label: string): Parsed<number | null> {
  if (raw.trim() === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 1440) {
    return { ok: false, error: `${label} needs a whole number of minutes, from 1 to 1440.` };
  }
  return { ok: true, value: n };
}

function size(raw: string, per: number, what: string): Parsed<{ request: number; limit: number } | null> {
  if (raw.trim() === '') return { ok: true, value: null };
  const n = Math.round(Number(raw) * per);
  if (!(n >= 1)) return { ok: false, error: `${what} needs a number above zero.` };
  return { ok: true, value: { request: n, limit: n } };
}

export function AgentAdvancedLimits({ agentId, agentName }: { agentId: string; agentName: string }) {
  return (
    <Disclosure summary="Advanced">
      <Stack gap="lg">
        <SuggestSkills agentId={agentId} agentName={agentName} />
        <Limits agentId={agentId} agentName={agentName} />
      </Stack>
    </Disclosure>
  );
}

function Limits({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [form, setForm] = useState<Form | null>(null);
  // What the boxes held when they were last loaded or saved: what Discard puts back, and what "typed back" compares to.
  const [baseline, setBaseline] = useState<Form | null>(null);
  const [stored, setStored] = useState<RunnerSize | null>(null);
  const [dirty, setDirty] = useState<ReadonlySet<Key>>(new Set());
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The boxes as they are right now, for the save's tail: an await has gone by since `save` closed over `form`.
  const latest = useRef<Form | null>(null);
  latest.current = form;

  useEffect(() => {
    let live = true;
    setLoadFailed(false);
    getAdminAgent(agentId).then(
      (a) => {
        if (!live) return;
        setForm(toForm(a));
        setBaseline(toForm(a));
        setStored(a.runnerSize ?? null);
      },
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [agentId, attempt]);

  if (loadFailed) {
    return (
      <AsyncState
        status="error"
        skeleton="lines"
        loadingLabel="Loading limits"
        error={{ message: "We couldn't load these limits.", onRetry: () => setAttempt((n) => n + 1) }}
      />
    );
  }
  if (form === null || baseline === null) return <AsyncState status="loading" skeleton="lines" loadingLabel="Loading limits" />;

  const set = (k: Key) => (value: string) => {
    setDirty((d) => new Set(d).add(k));
    setForm((f) => (f === null ? f : { ...f, [k]: value }));
  };

  // Only what the person edited goes out, so an untouched value can't move
  // (1000 MiB shows as 0.98 GB) and edits made elsewhere aren't overwritten.
  const save = async () => {
    setError(null);
    if (dirty.size === 0) return;
    const patch: { turnLimitMinutes?: number | null; idleMinutes?: number | null; runnerSize?: RunnerSize | null } = {};
    if (dirty.has('turn')) {
      const r = minutes(form.turn, 'Reply time');
      if (!r.ok) return setError(r.error);
      patch.turnLimitMinutes = r.value;
    }
    if (dirty.has('idle')) {
      const r = minutes(form.idle, 'Warm time');
      if (!r.ok) return setError(r.error);
      patch.idleMinutes = r.value;
    }
    if (dirty.has('cpu') || dirty.has('mem')) {
      // runnerSize is replaced whole, so the half not edited keeps its stored value.
      const next: RunnerSize = { ...(stored ?? {}) };
      if (dirty.has('cpu')) {
        const r = size(form.cpu, 1000, 'Processor');
        if (!r.ok) return setError(r.error);
        if (r.value) next.cpuMillis = r.value;
        else delete next.cpuMillis;
      }
      if (dirty.has('mem')) {
        const r = size(form.mem, 1024, 'Memory');
        if (!r.ok) return setError(r.error);
        if (r.value) next.memoryMiB = r.value;
        else delete next.memoryMiB;
      }
      patch.runnerSize = Object.keys(next).length === 0 ? null : next;
    }
    setBusy(true);
    try {
      await patchAgent(agentId, patch);
      if (patch.runnerSize !== undefined) setStored(patch.runnerSize);
      const sent = form;
      setBaseline(sent);
      // Something typed while the save ran still differs from what was sent: keep it dirty so the bar stays up.
      setDirty((d) => new Set([...d].filter((k) => latest.current !== null && latest.current[k] !== sent[k])));
      toast.show({ title: 'Advanced settings saved' });
    } catch {
      setError("We couldn't save that. Check that you can edit this agent, then try again.");
    } finally {
      setBusy(false);
    }
  };

  const num = (label: string, k: Key, description: string, extra: { min: number; step?: string }) => (
    <TextField
      label={label}
      description={description}
      type="number"
      min={extra.min}
      {...(extra.step !== undefined ? { step: extra.step } : {})}
      inputMode="decimal"
      placeholder="Default"
      value={form[k]}
      onChange={set(k)}
    />
  );

  return (
    <Stack>
      <Text role="meta">
        Most agents never need these. Leave a box empty and we'll use the workspace default.
      </Text>
      {num('Longest one reply can run (minutes)', 'turn',
        `Raise this if ${agentName} runs long tests and gets cut off. Your admin sets a ceiling. Go over it and we'll use the ceiling.`, { min: 1 })}
      {num('Stays warm between messages (minutes)', 'idle',
        "While it's warm, files and running programs are still there for the next message. A longer time uses more of the workspace's resources.", { min: 1 })}
      <Section
        title="Workspace size"
        description="We can't show your admin's ceiling here. If you go over it, we'll use the ceiling."
      >
        <Stack>
          {num('Processor (cores)', 'cpu', 'More cores make builds and tests faster.', { min: 0, step: '0.1' })}
          {num('Memory (GB)', 'mem', 'Raise this if tests crash with out-of-memory errors.', { min: 0, step: '0.5' })}
        </Stack>
      </Section>
      {error !== null && <Notice tone="danger">{error}</Notice>}
      <SaveBar
        dirty={[...dirty].some((k) => form[k] !== baseline[k])}
        busy={busy}
        onSave={() => void save()}
        onDiscard={() => {
          setForm(baseline);
          setDirty(new Set());
          setError(null);
        }}
      />
    </Stack>
  );
}
