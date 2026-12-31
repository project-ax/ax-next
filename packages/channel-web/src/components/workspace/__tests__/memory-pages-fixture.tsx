/** The Memory pages with the hook behind them, as `AgentView` puts them together, and a made-up company to fill them. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { useFixLedger } from '@/lib/use-conversation-memory';
import { useMemoryPages } from '@/lib/use-memory-pages';
import type { AgentMemoryRead, FactMemoryStatement, MemoryPages, PageMemory, WorkspaceAgent } from '@/lib/workspace-types';
import { beforeNoon } from '@/test-utils/time';
import { MemoryOverview, MemoryPage } from '../MemoryPage';
import { MemoryTopicPage } from '../MemoryTopicPage';

type Topic = MemoryPages['topics'][number];
type Thing = Topic['things'][number];

export const daysAgo = (n: number) => beforeNoon(n * 24 * 60 * 60 * 1000);
/** One memory, of two days before the frozen clock. */
export const row = (id: string, value: string, over: Partial<PageMemory> = {}): PageMemory => ({
  id,
  aboutText: 'Fellside',
  relation: 'note',
  value,
  when: daysAgo(2),
  ...over,
});
export const found = (memory: PageMemory): FactMemoryStatement => ({ about: memory.aboutText, ...memory });
export const thing = (id: string, name: string, sentences: Thing['sentences'], over: Partial<Thing> = {}): Thing => ({ id, name, over: false, sentences, more: [], ...over });
export const topic = (id: string, name: string, things: Thing[], told: PageMemory[] = []): Topic => ({ id, name, things, told });
export const pagesOf = (topics: Topic[], over: Partial<MemoryPages> = {}): MemoryPages => ({
  shared: false,
  canChange: true,
  sorting: 'idle',
  total: 12,
  unsorted: 0,
  topics,
  emptyTopics: [],
  forgotten: [],
  ...over,
});

/** `count` things of one sentence each. */
export const lines = (count: number): Thing[] =>
  Array.from({ length: count }, (_, i) => thing(`g${i}`, `Goal ${i}`, [{ text: `Sentence ${i} about a goal.`, memories: [row(`s${i}`, `goal ${i}`)] }]));

export const seats = row('m1', 'dropped 40 seats');
export const outage = row('m2', 'HL7 messages stalled for six hours');
export const renewal = row('m3', 'renews in March');
export const spare = row('m4', 'likes a call before noon');
export const advice = row('m5', 'Offer Fellside a credit.', { aboutText: 'the agent', relation: 'said' });
export const SENTENCE = 'Fellside dropped 40 seats after a six-hour outage.';
export const fellside = thing('t-fell', 'Fellside', [{ text: SENTENCE, memories: [seats, outage] }, { memories: [renewal] }], { more: [spare] });
export const customers = topic('customers', 'Customers and partners', [fellside], [advice]);
/** More than eight lines: by topic. */
export const COMPANY = pagesOf([topic('goals', 'Goals and plans', lines(8)), customers]);

export const JUNIPER: WorkspaceAgent = { id: 'a1', name: 'Juniper', state: 'resting', now: null, counter: null, startedAt: null, stoppedReason: null };
const MEMORY: AgentMemoryRead = { rules: { status: 'ok', doc: null }, factsAvailable: true };

interface Props {
  agent?: Partial<WorkspaceAgent>;
  memory?: Partial<AgentMemoryRead>;
  /** The topic it starts on. */
  at?: string;
  /** On a page of its own, as for somebody the agent is only shared with. */
  own?: boolean;
  onBack?: () => void;
}

function Pages({ agent: overAgent, memory: overMemory, at, own, onBack = () => {} }: Props) {
  const [topicId, setTopic] = useState(at ?? null);
  const read = useMemoryPages('a1', topicId === null ? 'memory' : `memory/${topicId}`, useFixLedger('a1'));
  const agent = { ...JUNIPER, ...overAgent };
  if (topicId !== null) return <MemoryTopicPage key={topicId} agent={agent} read={read} topic={topicId} onBack={() => setTopic(null)} />;
  const props = { agent, memory: { ...MEMORY, ...overMemory }, read, onTopic: setTopic };
  return own ? <MemoryPage {...props} onBack={onBack} /> : <MemoryOverview {...props} />;
}

/** Everything that was answered already arrives, and a dialog that closes gives the keyboard back. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
}
export async function show(props: Props = {}): Promise<void> {
  render(<Pages {...props} />);
  await settle();
}

export const list = (name: string) => screen.getByRole('list', { name });
export const listed = (name: string) => within(list(name)).getAllByRole('listitem');
export const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** As with the keyboard: the button has the focus when it is pressed. */
export async function press(name: string | RegExp): Promise<void> {
  const it = button(name);
  it.focus();
  fireEvent.click(it);
  await settle();
}
/** As with the mouse in Safari: a press doesn't move the focus. */
export async function click(name: string | RegExp): Promise<void> {
  (document.activeElement as HTMLElement | null)?.blur();
  fireEvent.click(button(name));
  await settle();
}
export const dialog = () => screen.getByRole('dialog', { name: 'Is this right?' });
export async function type(words: string, then = 'Save'): Promise<void> {
  fireEvent.change(within(dialog()).getByRole('textbox'), { target: { value: words } });
  await press(then);
}
export const searchField = () => screen.getByRole('searchbox', { name: 'Search everything Juniper remembers' });
export async function search(words: string): Promise<void> {
  fireEvent.change(searchField(), { target: { value: words } });
  await press('Search');
}
/** How often these words are on screen. */
export const times = (words: string) => document.body.textContent!.split(words).length - 1;
