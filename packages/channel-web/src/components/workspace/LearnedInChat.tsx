/**
 * "What I learned in this chat" — the rail block under "Right now" (TASK-627).
 *
 * Why a rail block and not a chip under each message: extraction runs AFTER
 * the turn, sometimes minutes later, so a chip would land beside a message
 * the person has already scrolled past. The rail sits beside the whole
 * conversation, so a new memory shows up where the person can see it and fix
 * it while the chat is still fresh — without interrupting the chat.
 *
 * A successful empty read stays hidden. Reading, paused and failed states
 * remain visible as compact summaries, with details behind the disclosure.
 *
 * Every word is in `memory-copy.ts`; Fix, Forget and the receipt are the
 * shared ones in `MemoryCorrection.tsx`. The state behind this block is
 * `useConversationMemory`, owned by `AgentView` (see that hook for why).
 */
import { Fragment, useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { Announcer, Button, Disclosure, Inline, List, ListRow, Section, Stack, StatusBadge, Text, Timestamp } from '@project-ax/ui';
import { canManageAgent } from '@/lib/agent-sharing';
import { useKeepsChat } from '@/lib/kept-chat';
import type { FactMemoryStatement } from '@/lib/workspace-api';
import type { AgentAccess } from '@/lib/workspace-types';
import type { ConversationMemory, LearnedRow } from '@/lib/use-conversation-memory';
import { previewSource, type TurnSource } from '@/lib/thread-jump';
import { MemoryFixDialog, MemoryForgetDialog, MemoryReceipt, useMemoryReceipt } from './MemoryCorrection';
import {
  LEARNED_EARLIER,
  LEARNED_EXTRACTING,
  LEARNED_LOADING,
  LEARNED_NOTHING_NEW,
  LEARNED_NOT_ENABLED,
  LEARNED_PAUSED,
  LEARNED_PAUSED_ACTION,
  LEARNED_READ_FAILED,
  LEARNED_READ_FAILED_ACTION,
  LEARNED_SAVE_FAILED,
  LEARNED_SEE_ALL,
  LEARNED_TITLE,
  LEARNED_STATUS_LOADING,
  LEARNED_STATUS_READING,
  LEARNED_STATUS_PAUSED,
  LEARNED_STATUS_SAVE_FAILED,
  LEARNED_STATUS_READ_FAILED,
  MEMORY_FIX,
  MEMORY_FIX_UNDONE,
  MEMORY_FORGET,
  MEMORY_RESTORED,
  learnedHelper,
  learnedMore,
  learnedNewBadge,
  learnedSourceLabel,
  learnedSourceText,
  memoryFixLabel,
  memoryForgetLabel,
  memoryStatementText,
  type MemoryVisibility,
} from './memory-copy';

/** Rows shown before "+N more from this chat". */
export const LEARNED_ROW_CAP = 5;

/** How often "4 min ago" is recomputed. */
const AGO_TICK_MS = 30_000;

interface Props {
  memory: ConversationMemory;
  agentId: string;
  agentName?: string;
  /** What the reader is to the agent: someone it is only shared with reads its memory, without Fix and Forget. */
  access: AgentAccess | undefined;
  visibility: MemoryVisibility;
  /** Present only for an admin: opens Settings on AI model keys. */
  onOpenModelKeys?: (() => void) | undefined;
  /** Scroll the transcript to a message and highlight it. */
  onJumpToSource: (turnId: string) => void;
  /**
   * Who said a turn in the thread on screen, and how it starts (TASK-642).
   * `undefined` for a turn that is not there — no link is drawn for it,
   * because there would be nothing to jump to.
   */
  sourceOf: (turnId: string) => TurnSource | undefined;
  /** Open the settings Memory section. Left out for someone the agent is only
   *  shared with (TASK-1247): they have no settings to open. */
  onSeeAll?: (() => void) | undefined;
  /**
   * Drawn as the side panel's whole Memory view (opened from the chat's
   * brain icon) rather than as one block among others: it starts open, and
   * with nothing to list it says so instead of vanishing — a panel someone
   * just asked for must never be blank.
   */
  panel?: boolean;
}

export function LearnedInChat({
  memory,
  agentId,
  agentName = 'this agent',
  access,
  visibility,
  onOpenModelKeys,
  onJumpToSource,
  sourceOf,
  onSeeAll,
  panel = false,
}: Props) {
  /** The toggle: this block's heading, where focus waits once a forgotten row has left (TASK-651). */
  const titleRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(panel);
  const [expanded, setExpanded] = useState(false);
  const [fixTarget, setFixTarget] = useState<FactMemoryStatement | null>(null);
  useKeepsChat(fixTarget !== null);
  const [forgetTarget, setForgetTarget] = useState<FactMemoryStatement | null>(null);
  /** The row a receipt that sits beside it ("Updated.") belongs to. */
  const [receiptRowId, setReceiptRowId] = useState<string | null>(null);
  const { markSeen, removeRow, pin, recordFix, undoFix, unseen } = memory;
  /*
    No re-read after an Undo: Forget's un-forgets the SAME statement
    (TASK-630), so the row on screen — still listed, still pinned — is already
    right. Fix's re-opens the row the fix replaced (TASK-634): `undoFix` swaps
    the fixed row back for it (and tells the lists under the replies, TASK-643), and the receipt
    follows it.
  */
  const receipt = useMemoryReceipt(agentId, () => {}, {
    onFixUndone: (fix) => {
      undoFix(fix);
      setReceiptRowId(fix.row.id);
    },
    // Undo, or a receipt running out with focus in it, lands on the row's
    // words — or on this block's heading once a forgotten row has left (TASK-651).
    // The heading is the toggle, a package Disclosure's summary.
    heading: titleRef,
  });

  /*
    "New" clears when the block has actually been ON SCREEN, not when it
    rendered: the rail scrolls, and a count that clears itself below the fold
    would tell a person they had seen something they had not. Below `md` the
    sheet opening is what clears it (see `AgentView`).
  */
  useEffect(() => {
    const el = titleRef.current;
    if (el === null || unseen === 0 || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) markSeen();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [unseen, markSeen]);

  // "4 min ago" moves on its own, but only while there is a time to show.
  const [now, setNow] = useState(() => Date.now());
  const anyTimed = memory.rows.some((r) => r.arrivedAt !== null);
  useEffect(() => {
    if (!anyTimed) return;
    const id = setInterval(() => setNow(Date.now()), AGO_TICK_MS);
    return () => clearInterval(id);
  }, [anyTimed]);

  /*
    A forgotten row leaves the list once its receipt is gone — when the Undo
    offer runs out, AND when another receipt replaces it (one receipt at a
    time). Only a successful Undo ("restored") keeps it.
  */
  const current = receipt.receipt;
  const lastForgotten = useRef<string | null>(null);
  useEffect(() => {
    if (current?.kind === 'restored') {
      lastForgotten.current = null;
      return;
    }
    const holding =
      current !== null && (current.kind === 'forgotten' || current.kind === 'undo-failed')
        ? current.row.id
        : null;
    const prev = lastForgotten.current;
    if (prev !== null && prev !== holding) removeRow(prev);
    lastForgotten.current = holding;
  }, [current, removeRow]);

  /*
    Where focus goes once a Fix or a Forget saves is the dialogs' job
    (`outcomeLine`, TASK-644): the button it was on is gone — re-keyed to the
    fixed row's new id, or replaced by the receipt — so it lands on the
    receipt's outcome line, with Undo the next Tab stop. There is only ever one
    receipt in this block, so the hook's one outcome line is the one.
  */

  const summary = memory.status === 'loading'
    ? LEARNED_STATUS_LOADING
    : memory.status === 'read-failed'
      ? LEARNED_STATUS_READ_FAILED
      : memory.extraction === 'paused'
        ? LEARNED_STATUS_PAUSED
        : memory.pass === 'failed'
          ? LEARNED_STATUS_SAVE_FAILED
          : memory.pass === 'extracting'
            ? LEARNED_STATUS_READING
            : null;
  // Keep an open empty disclosure as a focus landing after the final Forget.
  if (memory.status === 'not-enabled' || (memory.rows.length === 0 && summary === null && !(open && receiptRowId !== null))) {
    if (!panel || memory.status === 'not-enabled') return null;
    return (
      <Section title={LEARNED_TITLE}>
        <Text role="meta">{LEARNED_NOTHING_NEW}</Text>
        {onSeeAll && (
          <Inline gap="none" justify="end">
            <Button type="button" intent="quiet" size="sm" onClick={onSeeAll}>
              {LEARNED_SEE_ALL}
            </Button>
          </Inline>
        )}
      </Section>
    );
  }

  return (
    <Section title={LEARNED_TITLE} titleHidden>
      {receipt.announcer}
      {/*
        The section's hidden title names the region, not the whole toggle with its count. The status
        line is the `note`: under the toggle, open or closed, and outside it, so it stays out of the toggle's name
        and is its own live region.
      */}
      <Disclosure
        open={open}
        onOpenChange={setOpen}
        summaryRef={titleRef}
        summary={
          <>
            <Text inline>{LEARNED_TITLE}</Text>
            {memory.status === 'ready' && <Text inline role="meta">{`· ${memory.rows.length}`}</Text>}
            {unseen > 0 && <StatusBadge tone="neutral">{learnedNewBadge(unseen)}</StatusBadge>}
          </>
        }
        note={<Text role="meta" live="polite">{summary ?? ''}</Text>}
      >
        <Stack gap="sm">
          <Text role="meta">{learnedHelper(agentName)}</Text>
          <Body
            memory={memory}
            expanded={expanded}
            onExpand={() => setExpanded(true)}
            onOpenModelKeys={onOpenModelKeys}
            renderRow={(r) => {
              const statement = r.row;
              if (
                current !== null &&
                (current.kind === 'forgotten' || current.kind === 'undo-failed') &&
                current.row.id === statement.id
              ) {
                // The row is gone: its receipt stands in its place, outside the list's rows.
                return {
                  receipt: (
                    <MemoryReceipt
                      receipt={current}
                      now={receipt.now}
                      landings={receipt.landings}
                      onUndo={(row) => void receipt.undo(row)}
                      onUndoFix={(fix) => void receipt.undoFix(fix)}
                    />
                  ),
                };
              }
              const mine = current !== null && receiptRowId === statement.id;
              const note =
                mine && (current.kind === 'restored' || current.kind === 'fix-undone')
                  ? current.kind === 'restored'
                    ? MEMORY_RESTORED
                    : MEMORY_FIX_UNDONE
                  : null;
              // A fix keeps its row (in its new form) and offers Undo under it.
              const below =
                mine && (current.kind === 'updated' || current.kind === 'fix-undo-failed') ? (
                  <MemoryReceipt
                    receipt={current}
                    now={receipt.now}
                    landings={receipt.landings}
                    onUndo={(row) => void receipt.undo(row)}
                    onUndoFix={(fix) => void receipt.undoFix(fix)}
                  />
                ) : null;
              return {
                row: (
                  <LearnedLine
                    key={statement.id}
                    learned={r}
                    titleRef={receipt.rowRef(statement.id)}
                    now={now}
                    note={note}
                    below={below}
                    source={
                      statement.sourceTurnId === undefined
                        ? undefined
                        : sourceOf(statement.sourceTurnId)
                    }
                    onJump={onJumpToSource}
                    change={
                      canManageAgent({ access })
                        ? { onFix: () => setFixTarget(statement), onForget: () => setForgetTarget(statement) }
                        : undefined
                    }
                  />
                ),
              };
            }}
          />
          {onSeeAll && (
            <Inline gap="none" justify="end">
              <Button type="button" intent="quiet" size="sm" onClick={onSeeAll}>
                {LEARNED_SEE_ALL}
              </Button>
            </Inline>
          )}
        </Stack>
      </Disclosure>
      <MemoryFixDialog
        target={fixTarget}
        agentId={agentId}
        visibility={visibility}
        outcomeLine={receipt.landings.outcomeLine}
        onClose={() => setFixTarget(null)}
        onSaved={(reason, { id, value }) => {
          if (fixTarget !== null) {
            // Through the shared ledger, so the memories under an answer show it too.
            recordFix({ row: fixTarget, id, value }, reason);
            setReceiptRowId(id);
            receipt.updated({ row: fixTarget, id, value });
          }
          setFixTarget(null);
        }}
      />
      <MemoryForgetDialog
        target={forgetTarget}
        agentId={agentId}
        visibility={visibility}
        outcomeLine={receipt.landings.outcomeLine}
        onClose={() => setForgetTarget(null)}
        onForgotten={(row) => {
          // Kept listed so its receipt can stand in its place.
          pin(row.id);
          setReceiptRowId(row.id);
          setForgetTarget(null);
          receipt.forgotten(row);
        }}
      />
    </Section>
  );
}

function Body({
  memory,
  expanded,
  onExpand,
  onOpenModelKeys,
  renderRow,
}: {
  memory: ConversationMemory;
  expanded: boolean;
  onExpand: () => void;
  onOpenModelKeys: (() => void) | undefined;
  renderRow: (r: LearnedRow) => { row: React.ReactElement } | { receipt: React.ReactNode };
}) {
  if (memory.status === 'not-enabled') return <Text role="meta">{LEARNED_NOT_ENABLED}</Text>;
  if (memory.status === 'loading') return <Text role="meta">{LEARNED_LOADING}</Text>;
  if (memory.status === 'read-failed') {
    return (
      <Stack gap="sm" align="start">
        <Text role="meta">{LEARNED_READ_FAILED}</Text>
        <Button type="button" intent="secondary" size="sm" onClick={memory.retry}>
          {LEARNED_READ_FAILED_ACTION}
        </Button>
      </Stack>
    );
  }

  const { rows } = memory;
  const paused = memory.extraction === 'paused';
  const extracting = !paused && memory.pass === 'extracting';
  const failed = !paused && memory.pass === 'failed';
  const visible = expanded ? rows : rows.slice(0, LEARNED_ROW_CAP);
  const hidden = rows.length - visible.length;
  const hasLive = rows.some((r) => r.batch > 0);

  return (
    <>
      {paused && (
        <Stack gap="sm" align="start">
          <Text role="meta">{LEARNED_PAUSED}</Text>
          {onOpenModelKeys !== undefined && (
            <Button type="button" intent="secondary" size="sm" onClick={onOpenModelKeys}>
              {LEARNED_PAUSED_ACTION}
            </Button>
          )}
        </Stack>
      )}
      {extracting && (
        // No progress bar and no ETA — same rule as "Right now".
        <Text role="meta" working>{LEARNED_EXTRACTING}</Text>
      )}
      {failed && <Text role="meta">{LEARNED_SAVE_FAILED}</Text>}
      {rows.length === 0 && !paused && !extracting && !failed && (
        <Text role="meta">{LEARNED_NOTHING_NEW}</Text>
      )}
      {visible.length > 0 && (
        <Stack gap="md">
          {segments(visible, renderRow).map((seg, at, all) => {
            if ('receipt' in seg) return <Fragment key={seg.key}>{seg.receipt}</Fragment>;
            return (
              <Fragment key={seg.key}>
                {seg.batch === 0 && hasLive && (
                  // A group label: it names the list under it and is not one of its items.
                  <Text role="meta">{LEARNED_EARLIER}</Text>
                )}
                <List label={listLabel(seg, at, all, hasLive)}>{seg.rows}</List>
              </Fragment>
            );
          })}
        </Stack>
      )}
      {hidden > 0 && (
        <Inline>
          <Button type="button" intent="quiet" size="sm" onClick={onExpand}>
            {learnedMore(hidden)}
          </Button>
        </Inline>
      )}
    </>
  );
}

/**
 * The visible rows as drawn: runs of memories from one batch are one `List` (a new batch starts a new list, so the
 * batches stay apart), and a row replaced by its receipt is drawn on its own between them.
 */
type Segment =
  | { key: string; batch: number; rows: React.ReactElement[] }
  | { key: string; receipt: React.ReactNode };

/** A list's name; a second list of the same batch (a receipt sits between them) says it continues. */
function listLabel(seg: Extract<Segment, { rows: unknown }>, at: number, all: Segment[], hasLive: boolean): string {
  const base = seg.batch === 0 && hasLive ? LEARNED_EARLIER : LEARNED_TITLE;
  const before = all.slice(0, at).filter((s) => 'rows' in s && s.batch === seg.batch).length;
  return before === 0 ? base : `${base}, continued`;
}

function segments(
  visible: LearnedRow[],
  renderRow: (r: LearnedRow) => { row: React.ReactElement } | { receipt: React.ReactNode },
): Segment[] {
  const out: Segment[] = [];
  for (const r of visible) {
    const drawn = renderRow(r);
    if ('receipt' in drawn) {
      out.push({ key: `receipt:${r.row.id}`, receipt: drawn.receipt });
      continue;
    }
    const last = out[out.length - 1];
    if (last !== undefined && 'rows' in last && last.batch === r.batch) last.rows.push(drawn.row);
    else out.push({ key: `rows:${r.row.id}`, batch: r.batch, rows: [drawn.row] });
  }
  return out;
}

function LearnedLine({
  learned,
  titleRef,
  now,
  note,
  source,
  onJump,
  below,
  change,
}: {
  learned: LearnedRow;
  /** The row's words: where focus lands after an Undo (`useMemoryReceipt().rowRef`). */
  titleRef?: Ref<HTMLElement>;
  now: number;
  note: string | null;
  /** A receipt that belongs under the row (a fix's Undo). */
  below: React.ReactNode;
  /** The row's source turn, when that turn is in the thread on screen. */
  source: TurnSource | undefined;
  onJump: (turnId: string) => void;
  /** Left out for someone who can't change the agent's memory: the server would refuse them. */
  change: { onFix: () => void; onForget: () => void } | undefined;
}) {
  const { row, arrivedAt } = learned;
  const text = memoryStatementText(row);
  // A link only to a turn that is on screen (`source`): one that is not would jump nowhere.
  const turnId = row.sourceTurnId;
  // Hovering or focusing the source link previews (highlights) the message it came from. The package Button takes
  // no pointer or focus handlers, so they go on its element through a callback ref: attached when the element
  // mounts, removed when it goes (React 19 runs the returned cleanup).
  const sourceLink = useCallback(
    (el: HTMLButtonElement | null) => {
      if (el === null || turnId === undefined) return;
      const on = () => previewSource(turnId, true);
      const off = () => previewSource(turnId, false);
      el.addEventListener('mouseenter', on);
      el.addEventListener('mouseleave', off);
      el.addEventListener('focus', on);
      el.addEventListener('blur', off);
      return () => {
        el.removeEventListener('mouseenter', on);
        el.removeEventListener('mouseleave', off);
        el.removeEventListener('focus', on);
        el.removeEventListener('blur', off);
      };
    },
    [turnId],
  );
  return (
    <ListRow
      title={text}
      // The memory's own words are where focus lands after an Undo (TASK-651): script-focusable, so landing on them
      // reads the memory back.
      {...(titleRef !== undefined ? { titleRef } : {})}
      meta={
        <>
          {turnId !== undefined && source !== undefined && (
            <Button
              ref={sourceLink}
              type="button"
              intent="quiet"
              size="sm"
              aria-label={learnedSourceLabel(source.speaker, source.excerpt)}
              onClick={() => {
                previewSource(turnId, false);
                onJump(turnId);
              }}
            >
              {learnedSourceText(source.speaker)}
            </Button>
          )}
          {turnId !== undefined && source !== undefined && arrivedAt !== null && (
            <Text inline role="meta" spoken="">{' · '}</Text>
          )}
          {arrivedAt !== null && <Timestamp value={arrivedAt} now={new Date(now)} />}
          {/* Said out loud by the receipt's announcer, not here (TASK-651). */}
          {note !== null && <>{' '}{note}</>}
        </>
      }
      trailing={
        change !== undefined && (
          <>
            {/* Styled like GrantLine's Revoke, and never behind a ⋯ menu. */}
            <Button
              type="button"
              intent="quiet"
              size="sm"
              aria-label={memoryFixLabel(text)}
              onClick={change.onFix}
            >
              {MEMORY_FIX}
            </Button>
            <Button
              type="button"
              intent="quiet"
              size="sm"
              aria-label={memoryForgetLabel(text)}
              onClick={change.onForget}
            >
              {MEMORY_FORGET}
            </Button>
          </>
        )
      }
      {...(below !== null ? { below } : {})}
    />
  );
}

/**
 * One polite announcement per batch: "Learned 2 things from this chat."
 *
 * Mounted by `AgentView`, outside the rail, so it speaks while the mobile
 * rail sheet is shut. The region is mounted before it has anything to say (a
 * region inserted already holding its message is not reliably announced), and
 * the batch is its `sequence`, so two batches with the same sentence are still
 * two announcements.
 */
export function LearnedAnnouncer({
  announcement,
}: {
  announcement: { text: string; seq: number } | null;
}) {
  return (
    <Announcer sequence={announcement?.seq}>{announcement?.text ?? ''}</Announcer>
  );
}
