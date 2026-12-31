/**
 * What an agent remembers: a few topics that each open into a page of their own, or one short list while there is little.
 * A search finds the rest, and what no page lists.
 */
import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { Announcer, AsyncState, Button, Disclosure, EmptyState, Form, List, ListPage, ListRow, Notice, Stack, Text, TextField, Timestamp } from '@project-ax/ui';
import { Search } from 'lucide-react';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { focusFirstWhenReady, keyboardIsClaimed } from '@/lib/focus-when-ready';
import { isShort, lineKey, placesIn } from '@/lib/memory-pages';
import { personLabel } from '@/lib/sharing-copy';
import type { MemoryPagesRead } from '@/lib/use-memory-pages';
import { workspaceApi, type FactMemoryPage } from '@/lib/workspace-api';
import type { AgentMemoryRead, MemoryPages, WorkspaceAgent } from '@/lib/workspace-types';
import { LineFold, LineList, memoryLine, MemoryLines, MemoryNotHere, sentenceLine, thingIsHere, toldLines } from './MemoryLines';
import {
  MEMORY_FOUND,
  MEMORY_LEFT_OUT,
  MEMORY_NOT_BROUGHT_BACK,
  MEMORY_NOT_READ,
  MEMORY_NOTHING_YET,
  MEMORY_PAGE_TITLE,
  MEMORY_RECENTLY_FORGOTTEN,
  MEMORY_SEARCH,
  MEMORY_SEARCH_DEGRADED,
  MEMORY_SEARCHING,
  MEMORY_TOPICS,
  MEMORY_UNDO,
  MEMORY_WITHOUT_WORDS,
  memoryAll,
  memoryCantSort,
  memoryEverythingAbout,
  memoryFoundCount,
  memoryJustTell,
  memoryMore,
  memoryNotFound,
  memoryNothingToShow,
  memoryNothingYetHelper,
  memoryNotSorted,
  memoryPaused,
  memoryRecentlyForgottenHelper,
  memorySearchLabel,
  memorySharedBy,
  memorySorting,
  memoryStillUnsorted,
  memoryTold,
  memoryUndoLabel,
} from './memory-copy';
import { named } from './memory-focus';
import { clip, memoryText } from './memory-text';

type Topic = MemoryPages['topics'][number];

interface MemoryViewProps {
  agent: WorkspaceAgent;
  memory: AgentMemoryRead;
  read: MemoryPagesRead;
  onTopic: (topic: string) => void;
}

/** On a page of its own, for somebody the agent is only shared with. */
export function MemoryPage({ onBack, ...view }: MemoryViewProps & { onBack: () => void }): ReactElement {
  return (
    <ListPage title={MEMORY_PAGE_TITLE} back={{ label: view.agent.name, onBack }}>
      <MemoryOverview {...view} />
    </ListPage>
  );
}

export function MemoryOverview({ agent, memory, read, onTopic }: MemoryViewProps): ReactElement {
  const { pages, failed } = read;
  const search = useRef<HTMLInputElement>(null);
  if (pages === null) return <MemoryNotHere agentName={agent.name} read={read} />;

  const { topics, total, canChange } = pages;
  const isList = isShort(pages);
  // Nobody answers any more, and there is nothing on screen that was true a moment ago.
  const isUnknown = failed && topics.length === 0;
  const waiting = whatWaits(agent.name, pages);
  const quiet = [!isList && MEMORY_LEFT_OUT, canChange && memoryJustTell(agent.name)].filter(Boolean).join(' ');
  const forgotten = <RecentlyForgotten agentName={agent.name} read={read} forgotten={pages.forgotten} search={search} />;
  return (
    <MemoryLines agentName={agent.name} read={read} pages={pages} landing={search}>
      <Stack gap="md">
        {pages.shared && (
          <Text role="meta">{memorySharedBy(agent.name, canChange, agent.sharedBy ? personLabel(agent.sharedBy) : null)}</Text>
        )}
        {memory.factsExtraction === 'paused' && <Notice tone="info">{memoryPaused(agent.name)}</Notice>}
        {total === 0 && !isUnknown ? (
          <>
            <EmptyState title={MEMORY_NOTHING_YET} description={memoryNothingYetHelper(agent.name)} />
            {forgotten}
          </>
        ) : (
          <MemorySearch agent={agent} read={read} pages={pages} canForgetThings={!isList} field={search}>
            {isUnknown && <MemoryNotHere agentName={agent.name} read={read} />}
            {topics.length > 0 && (isList ? <ShortList agentName={agent.name} topics={topics} /> : <Topics read={read} topics={topics} onTopic={onTopic} />)}
            {waiting !== null && !isUnknown && <Text role="meta">{waiting}</Text>}
            {quiet !== '' && <Text role="meta">{quiet}</Text>}
            {forgotten}
          </MemorySearch>
        )}
      </Stack>
    </MemoryLines>
  );
}

/** Why there are no topics, or what they don't have yet. */
function whatWaits(agentName: string, { topics, sorting, unsorted }: MemoryPages): string | null {
  if (topics.length > 0) return unsorted === 0 ? null : memoryStillUnsorted(unsorted);
  if (sorting === 'working') return memorySorting(agentName);
  if (unsorted === 0) return memoryNothingToShow(agentName);
  return sorting === 'stopped' ? memoryCantSort(agentName) : memoryNotSorted(agentName);
}

function ShortList({ agentName, topics }: { agentName: string; topics: readonly Topic[] }) {
  const things = topics.flatMap((topic) => topic.things);
  return (
    <>
      <LineList label={memoryAll(agentName)} lines={things.flatMap(({ sentences }) => sentences.map((sentence) => sentenceLine(sentence)))} />
      <LineFold summary={memoryMore} lines={things.flatMap(({ more }) => more.map((one) => memoryLine(one)))} />
      <LineFold summary={memoryTold(agentName)} lines={topics.flatMap(({ told }) => toldLines(told))} />
    </>
  );
}

function Topics({ read, topics, onTopic }: { read: MemoryPagesRead; topics: readonly Topic[]; onTopic: (topic: string) => void }) {
  return (
    <List label={MEMORY_TOPICS}>
      {topics.map((topic) => (
        <ListRow
          key={topic.id}
          title={topic.name}
          description={whatIsIn(topic.things.filter((thing) => thingIsHere(read, thing)))}
          onOpen={() => {
            onTopic(topic.id);
            focusFirstWhenReady([named('h1', topic.name)]);
          }}
        />
      ))}
    </List>
  );
}

const MOST_NAMES = 4;
const LINE = 60;

/** The names of the things that the most is known about, the finished ones last. As many as fit, and one at least. */
function whatIsIn(things: Topic['things']): string {
  const size = (thing: Topic['things'][number]) => thing.sentences.reduce((sum, { memories }) => sum + memories.length, 0);
  const [first = '', ...others] = [...things]
    .sort((a, b) => Number(a.over) - Number(b.over) || size(b) - size(a))
    .slice(0, MOST_NAMES)
    .map(({ name }) => name);
  let line = first;
  for (const name of others) {
    if (`${line}, ${name}`.length > LINE) break;
    line = `${line}, ${name}`;
  }
  return line;
}

const MOST_FOUND = 20;

/** The field, and under it what it found. While nothing is searched for, `children`. */
function MemorySearch({ agent, read, pages, canForgetThings, field, children }: {
  agent: WorkspaceAgent;
  read: MemoryPagesRead;
  pages: MemoryPages;
  canForgetThings: boolean;
  field: RefObject<HTMLInputElement | null>;
  children: ReactNode;
}) {
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState<{ query: string; nth: number; answer: FactMemoryPage | 'waiting' | 'failed' } | null>(null);
  const latest = useRef(0);

  /** Only when somebody asks: each search costs a model and a ranking. */
  function find(query: string) {
    const nth = (latest.current += 1);
    // What was changed a moment ago can't be seen any more.
    read.leave();
    if (query === '') return setAsked(null);
    setAsked({ query, nth, answer: 'waiting' });
    const show = (answer: FactMemoryPage | 'failed') => {
      if (nth !== latest.current) return;
      if (answer !== 'failed') read.found(answer.statements);
      setAsked({ query, nth, answer });
    };
    workspaceApi.recallMemory(agent.id, { query }).then(show, () => show('failed'));
  }

  const label = memorySearchLabel(agent.name);
  const answer = asked === null || typeof asked.answer === 'string' ? null : asked.answer;
  return (
    <>
      <Form onSubmit={() => find(typed.trim())}>
        <TextField
          ref={field}
          type="search"
          label={label}
          hideLabel
          placeholder={label}
          value={typed}
          action={{ label: MEMORY_SEARCH, icon: Search, type: 'submit' }}
          onChange={(value) => {
            setTyped(value);
            if (value.trim() === '' && asked !== null) find('');
          }}
        />
      </Form>
      <Announcer>{answer === null ? '' : memoryFoundCount(shownOf(answer).length)}</Announcer>
      {asked === null ? (
        children
      ) : answer === null ? (
        <AsyncState
          status={asked.answer === 'failed' ? 'error' : 'loading'}
          skeleton="rows"
          loadingLabel={MEMORY_SEARCHING}
          error={{ message: MEMORY_NOT_READ, onRetry: () => find(asked.query) }}
        />
      ) : (
        <Found agentName={agent.name} query={asked.query} answer={answer} read={read} pages={pages} canForgetThings={canForgetThings}>
          <RecentlyForgotten
            agentName={agent.name}
            read={read}
            forgotten={pages.forgotten}
            search={field}
            // It may be what was looked for. Not when something else is by now, or nothing.
            onBack={() => asked.nth === latest.current && find(asked.query)}
          />
        </Found>
      )}
    </>
  );
}

const shownOf = ({ statements }: FactMemoryPage) => statements.slice(0, MOST_FOUND);

/** What was found. When there is nothing, `children`: it may be there. */
function Found({ agentName, query, answer, read, pages, canForgetThings, children }: {
  agentName: string;
  query: string;
  answer: FactMemoryPage;
  read: MemoryPagesRead;
  pages: MemoryPages;
  canForgetThings: boolean;
  children: ReactNode;
}) {
  const places = placesIn(pages);
  const lines = shownOf(answer).map((memory) => {
    const { topic, thing } = places.get(memory.id) ?? {};
    // Everything about a thing goes from here too, and then it is this row that says so.
    return memoryLine(memory, { topic, whole: canForgetThings && thing ? { ...thing, key: lineKey([memory]) } : undefined });
  });
  const hasNone = lines.every(({ memories }) => read.at(memories) === 'gone');
  return (
    <>
      {answer.degraded.length > 0 && <Notice tone="info">{MEMORY_SEARCH_DEGRADED}</Notice>}
      {hasNone ? (
        <>
          <Text role="meta">{memoryNotFound(agentName, query)}</Text>
          {children}
        </>
      ) : (
        <LineList label={MEMORY_FOUND} lines={lines} />
      )}
    </>
  );
}

type Forgotten = MemoryPages['forgotten'][number];

function wordsOf({ thing, text, memory }: Forgotten): string {
  if (thing !== undefined) return memoryEverythingAbout(thing);
  if (text !== undefined) return clip(text);
  return memory === undefined ? MEMORY_WITHOUT_WORDS : clip(memoryText(memory));
}

function RecentlyForgotten({ agentName, read, forgotten, search, onBack }: {
  agentName: string;
  read: MemoryPagesRead;
  forgotten: readonly Forgotten[];
  search: RefObject<HTMLInputElement | null>;
  /** One of them is there again. */
  onBack?: () => unknown;
}) {
  const summary = useRef<HTMLButtonElement>(null);
  if (forgotten.length === 0) return null;
  return (
    <Disclosure summary={MEMORY_RECENTLY_FORGOTTEN} summaryRef={summary}>
      <Stack gap="sm">
        <Text role="meta">{memoryRecentlyForgottenHelper(agentName)}</Text>
        <List label={MEMORY_RECENTLY_FORGOTTEN}>
          {forgotten.map((one) => (
            <ForgottenOne
              key={one.ids[0]}
              one={one}
              read={read}
              onBack={() => {
                onBack?.();
                focusAfterRemoval(() => summary.current, () => search.current);
              }}
            />
          ))}
        </List>
      </Stack>
    </Disclosure>
  );
}

function ForgottenOne({ one, read, onBack }: { one: Forgotten; read: MemoryPagesRead; onBack: () => void }) {
  const [undo, setUndo] = useState<'offered' | 'working' | 'failed'>('offered');
  const button = useRef<HTMLButtonElement>(null);
  const words = wordsOf(one);
  async function bringBack() {
    setUndo('working');
    try {
      await read.bringBack(one.ids);
      setUndo('offered');
      onBack();
    } catch {
      setUndo('failed');
      if (!keyboardIsClaimed(document)) button.current?.focus();
    }
  }
  return (
    <ListRow
      title={words}
      meta={<Timestamp value={one.at} />}
      trailing={
        <Button ref={button} intent="quiet" size="sm" aria-label={memoryUndoLabel(words)} busy={undo === 'working'} onClick={() => void bringBack()}>
          {MEMORY_UNDO}
        </Button>
      }
      {...(undo === 'failed' && { below: <Notice tone="danger">{MEMORY_NOT_BROUGHT_BACK}</Notice> })}
    />
  );
}
