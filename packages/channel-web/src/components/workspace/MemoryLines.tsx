/**
 * The lines of the Memory pages: what each says, the dialog that it opens, and what became of it, with the Undo beside
 * that.
 *
 * What a line says came out of a conversation, or is a model's words about one, so it is only ever drawn as text.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { AsyncState, Button, Disclosure, List, ListRow, Notice, Section, Stack } from '@project-ax/ui';
import { takeResolutionFocus } from '@/lib/consent-focus';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { keyboardIsClaimed } from '@/lib/focus-when-ready';
import { HttpError } from '@/lib/http';
import { memoryDate, type MemoryDate } from '@/lib/memory-date';
import { lineKey, type MemoryRow } from '@/lib/memory-pages';
import type { MemoryPagesRead, MemoryRowChange } from '@/lib/use-memory-pages';
import type { MemoryPages, PageMemory } from '@/lib/workspace-types';
import { MemoryDialog, type MemoryTarget } from './MemoryDialog';
import {
  MEMORY_LINE_FORGOTTEN,
  MEMORY_NOT_BROUGHT_BACK,
  MEMORY_NOT_READ,
  MEMORY_UNDO,
  memoryEverythingAbout,
  memoryMore,
  memoryMoreAbout,
  memoryReading,
  memoryThingForgotten,
  memoryUndoFixLabel,
  memoryUndoLabel,
} from './memory-copy';
import { clip, memoryText } from './memory-text';
import { MemoryDay } from './MemoryDay';

type Thing = MemoryPages['topics'][number]['things'][number];

export interface Line {
  /** All of it, for the dialog. */
  text: string;
  memories: readonly MemoryRow[];
  /** What can be forgotten together with it, and the row that says so then. */
  whole?: { id: string; name: string; key: string } | undefined;
  /** Under a memory shown as it is: where it is, and its date. */
  under?: { topic: string | undefined; date: MemoryDate | null } | undefined;
}

export const sentenceLine = ({ text, memories }: Thing['sentences'][number], whole?: Line['whole']): Line => ({
  text: text ?? memoryText(memories[0]!),
  memories,
  whole,
});
export const memoryLine = (memory: MemoryRow, over?: { topic?: string | undefined; whole?: Line['whole'] }): Line => ({
  text: memoryText(memory),
  memories: [memory],
  whole: over?.whole,
  under: { topic: over?.topic, date: memoryDate(memory.when) },
});

interface Lines {
  agentName: string;
  read: MemoryPagesRead;
  canChange: boolean;
  open: (key: string, line: Line) => void;
  /** The row that says what came of the last change. The keyboard goes there once the dialog has closed. */
  outcome: RefObject<HTMLElement | null>;
}
const LinesContext = createContext<Lines | null>(null);
function useLines(): Lines {
  const lines = useContext(LinesContext);
  if (lines === null) throw new Error('A line of the Memory pages stands inside MemoryLines');
  return lines;
}

/** One page's lines, and the dialog that they open. `landing`: where the keyboard goes when a new answer has taken its line away. */
export function MemoryLines({ agentName, read, pages, landing, children }: {
  agentName: string;
  read: MemoryPagesRead;
  pages: MemoryPages;
  landing: RefObject<HTMLElement | null>;
  children: ReactNode;
}): ReactElement {
  const [opened, setOpened] = useState<{ key: string; line: Line } | null>(null);
  const outcome = useRef<HTMLElement>(null);
  /** Something was refused, because what is on screen isn't what is there. */
  const isOutdated = useRef(false);
  const { canChange } = pages;
  const { hold } = read;
  const isOpen = opened !== null;
  useEffect(() => (isOpen ? hold() : undefined), [isOpen, hold]);
  const lines = useMemo<Lines>(
    () => ({ agentName, read, canChange, open: (key, line) => setOpened({ key, line }), outcome }),
    [agentName, read, canChange],
  );

  const ask = (run: (key: string, line: Line) => Promise<void>) => async () => {
    if (opened === null) return;
    try {
      await run(opened.key, opened.line);
      isOutdated.current = false;
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) isOutdated.current = true;
      throw err;
    }
  };
  const close = () => {
    setOpened(null);
    if (!isOutdated.current) return;
    isOutdated.current = false;
    read.retry();
    focusAfterRemoval(() => landing.current);
  };

  const whole = opened?.line.whole;
  const target: MemoryTarget | null = opened && {
    text: opened.line.text,
    memories: [...opened.line.memories],
    ...(whole && { thing: { id: whole.id, name: whole.name } }),
  };
  return (
    <LinesContext.Provider value={lines}>
      {children}
      <MemoryDialog
        agentName={agentName}
        target={target}
        onClose={close}
        onSave={(text) => ask((key, { memories }) => read.save(key, memories, text))()}
        onForget={ask((key, { memories }) => read.forget(key, memories))}
        {...(whole && { onForgetThing: ask(() => read.forgetThing(whole.key, whole)) })}
        outcomeLine={outcome}
      />
    </LinesContext.Provider>
  );
}

/** A row that is still there, or says what became of it. */
const isHere = (read: MemoryPagesRead, { memories }: Pick<Line, 'memories'>): boolean => read.at(memories) !== 'gone';

export function LineList({ label, lines }: { label: string; lines: readonly Line[] }): ReactElement | null {
  const { read } = useLines();
  const here = lines.filter((line) => isHere(read, line));
  if (here.length === 0) return null;
  return (
    <List label={label}>
      {here.map((line) => (
        <LineRow key={lineKey(line.memories)} line={line} />
      ))}
    </List>
  );
}

/** The same behind a button. `summary`: what it holds, or how it counts it. */
export function LineFold({ summary, label, lines }: { summary: string | ((count: number) => string); label?: string; lines: readonly Line[] }) {
  const { read } = useLines();
  const count = lines.filter((line) => isHere(read, line)).length;
  if (count === 0) return null;
  const words = typeof summary === 'string' ? summary : summary(count);
  return (
    <Disclosure summary={words}>
      <LineList label={label ?? words} lines={lines} />
    </Disclosure>
  );
}

/** A sentence has 200 characters at most, and a line without anything under it has room for them. */
const SENTENCE = 200;

function LineRow({ line }: { line: Line }) {
  const { read, canChange, open, outcome } = useLines();
  const key = lineKey(line.memories);
  const at = read.at(line.memories);
  const change = at === 'gone' ? undefined : at;
  const words = useRef<HTMLElement>(null);
  const undo = useUndo(change, words);
  const shorten = (text: string) => (line.under === undefined ? clip(text, SENTENCE) : clip(text));
  if (change?.kind === 'forgot') {
    const what = change.thing === undefined ? shorten(line.text) : memoryEverythingAbout(change.thing);
    return <ForgottenRow what={what} change={change} undo={undo} />;
  }

  // Corrected: the line is the new words now, and pressed again it corrects those.
  const shown: Line = change === undefined ? line : { ...line, text: change.text, memories: change.memories };
  const text = shorten(shown.text);
  return (
    <ListRow
      title={text}
      wrapTitle
      {...(canChange && { titleRef: change?.canUndo ? outcome : words, onOpen: () => open(key, shown) })}
      {...(line.under !== undefined && change === undefined && { meta: whatIsUnder(line.under) })}
      {...(change?.canUndo && undoParts(memoryUndoFixLabel(text), change, undo))}
    />
  );
}

/** Nothing at all when there is nothing to say: a row with an empty line under it is taller. */
function whatIsUnder({ topic, date }: NonNullable<Line['under']>): ReactNode {
  if (date === null) return topic;
  return (
    <>
      {topic}
      {topic !== undefined && ' · '}
      <MemoryDay date={date} />
    </>
  );
}

interface Undo {
  button: RefObject<HTMLButtonElement | null>;
  press: () => void;
}

/**
 * The Undo of a change, and where the keyboard goes after it: to the words that are back, or to the button when they
 * aren't. The button that was pressed goes with the change, and Safari never put the keyboard on it. Whoever has gone
 * somewhere else meanwhile stays there.
 */
function useUndo(change: MemoryRowChange | undefined, words: RefObject<HTMLElement | null>): Undo {
  const { read } = useLines();
  const button = useRef<HTMLButtonElement>(null);
  const pressed = useRef<{ from: Element | null } | null>(null);
  const isOver = change === undefined;
  const isWorking = change?.undoing === true;
  const hasFailed = change?.undoFailed === true;
  useLayoutEffect(() => {
    if (pressed.current === null || isWorking || !(isOver || hasFailed)) return;
    const { from } = pressed.current;
    pressed.current = null;
    if (!keyboardIsClaimed(document) || document.activeElement === from) takeResolutionFocus(isOver ? words.current : button.current);
  }, [isOver, isWorking, hasFailed, words]);
  return {
    button,
    press: () => {
      pressed.current = { from: document.activeElement };
      void read.undo();
    },
  };
}

/** The button, and what it says when it didn't work. */
function undoParts(label: string, { undoing, undoFailed }: Pick<MemoryRowChange, 'undoing' | 'undoFailed'>, { button, press }: Undo) {
  return {
    trailing: (
      <Button ref={button} intent="quiet" size="sm" aria-label={label} busy={undoing} onClick={press}>
        {MEMORY_UNDO}
      </Button>
    ),
    ...(undoFailed && { below: <Notice tone="danger">{MEMORY_NOT_BROUGHT_BACK}</Notice> }),
  };
}

function ForgottenRow({ what, change, undo }: { what: string; change: MemoryRowChange; undo: Undo }) {
  const { agentName, outcome } = useLines();
  // After an Undo that failed, new notes about the thing can be made already.
  const thing = change.kind === 'forgot' && !change.undoFailed ? change.thing : undefined;
  return (
    <ListRow
      {...(thing === undefined ? { title: MEMORY_LINE_FORGOTTEN } : { title: memoryThingForgotten(agentName, thing), wrapTitle: true })}
      titleRef={outcome}
      {...(change.canUndo && undoParts(memoryUndoLabel(what), change, undo))}
    />
  );
}

/** Whether there is anything of it to show: a line, or the row that says it was forgotten. */
export function thingIsHere(read: MemoryPagesRead, thing: Thing): boolean {
  if (read.at([thing]) !== undefined) return true;
  return thing.sentences.some((sentence) => isHere(read, sentence)) || thing.more.some((one) => isHere(read, { memories: [one] }));
}

/** Whether a line is left that can be pressed, in a fold or not: one that was forgotten can't be. */
export function hasLineToPress(read: MemoryPagesRead, { things, told }: MemoryPages['topics'][number]): boolean {
  const lines = [
    ...told.map((one) => [one]),
    ...things.flatMap(({ sentences, more }) => [...sentences.map(({ memories }) => memories), ...more.map((one) => [one])]),
  ];
  return lines.some((memories) => {
    const at = read.at(memories);
    return at !== 'gone' && at?.kind !== 'forgot';
  });
}

/** One thing: its name, what is known about it, and the rest in a fold. */
export function ThingSection({ thing: { id, name, sentences, more } }: { thing: Thing }): ReactElement {
  const { read } = useLines();
  const at = read.at([{ id }]);
  const change = at === 'gone' ? undefined : at;
  const title = useRef<HTMLHeadingElement>(null);
  const undo = useUndo(change, title);
  const whole = { id, name, key: id };
  return (
    <Section title={name} titleRef={title}>
      {change !== undefined ? (
        <List label={name}>
          <ForgottenRow what={memoryEverythingAbout(name)} change={change} undo={undo} />
        </List>
      ) : (
        <Stack gap="sm">
          <LineList label={name} lines={sentences.map((sentence) => sentenceLine(sentence, whole))} />
          <LineFold summary={memoryMore} label={memoryMoreAbout(name)} lines={more.map((one) => memoryLine(one, { whole }))} />
        </Stack>
      )}
    </Section>
  );
}

/** What the agent said itself. */
export const toldLines = (told: readonly PageMemory[]): Line[] => told.map((one) => memoryLine(one));

/** Before there is anything to show. */
export function MemoryNotHere({ agentName, read }: { agentName: string; read: MemoryPagesRead }): ReactElement {
  return (
    <AsyncState
      status={read.failed ? 'error' : 'loading'}
      skeleton="rows"
      loadingLabel={memoryReading(agentName)}
      error={{ message: MEMORY_NOT_READ, onRetry: read.retry }}
    />
  );
}
