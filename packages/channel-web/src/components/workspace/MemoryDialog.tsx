/**
 * "Is this right?": the one dialog to correct or forget a memory, wherever somebody presses it.
 *
 * What it says, how it reads and where the keyboard goes are here. What a correction or a Forget does, and the Undo that
 * follows it, is the caller's. Forgetting asks nothing first: it can be undone.
 *
 * A memory came out of a conversation, so it is only ever drawn as text.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react';
import { Button, formatTimestamp, FormDialog, Inline, List, ListRow, Notice, Stack, Text, TextArea, Timestamp } from '@project-ax/ui';
import { HttpError } from '@/lib/http';
import { useLandOnOutcome } from './MemoryCorrection';
import {
  MEMORY_DIALOG_TITLE,
  MEMORY_FIX_SAVE,
  MEMORY_FORGET_THIS,
  MEMORY_FORGET_THIS_CHANGED,
  MEMORY_FORGET_THIS_FAILED,
  MEMORY_FORGET_THIS_NOT_YOURS,
  MEMORY_SAVE_CHANGED,
  MEMORY_SAVE_FAILED,
  MEMORY_SAVE_NOT_YOURS,
  MEMORY_SAVE_UNSTORABLE,
  memoryDialogField,
  memoryForgetThing,
  memoryOrigin,
  memoryOrigins,
} from './memory-copy';
import { clip, memoryText } from './memory-text';

export interface MemoryTarget {
  /** What is there now: the field starts with it. */
  text: string;
  /** What it came from. */
  memories: { id: string; aboutText?: string; relation: string; value: string; when: string; savedBy?: 'person' | 'agent' }[];
  /** What it is about, when all of that can be forgotten at once. */
  thing?: { id: string; name: string };
}

/** A button doesn't wrap, and this one has 302 px on a phone. 30 characters took 340. */
const NAME_ON_BUTTON = 20;
/** Twice as wide as a Latin letter. By `scx`, which has the marks these scripts share too, such as the long vowel "ー". */
const WIDE = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;

function nameOnButton(name: string): string {
  let room = NAME_ON_BUTTON;
  let end = 0;
  for (const char of name) {
    room -= WIDE.test(char) ? 2 : char.length;
    if (room < 0) break;
    end += char.length;
  }
  return clip(name, end);
}

const statusOf = (err: unknown): number | undefined => (err instanceof HttpError ? err.status : undefined);

/** The agent isn't theirs any more, or not theirs to change. */
const isNotTheirs = (err: unknown): boolean => [403, 404].includes(statusOf(err) ?? 0);

function whyNotSaved(err: unknown): string {
  if (isNotTheirs(err)) return MEMORY_SAVE_NOT_YOURS;
  if (statusOf(err) === 409) return MEMORY_SAVE_CHANGED;
  return statusOf(err) === 400 ? MEMORY_SAVE_UNSTORABLE : MEMORY_SAVE_FAILED;
}

function whyNotForgotten(err: unknown): string {
  if (isNotTheirs(err)) return MEMORY_FORGET_THIS_NOT_YOURS;
  return statusOf(err) === 409 ? MEMORY_FORGET_THIS_CHANGED : MEMORY_FORGET_THIS_FAILED;
}

interface Props {
  agentName: string;
  /** More than one person can read this memory, so what it came from may be someone else's chat. */
  shared?: boolean;
  target: MemoryTarget | null;
  onClose: () => void;
  /** Each resolves when it is done and rejects when it isn't. The dialog closes itself then. */
  onSave: (text: string) => Promise<void>;
  onForget: () => Promise<void>;
  onForgetThing?: () => Promise<void>;
  /** Where the caller says what came of it. The keyboard goes there: what opened this has gone by then. */
  outcomeLine?: RefObject<HTMLElement | null>;
}

/** Given another memory, it starts afresh: the words in the field, and the answer it waits for, were about the one before. */
export function MemoryDialog(props: Props): ReactElement {
  const ids = props.target && JSON.stringify(props.target.memories.map((row) => row.id));
  const [about, setAbout] = useState(ids);
  // Not when it closes: it still has to give the keyboard back.
  if (ids !== null && ids !== about) setAbout(ids);
  return <OneMemory key={about} {...props} />;
}

function OneMemory({ agentName, shared = false, target, onClose, onSave, onForget, onForgetThing, outcomeLine }: Props) {
  const isOpen = target !== null;
  const [wasOpen, setWasOpen] = useState(false);
  const [words, setWords] = useState('');
  const [forgetting, setForgetting] = useState<'this' | 'thing' | null>(null);
  /** Why the last thing that was asked for didn't work, a save or a Forget. */
  const [failure, setFailure] = useState<string | null>(null);
  // By opening, not by `target`: a caller may build that anew at each draw, with other text too, and somebody is typing.
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    setWords(target?.text ?? '');
    setForgetting(null);
    setFailure(null);
  }

  const { arm, disarm, landNow } = useLandOnOutcome(outcomeLine);
  /** Counts the times it closed: an answer to a request from before that is about nothing on screen. */
  const closed = useRef(0);
  useLayoutEffect(() => {
    if (!isOpen) return;
    disarm();
    return () => {
      closed.current += 1;
    };
  }, [isOpen, disarm]);

  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The buttons it is under may be the last thing in sight.
    if (failure !== null) notice.current?.scrollIntoView({ block: 'nearest' });
  }, [failure]);

  async function save() {
    const at = closed.current;
    setFailure(null);
    try {
      await onSave(words.trim());
    } catch (err) {
      // Said here, not by `FormDialog`: it would leave it there beside the next one, that of a Forget.
      if (at === closed.current) setFailure(whyNotSaved(err));
      return 'keep-open' as const;
    }
    arm();
    return undefined;
  }

  async function forget(what: 'this' | 'thing', run: () => Promise<void>) {
    const at = closed.current;
    setForgetting(what);
    setFailure(null);
    const why = await run().then(
      () => null,
      whyNotForgotten,
    );
    if (at !== closed.current) return;
    if (why === null) {
      arm();
      onClose();
      return;
    }
    setForgetting(null);
    setFailure(why);
  }

  const typed = words.trim();
  const thing = target?.thing;
  return (
    <FormDialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && forgetting === null) onClose();
      }}
      size="sm"
      title={MEMORY_DIALOG_TITLE}
      submitLabel={MEMORY_FIX_SAVE}
      submitDisabled={forgetting !== null || typed === '' || typed === target?.text.trim()}
      onSubmit={save}
      onClosed={landNow}
    >
      <Stack gap="md">
        <TextArea label={memoryDialogField(agentName)} rows={3} value={words} onChange={setWords} disabled={forgetting !== null} />
        {target !== null && <Origins target={target} shared={shared} />}
        <Inline gap="sm" wrap>
          <Button intent="secondary" size="sm" busy={forgetting === 'this'} disabled={forgetting === 'thing'} onClick={() => void forget('this', onForget)}>
            {MEMORY_FORGET_THIS}
          </Button>
          {thing !== undefined && onForgetThing !== undefined && (
            <Button
              intent="secondary"
              size="sm"
              aria-label={memoryForgetThing(thing.name)}
              busy={forgetting === 'thing'}
              disabled={forgetting === 'this'}
              onClick={() => void forget('thing', onForgetThing)}
            >
              {memoryForgetThing(nameOnButton(thing.name))}
            </Button>
          )}
        </Inline>
        {failure !== null && (
          <Notice ref={notice} tone="danger">
            {failure}
          </Notice>
        )}
      </Stack>
    </FormDialog>
  );
}

/** What the words in the field came from: one memory that says just that, or the ones that a sentence was made of. */
function Origins({ target: { text, memories }, shared }: { target: MemoryTarget; shared: boolean }) {
  const [first] = memories;
  if (first === undefined) return null;
  if (memories.length === 1 && memoryText(first) === text) {
    return (
      <Text role="meta">
        {memoryOrigin(first)}
        {formatTimestamp(first.when) !== null && (
          <>
            {' · '}
            <Timestamp value={first.when} />
          </>
        )}
      </Text>
    );
  }
  const label = memoryOrigins(shared);
  return (
    <Stack gap="xs">
      <Text role="meta">{label}</Text>
      <List label={label}>
        {memories.map((row) => (
          <ListRow key={row.id} title={clip(memoryText(row), 200)} meta={<Timestamp value={row.when} />} />
        ))}
      </List>
    </Stack>
  );
}
