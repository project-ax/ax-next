import { useContext, useEffect, useRef, useState, type RefCallback, type RefObject } from 'react';
import { AsyncState, Card, CustomSection, DataTable, EmptyState, Form, formatTimestamp, IconButton, Inline, List, ListRow, Menu, MenuGroup, MenuItem, Notice, Section, Stack, StatusBadge, Switch, Text, TextField, Timestamp, type DataTableColumn } from '@project-ax/ui';
import { MoreHorizontal, Search } from 'lucide-react';
import { MemoryFixesContext } from '@/lib/use-conversation-memory';
import { useIsCompact } from '@/lib/use-compact';
import { PinnedReceipt } from '@/composites/PinnedReceipt';
import {
  workspaceApi,
  type AgentMemoryRead,
  type FactMemoryPage,
  type FactMemoryStatement,
} from '@/lib/workspace-api';
import { MemoryFixDialog, MemoryForgetDialog, useMemoryReceipt } from './MemoryCorrection';
import {
  LEARNED_STATUS_PAUSED,
  MEMORY_CLOSURE_BADGE,
  MEMORY_FIX,
  MEMORY_FORGET,
  MEMORY_OVERRIDDEN_NOTE,
  MEMORY_PERSONAL_NOTICE,
  MEMORY_REPLACED_BY_UNKNOWN,
  MEMORY_TEAM_NOTICE,
  MEMORY_KIND_FACT,
  MEMORY_SHARED_BADGE,
  MEMORY_SHARED_BADGE_HINT,
  MEMORY_KIND_PREFERENCE,
  memoryListFooter,
  memoryReplacedBy,
  memorySubjectText,
  memorySlotText,
} from './memory-copy';

export interface MemorySurfaceProps {
  agentId: string;
  agentName: string;
  memory: AgentMemoryRead;
  onCount?: (count: number | null) => void;
}

/**
 * The memories list, or nothing at all on a deployment without facts memory.
 *
 * The rules editor used to sit on top of this — and was the WHOLE surface
 * without facts memory. It moved to the settings page's Instructions section
 * (TASK-888), so a deployment with no facts memory now has no list to draw
 * here; callers say so in their own words rather than this drawing an empty
 * frame.
 */
export function MemorySurface(props: MemorySurfaceProps) {
  return props.memory.factsAvailable === true ? (
    <FactsMemory key={props.agentId} {...props} />
  ) : null;
}

type ReadState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; data: FactMemoryPage };

/**
 * The row's TYPE label. `kind` wins when the engine classified it; otherwise
 * we say who saved it rather than claim "Unclassified" — a word that reads as
 * a judgment about the memory rather than an honest gap in our own metadata
 * (TASK-526, card item 1).
 */
function kindLabel(row: FactMemoryStatement): string {
  if (row.kind === 'opinion') return MEMORY_KIND_PREFERENCE;
  if (row.kind === 'world' || row.kind === 'experience' || row.kind === 'observation') return MEMORY_KIND_FACT;
  if (row.savedBy === 'person') return 'Saved by a person';
  if (row.savedBy === 'agent') return 'Agent note';
  return 'Older memory';
}

function KindBadge({ row }: { row: FactMemoryStatement }) {
  return <StatusBadge tone={row.kind === 'opinion' ? 'info' : 'neutral'} size="sm">{kindLabel(row)}</StatusBadge>;
}

/** Marks a memory learned in a shared conversation; absent for private ones. */
function SharedBadge({ row }: { row: FactMemoryStatement }) {
  if (row.audience !== 'shared') return null;
  return (
    <>
      <StatusBadge tone="neutral" size="sm">{MEMORY_SHARED_BADGE}</StatusBadge>
      {/* Always in the accessibility tree (the old `title` was too): the privacy hint is not hover-only. */}
      <Text inline visuallyHidden>{MEMORY_SHARED_BADGE_HINT}</Text>
    </>
  );
}

/** The kind badge, with the Shared badge beside it when the memory is shared. */
function RowBadges({ row }: { row: FactMemoryStatement }) {
  return <Inline gap="xs" wrap><KindBadge row={row} /><SharedBadge row={row} /></Inline>;
}

/**
 * A row is CURRENT — active, editable, forgettable — iff it has no `until`
 * AND a higher-provenance row does not outrank it. `overridden` marks the
 * second case: an active row a history read still returns, but the engine's
 * own active read would hide (TASK-526, card item 8).
 */
function isCurrent(row: FactMemoryStatement): boolean {
  return row.until === undefined && row.closure !== 'overridden';
}

function DegradedNotice() {
  return <Notice tone="info">Some search features are unavailable. Results may be incomplete.</Notice>;
}

function ExtractionPausedNotice() {
  return (
    <Notice tone="info" title={LEARNED_STATUS_PAUSED}>
      We&apos;re not picking up anything new from your conversations right now, because
      this workspace doesn&apos;t have an OpenRouter key yet. An admin can add one under
      Admin → AI model keys, and memory starts again with the next conversation.
      Anything already saved here still works.
    </Notice>
  );
}

function ClosureNote({
  row,
  page,
}: {
  row: FactMemoryStatement;
  page: FactMemoryPage;
}) {
  if (row.closure === 'overridden') {
    // No `until` on this row — it is still active. Must render anyway: the
    // badge is the only thing on screen that says this row is not the one in
    // effect (TASK-526, card item 8).
    return (
      <Text role="meta" inline>
        <StatusBadge tone="neutral">{MEMORY_CLOSURE_BADGE.overridden}</StatusBadge>
        {MEMORY_OVERRIDDEN_NOTE}
      </Text>
    );
  }
  if (row.until === undefined) return null;
  const replacement =
    row.closure === 'replaced' && row.closedBy !== undefined
      ? page.statements.find((s) => s.id === row.closedBy)
      : undefined;
  return (
    <Text role="meta" inline>
      <StatusBadge tone="neutral">
        {row.closure === 'forgotten' || row.closure === 'retracted'
          ? MEMORY_CLOSURE_BADGE[row.closure]
          : MEMORY_CLOSURE_BADGE.replaced}
      </StatusBadge>{' '}
      {row.until.slice(0, 10)}
      {row.closure === 'replaced' &&
        (replacement !== undefined
          ? memoryReplacedBy(replacement.value)
          : MEMORY_REPLACED_BY_UNKNOWN)}
    </Text>
  );
}

function FactsMemory({ agentId, agentName, memory, onCount }: MemorySurfaceProps) {
  const visibility =
    memory.factsVisibility === 'team' || memory.factsVisibility === 'personal'
      ? memory.factsVisibility
      : undefined;
  const shared = useContext(MemoryFixesContext);
  const forgottenRef = useRef<FactMemoryStatement | null>(null);
  const [refresh, setRefresh] = useState(0);
  const bump = () => setRefresh((n) => n + 1);
  const [fixTarget, setFixTarget] = useState<FactMemoryStatement | null>(null);
  const [forgetTarget, setForgetTarget] = useState<FactMemoryStatement | null>(null);
  const extractionPaused = memory.factsExtraction === 'paused';
  // A save re-reads the list, so the button that opened the dialog is gone;
  // focus lands on the receipt pinned at the bottom instead (TASK-644): the
  // dialogs' `outcomeLine`. The list's "Memories" heading:
  const titleRef = useRef<HTMLHeadingElement>(null);
  /*
    When that receipt goes with focus in it (TASK-651): an Undo re-reads the
    list, so focus waits on the Memories heading and moves to the row once it
    is drawn; a receipt that runs out lands on the row, or on the heading when
    the row was forgotten.
  */
  const receipt = useMemoryReceipt(agentId, () => {
    if (forgottenRef.current !== null) shared?.undoForget?.(forgottenRef.current);
    forgottenRef.current = null;
    bump();
  }, { ...(shared ? { onFixUndone: shared.undoFix } : {}), heading: titleRef });

  return (
    <Stack gap="xl">
      {receipt.announcer}
      {extractionPaused && <ExtractionPausedNotice />}
      {visibility === 'team' && (
        <Notice tone="info">{MEMORY_TEAM_NOTICE}</Notice>
      )}
      {visibility === 'personal' && (
        <Notice tone="info">{MEMORY_PERSONAL_NOTICE}</Notice>
      )}
      <MemoriesManager
        agentId={agentId}
        agentName={agentName}
        refresh={refresh}
        extractionPaused={extractionPaused}
        onFix={setFixTarget}
        onForget={setForgetTarget}
        titleRef={titleRef}
        rowRef={receipt.rowRef}
        {...(onCount ? { onCount } : {})}
      />
      {receipt.element !== null && (
        <CustomSection reason="The memory Undo receipt stays in view at the bottom of the scrolling list, and no package part pins arbitrary content in the scroll flow (SaveBar pins only its own save actions).">
          <PinnedReceipt>{receipt.element}</PinnedReceipt>
        </CustomSection>
      )}
      <MemoryFixDialog
        target={fixTarget}
        agentId={agentId}
        visibility={visibility}
        outcomeLine={receipt.landings.outcomeLine}
        onClose={() => setFixTarget(null)}
        onSaved={(reason, saved) => {
          forgottenRef.current = null;
          if (fixTarget !== null) {
            const fix = { row: fixTarget, ...saved };
            shared?.recordFix(fix, reason);
            receipt.updated(fix);
          }
          setFixTarget(null);
          bump();
        }}
      />
      <MemoryForgetDialog
        target={forgetTarget}
        agentId={agentId}
        visibility={visibility}
        outcomeLine={receipt.landings.outcomeLine}
        onClose={() => setForgetTarget(null)}
        onForgotten={(row) => {
          setForgetTarget(null);
          forgottenRef.current = row;
          shared?.recordForget?.(row);
          receipt.forgotten(row);
          bump();
        }}
      />
    </Stack>
  );
}

function NotedDate({ when }: { when: string }) {
  if (formatTimestamp(when) === null) return 'Unknown date';
  return <Timestamp value={when} />;
}

function MemoryActions({ row, onFix, onForget }: {
  row: FactMemoryStatement;
  onFix: (row: FactMemoryStatement) => void;
  onForget: (row: FactMemoryStatement) => void;
}) {
  // Menu runs the choice once it has closed and focus is back on the trigger, so Cancel in the dialog returns here.
  // The group is named by the memory it acts on (the items used to carry that in their own labels).
  return (
    <Menu trigger={<IconButton icon={MoreHorizontal} label={`Memory actions: ${row.value}`} intent="quiet" />}>
      <MenuGroup label={row.value}>
        <MenuItem onSelect={() => onFix(row)}>{MEMORY_FIX}</MenuItem>
        <MenuItem onSelect={() => onForget(row)}>{MEMORY_FORGET}</MenuItem>
      </MenuGroup>
    </Menu>
  );
}

function MemoriesManager({ agentId, agentName, refresh, extractionPaused = false, onFix, onForget, titleRef, rowRef, onCount }: {
  agentId: string;
  refresh: number;
  agentName: string;
  extractionPaused?: boolean;
  onFix: (row: FactMemoryStatement) => void;
  onForget: (row: FactMemoryStatement) => void;
  /** The "Memories" heading: where focus waits after an Undo while the list re-reads (TASK-651). */
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** `useMemoryReceipt().rowRef`: a current row's words, where focus lands after an Undo. */
  rowRef: (id: string) => RefCallback<HTMLElement>;
  onCount?: (count: number | null) => void;
}) {
  const compact = useIsCompact();
  const shared = useContext(MemoryFixesContext);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState(false);
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<ReadState>({ status: 'loading' });
  const request = useRef(0);
  const fixes = shared?.fixes;
  const forgotten = shared?.forgotten;

  useEffect(() => {
    let cancelled = false;
    const sequence = ++request.current;
    setState({ status: 'loading' });
    workspaceApi.recallMemory(agentId, { ...(query ? { query } : {}), history }).then(
      (data) => {
        if (!cancelled && sequence === request.current) setState({ status: 'ready', data });
      },
      () => {
        if (!cancelled && sequence === request.current) setState({ status: 'failed' });
      },
    );
    return () => { cancelled = true; };
  }, [agentId, query, history, refresh, tick, fixes, forgotten]);

  // Keep the engine's ordering, particularly its relevance ranking in search.
  const rows = state.status === 'ready' ? state.data.statements : [];
  const count = state.status === 'ready' && query === '' ? rows.filter(isCurrent).length : null;
  useEffect(() => { if (query === '') onCount?.(count); }, [count, onCount, query]);

  function statement(row: FactMemoryStatement) {
    const current = isCurrent(row);
    return (
      <Stack gap="xs">
        {/* No `wrap`: the table's grow column wraps anywhere, inherited. */}
        <Text {...(current ? { landing: true, ref: rowRef(row.id) } : {})}>
          <Text role="meta" inline>{`${memorySubjectText(row)} — ${memorySlotText(row)}:`}</Text>{' '}
          {/*
            A memory fixed with "It was never right" reads struck through: it was a mistake, not something that used
            to be true. The Retracted badge beside it is what a screen reader hears.
          */}
          {row.closure === 'retracted' ? <s>{row.value}</s> : <Text inline>{row.value}</Text>}
        </Text>
        {!current && state.status === 'ready' && <ClosureNote row={row} page={state.data} />}
      </Stack>
    );
  }

  const columns: DataTableColumn<FactMemoryStatement>[] = [
    { key: 'kind', header: 'Kind', cell: (row) => <RowBadges row={row} /> },
    { key: 'statement', header: `What ${agentName} remembers`, grow: true, cell: (row) => statement(row) },
    { key: 'noted', header: 'Noted', cell: (row) => <NotedDate when={row.when} /> },
    {
      key: 'actions',
      header: 'Actions',
      hideHeader: true,
      cell: (row) => isCurrent(row) && <MemoryActions row={row} onFix={onFix} onForget={onForget} />,
    },
  ];

  return (
    <Section title="Memories" titleRef={titleRef}>
      <Form onSubmit={() => {
        setQuery(draft.trim());
        setTick((t) => t + 1);
      }}>
        <TextField type="search" id="memory-search" label="Search memories" hideLabel placeholder="Search memories"
          value={draft} action={{ label: 'Search', icon: Search, type: 'submit' }}
          onChange={(value) => {
            setDraft(value);
            if (value.trim() === '') setQuery('');
          }} />
        <Switch label="Show replaced memories" checked={history} onChange={setHistory} />
      </Form>
      {state.status === 'loading' && <AsyncState status="loading" skeleton="rows" loadingLabel="Loading memories" />}
      {state.status === 'failed' && (
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel="Loading memories"
          error={{ message: 'We could not read these memories.', onRetry: () => setTick((t) => t + 1) }}
        />
      )}
      {state.status === 'ready' && <>
        {state.data.degraded.length > 0 && <DegradedNotice />}
        {rows.length === 0 ? (
          query ? (
            <EmptyState title="No memories match that." description="Try a different word or phrase." />
          ) : extractionPaused ? (
            <EmptyState title="No memories yet." />
          ) : (
            <EmptyState
              title="No memories yet."
              description="Notes we remember from your conversations will appear here."
            />
          )
        ) : compact ? (
          <List label="Memories">
            {rows.map((row) => (
              <ListRow
                key={row.id}
                title={`${memorySubjectText(row)} — ${memorySlotText(row)}: ${row.value}`}
                {...(isCurrent(row)
                  ? { titleRef: rowRef(row.id), trailing: <MemoryActions row={row} onFix={onFix} onForget={onForget} /> }
                  : {})}
                meta={<>Noted <NotedDate when={row.when} /></>}
                below={
                  <Stack gap="xs">
                    <RowBadges row={row} />
                    {!isCurrent(row) && state.status === 'ready' && <ClosureNote row={row} page={state.data} />}
                  </Stack>
                }
              />
            ))}
          </List>
        ) : (
          <Card flush>
            <DataTable
              caption="Facts"
              hideCaption
              columns={columns}
              rows={rows}
              rowKey={(row) => row.id}
              loading={false}
              loadingLabel="Loading facts…"
              error={null}
              empty={{ title: 'No memories yet.' }}
            />
          </Card>
        )}
        {query && rows.length > 0 && <Text role="meta">Best matches first.</Text>}
        {count !== null && <Text role="meta">{memoryListFooter(count)}</Text>}
        {rows.length === 40 && <Text role="meta">Showing 40 memories. Use search to find more.</Text>}
      </>}
    </Section>
  );
}
