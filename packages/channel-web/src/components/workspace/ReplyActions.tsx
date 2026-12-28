/**
 * What a person can do with a finished reply, as small icons under it: copy its words, and see the memories it used and
 * what it changed in memory. Then the reply's time.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReplyActionRow } from '@/composites/ReplyActionRow';
import { ReplyIcon } from '@/composites/ReplyIcon';
import { writeClipboard } from '@/lib/clipboard';
import { logRequestFailure } from '@/lib/http';
import { replyWords, type ReplyGroup } from '@/lib/reply-groups';
import type { WorkspaceAgent } from '@/lib/workspace-types';
import { CustomSection, formatTimestamp, Timestamp, toast } from '@project-ax/ui';
import { MemoriesUsed } from './MemoriesUsed';

const COPIED = 'Copied';
/** How long the tick stands, and the chat's voice holds the word. */
const COPIED_MS = 2_000;
const COPY_REFUSED = 'We couldn’t copy that. Select the text and copy it instead.';

export function ReplyActions({
  reply,
  agent,
  isFinished,
  onCopied,
}: {
  reply: ReplyGroup;
  agent: Pick<WorkspaceAgent, 'id' | 'name'>;
  isFinished: boolean;
  /** Once for each copy: a screen reader hears it from the chat's own voice (`useCopiedNews`). */
  onCopied: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const used = reply.memoryUsed !== undefined && reply.memoryUsed.statements.length > 0 ? reply.memoryUsed : undefined;
  const changes = reply.memoryChanged ?? [];
  const hasMemories = used !== undefined || changes.length > 0;
  useEffect(() => {
    // A read can come without them. When the next one has them again, their list doesn't open by itself.
    if (!hasMemories) setIsOpen(false);
  }, [hasMemories]);
  // `reply` is a new object on each draw, so with each letter typed under it. What it says isn't.
  const said = reply.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('\0');
  const words = useMemo(() => (isFinished ? replyWords(reply) : ''), [isFinished, said]);
  // A finished reply can go on, once an approval is answered. A memory may be half fixed by then, so an open list stays,
  // without Copy, which would take half a reply.
  if (!isFinished && !(isOpen && hasMemories)) return null;
  const hasTime = formatTimestamp(reply.at) !== null;
  if (words === '' && !hasMemories && !hasTime) return null;
  return (
    <CustomSection reason="No package part is a row of icons under a message: Message has a slot for its time and none for what can be done with it.">
      <ReplyActionRow
        copy={words === '' ? undefined : <CopyReply words={words} onCopied={onCopied} />}
        memories={
          hasMemories ? (
            <MemoriesUsed used={used} changes={changes} turnId={reply.turnIds[0] ?? reply.id} agent={agent} isOpen={isOpen} onOpenChange={setIsOpen} />
          ) : undefined
        }
        time={hasTime ? <Timestamp value={reply.at} format="clock" /> : undefined}
      />
    </CustomSection>
  );
}

/** The refusal on the page. It stays until somebody closes it, so there is one for all replies, and none once a copy has worked. */
let refusal = '';

function CopyReply({ words, onCopied }: { words: string; onCopied: () => void }) {
  const [isCopied, setIsCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let error: unknown = null;
    try {
      await writeClipboard(words);
    } catch (e) {
      error = e ?? new Error('refused');
    }
    clearTimeout(timer.current);
    toast.dismiss(refusal);
    setIsCopied(error === null);
    if (error !== null) {
      // The error names the refusal, never the words.
      logRequestFailure(error, 'reply-copy');
      refusal = toast.show({ title: COPY_REFUSED, tone: 'danger' });
      return;
    }
    timer.current = setTimeout(() => setIsCopied(false), COPIED_MS);
    onCopied();
  };
  return (
    <CustomSection reason="IconButton draws a quiet icon in the colour of text, and nothing in the package lines an icon's drawing up with the text over it.">
      <ReplyIcon icon={isCopied ? 'copied' : 'copy'} label={isCopied ? COPIED : 'Copy'} onClick={() => void copy()} />
    </CustomSection>
  );
}

interface News {
  children: string;
  sequence?: string;
}

/**
 * What the chat's one voice says, with a copy in it: `Copied`, once for each press, over what stood there. Then nothing
 * until there is news, because what stood there was heard before.
 */
export function useCopiedNews(news: News): [News, () => void] {
  const [copied, setCopied] = useState<{ times: number; is: 'said' | 'over' | null }>({ times: 0, is: null });
  const { children, sequence } = news;
  useEffect(() => setCopied((c) => (c.is === null ? c : { ...c, is: null })), [children, sequence]);
  useEffect(() => {
    const end = setTimeout(() => setCopied((c) => (c.is === null ? c : { ...c, is: 'over' })), COPIED_MS);
    return () => clearTimeout(end);
  }, [copied.times]);
  const sayCopied = useCallback(() => setCopied((c) => ({ times: c.times + 1, is: 'said' })), []);
  if (copied.is === null) return [news, sayCopied];
  return [{ children: copied.is === 'said' ? COPIED : '', sequence: `copied-${copied.times}` }, sayCopied];
}
