/**
 * What a reply changed in memory because it was asked to, in what its brain opens (`MemoriesUsed`): "Quill forgot", the
 * memories in words, and Undo.
 *
 * NO COUNTDOWN. The change stays with its reply, and its Undo with it, until it can't be undone any more (`final`).
 *
 * WHAT IS SAID, AND BY WHOM. Each outcome once, as for a page Fix (TASK-651). The line that takes Undo's place gets the
 * keyboard Undo had, and that says it. When the keyboard has gone elsewhere it stays there, and the announcer says it.
 *
 * A memory and the agent's name are untrusted, so they are only ever text nodes, and long ones wrap.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { takeResolutionFocus } from '@/lib/consent-focus';
import { logRequestFailure } from '@/lib/http';
import { changeKey } from '@/lib/undone-changes';
import { MemoryFixesContext } from '@/lib/use-conversation-memory';
import { workspaceApi } from '@/lib/workspace-api';
import type { MemoryChanged, MemoryUsedStatement } from '@/lib/workspace-types';
import { Announcer, Button, Inline, Notice, Stack, Text } from '@project-ax/ui';
import {
  agentLineText,
  MEMORY_CHANGE_INTRO,
  MEMORY_CHANGE_UNDO_FAILED,
  MEMORY_CHANGE_UNDO_PARTLY,
  MEMORY_CHANGE_UNDONE,
  MEMORY_UNDO,
  MEMORY_UNDO_RETRY,
  memoryChangeUndoLabel,
  memoryStatementText,
  type AgentLine,
} from './memory-copy';

/** How the Undo of a change is going. */
interface Undoing {
  isBusy: boolean;
  failure?: AgentLine;
  /** The forgotten memories that are still to come back, once some have. */
  rest?: string[];
}
const IDLE: Undoing = { isBusy: false };

function idOf(row: MemoryUsedStatement | undefined): string {
  if (row === undefined) throw new Error('a change without the memory it is about');
  return row.id;
}

/** Undoes a change. The ids that did not come back, when others did. */
async function takeBack(agentId: string, { kind, before, after }: MemoryChanged, rest: string[] | undefined): Promise<string[]> {
  switch (kind) {
    case 'forgot': {
      const ids = rest ?? before.map((row) => row.id);
      const { restored } = await workspaceApi.unforgetMemory(agentId, ids);
      // None at all: none of them was forgotten any more (the answer to an earlier press got lost, or another tab was
      // first), so they are in effect. The page's own Forget reads it the same way (`useMemoryReceipt`).
      return restored.length === 0 ? [] : ids.filter((id) => !restored.includes(id));
    }
    case 'fixed':
      // `undone: false` says that it was undone already, as for a page Fix.
      await workspaceApi.uncorrectMemory(agentId, { id: idOf(after), restore: idOf(before[0]) });
      return [];
    case 'saved':
      await workspaceApi.forgetMemory(agentId, [idOf(after)]);
      return [];
  }
}

export interface MemoryUndo {
  of: (change: MemoryChanged) => Undoing;
  press: (change: MemoryChanged) => void;
  /** The line that says it has the keyboard, so nobody else has to say it. */
  onLanded: () => void;
}

/**
 * The Undo of a reply's changes. It is kept outside what the brain opens, which can close while one is under way.
 * The second value says how one went to a screen reader, and stays mounted.
 */
export function useMemoryUndo({
  agentId,
  agentName,
  turnId,
  onFailed,
}: {
  agentId: string;
  agentName: string;
  /** A turn of the reply. */
  turnId: string;
  /** Pass a stable function. */
  onFailed: (words: string) => void;
}): [MemoryUndo, ReactNode] {
  const recordUndone = useContext(MemoryFixesContext)?.recordUndone;
  const [undoing, setUndoing] = useState<ReadonlyMap<string, Undoing>>(() => new Map());
  /** The same, for a second press before the first one is drawn. */
  const now = useRef(undoing);
  const [done, setDone] = useState<{ words: string; times: number }>({ words: '', times: 0 });
  const [said, setSaid] = useState(done);
  const hasLanded = useRef(false);

  const put = (change: MemoryChanged, next: Undoing) => {
    now.current = new Map(now.current).set(changeKey(change), next);
    setUndoing(now.current);
  };

  const press = async (change: MemoryChanged) => {
    const was = now.current.get(changeKey(change)) ?? IDLE;
    if (was.isBusy) return;
    put(change, { ...was, isBusy: true });
    let rest = was.rest;
    let failure: AgentLine | undefined;
    try {
      const left = await takeBack(agentId, change, rest);
      if (left.length > 0) {
        rest = left;
        failure = MEMORY_CHANGE_UNDO_PARTLY;
      }
    } catch (e) {
      logRequestFailure(e, 'memory-undo');
      failure = rest === undefined ? MEMORY_CHANGE_UNDO_FAILED[change.kind] : MEMORY_CHANGE_UNDO_PARTLY;
    }
    if (failure !== undefined) {
      put(change, { isBusy: false, failure, ...(rest !== undefined ? { rest } : {}) });
      onFailed(agentLineText(failure, agentName));
      return;
    }
    hasLanded.current = false;
    put(change, IDLE);
    recordUndone?.({ turnId, change });
    setDone((d) => ({ words: agentLineText(MEMORY_CHANGE_UNDONE[change.kind], agentName), times: d.times + 1 }));
  };

  useEffect(() => {
    if (!hasLanded.current) setSaid(done);
  }, [done]);
  const onLanded = useCallback(() => {
    hasLanded.current = true;
  }, []);

  const undo: MemoryUndo = {
    of: (change) => undoing.get(changeKey(change)) ?? IDLE,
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
}: {
  changes: readonly MemoryChanged[];
  agentName: string;
  undo: MemoryUndo;
  /** Its first line, where the keyboard starts. */
  startRef: RefObject<HTMLElement | null>;
}) {
  return (
    <Stack gap="lg">
      {changes.map((change, i) => (
        <Change key={changeKey(change)} change={change} agentName={agentName} undo={undo} introRef={i === 0 ? startRef : undefined} />
      ))}
    </Stack>
  );
}

function Change({
  change,
  agentName,
  undo,
  introRef,
}: {
  change: MemoryChanged;
  agentName: string;
  undo: MemoryUndo;
  introRef: RefObject<HTMLElement | null> | undefined;
}) {
  const { kind, before, after } = change;
  const { isBusy, failure } = undo.of(change);
  const isUndone = change.undone === true;
  const shown = kind === 'forgot' ? before : after === undefined ? [] : [after];

  const line = useRef<HTMLElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const { onLanded } = undo;
  const stands = isUndone ? 'undone' : failure !== undefined ? 'failed' : 'open';
  const stood = useRef(stands);
  useLayoutEffect(() => {
    if (stood.current === stands) return;
    stood.current = stands;
    const next = stands === 'undone' ? line.current : (notice.current?.querySelector<HTMLElement>('button') ?? null);
    // The button that was pressed has gone. The keyboard was on it if nothing around this has it now.
    if (next === null || document.activeElement?.contains(next) !== true) return;
    takeResolutionFocus(next);
    if (stands === 'undone') onLanded();
  }, [stands, onLanded]);

  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Text role="body-strong" landing ref={introRef}>
          <Line words={MEMORY_CHANGE_INTRO[kind]} agentName={agentName} />
        </Text>
        {shown.map((row) => (
          <Text key={row.id}>{memoryStatementText(row)}</Text>
        ))}
      </Stack>
      {isUndone ? (
        <Text role="meta" landing ref={line}>
          <Line words={MEMORY_CHANGE_UNDONE[kind]} agentName={agentName} />
        </Text>
      ) : change.final === true ? null : failure !== undefined ? (
        <Notice ref={notice} tone="danger" action={{ label: MEMORY_UNDO_RETRY, onClick: () => undo.press(change), busy: isBusy }}>
          <Line words={failure} agentName={agentName} />
        </Notice>
      ) : (
        <Inline>
          <Button intent="secondary" size="sm" busy={isBusy} aria-label={memoryChangeUndoLabel(change)} onClick={() => undo.press(change)}>
            {MEMORY_UNDO}
          </Button>
        </Inline>
      )}
    </Stack>
  );
}
