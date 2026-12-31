import { useContext, useEffect, useRef, useState, type RefCallback, type RefObject } from 'react';
import { AsyncState, Card, CustomSection, DataTable, EmptyState, Form, formatTimestamp, IconButton, Inline, List, ListRow, Menu, MenuGroup, MenuItem, Notice, Section, Stack, StatusBadge, Text, TextField, Timestamp, type DataTableColumn } from '@project-ax/ui';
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
  MEMORY_FIX,
  MEMORY_FORGET,
  MEMORY_PERSONAL_NOTICE,
  MEMORY_TEAM_NOTICE,
  MEMORY_KIND_FACT,
  MEMORY_SHARED_BADGE,
  MEMORY_SHARED_BADGE_HINT,
  MEMORY_KIND_PREFERENCE,
  memoryListFooter,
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
        onSaved={(fix) => {
          forgottenRef.current = null;
          shared?.recordFix(fix);
          receipt.updated(fix);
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
  /** `useMemoryReceipt().rowRef`: a row's words, where focus lands after an Undo. */
  rowRef: (id: string) => RefCallback<HTMLElement>;
  onCount?: (count: number | null) => void;
}) {
  const compact = useIsCompact();
  const shared = useContext(MemoryFixesContext);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<ReadState>({ status: 'loading' });
  const request = useRef(0);
  const fixes = shared?.fixes;
  const forgotten = shared?.forgotten;

  useEffect(() => {
    let cancelled = false;
    const sequence = ++request.current;
    setState({ status: 'loading' });
    workspaceApi.recallMemory(agentId, query ? { query } : {}).then(
      (data) => {
        if (!cancelled && sequence === request.current) setState({ status: 'ready', data });
      },
      () => {
        if (!cancelled && sequence === request.current) setState({ status: 'failed' });
      },
    );
    return () => { cancelled = true; };
  }, [agentId, query, refresh, tick, fixes, forgotten]);

  // Keep the engine's ordering, particularly its relevance ranking in search.
  const rows = state.status === 'ready' ? state.data.statements : [];
  const count = state.status === 'ready' && query === '' ? rows.length : null;
  useEffect(() => { if (query === '') onCount?.(count); }, [count, onCount, query]);

  function statement(row: FactMemoryStatement) {
    return (
      // No `wrap`: the table's grow column wraps anywhere, inherited.
      <Text landing ref={rowRef(row.id)}>
        <Text role="meta" inline>{`${memorySubjectText(row)} — ${memorySlotText(row)}:`}</Text>{' '}
        <Text inline>{row.value}</Text>
      </Text>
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
      cell: (row) => <MemoryActions row={row} onFix={onFix} onForget={onForget} />,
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
                titleRef={rowRef(row.id)}
                trailing={<MemoryActions row={row} onFix={onFix} onForget={onForget} />}
                meta={<>Noted <NotedDate when={row.when} /></>}
                below={<RowBadges row={row} />}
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
