/**
 * What a reply changed in memory because it was asked to, in what its brain opens (`MemoriesUsed`): "Quill forgot", the
 * memories in words, and Undo.
 *
 * NO COUNTDOWN. The change stays with its reply, and its Undo with it, until it can't be undone any more (`final`).
 *
 * WHAT CAME OF AN UNDO IS READ, NOT WORKED OUT. The same memory can have been fixed or forgotten since, in the rail, in
 * settings or by a later reply, and then nothing is changed back. So once the server has answered, the chat is read again,
 * and what is said here is what that read says of the change (`ReadChange`). Undo is busy until then. When the server did
 * what was asked and the read doesn't show it, nobody knows, and that is what is said: the server marks nothing when it
 * can't read the memories.
 *
 * WHAT IS SAID, AND BY WHOM. Each outcome once, as for a page Fix (TASK-651). The line that takes Undo's place gets the
 * keyboard Undo had, and that says it. When the keyboard has gone elsewhere it stays there, and the announcer says it.
 * Two can come in one update: then one line has the keyboard, and the announcer says the other.
 *
 * A memory and the agent's name are untrusted, so they are only ever text nodes, and long ones wrap.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { takeResolutionFocus } from '@/lib/consent-focus';
import { logRequestFailure } from '@/lib/http';
import { ReadChangeContext } from '@/lib/read-change';
import { workspaceApi } from '@/lib/workspace-api';
import type { MemoryChanged, MemoryUsedStatement } from '@/lib/workspace-types';
import { Announcer, Button, Inline, Notice, Stack, Text } from '@project-ax/ui';
import {
  agentLineText,
  MEMORY_CHANGE_INTRO,
  MEMORY_CHANGE_LEFT_AS_IS,
  MEMORY_CHANGE_UNCHECKED,
  MEMORY_CHANGE_UNDO_FAILED,
  MEMORY_CHANGE_UNDO_PARTLY,
  MEMORY_CHANGE_UNDONE,
  MEMORY_UNDO,
  MEMORY_UNDO_RETRY,
  memoryChangeUndoLabel,
  type AgentLine,
} from './memory-copy';
import { memoryText } from './memory-text';

/** The Undo of a change, once it was pressed. */
interface Undoing {
  isBusy: boolean;
  failure?: AgentLine | undefined;
  /** The server answered once that it did all that was asked. Asked again, it answers that it did nothing. */
  hasWorked?: boolean | undefined;
  /** The forgotten memories that are still to come back, once some have. */
  rest?: string[] | undefined;
}

function idOf(row: MemoryUsedStatement | undefined): string {
  if (row === undefined) throw new Error('a change without the memory it is about');
  return row.id;
}

/** Asks for a change to be undone, or for the `rest` of it. */
async function takeBack(
  agentId: string,
  { kind, before, after }: MemoryChanged,
  rest: string[] | undefined,
): Promise<Pick<Undoing, 'hasWorked' | 'rest'>> {
  switch (kind) {
    case 'forgot': {
      const ids = rest ?? before.map((row) => row.id);
      const { restored } = await workspaceApi.unforgetMemory(agentId, ids);
      const left = ids.filter((id) => !restored.includes(id));
      if (left.length === 0) return { hasWorked: true };
      return { rest: left.length === ids.length ? rest : left };
    }
    case 'fixed': {
      const { undone } = await workspaceApi.uncorrectMemory(agentId, {
        saved: [{ id: idOf(after), replaced: [idOf(before[0])] }],
      });
      return { hasWorked: undone };
    }
    case 'saved':
      await workspaceApi.forgetMemory(agentId, [idOf(after)]);
      return { hasWorked: true };
  }
}

export interface MemoryUndo {
  /** Nothing when it wasn't pressed here, or has worked. */
  of: (change: MemoryChanged) => Undoing | undefined;
  press: (change: MemoryChanged) => void;
  /** The line that says what came of it has the keyboard, so nobody else has to say it. */
  onLanded: (change: MemoryChanged) => void;
}

/**
 * The Undo of a reply's changes. It is kept outside what the brain opens, which can close while one is under way.
 * The second value says how one went to a screen reader, and stays mounted.
 */
export function useMemoryUndo({
  agentId,
  agentName,
  onFailed,
}: {
  agentId: string;
  agentName: string;
  /** Pass a stable function. */
  onFailed: (words: string) => void;
}): [MemoryUndo, ReactNode] {
  const readChange = useContext(ReadChangeContext);
  const [undoing, setUndoing] = useState<ReadonlyMap<string, Undoing>>(() => new Map());
  /** The same, for a second press before the first one is drawn. */
  const now = useRef(undoing);
  /** What came of each, by the change's id, until it is said. */
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [said, setSaid] = useState({ words: '', times: 0 });
  const landed = useRef(new Set<string>());

  const put = ({ id }: MemoryChanged, next: Undoing | undefined) => {
    const all = new Map(now.current);
    if (next === undefined) all.delete(id);
    else all.set(id, next);
    now.current = all;
    setUndoing(all);
  };

  const press = async (change: MemoryChanged) => {
    const was = now.current.get(change.id);
    if (was?.isBusy === true) return;
    put(change, { ...was, isBusy: true });
    landed.current.delete(change.id);
    let { hasWorked, rest } = was ?? {};
    const fail = (failure: AgentLine) => {
      put(change, { isBusy: false, failure, hasWorked, rest });
      onFailed(agentLineText(failure, agentName));
    };
    const stands = () => {
      if (hasWorked === true) return fail(MEMORY_CHANGE_UNCHECKED);
      fail(rest === undefined ? MEMORY_CHANGE_UNDO_FAILED[change.kind] : MEMORY_CHANGE_UNDO_PARTLY);
    };
    try {
      const answer = await takeBack(agentId, change, rest);
      hasWorked = hasWorked === true || answer.hasWorked;
      rest = answer.rest;
    } catch (e) {
      logRequestFailure(e, 'memory-undo');
      return stands();
    }
    const after = await readChange(change);
    if (after === 'left') return put(change, undefined);
    if (after === undefined) return fail(MEMORY_CHANGE_UNCHECKED);
    if (after.undone !== true && after.final !== true) return stands();
    // With one that is final it stays known that it was pressed: that is what its line is about.
    put(change, after.undone === true ? undefined : { isBusy: false });
    const words = after.undone === true ? agentLineText(MEMORY_CHANGE_UNDONE[change.kind], agentName) : MEMORY_CHANGE_LEFT_AS_IS;
    setOutcomes((all) => new Map(all).set(change.id, words));
  };

  useEffect(() => {
    if (outcomes.size === 0) return;
    const words = [...outcomes].filter(([id]) => !landed.current.has(id)).map(([, each]) => each);
    if (words.length > 0) setSaid(({ times }) => ({ words: words.join(' '), times: times + 1 }));
    setOutcomes((all) => new Map([...all].filter(([id, each]) => outcomes.get(id) !== each)));
  }, [outcomes]);
  const onLanded = useCallback((change: MemoryChanged) => void landed.current.add(change.id), []);

  const undo: MemoryUndo = {
    of: (change) => undoing.get(change.id),
    press: (change) => void press(change),
    onLanded,
  };
  return [undo, <Announcer sequence={said.times}>{said.words}</Announcer>];
}

/** A line of ours, with the agent's name set apart in it. */
function Line({ words, agentName }: { words: AgentLine; agentName: string }) {
  if (typeof words === 'string') return words;
  return (
    <>
      {words[0]}
      <bdi>{agentName}</bdi>
      {words[1]}
    </>
  );
}

export function MemoryChanges({
  changes,
  agentName,
  undo,
  startRef,
  endRef,
}: {
  changes: readonly MemoryChanged[];
  agentName: string;
  undo: MemoryUndo;
  /** The first change's first line, where the keyboard starts. */
  startRef: RefObject<HTMLElement | null>;
  /** The first change's Undo, or what stands there: what has to be in sight. */
  endRef: RefObject<HTMLElement | null>;
}) {
  const lastAt = useRef<string>(undefined);
  return (
    <Stack gap="lg">
      {changes.map((change, i) => (
        <Change key={change.id} change={change} agentName={agentName} undo={undo} lastAt={lastAt} {...(i === 0 ? { startRef, endRef } : {})} />
      ))}
    </Stack>
  );
}

function Change({
  change,
  agentName,
  undo,
  lastAt,
  startRef,
  endRef,
}: {
  change: MemoryChanged;
  agentName: string;
  undo: MemoryUndo;
  /** The change whose button had the keyboard last. Once buttons are gone, nothing else says which of them had it. */
  lastAt: RefObject<string | undefined>;
  startRef?: RefObject<HTMLElement | null>;
  endRef?: RefObject<HTMLElement | null>;
}) {
  const { id, kind, before, after } = change;
  const { onLanded } = undo;
  const undoing = undo.of(change);
  const failure = undoing?.failure;
  const stands = change.undone === true ? 'undone' : change.final === true ? 'final' : failure !== undefined ? 'failed' : 'open';
  /** What came of it, where Undo was. Of one that was final before anybody pressed there is nothing to say. */
  const came = stands === 'undone' ? MEMORY_CHANGE_UNDONE[kind] : stands === 'final' && undoing !== undefined ? MEMORY_CHANGE_LEFT_AS_IS : undefined;
  const shown = kind === 'forgot' ? before : after === undefined ? [] : [after];

  const ownStart = useRef<HTMLElement>(null);
  const start = startRef ?? ownStart;
  const lastRow = useRef<HTMLElement>(null);
  const line = useRef<HTMLElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (endRef !== undefined) endRef.current = line.current ?? notice.current ?? button.current ?? lastRow.current;
  });

  useLayoutEffect(() => {
    const at = notice.current ?? button.current;
    const onFocusIn = () => {
      lastAt.current = id;
    };
    at?.addEventListener('focusin', onFocusIn);
    return () => at?.removeEventListener('focusin', onFocusIn);
  }, [stands, lastAt, id]);
  const press = () => {
    // Safari doesn't give a button the keyboard when it is clicked.
    lastAt.current = id;
    undo.press(change);
  };

  const stood = useRef(stands);
  useLayoutEffect(() => {
    if (stood.current === stands) return;
    stood.current = stands;
    const next = notice.current?.querySelector<HTMLElement>('button') ?? line.current ?? start.current;
    // This change's button has gone. The keyboard was on it if it was the last to have it, and nothing around this has it
    // now.
    if (lastAt.current !== id || next === null || document.activeElement?.contains(next) !== true) return;
    takeResolutionFocus(next);
    if (next === line.current) onLanded(change);
  }, [stands, start, onLanded, change, lastAt, id]);

  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Text role="body-strong" landing ref={start}>
          <Line words={MEMORY_CHANGE_INTRO[kind]} agentName={agentName} />
        </Text>
        {shown.map((row, i) => (
          <Text key={row.id} ref={i === shown.length - 1 ? lastRow : undefined}>
            {memoryText(row)}
          </Text>
        ))}
      </Stack>
      {came !== undefined ? (
        <Text role="meta" landing ref={line}>
          <Line words={came} agentName={agentName} />
        </Text>
      ) : stands === 'final' ? null : failure !== undefined ? (
        <Notice ref={notice} tone="danger" action={{ label: MEMORY_UNDO_RETRY, onClick: press, busy: undoing?.isBusy === true }}>
          <Line words={failure} agentName={agentName} />
        </Notice>
      ) : (
        <Inline>
          <Button ref={button} intent="secondary" size="sm" busy={undoing?.isBusy === true} aria-label={memoryChangeUndoLabel(change)} onClick={press}>
            {MEMORY_UNDO}
          </Button>
        </Inline>
      )}
    </Stack>
  );
}
