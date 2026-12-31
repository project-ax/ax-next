/** The Memory pages in the agent's own view: when they read, and what the open chat hears of a change there. */
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceApi, type AgentDetail } from '@/lib/workspace-api';
import type { AgentSettingsSection } from '@/lib/workspace-route';
import type { MemoryPages } from '@/lib/workspace-types';
import { AgentView } from '../AgentView';
import { LEARNED_SEE_ALL, LEARNED_TITLE } from '../memory-copy';
import { savedAs } from '@/test-utils/memory';
import { button, COMPANY, customers, found, JUNIPER, listed, outage, pagesOf, press, renewal, SENTENCE, settle, seats, type } from './memory-pages-fixture';
import { rail as railFixture } from './rail-fixture';
import { clearViewport, setViewport } from './viewport';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      agent: vi.fn(),
      rail: vi.fn(async () => railFixture()),
      connectors: vi.fn(async () => ({ connectors: [], shared: false, manageable: true, sharedCredentials: false, connectorsSupported: true })),
      abilities: vi.fn(async () => ({ abilities: {} })),
      recallMemory: vi.fn(),
      readMemoryPages: vi.fn(),
      correctMemory: vi.fn(),
      uncorrectMemory: vi.fn(),
      forgetMemory: vi.fn(),
      memoryEvents: vi.fn(() => new Promise(() => {})),
      artifacts: vi.fn(async () => []),
    },
  };
});
const api = vi.mocked(workspaceApi);

const DETAIL: AgentDetail = {
  agent: JUNIPER,
  conversationId: 'c-now',
  thread: [{ kind: 'user', id: 't1', text: 'Where are we with Fellside?' }],
  decisions: { status: 'ok' },
  past: [],
  memory: { rules: { status: 'unavailable', doc: null }, factsAvailable: true },
};

let setAddress: (section: AgentSettingsSection | null) => void;
/** The address, as the shell holds it. */
function Shell({ start = null, startOnList = false }: { start?: AgentSettingsSection | null; startOnList?: boolean }) {
  const [section, setSection] = useState(start);
  setAddress = setSection;
  const [topic, setTopic] = useState<string | null>(null);
  const noop = () => {};
  return (
    <AgentView
      agentId="a1"
      tab="chat"
      onTab={() => {
        setSection(null);
        setTopic(null);
      }}
      settingsSection={section}
      onSettingsSection={(next) => {
        setSection(next);
        setTopic(null);
      }}
      memoryTopic={topic}
      onMemoryTopic={setTopic}
      settingsStartOnList={startOnList}
      decisions={[]}
      threadGrants={[]}
      onGrantResolved={noop}
      onGranted={async () => true}
      onApprove={noop}
      onDismiss={noop}
      onUndo={noop}
      onBack={noop}
      decisionsError={null}
      version={0}
      onChanged={noop}
    />
  );
}

const show = async (props: Parameters<typeof Shell>[0] = {}) => {
  render(<Shell {...props} />);
  await settle();
};
const browserGoesTo = async (section: AgentSettingsSection | null) => {
  act(() => setAddress(section));
  await settle();
};
const reads = () => api.readMemoryPages.mock.calls.length;
const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1000));

beforeEach(() => {
  localStorage.clear();
  setViewport(false);
  vi.mocked(api.recallMemory).mockResolvedValue({ statements: [], degraded: [] });
  api.agent.mockResolvedValue(DETAIL);
  api.readMemoryPages.mockReset().mockResolvedValue(COMPANY);
  api.forgetMemory.mockReset().mockResolvedValue({ forgotten: true });
});
afterEach(() => {
  clearViewport();
  vi.useRealTimers();
});

describe('reading can cost the person money', () => {
  it('an open chat reads nothing, and neither does another section', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1, name: 'Juniper' })).toBeInTheDocument();
    expect(reads()).toBe(0);
  });

  it('another section of the settings reads nothing', async () => {
    await show({ start: 'model' });
    expect(screen.getByRole('heading', { level: 2, name: 'Model' })).toBeInTheDocument();
    expect(reads()).toBe(0);
  });

  it('opening it reads once, for its topics too, and opening it again reads anew', async () => {
    await show({ start: 'memory' });
    expect(reads()).toBe(1);
    await press('Customers and partners');
    await press('Back to Memory');
    expect(listed('Topics')).toHaveLength(2);
    expect(reads()).toBe(1);
    await press('Back to Juniper');
    expect(reads()).toBe(1);
  });

  it('a change is over once its page is left, and then it reads what is there now', async () => {
    await show({ start: 'memory' });
    await press('Customers and partners');
    await press('Fellside note: renews in March');
    await press('Forget this');
    expect(reads()).toBe(1);
    await press('Back to Memory');
    expect(reads()).toBe(2);
    await press('Customers and partners');
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('on a phone, the list of the settings isn’t the Memory page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setViewport(true);
    const WORKING: MemoryPages = pagesOf([], { total: 5, unsorted: 5, sorting: 'working' });
    api.readMemoryPages.mockResolvedValue(WORKING);
    await show({ start: 'memory' });
    expect(reads()).toBe(1);
    await seconds(5);
    expect(reads()).toBe(2);
    await press('Back to Settings');
    await seconds(20);
    expect(reads()).toBe(2);
    await press('Memory');
    expect(reads()).toBe(3);
  });
});

describe('on a phone', () => {
  beforeEach(() => setViewport(true));

  it('settings that come up on their list read nothing, and Memory does once it is opened there', async () => {
    await show({ start: 'memory', startOnList: true });
    expect(screen.getByRole('list', { name: 'Settings sections' })).toBeInTheDocument();
    expect(reads()).toBe(0);
    await press('Memory');
    expect(reads()).toBe(1);
  });

  it('nor when the browser goes back and forth to them, with Memory open the last time', async () => {
    await show({ start: 'memory', startOnList: true });
    await press('Memory');
    expect(reads()).toBe(1);
    await browserGoesTo(null);
    expect(screen.getByRole('heading', { level: 1, name: 'Juniper' })).toBeInTheDocument();
    await browserGoesTo('memory');
    expect(screen.getByRole('list', { name: 'Settings sections' })).toBeInTheDocument();
    expect(reads()).toBe(1);
  });

  it('coming back from a topic lands on Memory, also when the settings were opened on their list', async () => {
    await show({ start: 'instructions', startOnList: true });
    await press('Memory');
    await press('Customers and partners');
    expect(screen.getByRole('heading', { level: 1, name: 'Customers and partners' })).toBeInTheDocument();
    await press('Back to Memory');
    expect(button('Customers and partners')).toHaveFocus();
    expect(screen.queryByRole('list', { name: 'Settings sections' })).toBeNull();
  });
});

describe('the chat knows', () => {
  describe('a sentence of two of its memories is corrected on the page', () => {
    const learned = () =>
      within(screen.getByRole('region', { name: LEARNED_TITLE }))
        .getAllByRole('button', { name: /^Fix/ })
        .map((one) => one.getAttribute('aria-label'));
    const BEFORE = ['Fix: Fellside note: renews in March', 'Fix: Fellside note: dropped 40 seats', 'Fix: Fellside: HL7 messages stalled for six hours'];
    const correct = async () => {
      api.recallMemory.mockResolvedValue({ statements: [renewal, seats, outage].map(found), degraded: [] });
      api.correctMemory.mockImplementation(savedAs('new'));
      api.uncorrectMemory.mockResolvedValue({ undone: true });
      api.readMemoryPages.mockResolvedValue(pagesOf([customers]));
      await show();
      fireEvent.click(screen.getByRole('radio', { name: /^Memory/ }));
      await settle();
      expect(learned()).toEqual(BEFORE);
      await press(LEARNED_SEE_ALL);
      await press(SENTENCE);
      await type('Fellside dropped 50 seats.');
    };

    it('it lists the new one once', async () => {
      await correct();
      await press('Back to Juniper');
      expect(learned()).toEqual([BEFORE[0], 'Fix: Fellside dropped 50 seats.']);
    });

    it('and both of them again after Undo', async () => {
      await correct();
      await press(/^Undo/);
      await press('Back to Juniper');
      expect(learned()).toEqual(BEFORE);
    });
  });

  it('a memory forgotten on the page isn’t one that it learned any more', async () => {
    vi.mocked(api.recallMemory).mockResolvedValue({ statements: [found(renewal), found(seats)], degraded: [] });
    api.readMemoryPages.mockResolvedValue(pagesOf([customers]));
    await show();
    // A toggle in the chat's header.
    fireEvent.click(screen.getByRole('radio', { name: /^Memory/ }));
    await settle();
    const learned = () => screen.getByRole('region', { name: LEARNED_TITLE });
    expect(learned()).toHaveTextContent('renews in March');
    await press(LEARNED_SEE_ALL);
    await press('Fellside note: renews in March');
    await press('Forget this');
    await press('Back to Juniper');
    expect(learned()).not.toHaveTextContent('renews in March');
    expect(within(learned()).getByText(/dropped 40 seats/)).toBeInTheDocument();
  });
});
