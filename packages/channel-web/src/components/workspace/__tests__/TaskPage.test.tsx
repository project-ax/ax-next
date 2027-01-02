/**
 * A "Stay on top of something" task's own page (TASK-910): its latest update,
 * its brief and notes, its Updates thread, Check now and Pause/Resume, and
 * (TASK-931) the reply box and "Checking in now…".
 *
 * Driven through the REAL `useTask`, `TaskNotes` and `TaskUpdates`, with only
 * the network mocked, so each case is what the reader would actually see. The
 * copy is asserted verbatim because it is decided (TASK-910 plan, Task 12),
 * and its apostrophe is U+2019, not the ASCII one.
 *
 * Times are built in the reader's own calendar (`new Date(y, m, d, …)`) and
 * the expected words from the frozen `NOW` (local noon), so nothing depends on where or when the
 * suite runs.
 */
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { act, fireEvent, isInaccessible, render, screen, waitFor, within } from '@testing-library/react';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { routineApi, RoutineApiError, type Routine } from '@/lib/routines';
import { workspaceApi, WorkspaceApiError } from '@/lib/workspace-api';
import type { WorkspaceRoute } from '@/lib/workspace-route';
import { browserTimeZone, finishByLine } from '@/lib/task-finish-by';
import type { TaskDetail, TaskDetailReport, TaskNoRecentUpdate } from '@/lib/workspace-types';
import { AppShell } from '@project-ax/ui';
import { MARK_DONE_NOT_ALLOWED } from '../TaskMarkDone';
import { TaskPage } from '../TaskPage';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/workspace-api');
  return {
    ...actual,
    workspaceApi: {
      task: vi.fn(),
      clearTaskNotes: vi.fn(),
      sendTaskReply: vi.fn(),
      setTaskSteps: vi.fn(),
      setTaskFinishBy: vi.fn(),
      completeTask: vi.fn(),
      reopenTask: vi.fn(),
      duplicateTask: vi.fn(),
    },
  };
});

vi.mock('@/lib/routines', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/lib/routines');
  return { ...actual, routineApi: { fireNow: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn() } };
});

const taskMock = vi.mocked(workspaceApi.task);
const clearMock = vi.mocked(workspaceApi.clearTaskNotes);
const replyMock = vi.mocked(workspaceApi.sendTaskReply);
const stepsMock = vi.mocked(workspaceApi.setTaskSteps);
const finishByMock = vi.mocked(workspaceApi.setTaskFinishBy);
const completeMock = vi.mocked(workspaceApi.completeTask);
const reopenMock = vi.mocked(workspaceApi.reopenTask);
const duplicateMock = vi.mocked(workspaceApi.duplicateTask);
const fireNowMock = vi.mocked(routineApi.fireNow);
const updateMock = vi.mocked(routineApi.update);
const removeMock = vi.mocked(routineApi.remove);

const NOW = new Date(2026, 9, 22, 12, 0);
const REPORTED = new Date(2026, 9, 22, 10, 2).toISOString();
// Not a whole hour ahead: the real clock runs too, and under an hour the page says "in 59 min".
const NEXT = new Date(2026, 9, 22, 13, 30).toISOString();
/** A clock the way the page words it, in the reader's own locale. */
const clockOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).replace(/[\u202f\u00a0]/g, ' ');
// Each instant as `formatTimestamp` words it against the frozen NOW (12:00 local).
const REPORTED_WORDS = '1 hr ago';
const NEXT_WORDS = `Today ${clockOf(NEXT)}`;
const TASK_PATH = '/tasks/a1/t1';
/** What `routineApi.update` answers. The page reads the task again instead. */
const ROUTINE = {} as Routine;

const CHECKING_IN = 'Checking in now…';
const PAUSED_NOTE = 'Paused. It won’t check in until you resume it.';
const PAUSED_NO_EDIT_NOTE =
  'Paused. Only someone who manages this agent’s tasks can resume or copy it.';
const NO_MANAGE_NOTE =
  'You can’t start or pause this task’s check-ins, or copy the task, because you no longer manage this agent’s tasks.';

function report(over: Partial<TaskDetailReport> = {}): TaskDetailReport {
  return {
    status: 'needs-you',
    update: '3 open. I’m answering #4411 and #4412 now.',
    ask: 'Want me to draft a reply to #4410 for you to send?',
    agentNotes: 'Ticket 4410 is from an enterprise customer.\nLeave it for Sam.',
    reading: null,
    doneClaimed: false,
    reportedAt: REPORTED,
    ...over,
  };
}

/** Quill's support-queue task, reported once, unless `over` says otherwise. */
function detail(over: Partial<TaskDetail> = {}): TaskDetail {
  return {
    agentName: 'Quill',
    name: 'Zero open support tickets',
    kind: 'stay-on-top',
    enabled: true,
    revision: 'rev-1',
    permissions: { fire: true, stop: true, edit: true },
    schedule: 'every hour, 9:00 AM to 6:00 PM (America/New_York)',
    nextCheckAt: NEXT,
    brief: {
      promptBody: 'Keep the support queue empty.\nLeave refunds over $100 to me.',
      goodWhen: 'No ticket is open longer than an hour.',
    },
    task: report(),
    steps: [],
    finishBy: null,
    noRecentUpdate: null,
    doneAt: null,
    updates: [
      {
        firedAt: REPORTED,
        status: 'ok',
        error: null,
        report: { status: 'needs-you', update: '3 open. I’m answering #4411 and #4412 now.', reading: null },
        conversationId: null,
      },
    ],
    replies: [],
    ...over,
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type PageOptions = { justCopied?: boolean; focusReply?: boolean; compact?: boolean };

/** The page inside the real shell, as the workspace draws it: `compact` is a phone, where the header holds the nav trigger. */
function renderPage(over: PageOptions = {}) {
  const onNavigate = vi.fn<(route: WorkspaceRoute) => void>();
  const onDuplicated = vi.fn<(routineId: string) => void>();
  const onTaskWriteSucceeded = vi.fn();
  const view = render(
    <AppShell compact={over.compact ?? false} sidebar={<div />} navLabel="Navigation">
      <TaskPage
        agentId="a1"
        routineId="t1"
        onNavigate={onNavigate}
        onDuplicated={onDuplicated}
        onTaskWriteSucceeded={onTaskWriteSucceeded}
        justCopied={over.justCopied ?? false}
        focusReply={over.focusReply ?? false}
      />
    </AppShell>,
  );
  return { ...view, onNavigate, onDuplicated, onTaskWriteSucceeded };
}

/** Render, and wait for the task to be on screen. */
async function renderReady(over: PageOptions = {}) {
  const view = renderPage(over);
  await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
  return view;
}

function latestUpdate(): HTMLElement {
  return screen.getByRole('region', { name: 'Latest update' });
}

/** The claim's banner (TASK-950): Not yet and Mark done. */
function claim(): HTMLElement {
  return screen.getByRole('region', { name: /^Quill (said it )?thinks this is done\.$/ });
}

/** The ask's banner, with the reply box inside it. */
function askBanner(): HTMLElement {
  return screen.getByRole('region', { name: 'Quill asks' });
}

/** The About list (the brief, the notes, app updates). */
function about(): HTMLElement {
  return screen.getByRole('region', { name: 'About this task' });
}

/** Opens one of the About list's rows in place, by its name. */
function openAboutRow(name: string | RegExp): HTMLElement {
  const row = within(about()).getByRole('button', { name });
  fireEvent.click(row);
  return row;
}

/** A meta chip's whole sentence (its hidden words, also its tooltip). */
function chip(sentence: string | RegExp): HTMLElement {
  return screen.getByText(sentence, { selector: '.ax-sr-only' });
}

/** The page's own live line. The reply box has one too, later in the document (TASK-931). */
function pageStatus(): HTMLElement {
  return screen.getAllByRole('status')[0]!;
}

/**
 * Where a real browser leaves focus once the button just pressed goes
 * disabled: `<body>`. jsdom keeps focus on a disabled button (and its `blur()`
 * does nothing there), so the drop is made by hand: a decoy takes focus and
 * leaves the document, and jsdom hands focus to `<body>` as a browser does.
 */
function dropFocusOnBody() {
  const decoy = document.createElement('button');
  document.body.append(decoy);
  act(() => decoy.focus());
  act(() => decoy.remove());
  expect(document.activeElement).toBe(document.body);
}

/** Wait until a press has settled and the page has read the task again. */
async function settled(button: HTMLElement, reads: number) {
  await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(reads));
  await waitFor(() => expect(button).toBeEnabled());
}

let warn: MockInstance;

beforeEach(() => {
  // The Edit tests push the editor's address (S6b-3a); each test starts from the workspace.
  window.history.replaceState(null, '', '/workspace');
  taskMock.mockReset();
  clearMock.mockReset();
  replyMock.mockReset();
  stepsMock.mockReset();
  finishByMock.mockReset();
  completeMock.mockReset();
  reopenMock.mockReset();
  duplicateMock.mockReset();
  fireNowMock.mockReset();
  updateMock.mockReset();
  removeMock.mockReset();
  // Edit's editor reads the task's routine; the page's cases never need its answer.
  vi.mocked(routineApi.get).mockReset().mockReturnValue(new Promise(() => {}));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  // Failed reads and presses are logged, and several cases fail on purpose.
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
});

describe('TaskPage (TASK-910)', () => {
  it('shows a Repeat run history and shared-thread caveat without task-only fields (PR4)', async () => {
    vi.mocked(workspaceApi.task).mockResolvedValue(detail({ kind: 'repeat', task: null, steps: [], replies: [],
      repeat: { lastRunAt: REPORTED, status: 'error', error: 'The app refused the run.', warning: null, active: 0, waiting: 2, sharedThread: true, appUpdates: true },
      updates: [{ firedAt: REPORTED, status: 'error', error: 'The app refused the run.', report: null, conversationId: 'shared-run' }] }));
    await renderReady();
    const runs = screen.getByRole('region', { name: 'Run history' });
    // The failed run says why in plain words, beside its mark's hidden word.
    expect(within(runs).getByRole('img', { name: 'Failed' })).toBeInTheDocument();
    expect(within(runs).getByText('The app refused the run.')).toBeVisible();
    // The host's live state, one line, in the card's own live region.
    expect(within(runs).getByRole('status')).toHaveTextContent('2 app updates waiting');
    expect(within(runs).getByRole('link', { name: `See what it did, ${REPORTED_WORDS}` })).toHaveAttribute('href', '/workspace/tasks/a1/t1/checkins/shared-run');
    // A Repeat job's pill, its Run now, and the shared thread behind Memory between runs.
    expect(screen.getByText('Scheduled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeEnabled();
    openAboutRow(/^Memory between runs/);
    expect(within(about()).getByText(/This job uses a shared thread/)).toBeVisible();
    expect(within(about()).queryByRole('button', { name: /going well/ })).toBeNull();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'More actions' }); trigger.focus(); fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Edit task' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Delete task…' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).not.toBeInTheDocument();
  });
  // Rule 10: a card inside a card is an error the shared Card and InsetBlock report in development. The
  // busiest screen (latest update, ask, steps, check-ins, About) must draw none, for either kind of task.
  it('draws no card inside a card, and no inset inside an inset', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    taskMock.mockResolvedValue(detail({ kind: 'get-done' }));
    const first = await renderReady();
    first.unmount();
    taskMock.mockResolvedValue(detail({ kind: 'get-done', task: report({ doneClaimed: true, ask: null }) }));
    await renderReady();
    const nesting = error.mock.calls.filter(([message]) => /do not nest/.test(String(message)));
    expect(nesting).toEqual([]);
  });
  it('shows the latest update, when it checked and checks next, and the ask in the agent’s words', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    const latest = latestUpdate();
    expect(within(latest).getByRole('heading', { level: 2, name: 'Latest update' })).toHaveClass(
      'ax-sr-only',
    );
    // The status is the header's pill now: the list's own group.
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('Needs you');
    expect(within(latest).getByText('3 open. I’m answering #4411 and #4412 now.')).toBeInTheDocument();
    // On screen a short "1 hr ago" (a <time>, hidden from the reader); for a screen reader, the whole sentence.
    const shown = within(latest).getByText(REPORTED_WORDS);
    expect(shown.tagName).toBe('TIME');
    expect(shown.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(
      within(latest).getByText(
        `Checked ${REPORTED_WORDS} · Next check ${NEXT_WORDS}`,
      ),
    ).toHaveClass('ax-sr-only');
    // The ask is the banner, in the agent's own words, with the reply box inside it.
    const ask = askBanner();
    expect(
      within(ask).getByText('Want me to draft a reply to #4410 for you to send?'),
    ).toBeInTheDocument();
    expect(within(ask).getByRole('textbox', { name: 'Reply to Quill about this task' })).toBeInTheDocument();
    expect(within(latest).queryByText(/asks:/)).toBeNull();
    expect(taskMock).toHaveBeenCalledWith('a1', 't1');
  });

  it('a report it can’t show says so, and a report with no ask asks nothing', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ update: null, ask: null }) }));
    await renderReady();
    const latest = latestUpdate();
    expect(within(latest).getByText('It left an update we can’t show.')).toBeInTheDocument();
    expect(within(latest).queryByText(/asks:/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Quill asks' })).toBeNull();
  });

  it('says there is no update yet, and when it will first check in', async () => {
    taskMock.mockResolvedValue(detail({ task: null, updates: [] }));
    await renderReady();
    expect(
      within(latestUpdate()).getByText(`No update yet. It’ll check in ${NEXT_WORDS}.`),
    ).toBeInTheDocument();
  });

  it('the latest update links to the check-in it came from', async () => {
    const said = '3 open. I’m answering #4411 and #4412 now.';
    taskMock.mockResolvedValue(
      detail({
        updates: [
          {
            firedAt: REPORTED,
            status: 'ok',
            error: null,
            report: { status: 'needs-you', update: said, reading: null },
            conversationId: 'c1',
          },
        ],
      }),
    );
    const { onNavigate } = await renderReady();
    const link = within(latestUpdate()).getByRole('link', { name: 'See what it did' });
    expect(link).toHaveAttribute('href', '/workspace/tasks/a1/t1/checkins/c1');
    // An icon: its words are its name and its tooltip, said once.
    expect(link).toHaveAccessibleName('See what it did');
    expect(link).toHaveAccessibleDescription('');
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith({
      kind: 'task-checkin',
      agentId: 'a1',
      routineId: 't1',
      conversationId: 'c1',
    });
  });

  // A check-in still running when the page loaded has already reported, but it
  // isn't in Updates until it finishes (decisions row 12).
  it('no link while a check-in with a new update is still running', async () => {
    taskMock.mockResolvedValue(
      detail({
        task: report({ update: 'Just now: 2 open.' }),
        updates: [
          {
            firedAt: REPORTED,
            status: 'ok',
            error: null,
            report: { status: 'needs-you', update: '3 open. I’m answering #4411 and #4412 now.', reading: null },
            conversationId: 'c1',
          },
        ],
      }),
    );
    await renderReady();
    expect(within(latestUpdate()).queryByRole('link')).toBeNull();
  });

  it('a paused task says so where it would say when it checks next', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    await renderReady();
    expect(
      within(latestUpdate()).getByText(`Checked ${REPORTED_WORDS} · Paused`),
    ).toBeInTheDocument();
  });

  it('a paused task that never reported only says there is no update yet', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null, task: null }));
    await renderReady();
    expect(within(latestUpdate()).getByText('No update yet.')).toBeInTheDocument();
  });

  it('names the agent, the kind of task and how often it checks in, as chips with their whole sentences', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady({ compact: true });
    // The agent is the one chip with words; the kind and the schedule are an icon and a word or two.
    expect(screen.getByText('Stay on top', { selector: '[aria-hidden="true"]' })).toBeInTheDocument();
    expect(chip('Stay on top of something')).toBeInTheDocument();
    expect(screen.getByText('1 hr', { selector: '[aria-hidden="true"]' })).toBeInTheDocument();
    expect(
      chip(
        `Quill checks in every hour, 9:00 AM to 6:00 PM (America/New_York). Next check ${NEXT_WORDS}.`,
      ),
    ).toBeInTheDocument();
    // Below `md` the shell's nav trigger is the only door to the sidebar.
    expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument();
  });

  it('leaves out how often a task checks in when it doesn’t on a schedule', async () => {
    taskMock.mockResolvedValue(detail({ schedule: null }));
    await renderReady();
    expect(chip('Stay on top of something')).toBeInTheDocument();
    expect(screen.queryByText(/Quill checks in/)).toBeNull();
  });

  it('shows the brief as written, read-only, each About row opening in place', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    const brief = about();
    // Folded away until asked: one line per row.
    expect(within(brief).queryByText(/Keep the support queue empty\./)).toBeNull();
    const instructions = openAboutRow('Instructions');
    expect(instructions).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(brief).getByText(/Keep the support queue empty\./).textContent,
    ).toBe('Keep the support queue empty.\nLeave refunds over $100 to me.');
    // The going-well line is its own row's label, and opens to the whole of it.
    const goodWhen = openAboutRow('No ticket is open longer than an hour.');
    expect(goodWhen).toHaveAttribute('aria-expanded', 'true');
    expect(within(brief).getByText('Going well when')).toBeInTheDocument();
    expect(within(brief).getAllByText('No ticket is open longer than an hour.')).toHaveLength(2);
    expect(within(brief).getByRole('button', { name: /^Quill’s notes/ })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(instructions);
    expect(within(brief).queryByText(/Keep the support queue empty\./)).toBeNull();
    expect(within(brief).queryByRole('textbox')).toBeNull();
  });

  it('a brief with nothing saved says so, and the going-well row points at Edit', async () => {
    taskMock.mockResolvedValue(detail({ brief: { promptBody: null, goodWhen: null } }));
    await renderReady();
    openAboutRow('Instructions');
    expect(within(about()).getByText('No instructions saved.')).toBeInTheDocument();
    window.history.replaceState(null, '', '/workspace/tasks/a1/t1');
    fireEvent.click(within(about()).getByRole('button', { name: 'Add how we’ll know it’s going well' }));
    // The task editor's own page (S6b-3a).
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');
  });

  it('a going-well line nobody saved, for a viewer who can’t edit, only says so', async () => {
    taskMock.mockResolvedValue(
      detail({ brief: { promptBody: null, goodWhen: null }, permissions: { fire: true, stop: true, edit: false } }),
    );
    await renderReady();
    expect(within(about()).getByText('Nothing saved for how we’ll know it’s going well.')).toBeInTheDocument();
    expect(within(about()).queryByRole('button', { name: /going well/ })).toBeNull();
  });

  it('the agent’s notes, app updates and the agent-wide permissions are About rows too', async () => {
    taskMock.mockResolvedValue(detail());
    const { onNavigate } = await renderReady();
    // A count of the note's lines, said in words.
    const notes = within(about()).getByRole('button', { name: /^Quill’s notes/ });
    // (In the row beside the toggle: a row's toggle is named by its title alone.)
    expect(within(notes.closest('li')!).getByText(/2 lines/)).toBeInTheDocument();
    fireEvent.click(notes);
    expect(within(about()).getByText(/Ticket 4410 is from an enterprise customer\./)).toBeInTheDocument();
    expect(within(about()).getByRole('button', { name: 'Clear notes' })).toBeInTheDocument();
    // No app updates: Off, and the way to turn them on.
    openAboutRow(/^App updates/);
    expect(within(about()).getByText(/Off\. Turn it on in Edit task\./)).toBeInTheDocument();
    expect(within(about()).getByRole('button', { name: 'Edit task' })).toBeEnabled();
    // The routine consent lives in the agent's Settings, one link away.
    const consent = within(about()).getByRole('link', { name: 'What Quill can do without asking' });
    expect(consent).toHaveAttribute('href', '/workspace/agents/a1/settings/routines');
    fireEvent.click(consent);
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'agent-settings', id: 'a1', section: 'routines' });
  });

  it('Check now starts a check-in with the task’s current revision, then reads the task again', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady();
    // Mounted before there is anything to say: a region inserted already
    // holding its message is the announcement screen readers drop most often.
    const said = pageStatus();
    expect(said).toBeEmptyDOMElement();

    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    expect(await screen.findByText(CHECKING_IN)).toBeInTheDocument();
    expect(pageStatus()).toBe(said);
    expect(said).toHaveTextContent(CHECKING_IN);
    expect(fireNowMock).toHaveBeenCalledTimes(1);
    expect(fireNowMock).toHaveBeenCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-1',
      requestId: expect.any(String),
    });
    await settled(check, 2);
  });

  it('only one action runs at a time', async () => {
    const fired = deferred<{ status: 'ok' }>();
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockReturnValueOnce(fired.promise);
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    const pause = screen.getByRole('button', { name: 'Pause' });
    fireEvent.click(check);
    expect(check).toBeDisabled();
    expect(pause).toBeDisabled();
    fireEvent.click(pause);
    expect(updateMock).not.toHaveBeenCalled();

    await act(async () => fired.resolve({ status: 'ok' }));
    await settled(pause, 2);
    expect(check).toBeEnabled();
    expect(fireNowMock).toHaveBeenCalledTimes(1);
  });

  it('the next press waits for the re-read, so it carries the revision just read', async () => {
    const reread = deferred<TaskDetail>();
    taskMock
      .mockResolvedValueOnce(detail())
      .mockReturnValueOnce(reread.promise)
      .mockResolvedValue(detail({ enabled: false, revision: 'rev-3', nextCheckAt: null }));
    fireNowMock.mockResolvedValue({ status: 'ok' });
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    const pause = screen.getByRole('button', { name: 'Pause' });

    fireEvent.click(check);
    await screen.findByText(CHECKING_IN);
    // The check-in has started, and the page is reading the task again.
    expect(check).toBeDisabled();
    expect(pause).toBeDisabled();
    fireEvent.click(pause);
    expect(updateMock).not.toHaveBeenCalled();

    await act(async () => reread.resolve(detail({ revision: 'rev-2' })));
    expect(pause).toBeEnabled();
    fireEvent.click(pause);
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock.mock.calls[0]![0].expectedRevision).toBe('rev-2');
  });

  it('each press clears what the last one said, so the same answer is heard again', async () => {
    const second = deferred<{ status: 'ok' }>();
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockResolvedValueOnce({ status: 'ok' }).mockReturnValueOnce(second.promise);
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    const said = pageStatus();
    fireEvent.click(check);
    await waitFor(() => expect(said).toHaveTextContent(CHECKING_IN));
    await settled(check, 2);

    fireEvent.click(check);
    // The same words left standing would change nothing, so say nothing.
    expect(said).toBeEmptyDOMElement();
    await act(async () => second.resolve({ status: 'ok' }));
    expect(said).toHaveTextContent(CHECKING_IN);
  });

  it('a Check now that couldn’t be confirmed is retried with the same request, so it can’t start twice', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockRejectedValueOnce(new RoutineApiError(0)).mockResolvedValueOnce({ status: 'ok' });
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });

    fireEvent.click(check);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'We couldn’t confirm the check-in started. Try again, and it won’t start twice.',
    );
    await settled(check, 2);

    fireEvent.click(check);
    expect(await screen.findByText(CHECKING_IN)).toBeInTheDocument();
    expect(fireNowMock).toHaveBeenCalledTimes(2);
    expect(fireNowMock.mock.calls[1]![0]).toEqual(fireNowMock.mock.calls[0]![0]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an unconfirmed Check now’s request even when the task changed meanwhile, and starts afresh once refused', async () => {
    // The first press may have started a check-in. Only the same request can
    // find out without starting a second one: its receipt is keyed by it.
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ revision: 'rev-2' }))
      .mockResolvedValue(detail({ revision: 'rev-2' }));
    fireNowMock
      .mockRejectedValueOnce(new RoutineApiError(0))
      .mockRejectedValueOnce(new RoutineApiError(409, 'revision-conflict'))
      .mockResolvedValueOnce({ status: 'ok' });
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });

    fireEvent.click(check);
    await settled(check, 2);
    fireEvent.click(check);
    expect(
      await screen.findByText(
        'This task changed while you had it open. We’ve loaded the latest, so try again.',
      ),
    ).toBeInTheDocument();
    expect(fireNowMock.mock.calls[1]![0]).toEqual(fireNowMock.mock.calls[0]![0]);
    await settled(check, 3);

    fireEvent.click(check);
    expect(await screen.findByText(CHECKING_IN)).toBeInTheDocument();
    const third = fireNowMock.mock.calls[2]![0];
    expect(third.expectedRevision).toBe('rev-2');
    expect(third.requestId).not.toBe(fireNowMock.mock.calls[0]![0].requestId);
  });

  it('Pause, then Resume, flips the task with each read’s revision', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ enabled: false, revision: 'rev-2', nextCheckAt: null }))
      .mockResolvedValue(detail({ revision: 'rev-3' }));
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    const resume = await screen.findByRole('button', { name: 'Resume' });
    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenLastCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-1',
      requestId: expect.any(String),
      patch: { enabled: false },
    });
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    await settled(resume, 2);

    fireEvent.click(resume);
    await screen.findByRole('button', { name: 'Pause' });
    expect(updateMock).toHaveBeenCalledTimes(2);
    expect(updateMock).toHaveBeenLastCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-2',
      requestId: expect.any(String),
      patch: { enabled: true },
    });
    expect(updateMock.mock.calls[1]![0].requestId).not.toBe(updateMock.mock.calls[0]![0].requestId);
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(3));
  });

  it('a keyboard user who pauses is left on Resume, not at the top of the page', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ enabled: false, revision: 'rev-2', nextCheckAt: null }));
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady();
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();
    fireEvent.click(pause);
    dropFocusOnBody();

    const resume = await screen.findByRole('button', { name: 'Resume' });
    await waitFor(() => expect(document.activeElement).toBe(resume));
    // Said by the button it lands on, not by a line that is also announced.
    expect(pageStatus()).toBeEmptyDOMElement();
  });

  it('a press that leaves nothing to press lands on the line that says why', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ permissions: { fire: false, stop: false, edit: false } }));
    fireNowMock.mockRejectedValue(new RoutineApiError(404, 'forbidden'));
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    check.focus();
    fireEvent.click(check);
    dropFocusOnBody();

    const note = await waitFor(() => pageNote(NO_MANAGE_NOTE));
    await waitFor(() => expect(document.activeElement).toBe(note));
    // Focus reads it; a live region as well would say it twice (TASK-651).
    expect(note.closest('[role="status"], [aria-live]')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('You can’t change this task any more.');
  });

  it('someone who moved on while a press ran stays where they went', async () => {
    const fired = deferred<{ status: 'ok' }>();
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockReturnValueOnce(fired.promise);
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    check.focus();
    fireEvent.click(check);
    const show = within(about()).getByRole('button', { name: /^Quill’s notes/ });
    show.focus();

    await act(async () => fired.resolve({ status: 'ok' }));
    await settled(check, 2);
    expect(document.activeElement).toBe(show);
  });

  it('Check now is disabled while paused, and says why', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    expect(check).toHaveAttribute('aria-disabled', 'true');
    expect(check).toHaveAccessibleDescription(PAUSED_NOTE);
    expect(pageNote(PAUSED_NOTE)).toBeInTheDocument();
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toBeEnabled();
    expect(resume).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  });

  it.each([
    {
      what: 'a running task',
      over: { enabled: true },
      note: NO_MANAGE_NOTE,
      buttons: ['Check now', 'Pause', 'More actions'],
    },
    {
      what: 'a paused task',
      over: { enabled: false, nextCheckAt: null },
      note: PAUSED_NO_EDIT_NOTE,
      buttons: ['Check now', 'Resume', 'More actions'],
    },
  ])(
    'someone who no longer manages the agent’s tasks sees why nothing can be started or resumed: $what',
    async ({ over, note, buttons }) => {
      taskMock.mockResolvedValue(
        detail({ ...over, permissions: { fire: false, stop: false, edit: false } }),
      );
      await renderReady();
      expect(pageNote(note)).toBeInTheDocument();
      for (const name of buttons) {
        const button = screen.getByRole('button', { name });
        // A text button is natively disabled; an icon action stays focusable and says why itself.
        if (name === 'Resume') expect(button).toBeDisabled();
        else expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAccessibleDescription(note);
      }
    },
  );

  it('Resume needs edit, whatever else the person may do', async () => {
    taskMock.mockResolvedValue(
      detail({
        enabled: false,
        nextCheckAt: null,
        permissions: { fire: true, stop: true, edit: false },
      }),
    );
    await renderReady();
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toBeDisabled();
    expect(resume).toHaveAccessibleDescription(PAUSED_NO_EDIT_NOTE);
    expect(screen.getByRole('button', { name: 'Check now' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('a task that can be started and paused needs no note', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    for (const note of [PAUSED_NOTE, PAUSED_NO_EDIT_NOTE, NO_MANAGE_NOTE]) {
      expect(screen.queryByText(note)).toBeNull();
    }
    expect(screen.getByRole('button', { name: 'Check now' })).not.toHaveAttribute(
      'aria-describedby',
    );
    expect(screen.getByRole('button', { name: 'Pause' })).not.toHaveAttribute('aria-describedby');
  });

  it('a task changed elsewhere says so and loads the latest', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValue(detail({ revision: 'rev-2', name: 'Zero open tickets, edited' }));
    updateMock
      .mockRejectedValueOnce(new RoutineApiError(409, 'revision-conflict'))
      .mockResolvedValueOnce(ROUTINE);
    await renderReady();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'This task changed while you had it open. We’ve loaded the latest, so try again.',
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Zero open tickets, edited' }),
    ).toBeInTheDocument();

    // The next press is a new request, against the revision just loaded.
    const pause = screen.getByRole('button', { name: 'Pause' });
    await settled(pause, 2);
    fireEvent.click(pause);
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(2));
    const second = updateMock.mock.calls[1]![0];
    expect(second.expectedRevision).toBe('rev-2');
    expect(second.requestId).not.toBe(updateMock.mock.calls[0]![0].requestId);
  });

  it.each([
    {
      what: 'a Check now on a task paused elsewhere',
      press: 'Check now',
      failure: new RoutineApiError(400, 'disabled'),
      says: 'This task is paused, so it can’t check in. Resume it first.',
    },
    {
      what: 'a Check now on a task that is no longer theirs',
      press: 'Check now',
      failure: new RoutineApiError(404, 'forbidden'),
      says: 'You can’t change this task any more.',
    },
    {
      what: 'a Pause on a task that is gone',
      press: 'Pause',
      failure: new RoutineApiError(404, 'not-found'),
      says: 'You can’t change this task any more.',
    },
    {
      what: 'a Pause the server couldn’t answer',
      press: 'Pause',
      failure: new RoutineApiError(503, 'unavailable'),
      says: 'We couldn’t confirm that change. Try again.',
    },
    {
      what: 'a Pause whose answer couldn’t be read',
      press: 'Pause',
      failure: new SyntaxError('Unexpected end of JSON input'),
      says: 'We couldn’t confirm that change. Try again.',
    },
    {
      what: 'a Pause refused for another reason',
      press: 'Pause',
      failure: new RoutineApiError(409, 'cleanup-pending'),
      says: 'We couldn’t pause this task just now. Try again.',
    },
    {
      what: 'a Check now refused for another reason',
      press: 'Check now',
      failure: new RoutineApiError(400, 'validation'),
      says: 'We couldn’t start the check-in. Try again.',
    },
  ])('a press that fails says what happened in plain words: $what', async ({ press, failure, says }) => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockRejectedValue(failure);
    updateMock.mockRejectedValue(failure);
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: press }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(says);
    // `RoutineApiError.message` speaks of routines; this page never says it.
    expect(document.body.textContent).not.toMatch(/routine/i);
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
  });

  it('a Resume refused for another reason says it couldn’t resume', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    updateMock.mockRejectedValue(new RoutineApiError(409, 'cleanup-pending'));
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We couldn’t resume this task just now. Try again.',
    );
  });

  it('a check-in that couldn’t start says so, and the next press is a new request', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockResolvedValueOnce({ status: 'error' }).mockResolvedValueOnce({ status: 'ok' });
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('We couldn’t start the check-in. Try again.');
    await settled(check, 2);

    fireEvent.click(check);
    expect(await screen.findByText(CHECKING_IN)).toBeInTheDocument();
    expect(fireNowMock.mock.calls[1]![0].requestId).not.toBe(
      fireNowMock.mock.calls[0]![0].requestId,
    );
  });

  it('a press after the session ended asks to sign in again, in the quiet register', async () => {
    taskMock.mockResolvedValue(detail());
    updateMock.mockRejectedValue(new RoutineApiError(401));
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    // The quiet register: an ended session is neutral news (status), not a failure (alert).
    const note = (await screen.findByText(HTTP_SESSION_ENDED)).closest('[role="status"]');
    expect(note).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws what the agent wrote as plain text', async () => {
    const raw = '**Done** <b>3</b> [docs](https://x.test) <img src=x onerror=alert(1)>';
    taskMock.mockResolvedValue(
      detail({
        name: `Name ${raw}`,
        brief: { promptBody: `Does ${raw}`, goodWhen: `Well ${raw}` },
        task: report({ update: `Update ${raw}`, ask: `Ask ${raw}`, agentNotes: `Notes ${raw}` }),
        updates: [],
      }),
    );
    renderPage();
    const title = await screen.findByRole('heading', { level: 1 });
    expect(title.textContent).toBe(`Name ${raw}`);
    const latest = latestUpdate();
    // The quote marks are CSS, never part of the text.
    expect(within(latest).getByText(`Update ${raw}`).textContent).toBe(`Update ${raw}`);
    expect(within(askBanner()).getByText(`Ask ${raw}`).textContent).toBe(`Ask ${raw}`);
    openAboutRow('Instructions');
    expect(screen.getByText(`Does ${raw}`).textContent).toBe(`Does ${raw}`);
    expect(within(about()).getByRole('button', { name: `Well ${raw}` })).toBeInTheDocument();
    openAboutRow(/^Quill’s notes/);
    expect(screen.getByText(`Notes ${raw}`).textContent).toBe(`Notes ${raw}`);
    expect(document.querySelector('strong, b, img')).toBeNull();
    expect(document.querySelector('a[href="https://x.test"]')).toBeNull();
  });

  it('a task that isn’t there or isn’t yours says so, with no Try again', async () => {
    taskMock.mockRejectedValue(new WorkspaceApiError(TASK_PATH, 404));
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'We couldn’t find this task. It may have been deleted, or it belongs to someone else.',
    );
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeInTheDocument();
  });

  it('a failed read offers Try again, and an expired session asks to sign in again', async () => {
    taskMock
      .mockRejectedValueOnce(new WorkspaceApiError(TASK_PATH, 500))
      .mockResolvedValueOnce(detail());
    const first = renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('We couldn’t load this task just now. Nothing was lost.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    first.unmount();

    taskMock.mockReset();
    taskMock.mockRejectedValue(new WorkspaceApiError(TASK_PATH, 401));
    renderPage();
    // Signing in is not a repair: the quiet register, announced politely, not as an alert.
    await screen.findByText(HTTP_SESSION_ENDED);
    expect(screen.getAllByRole('status').some((el) => el.textContent?.includes(HTTP_SESSION_ENDED))).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('a re-read that fails keeps the task on screen, says so, and offers Try again', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockRejectedValueOnce(new WorkspaceApiError(TASK_PATH, 500))
      .mockResolvedValueOnce(detail());
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    const alert = await screen.findByText(
      'We couldn’t refresh this task just now, so what you see may be out of date.',
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Zero open support tickets' })).toBeInTheDocument();
    const again = within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', {
      name: 'Try again',
    });
    fireEvent.click(again);
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(
        screen.queryByText(
          'We couldn’t refresh this task just now, so what you see may be out of date.',
        ),
      ).toBeNull(),
    );
  });

  it('the back link goes back to Tasks', async () => {
    taskMock.mockReturnValue(new Promise<TaskDetail>(() => {}));
    const { onNavigate } = renderPage();
    // There while the task loads, and the title says only that it's a task.
    expect(screen.getByText('Loading task').closest('[role="status"]')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('heading', { level: 1, name: 'Task' })).toBeInTheDocument();
    const crumb = screen.getByRole('link', { name: 'Back to Tasks' });
    expect(crumb).toHaveAttribute('href', '/workspace/tasks');
    fireEvent.click(crumb);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'tasks' });
    // A modified click opens a new tab: that one is the browser's.
    fireEvent.click(crumb, { ctrlKey: true });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('mounts the page’s live line before the task arrives, and keeps the same one after', async () => {
    // A region created and filled together is the announcement screen readers drop most often.
    const read = deferred<TaskDetail>();
    taskMock.mockReturnValue(read.promise);
    renderPage();
    const line = pageStatus();
    expect(screen.getByText('Loading task')).toBeInTheDocument();
    expect(line).not.toHaveAttribute('aria-busy');
    expect(line).toBeEmptyDOMElement();
    // While loading there is no meta row and no note, so their Stack is absent, not an empty box whose gap would sit
    // above the loading state: the live line is the page body's first child, and nothing beside it is empty.
    expect(line.previousElementSibling).toBeNull();
    expect([...line.parentElement!.children].filter((el) => el !== line && el.childElementCount === 0)).toEqual([]);
    await act(async () => read.resolve(detail()));
    await screen.findByRole('heading', { level: 1, name: 'Zero open support tickets' });
    expect(pageStatus()).toBe(line);
    // Once the task is in, the meta row's Stack draws above the same line.
    expect(line.previousElementSibling).not.toBeNull();
  });

  it('clearing the notes reads the task again', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ task: report({ agentNotes: null }) }));
    clearMock.mockResolvedValue({ cleared: true });
    await renderReady();
    openAboutRow(/^Quill’s notes/);
    fireEvent.click(screen.getByRole('button', { name: 'Clear notes' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear notes' }));
    expect(await screen.findByText('Notes cleared.')).toBeInTheDocument();
    expect(clearMock).toHaveBeenCalledWith('a1', 't1');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText('None. It keeps notes here between check-ins.'),
    ).toBeInTheDocument();
  });

  it('shows the check-ins under the latest update, without repeating it', async () => {
    const older = (h: number, said: string) => ({
      firedAt: new Date(2026, 9, 22, h, 0).toISOString(),
      status: 'ok' as const,
      error: null,
      report: { status: 'off-track' as const, update: said, reading: null },
      conversationId: null,
    });
    const base = detail();
    taskMock.mockResolvedValue(
      detail({
        updates: [
          ...base.updates,
          older(9, 'Nine open.'),
          older(8, 'Eight open.'),
          older(7, 'Seven open.'),
          older(6, 'Six open.'),
          older(5, 'Five open.'),
        ],
      }),
    );
    await renderReady();
    const updates = screen.getByRole('region', { name: 'Updates' });
    // The latest card already says the newest, so the list starts after it.
    expect(within(updates).queryByText('3 open. I’m answering #4411 and #4412 now.')).toBeNull();
    // The newest three, then the rest behind "N earlier".
    expect(within(updates).getByText('Nine open.')).toBeInTheDocument();
    expect(within(updates).getByText('Seven open.')).toBeInTheDocument();
    expect(within(updates).queryByText('Six open.')).toBeNull();
    const earlier = within(updates).getByRole('button', { name: '2 earlier' });
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(earlier);
    expect(earlier).toHaveAttribute('aria-expanded', 'true');
    expect(within(updates).getByText('Six open.')).toBeInTheDocument();
    expect(within(updates).getByText('Five open.')).toBeInTheDocument();
  });

  it('no empty check-ins card when the latest card holds the only check-in and the ask holds the reply box', async () => {
    // The default task: one check-in, which the latest card shows, and an ask.
    taskMock.mockResolvedValue(detail({ kind: 'get-done' }));
    await renderReady();
    expect(screen.queryByRole('region', { name: 'Updates' })).toBeNull();
    expect(screen.getAllByRole('textbox')).toEqual([within(askBanner()).getByRole('textbox')]);
  });

  it('the check-ins card stays for the reply box when there is no ask, even with nothing earlier', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ ask: null }) }));
    await renderReady();
    const updates = screen.getByRole('region', { name: 'Updates' });
    expect(within(updates).queryAllByRole('listitem')).toEqual([]);
    expect(screen.getByRole('textbox', { name: 'Reply to Quill about this task' })).toBeInTheDocument();
  });

  it('a reply sent since the latest update doesn’t make that update show twice', async () => {
    taskMock.mockResolvedValue(
      detail({
        task: report({ ask: null }),
        replies: [{ sentAt: new Date(2026, 9, 22, 11, 0).toISOString(), text: 'Leave #4410 for Sam.', byYou: true }],
      }),
    );
    await renderReady();
    const updates = screen.getByRole('region', { name: 'Updates' });
    expect(within(updates).getByText('Leave #4410 for Sam.')).toBeInTheDocument();
    expect(screen.getAllByText('3 open. I’m answering #4411 and #4412 now.')).toHaveLength(1);
  });

  it('the agent’s words are quoted, but our own “can’t show” sentence isn’t', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ ask: null }) }));
    const view = await renderReady();
    expect(within(latestUpdate()).getByText('3 open. I’m answering #4411 and #4412 now.').closest('q')).not.toBeNull();
    view.unmount();
    taskMock.mockResolvedValue(detail({ task: report({ ask: null, update: null }) }));
    await renderReady();
    expect(within(latestUpdate()).getByText('It left an update we can’t show.').closest('q')).toBeNull();
  });

  it.each<[string, { ask: string | null; update: string }, string, boolean]>([
    ['the latest update', { ask: null, update: 'u'.repeat(120) }, 'u'.repeat(120), false],
    ['the ask line in the card', { ask: 'a'.repeat(120), update: 'On it.' }, `Quill asks: ${'a'.repeat(120)}`, true],
  ])('a 120-character token in %s wraps: nothing holds it wide in a row', async (_name, over, text, held) => {
    taskMock.mockResolvedValue(
      detail({ task: report({ ...over }), ...(held ? { noRecentUpdate: { inARow: 1, reason: 'no-report' as const, at: REPORTED, autoPaused: false } } : {}) }),
    );
    await renderReady();
    const card = latestUpdate();
    expect(rowItemsThatWontShrink(within(card).getByText(text), card)).toEqual([]);
  });

  it('a 120-character ask in the banner wraps, and the avatar sits above it, never stretched', async () => {
    const ask = 'a'.repeat(120);
    taskMock.mockResolvedValue(detail({ task: report({ ask }) }));
    await renderReady();
    const banner = askBanner();
    expect(rowItemsThatWontShrink(within(banner).getByText(ask), banner)).toEqual([]);
    const avatar = banner.querySelector('.ax-w-avatar-sm');
    expect(avatar).not.toBeNull();
    // Its own row, so the banner's column can't stretch it.
    expect(avatar!.parentElement).toHaveClass('ax-flex', 'ax-flex-row');
  });

  it('someone who can’t edit sees each About row’s state, never an Edit they can’t use', async () => {
    taskMock.mockResolvedValue(detail({ permissions: { fire: true, stop: true, edit: false } }));
    const view = await renderReady();
    openAboutRow(/^App updates/);
    expect(within(about()).getByText('Off.')).toBeInTheDocument();
    expect(within(about()).queryByText(/Edit task/)).toBeNull();
    view.unmount();
    taskMock.mockResolvedValue(
      detail({
        kind: 'repeat',
        task: null,
        permissions: { fire: true, stop: true, edit: false },
        repeat: { lastRunAt: null, status: null, error: null, warning: null, active: 0, waiting: 0, sharedThread: true, appUpdates: false },
      }),
    );
    await renderReady();
    openAboutRow(/^Memory between runs/);
    expect(within(about()).getByText(/This job uses a shared thread/)).toBeInTheDocument();
    expect(within(about()).queryByText(/Edit/)).toBeNull();
  });

  it('a check-in a restart cut off says so in plain words', async () => {
    taskMock.mockResolvedValue(
      detail({
        task: report({ ask: null }),
        updates: [
          ...detail().updates,
          {
            firedAt: new Date(2026, 9, 22, 9, 0).toISOString(),
            status: 'error',
            error: 'The routine run was interrupted by a host restart.',
            report: null,
            conversationId: null,
          },
        ],
      }),
    );
    await renderReady();
    const updates = screen.getByRole('region', { name: 'Updates' });
    expect(
      within(updates).getByText('Stopped early because we restarted. It tries again next time.'),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/routine|host restart/i);
  });
});

describe('TaskPage: a get-done task (TASK-948)', () => {
  const STEPS = [
    { id: 's1', text: 'Export every article', done: true, byAgent: true },
    { id: 's2', text: 'Check the redirects', done: false, byAgent: false },
  ];

  it('names a get-done task’s kind, and shows its steps between the latest update and the brief (TASK-948)', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    await renderReady();
    expect(chip('Get something done')).toBeInTheDocument();
    expect(chip(/^Quill checks in every hour/)).toBeInTheDocument();
    // Seen as "1/2", heard as the whole count.
    const steps = screen.getByRole('heading', { level: 2, name: 'Steps · 1 of 2 done' });
    expect(within(steps).getByText('1/2')).toHaveAttribute('aria-hidden', 'true');
    const after = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(after(latestUpdate(), steps)).toBeTruthy();
    expect(after(steps, screen.getByRole('region', { name: 'About this task' }))).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Check the redirects' })).toBeInTheDocument();
  });

  // TASK-952 landed first: its reading block sits right under the latest update it came with, so a
  // get-done page reads update, reading, steps, then the brief.
  it('draws the agent’s reading under the latest update, then the steps, then the brief', async () => {
    taskMock.mockResolvedValue(
      detail({ kind: 'get-done', steps: STEPS, task: report({ reading: { label: 'Articles moved', value: 40 } }) }),
    );
    await renderReady();
    const reading = screen.getByRole('region', { name: 'Quill’s reading' });
    const steps = screen.getByRole('heading', { level: 2, name: 'Steps · 1 of 2 done' });
    const brief = screen.getByRole('region', { name: 'About this task' });
    const after = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(after(latestUpdate(), reading)).toBeTruthy();
    expect(after(reading, steps)).toBeTruthy();
    expect(after(steps, brief)).toBeTruthy();
  });

  it('a stay-on-top page has no steps section, and keeps its kind line', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    expect(screen.queryByRole('heading', { name: /^Steps/ })).toBeNull();
    expect(chip('Stay on top of something')).toBeInTheDocument();
  });

  it('a paused get-done task with no schedule still names its kind', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', schedule: null }));
    await renderReady();
    expect(chip('Get something done')).toBeInTheDocument();
    expect(screen.queryByText(/Quill checks in/)).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Steps' })).toBeInTheDocument();
  });

  it('a tick on a get-done page shows the answer’s steps without reading the task again (TASK-949)', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    stepsMock.mockResolvedValue({ steps: STEPS.map((step) => ({ ...step, done: true })), skipped: 0 });
    await renderReady();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check the redirects' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Steps · 2 of 2 done' }),
    ).toBeInTheDocument();
    expect(stepsMock).toHaveBeenCalledWith('a1', 't1', {
      requestId: expect.any(String),
      ops: [{ op: 'tick', id: 's2' }],
    });
    expect(screen.getByRole('checkbox', { name: 'Check the redirects' })).toBeChecked();
    expect(taskMock).toHaveBeenCalledTimes(1);
  });
});

describe('TaskPage: a get-done task’s finish date (TASK-951)', () => {
  const FB = { date: '2026-11-14', daysLeft: 23 };

  it('a get-done task shows its finish date as a meta chip; a stay-on-top task shows no finish date at all', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', finishBy: FB }));
    const view = await renderReady();
    // "Nov 14 · 23 days" on screen; the whole line is its description. The chip opens the date's field.
    const date = screen.getByRole('button', { name: 'Change finish date' });
    expect(date).toHaveAccessibleDescription(finishByLine(FB));
    expect(within(date).getByText('Nov 14 · 23 days')).toHaveAttribute('aria-hidden', 'true');
    expect(chip('Get something done').compareDocumentPosition(date) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    view.unmount();

    // A stay-on-top task that carries a date (it can't, but the page must not trust that) shows none.
    taskMock.mockResolvedValue(detail({ kind: 'stay-on-top', finishBy: FB }));
    await renderReady();
    expect(screen.queryByText(/Finish by/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change finish date' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a finish date' })).toBeNull();
  });

  it('a get-done task with no date offers Add a finish date', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done' }));
    await renderReady();
    expect(screen.getByRole('button', { name: 'Add a finish date' })).toBeInTheDocument();
  });

  it('a saved date shows at once, and the page reads the task again', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done' }));
    await renderReady();
    expect(taskMock).toHaveBeenCalledTimes(1);
    finishByMock.mockResolvedValueOnce({ finishBy: FB });
    // The re-read the save starts answers too, with the date the host now has.
    taskMock.mockResolvedValue(detail({ kind: 'get-done', finishBy: FB }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a finish date' }));
    fireEvent.change(screen.getByLabelText('Finish by'), { target: { value: '2026-11-14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Change finish date' })).toHaveAccessibleDescription(
      finishByLine(FB),
    );
    // With the browser's own zone, whatever zone the runner is in (TASK-955).
    expect(finishByMock).toHaveBeenCalledWith('a1', 't1', '2026-11-14', browserTimeZone());
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check now' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Change finish date' })).toHaveAccessibleDescription(
      finishByLine(FB),
    );
  });

  it('shows the saved date before the re-read settles, and keeps it when the re-read fails (the page applies the answer)', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done' }));
    await renderReady();
    finishByMock.mockResolvedValueOnce({ finishBy: FB });
    // The re-read the save starts hangs until the test says so.
    const reread = deferred<TaskDetail>();
    taskMock.mockReturnValueOnce(reread.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Add a finish date' }));
    fireEvent.change(screen.getByLabelText('Finish by'), { target: { value: '2026-11-14' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // On screen from the PUT's own answer, with the re-read still in flight.
    const date = await screen.findByRole('button', { name: 'Change finish date' });
    expect(date).toHaveAccessibleDescription(finishByLine(FB));
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    // The re-read fails; the date the host just confirmed stays.
    await act(async () => {
      reread.reject(new WorkspaceApiError(TASK_PATH, 503));
      await Promise.resolve();
    });
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Change finish date' })).toHaveAccessibleDescription(
      finishByLine(FB),
    );
  });
});

describe('TaskPage: a missed check-in (TASK-930)', () => {
  const MISSED = new Date(2026, 9, 22, 11, 2).toISOString();
  const MISSED_WORDS = '58 min ago';
  const LAST_UPDATE = '3 open. I’m answering #4411 and #4412 now.';
  const AUTO_PAUSED = 'Paused after 5 check-ins in a row didn’t leave an update.';

  function missed(over: Partial<TaskNoRecentUpdate> = {}): TaskNoRecentUpdate {
    return { inARow: 1, reason: 'no-report', at: MISSED, autoPaused: false, ...over };
  }

  /** The missed check-in's banner, named by its mark's word. */
  function missBanner(word: string): HTMLElement {
    return screen.getByRole('region', { name: word });
  }

  /** The page's own button, not the miss banner's button of the same name (the fix under its sentence). */
  function pageButton(name: string, banner = 'Needs you'): HTMLElement {
    const own = screen.getAllByRole('button', { name }).filter((b) => !missBanner(banner).contains(b));
    expect(own).toHaveLength(1);
    return own[0]!;
  }

  function missedEntry(
    over: Partial<TaskDetail['updates'][number]> = {},
  ): TaskDetail['updates'][number] {
    return { firedAt: MISSED, status: 'ok', error: null, report: null, conversationId: null, ...over };
  }

  it('a check-in that left no report leads with No recent update, the reason and the fix, then the last update, muted', async () => {
    taskMock.mockResolvedValue(
      detail({ task: report({ status: 'on-track', ask: null }), noRecentUpdate: missed() }),
    );
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady();
    const banner = missBanner('No recent update');
    const text = banner.textContent ?? '';
    const positions = [
      'No recent update',
      'It checked in but didn’t say how it went.',
      `Last check-in ${MISSED_WORDS} · Next check ${NEXT_WORDS}`,
      'Press Check now to try again.',
    ].map((line) => {
      expect(within(banner).getByText(line)).toBeInTheDocument();
      return text.indexOf(line);
    });
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // The banner comes first; the latest card still shows the last update, with its own time.
    const latest = latestUpdate();
    expect(banner.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(latest).getByText(LAST_UPDATE)).toBeInTheDocument();
    expect(within(latest).getByText(`Checked ${REPORTED_WORDS} · Next check ${NEXT_WORDS}`)).toHaveClass('ax-sr-only');
    // The stale status is not drawn as if it were current: the pill says the miss.
    expect(screen.queryByText('On track')).toBeNull();
    // The fix is a button, named for what it does and described by the sentence, that does it.
    const fix = within(banner).getByRole('button', { name: 'Check now' });
    expect(fix).toHaveAccessibleDescription('Press Check now to try again.');
    fireEvent.click(fix);
    await waitFor(() => expect(fireNowMock).toHaveBeenCalledTimes(1));
  });

  it('a needs-you report followed by one miss stays Needs you and keeps its ask, muted', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed() }));
    await renderReady();
    expect(missBanner('Needs you')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'No recent update' })).toBeNull();
    // The miss holds the banner, so the ask stays in the latest card, muted, after the update.
    expect(screen.queryByRole('region', { name: 'Quill asks' })).toBeNull();
    const latest = latestUpdate();
    const ask = within(latest).getByText(
      'Quill asks: Want me to draft a reply to #4410 for you to send?',
    );
    expect(ask).toHaveClass('ax-text-fg-muted');
    const text = latest.textContent ?? '';
    expect(text.indexOf(LAST_UPDATE)).toBeLessThan(text.indexOf('Quill asks:'));
  });

  it('an off-track report followed by one miss stays Off track', async () => {
    taskMock.mockResolvedValue(
      detail({ task: report({ status: 'off-track', ask: null }), noRecentUpdate: missed() }),
    );
    await renderReady();
    expect(missBanner('Off track')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'No recent update' })).toBeNull();
  });

  it('three in a row read Needs you with the count', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed({ inARow: 3 }) }));
    await renderReady();
    const banner = missBanner('Needs you');
    expect(screen.queryByRole('region', { name: 'No recent update' })).toBeNull();
    expect(
      within(banner).getByText(
        'Its last 3 check-ins didn’t leave an update. It checked in but didn’t say how it went.',
      ),
    ).toBeInTheDocument();
  });

  it('a task that never reported shows the miss without a last update', async () => {
    taskMock.mockResolvedValue(detail({ task: null, updates: [], noRecentUpdate: missed() }));
    await renderReady();
    expect(missBanner('No recent update')).toBeInTheDocument();
    expect(within(latestUpdate()).getByText(`No update yet. It’ll check in ${NEXT_WORDS}.`)).toBeInTheDocument();
    expect(within(latestUpdate()).queryByText(/Checked/)).toBeNull();
  });

  it('See what it did opens the check-in that missed, not a newer one', async () => {
    const newer = new Date(2026, 9, 22, 11, 30).toISOString();
    taskMock.mockResolvedValue(
      detail({
        noRecentUpdate: missed(),
        updates: [
          missedEntry({ firedAt: newer, conversationId: 'c-newer' }),
          missedEntry({ conversationId: 'c-missed' }),
        ],
      }),
    );
    const { onNavigate } = await renderReady();
    const link = within(missBanner('Needs you')).getByRole('link', { name: 'See what it did' });
    expect(link).toHaveAttribute('href', '/workspace/tasks/a1/t1/checkins/c-missed');
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith({
      kind: 'task-checkin',
      agentId: 'a1',
      routineId: 't1',
      conversationId: 'c-missed',
    });
  });

  it('no See what it did when the check-in that missed has no conversation', async () => {
    taskMock.mockResolvedValue(
      detail({ noRecentUpdate: missed(), updates: [missedEntry({ conversationId: null })] }),
    );
    await renderReady();
    expect(within(missBanner('Needs you')).queryByRole('link')).toBeNull();
  });

  it('a too-long brief points at the shared Edit action', async () => {
    window.history.replaceState(null, '', '/workspace/tasks/a1/t1');
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed({ reason: 'brief-too-long' }) }));
    await renderReady();
    const banner = missBanner('Needs you');
    expect(within(banner).getByText('Its instructions are too long to load.')).toBeInTheDocument();
    expect(within(banner).getByText('Shorten “What should Quill do?” in Edit.')).toBeInTheDocument();
    const fix = within(banner).getByRole('button', { name: 'Edit' });
    expect(fix).toHaveAccessibleDescription('Shorten “What should Quill do?” in Edit.');
    expect(fix).toBeEnabled();
    fireEvent.click(fix);
    // The task editor's own page (S6b-3a), remembering this task to come back to.
    expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit');
    expect(window.history.state).toEqual({ returnTo: '/workspace/tasks/a1/t1' });
  });

  it('every Edit opens the task editor’s own page, remembering the task to come back to (S6b-3a)', async () => {
    window.history.replaceState(null, '', '/workspace/tasks/a1/t1');
    taskMock.mockResolvedValue(detail());
    await renderReady();
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit task' }));
    // A menu item's action runs once the menu has closed.
    await waitFor(() => expect(window.location.pathname).toBe('/workspace/tasks/a1/t1/edit'));
    expect(window.history.state).toEqual({ returnTo: '/workspace/tasks/a1/t1' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a too-long brief, for a viewer who can’t edit, says who needs to shorten it and has no settings link', async () => {
    taskMock.mockResolvedValue(
      detail({
        permissions: { fire: true, stop: true, edit: false },
        noRecentUpdate: missed({ reason: 'brief-too-long' }),
      }),
    );
    await renderReady();
    const banner = missBanner('Needs you');
    expect(
      within(banner).getByText(
        'Someone who manages this agent’s tasks needs to shorten “What should Quill do?” in Edit.',
      ),
    ).toBeInTheDocument();
    // Words only: nothing to press for someone who can't.
    expect(within(banner).queryByRole('button')).toBeNull();
    expect(within(banner).queryByText(/Shorten/)).toBeNull();
  });

  it('a miss with nothing to press shows its sentence and no button', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed({ reason: 'interrupted' }) }));
    await renderReady();
    const banner = missBanner('Needs you');
    expect(
      within(banner).getByText('Nothing to do. It’ll try again at its next check-in.'),
    ).toBeInTheDocument();
    expect(within(banner).queryByRole('button')).toBeNull();
  });

  it('the Check now fix is held while its check-in is out', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed({ reason: 'failed' }) }));
    fireNowMock.mockReturnValue(new Promise(() => {}));
    await renderReady();
    const fix = within(missBanner('Needs you')).getByRole('button', { name: 'Check now' });
    expect(fix).toBeEnabled();
    fireEvent.click(fix);
    await waitFor(() => expect(fixButton()).toBeDisabled());
    expect(fireNowMock).toHaveBeenCalledTimes(1);

    function fixButton(): HTMLElement {
      return within(missBanner('Needs you')).getByRole('button', { name: 'Check now' });
    }
  });

  it('only a too-long brief gets the settings link', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed({ reason: 'failed' }) }));
    await renderReady();
    expect(within(missBanner('Needs you')).queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('a paused task’s fix says to resume, never Check now', async () => {
    taskMock.mockResolvedValue(
      detail({ enabled: false, nextCheckAt: null, noRecentUpdate: missed() }),
    );
    await renderReady();
    const banner = missBanner('Needs you');
    const fix = within(banner).getByRole('button', { name: 'Resume' });
    expect(fix).toBeEnabled();
    expect(fix).toHaveAccessibleDescription('Press Resume, and it’ll try again at its next check-in.');
    expect(within(banner).queryByText(/Press Check now/)).toBeNull();
    expect(within(banner).getByText(`Last check-in ${MISSED_WORDS} · Paused`)).toBeInTheDocument();
  });

  it('a viewer who can’t press Check now is not told to', async () => {
    taskMock.mockResolvedValue(
      detail({
        permissions: { fire: false, stop: false, edit: true },
        noRecentUpdate: missed({ reason: 'failed' }),
      }),
    );
    await renderReady();
    const banner = missBanner('Needs you');
    expect(within(banner).getByText('It’ll try again at its next check-in.')).toBeInTheDocument();
    expect(within(banner).queryByRole('button')).toBeNull();
    expect(within(banner).queryByText(/Press Check now/)).toBeNull();
  });

  it('a viewer who can’t resume is not told to press Resume', async () => {
    taskMock.mockResolvedValue(
      detail({
        enabled: false,
        nextCheckAt: null,
        permissions: { fire: true, stop: true, edit: false },
        noRecentUpdate: missed({ reason: 'failed' }),
      }),
    );
    await renderReady();
    const banner = missBanner('Needs you');
    expect(
      within(banner).getByText('Only someone who manages this agent’s tasks can resume it.'),
    ).toBeInTheDocument();
    expect(within(banner).queryByText(/Press Resume/)).toBeNull();
  });

  it('an auto-paused task says why it’s paused and how to resume', async () => {
    taskMock.mockResolvedValue(
      detail({
        enabled: false,
        nextCheckAt: null,
        noRecentUpdate: missed({ inARow: 5, autoPaused: true }),
      }),
    );
    await renderReady();
    const note = `${AUTO_PAUSED} Fix what’s below, then Resume.`;
    expect(pageNote(note)).toBeInTheDocument();
    expect(screen.queryByText(PAUSED_NOTE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Check now' })).toHaveAccessibleDescription(note);
    expect(pageButton('Resume')).toBeEnabled();
    // The banner's fix resumes too, described by its sentence.
    expect(within(missBanner('Needs you')).getByRole('button', { name: 'Resume' })).toHaveAccessibleDescription(
      'Press Resume, and it’ll try again at its next check-in.',
    );
    // Not the plain paused line: this one is shown, since the pill can't say why.
    expect(pageNote(note)).not.toHaveClass('ax-sr-only');
    expect(
      within(missBanner('Needs you')).getByText(
        'Its last 5 check-ins didn’t leave an update. It checked in but didn’t say how it went.',
      ),
    ).toBeInTheDocument();
  });

  it('without edit, an auto-paused task says only someone who manages the tasks can resume it', async () => {
    taskMock.mockResolvedValue(
      detail({
        enabled: false,
        nextCheckAt: null,
        permissions: { fire: true, stop: true, edit: false },
        noRecentUpdate: missed({ inARow: 5, autoPaused: true }),
      }),
    );
    await renderReady();
    const note = `${AUTO_PAUSED} Only someone who manages this agent’s tasks can resume or copy it.`;
    expect(pageNote(note)).toBeInTheDocument();
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toBeDisabled();
    expect(resume).toHaveAccessibleDescription(note);
  });

  it('a task a person paused after a miss keeps the ordinary paused note', async () => {
    taskMock.mockResolvedValue(
      detail({ enabled: false, nextCheckAt: null, noRecentUpdate: missed({ inARow: 2 }) }),
    );
    await renderReady();
    expect(pageNote(PAUSED_NOTE)).toBeInTheDocument();
  });

  it('Resume on an auto-paused task sends enabled true and reads the task again', async () => {
    taskMock
      .mockResolvedValueOnce(
        detail({
          enabled: false,
          revision: 'rev-9',
          nextCheckAt: null,
          noRecentUpdate: missed({ inARow: 5, autoPaused: true }),
        }),
      )
      .mockResolvedValue(detail({ revision: 'rev-10' }));
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady();
    expect(pageNote(AUTO_PAUSED, { exact: false })).toBeInTheDocument();
    expect(within(missBanner('Needs you')).getByText(/didn’t leave an update/)).toBeInTheDocument();
    fireEvent.click(pageButton('Resume'));
    await screen.findByRole('button', { name: 'Pause' });
    expect(updateMock).toHaveBeenCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-9',
      requestId: expect.any(String),
      patch: { enabled: true },
    });
    expect(taskMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(AUTO_PAUSED, { exact: false })).toBeNull();
    expect(screen.queryByText(/didn’t leave an update/)).toBeNull();
  });

  it('a miss time it can’t read shows no time, never Invalid Date', async () => {
    taskMock.mockResolvedValue(
      detail({
        noRecentUpdate: missed({ at: 'not a time' }),
        task: report({ reportedAt: 'also not a time' }),
      }),
    );
    await renderReady();
    const banner = missBanner('Needs you');
    const latest = latestUpdate();
    expect(banner.textContent).not.toContain('Invalid Date');
    expect(latest.textContent).not.toContain('Invalid Date');
    expect(within(banner).getByText(`Next check ${NEXT_WORDS}`)).toBeInTheDocument();
    expect(within(latest).getByText(`Next check ${NEXT_WORDS}`)).toBeInTheDocument();
    expect(within(latest).getByText(LAST_UPDATE)).toBeInTheDocument();
  });

  it('draws an agent-written last update as text', async () => {
    taskMock.mockResolvedValue(
      detail({
        noRecentUpdate: missed(),
        task: report({ update: '**bold** <img src=x onerror=alert(1)>' }),
      }),
    );
    const { container } = await renderReady();
    expect(container.querySelector('img')).toBeNull();
    expect(
      within(latestUpdate()).getByText('**bold** <img src=x onerror=alert(1)>').textContent,
    ).toBe('**bold** <img src=x onerror=alert(1)>');
  });

  it('an unreadable last update says so', async () => {
    taskMock.mockResolvedValue(detail({ noRecentUpdate: missed(), task: report({ update: null }) }));
    await renderReady();
    expect(within(latestUpdate()).getByText('It left an update we can’t show.')).toBeInTheDocument();
  });
});

describe('TaskPage: replies and checking in now (TASK-931)', () => {
  const BOX = 'Reply to Quill about this task';
  const FINISHED = 'Quill finished checking in.';
  const DIDNT_FINISH = 'The check-in didn’t finish. The reason is under Updates.';
  const STILL = 'Still checking in. Its update will be under Updates when it’s done.';

  /** A check-in that landed after the press: a new time and its own conversation. */
  function landed(over: Partial<TaskDetail['updates'][number]> = {}): TaskDetail {
    const base = detail();
    return detail({
      updates: [
        {
          firedAt: new Date(Date.now()).toISOString(),
          status: 'ok',
          error: null,
          report: { status: 'on-track', update: 'All answered.', reading: null },
          conversationId: 'c-new',
          ...over,
        },
        ...base.updates,
      ],
    });
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** Check now, answered ok, and the re-read after it done. */
  async function checkNow() {
    fireNowMock.mockResolvedValue({ status: 'ok' });
    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    await settled(check, 2);
    return check;
  }

  async function sendReply(text: string) {
    const box = screen.getByRole('textbox', { name: BOX });
    fireEvent.change(box, { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(replyMock).toHaveBeenCalledTimes(1));
  }

  it('with no ask, the reply box sits under Updates, one line, its helper its hidden description', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ ask: null }) }));
    await renderReady();
    const updates = screen.getByRole('region', { name: 'Updates' });
    const box = screen.getByRole('textbox', { name: BOX });
    expect(updates.contains(box)).toBe(false);
    expect(updates.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box).toHaveAttribute('rows', '1');
    const helper = screen.getByText(
      'Quill reads your replies every time it checks in. Sending one starts a check-in, or queues it if one is running.',
    );
    expect(helper).toHaveClass('ax-sr-only');
    expect(box).toHaveAccessibleDescription(helper.textContent!);
    // Send is an icon, named and in a tooltip.
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('opened by the list’s Reply, the page puts the cursor in the reply box once, when the task is ready', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady({ focusReply: true });
    const box = within(askBanner()).getByRole('textbox', { name: BOX });
    await waitFor(() => expect(document.activeElement).toBe(box));
    // Once: a later read doesn't take focus back.
    const check = screen.getByRole('button', { name: 'Check now' });
    act(() => check.focus());
    fireEvent.click(check);
    await settled(check, 2);
    expect(document.activeElement).not.toBe(box);
  });

  it('with no ask, the list’s Reply lands in the box under Updates; a plain visit focuses nothing', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ ask: null }) }));
    const view = await renderReady({ focusReply: true });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: BOX })));
    view.unmount();
    await renderReady();
    expect(document.activeElement).toBe(document.body);
  });

  it('an ask puts the reply box inline in its banner, and there is no other', async () => {
    taskMock.mockResolvedValue(detail());
    replyMock.mockResolvedValue({ checkIn: 'started' });
    await renderReady();
    const ask = askBanner();
    const box = within(ask).getByRole('textbox', { name: BOX });
    expect(screen.getAllByRole('textbox')).toEqual([box]);
    expect(within(latestUpdate()).queryByRole('button', { name: 'Reply' })).toBeNull();
    // Enter sends from the one-line box; Shift+Enter is a new line.
    fireEvent.change(box, { target: { value: 'Yes, draft it.' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(replyMock).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(replyMock).toHaveBeenCalledWith('a1', 't1', { text: 'Yes, draft it.', requestId: expect.any(String) }),
    );
    expect(await within(ask).findByText('Sent. Quill started checking in.')).toBeInTheDocument();
  });

  it('a paused task’s box says, on screen, it’ll be read once resumed', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    await renderReady();
    expect(
      screen.getByText('It’s paused, so Quill will read this once you resume it.'),
    ).not.toHaveClass('sr-only');
    expect(
      screen.getByText('It’s paused, so Quill will read this once you resume it.'),
    ).not.toHaveClass('ax-sr-only');
  });

  it('an owner who can’t manage the agent’s tasks isn’t promised a check-in', async () => {
    taskMock.mockResolvedValue(detail({ permissions: { fire: false, stop: false, edit: false } }));
    await renderReady();
    expect(screen.getByText('Quill reads your replies every time it checks in.')).toBeInTheDocument();
    expect(screen.queryByText(/Sending one starts a check-in/)).toBeNull();
  });

  it('Reply beside an ask the banner can’t hold focuses the box under Updates', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', task: report({ doneClaimed: true }) }));
    await renderReady();
    const reply = within(latestUpdate()).getByRole('button', { name: 'Reply' });
    fireEvent.click(reply);
    const box = screen.getByRole('textbox', { name: BOX });
    expect(document.activeElement).toBe(box);
    expect(screen.getByRole('region', { name: 'Updates' }).compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no Reply when the agent asks nothing', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ ask: null }) }));
    await renderReady();
    expect(within(latestUpdate()).queryByRole('button', { name: 'Reply' })).toBeNull();
  });

  it('the missed check-in card’s muted ask has Reply too', async () => {
    taskMock.mockResolvedValue(
      detail({
        noRecentUpdate: {
          inARow: 1,
          reason: 'no-report',
          at: new Date(2026, 9, 22, 11, 2).toISOString(),
          autoPaused: false,
        },
      }),
    );
    await renderReady();
    const latest = latestUpdate();
    expect(
      within(latest).getByText('Quill asks: Want me to draft a reply to #4410 for you to send?'),
    ).toHaveClass('ax-text-fg-muted');
    fireEvent.click(within(latest).getByRole('button', { name: 'Reply' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: BOX }));
  });

  it('a reply that started a check-in reads the task again at once and shows Checking in now…, hidden from the screen reader because the box said it', async () => {
    taskMock.mockResolvedValue(detail());
    replyMock.mockResolvedValue({ checkIn: 'started' });
    await renderReady();
    await sendReply('Refunds under $100 are fine.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    const line = await within(pageStatus()).findByText(CHECKING_IN);
    expect(line).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
  });

  it('clears the reply receipt after its check-in arrives, keeps the box and does not revive it on Check now (TASK-940)', async () => {
    taskMock.mockResolvedValue(detail());
    replyMock.mockResolvedValue({ checkIn: 'started' });
    await renderReady();
    await sendReply('Please draft it.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Sent. Quill started checking in.')).toBeInTheDocument();
    const box = screen.getByRole('textbox', { name: BOX });
    box.focus();
    taskMock.mockResolvedValue(landed());
    await advance(10_000);
    expect(screen.queryByText('Sent. Quill started checking in.')).toBeNull();
    expect(screen.getByRole('textbox', { name: BOX })).toBe(box);
    expect(document.activeElement).toBe(box);
    fireNowMock.mockResolvedValue({ status: 'ok' });
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(4));
    expect(screen.queryByText('Sent. Quill started checking in.')).toBeNull();
  });

  it('a reply answering replayed starts the poll too: Checking in now…, and a re-read at 10 seconds', async () => {
    taskMock.mockResolvedValue(detail());
    replyMock.mockResolvedValue({ checkIn: 'replayed' });
    await renderReady();
    await sendReply('Refunds under $100 are fine.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(await within(pageStatus()).findByText(CHECKING_IN)).toBeInTheDocument();
    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(3);
  });

  it('a replayed reply recognizes a check-in already read since its first unconfirmed send', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    await checkNow();
    replyMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ checkIn: 'replayed' });
    await sendReply('Refunds under $100 are fine.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    const completed = landed({ firedAt: new Date(Date.now() + 1000).toISOString() });
    taskMock.mockResolvedValue(completed);
    await advance(10_000);
    expect(await within(pageStatus()).findByText(FINISHED)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(replyMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(4));
    expect(replyMock.mock.calls[1]![2].requestId).toBe(replyMock.mock.calls[0]![2].requestId);
    expect(within(pageStatus()).queryByText(CHECKING_IN)).toBeNull();
    expect(within(pageStatus()).getByText(FINISHED)).toBeInTheDocument();
    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(4);
  });

  it('a reply answering not-allowed starts no poll: no Checking in now…, no re-read at 10 seconds', async () => {
    taskMock.mockResolvedValue(detail({ permissions: { fire: false, stop: false, edit: false } }));
    replyMock.mockResolvedValue({ checkIn: 'not-allowed' });
    await renderReady();
    await sendReply('Refunds under $100 are fine.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Sent. Quill will read it at its next check-in.')).toBeInTheDocument();
    expect(screen.queryByText(CHECKING_IN)).toBeNull();
    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(CHECKING_IN)).toBeNull();
  });

  it('after Check now the line is announced', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    await checkNow();
    const line = within(pageStatus()).getByText(CHECKING_IN);
    expect(line).not.toHaveAttribute('aria-hidden');
    expect(line.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('a queued reply refreshes the page and says it is saved without claiming a new check-in is running', async () => {
    taskMock.mockResolvedValue(detail());
    replyMock.mockResolvedValue({ checkIn: 'queued' });
    await renderReady();
    await sendReply('Read this after the current check-in.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Sent. Quill’s next check-in is queued. It will read your reply then.')).toBeInTheDocument();
    expect(pageStatus()).toBeEmptyDOMElement();
    await advance(30_000);
    expect(taskMock).toHaveBeenCalledTimes(2);
  });

  it('a reply to a paused task reads the task again and doesn’t say it’s checking in', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    replyMock.mockResolvedValue({ checkIn: 'paused' });
    await renderReady();
    await sendReply('Back on Monday.');
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(pageStatus()).toBeEmptyDOMElement();
    await advance(30_000);
    expect(taskMock).toHaveBeenCalledTimes(2);
  });

  it('after Check now the page reads the task every 10 seconds until its update arrives, then says it finished', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail())
      .mockImplementation(async () => landed());
    await renderReady();
    await checkNow();
    expect(within(pageStatus()).getByText(CHECKING_IN)).toBeInTheDocument();

    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(3);
    expect(within(pageStatus()).getByText(CHECKING_IN)).toBeInTheDocument();
    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(4);
    expect(pageStatus()).toHaveTextContent(FINISHED);
    await advance(30_000);
    expect(taskMock).toHaveBeenCalledTimes(4);
    expect(pageStatus()).toHaveTextContent(FINISHED);
  });

  it('the 10-second re-reads leave Check now and Pause pressable and raise no refresh alert, even when one fails', async () => {
    const pending = deferred<TaskDetail>();
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail())
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new WorkspaceApiError(TASK_PATH, 503))
      .mockResolvedValue(detail());
    await renderReady();
    const check = await checkNow();
    const pause = screen.getByRole('button', { name: 'Pause' });

    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(3);
    expect(check).toBeEnabled();
    expect(pause).toBeEnabled();
    await act(async () => pending.resolve(detail()));

    await advance(10_000);
    expect(taskMock).toHaveBeenCalledTimes(4);
    expect(check).toBeEnabled();
    expect(pause).toBeEnabled();
    expect(
      screen.queryByText('We couldn’t refresh this task just now, so what you see may be out of date.'),
    ).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(pageStatus()).getByText(CHECKING_IN)).toBeInTheDocument();
  });

  it('a check-in that didn’t finish says so when it arrives', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail())
      .mockImplementation(async () =>
        landed({ status: 'error', error: 'It couldn’t start.', report: null }),
      );
    await renderReady();
    await checkNow();
    await advance(10_000);
    expect(pageStatus()).toHaveTextContent(DIDNT_FINISH);
    expect(pageStatus()).not.toHaveTextContent(FINISHED);
  });

  it('after five minutes it stops reading and says it’s still checking in', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    await checkNow();
    // The real clock runs too (`shouldAdvanceTime`), so the edge itself is
    // pinned in `use-task-poll.test.ts`; here, either side of it.
    await advance(290_000);
    expect(within(pageStatus()).getByText(CHECKING_IN)).toBeInTheDocument();
    await advance(10_000);
    expect(pageStatus()).toHaveTextContent(STILL);
    const reads = taskMock.mock.calls.length;
    await advance(60_000);
    expect(taskMock).toHaveBeenCalledTimes(reads);
  });
});

describe('TaskPage: the agent’s reading (TASK-952)', () => {
  const OPEN_3 = { label: 'Open tickets', value: 3 };
  const SAID = '3 open. I’m answering #4411 and #4412 now.';

  function readingBlock(): HTMLElement {
    return screen.getByRole('region', { name: 'Quill’s reading' });
  }

  it('draws Quill’s reading after the latest update and before the brief', async () => {
    taskMock.mockResolvedValue(detail({ task: report({ reading: OPEN_3 }) }));
    await renderReady();
    const block = readingBlock();
    expect(within(block).getByText('Open tickets')).toBeInTheDocument();
    expect(within(block).getByText('3')).toBeInTheDocument();
    const latest = latestUpdate();
    expect(latest).not.toContainElement(block);
    expect(latest.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const brief = screen.getByRole('region', { name: 'About this task' });
    expect(block.compareDocumentPosition(brief) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws no reading when the latest report has none', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    expect(screen.queryByRole('region', { name: 'Quill’s reading' })).toBeNull();
  });

  it('draws the trend from the check-ins under Updates', async () => {
    taskMock.mockResolvedValue(
      detail({
        task: report({ reading: OPEN_3 }),
        updates: [
          {
            firedAt: REPORTED,
            status: 'ok',
            error: null,
            report: { status: 'needs-you', update: SAID, reading: OPEN_3 },
            conversationId: null,
          },
          {
            firedAt: new Date(2026, 9, 22, 9, 2).toISOString(),
            status: 'ok',
            error: null,
            report: { status: 'on-track', update: '5 open.', reading: { label: 'Open tickets', value: 5 } },
            conversationId: null,
          },
        ],
      }),
    );
    await renderReady();
    const block = readingBlock();
    expect(within(block).getByText('Earlier: 5')).toBeInTheDocument();
    expect(block.querySelector('svg')).not.toBeNull();
  });

  it('keeps the reading under a missed check-in, whose card still shows the last update', async () => {
    taskMock.mockResolvedValue(
      detail({
        task: report({ status: 'on-track', ask: null, reading: OPEN_3 }),
        noRecentUpdate: {
          inARow: 1,
          reason: 'no-report',
          at: new Date(2026, 9, 22, 11, 2).toISOString(),
          autoPaused: false,
        },
      }),
    );
    await renderReady();
    expect(screen.getByRole('region', { name: 'No recent update' })).toBeInTheDocument();
    expect(within(readingBlock()).getByText('Open tickets')).toBeInTheDocument();
  });
});

describe('TaskPage: finishing a task (TASK-950)', () => {
  const STEPS = [
    { id: 's1', text: 'Export every article', done: true, byAgent: true },
    { id: 's2', text: 'Check the redirects', done: false, byAgent: false },
  ];
  const ALL_TICKED = [STEPS[0]!];
  const DONE_AT = new Date(2026, 9, 22, 11, 30).toISOString();
  const DONE_WORDS = '30 min ago';
  const NOT_YET_BOX = 'What’s left for Quill to do?';
  const UNCONFIRMED_DONE =
    'We couldn’t confirm the task was marked done. Try again, and it won’t happen twice.';
  const REPLY_BOX = 'Reply to Quill about this task';

  /** A get-done task whose agent says it thinks it's finished. */
  function claimed(over: Partial<TaskDetail> = {}): TaskDetail {
    return detail({
      kind: 'get-done',
      steps: ALL_TICKED,
      task: report({ status: 'needs-you', ask: null, doneClaimed: true }),
      ...over,
    });
  }

  function doneTask(over: Partial<TaskDetail> = {}): TaskDetail {
    return detail({
      kind: 'get-done',
      enabled: false,
      nextCheckAt: null,
      doneAt: DONE_AT,
      steps: STEPS,
      task: report({ ask: null, doneClaimed: false }),
      ...over,
    });
  }

  const after = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;

  it('under a claim, the missed check-in line sits in the latest update: its hidden heading is h3 under the h2 "Latest update"', async () => {
    taskMock.mockResolvedValue(
      claimed({ noRecentUpdate: { inARow: 1, reason: 'no-report', at: new Date(2026, 9, 22, 11, 2).toISOString(), autoPaused: false } }),
    );
    await renderReady();
    const latest = latestUpdate();
    expect(within(latest).getByRole('heading', { level: 2, name: 'Latest update' })).toBeInTheDocument();
    expect(within(latest).getByRole('heading', { level: 3, name: 'Needs you' })).toHaveClass('ax-sr-only');
  });

  it('a claimed task leads its latest update with the claim, and Mark done is the page’s one primary action', async () => {
    taskMock.mockResolvedValue(claimed());
    await renderReady();
    // The claim is the banner, before the latest update.
    expect(after(claim(), within(latestUpdate()).getByText('3 open. I’m answering #4411 and #4412 now.'))).toBeTruthy();
    expect(within(claim()).getByRole('heading', { level: 2, name: 'Quill thinks this is done.' })).toBeInTheDocument();
    const primary = screen
      .getAllByRole('button')
      .filter((b) => b.className.includes('bg-action'))  // matches both shadcn and ax- primary
      .filter((b) => b.getAttribute('aria-label') !== 'Send')  // the reply box's icon Send is primary too (look only)
      .map((b) => b.textContent);
    expect(primary).toEqual(['Mark done']);
    expect(screen.getByRole('button', { name: 'Check now' })).not.toHaveClass('bg-action');
    expect(screen.getByRole('button', { name: 'Not yet' })).toBeInTheDocument();
  });

  it('a claimed, paused task has Resume as an outline button too', async () => {
    taskMock.mockResolvedValue(claimed({ enabled: false, nextCheckAt: null }));
    await renderReady();
    expect(screen.getByRole('button', { name: 'Resume' })).not.toHaveClass('ax-bg-action');
    expect(within(claim()).getByRole('button', { name: 'Mark done' })).toHaveClass('ax-bg-action');
  });

  it('a claim that came with an ask keeps the ask and its Reply', async () => {
    taskMock.mockResolvedValue(claimed({ task: report({ doneClaimed: true }) }));
    await renderReady();
    const latest = latestUpdate();
    expect(
      within(latest).getByText('Quill asks: Want me to draft a reply to #4410 for you to send?'),
    ).toBeInTheDocument();
    expect(within(latest).getByRole('button', { name: 'Reply' })).toBeInTheDocument();
    expect(within(claim()).getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Quill asks' })).toBeNull();
  });

  it('a claim over a missed check-in says Quill said so, and still offers Mark done and Not yet', async () => {
    taskMock.mockResolvedValue(
      claimed({
        noRecentUpdate: {
          inARow: 1,
          reason: 'no-report',
          at: new Date(2026, 9, 22, 11, 2).toISOString(),
          autoPaused: false,
        },
      }),
    );
    await renderReady();
    const banner = screen.getByRole('region', { name: 'Quill said it thinks this is done.' });
    expect(within(banner).getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Not yet' })).toBeInTheDocument();
    // The miss the banner can't hold stays in the latest card, before the update.
    const latest = latestUpdate();
    const miss = within(latest).getByText('It checked in but didn’t say how it went.');
    expect(after(miss, within(latest).getByText('3 open. I’m answering #4411 and #4412 now.'))).toBeTruthy();
  });

  it('Mark done finishes on the first press with every step ticked, and reads the task again', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockResolvedValue(doneTask({ steps: ALL_TICKED }));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(1));
    expect(completeMock).toHaveBeenCalledWith('a1', 't1', { requestId: expect.any(String) });
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/^You marked this done/)).toBeInTheDocument();
  });

  it('Mark done finishes on the first press with no steps at all', async () => {
    taskMock.mockResolvedValueOnce(claimed({ steps: [] }));
    await renderReady();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockResolvedValue(doneTask({ steps: [] }));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(1));
  });

  it.each([
    [[STEPS[1]!], '1 step isn’t ticked. It’ll stay on the task as it is.'],
    [
      [STEPS[1]!, { id: 's3', text: 'Tell Sam', done: false, byAgent: false }],
      '2 steps aren’t ticked. They’ll stay on the task as they are.',
    ],
  ])('Mark done asks first with unticked steps (%#)', async (steps, line) => {
    taskMock.mockResolvedValue(claimed({ steps }));
    await renderReady();
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(completeMock).not.toHaveBeenCalled();
    const anyway = screen.getByRole('button', { name: 'Mark done anyway' });
    expect(anyway).toHaveClass('ax-bg-action');
    expect(document.activeElement).toBe(anyway);
    completeMock.mockResolvedValue({ done: true });
    fireEvent.click(anyway);
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(1));
  });

  it('Cancel closes the question and finishes nothing', async () => {
    taskMock.mockResolvedValue(claimed({ steps: [STEPS[1]!] }));
    await renderReady();
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/isn’t ticked/)).toBeNull();
    expect(completeMock).not.toHaveBeenCalled();
    expect(within(claim()).getByRole('button', { name: 'Mark done' })).toBeInTheDocument();
  });

  it.each<[string, () => TaskDetail, () => HTMLElement]>([
    ['the claim card', () => claimed({ steps: [STEPS[1]!] }), () => claim()],
    ['the steps footer', () => detail({ kind: 'get-done', steps: STEPS }), () => document.body],
  ])('Cancel in %s puts focus back on Mark done', async (_, task, scope) => {
    taskMock.mockResolvedValue(task());
    await renderReady();
    fireEvent.click(within(scope()).getByRole('button', { name: 'Mark done' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    act(() => cancel.focus());
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(within(scope()).getByRole('button', { name: 'Mark done' }));
  });

  it('a Mark done whose re-read failed doesn’t move focus when the task shows Done later', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockRejectedValueOnce(new WorkspaceApiError('/tasks/a1/t1', 500));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    await screen.findByText('We couldn’t refresh this task just now, so what you see may be out of date.');
    // Something else reads the task later, and by then it shows Done.
    fireNowMock.mockResolvedValue({ status: 'ok' });
    taskMock.mockResolvedValue(doneTask({ steps: ALL_TICKED }));
    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    const line = await screen.findByText(/^You marked this done/);
    expect(document.activeElement).not.toBe(line.closest('[tabindex="-1"]'));
  });

  it('once the task shows as Done, focus goes to the Done line', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockResolvedValue(doneTask({ steps: ALL_TICKED }));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    const line = await screen.findByText(/^You marked this done/);
    await waitFor(() => expect(document.activeElement).toBe(line.closest('[tabindex="-1"]')));
  });

  it('a Mark done nobody could confirm says so, and focus comes back to the button', async () => {
    taskMock.mockResolvedValue(claimed());
    await renderReady();
    const answer = deferred<{ done: true }>();
    completeMock.mockReturnValue(answer.promise);
    const button = within(claim()).getByRole('button', { name: 'Mark done' });
    act(() => button.focus());
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    dropFocusOnBody();
    await act(async () => answer.reject(new WorkspaceApiError('/tasks/a1/t1/complete', 503)));
    expect(
      await screen.findByText(
        'We couldn’t confirm the task was marked done. Try again, and it won’t happen twice.',
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'));
    expect(document.activeElement).toBe(button);
  });

  it('a failed Mark done anyway puts focus back inside the question', async () => {
    taskMock.mockResolvedValue(claimed({ steps: [STEPS[1]!] }));
    await renderReady();
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    completeMock.mockRejectedValue(new WorkspaceApiError('/tasks/a1/t1/complete', 500));
    const anyway = screen.getByRole('button', { name: 'Mark done anyway' });
    act(() => anyway.focus());
    fireEvent.click(anyway);
    await screen.findByText('We couldn’t confirm the task was marked done. Try again, and it won’t happen twice.');
    await waitFor(() => expect(anyway).toBeEnabled());
    expect(document.activeElement).toBe(anyway);
    // The question stays open, and a retry carries the same request.
    fireEvent.click(anyway);
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(2));
    expect(completeMock.mock.calls[1]![2]).toEqual(completeMock.mock.calls[0]![2]);
  });

  it('a Mark done anyway nobody could confirm puts focus back on it from <body>', async () => {
    taskMock.mockResolvedValue(claimed({ steps: [STEPS[1]!] }));
    await renderReady();
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    const answer = deferred<{ done: true }>();
    completeMock.mockReturnValue(answer.promise);
    const anyway = screen.getByRole('button', { name: 'Mark done anyway' });
    act(() => anyway.focus());
    fireEvent.click(anyway);
    dropFocusOnBody();
    await act(async () => answer.reject(new WorkspaceApiError('/tasks/a1/t1/complete', 503)));
    await waitFor(() => expect(anyway).not.toHaveAttribute('aria-busy'));
    expect(document.activeElement).toBe(anyway);
  });

  /** Presses whichever Mark done is on screen (never both are), and Mark done anyway if it asks. */
  async function pressMarkDone() {
    fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }));
    const anyway = screen.queryByRole('button', { name: 'Mark done anyway' });
    if (anyway !== null) fireEvent.click(anyway);
  }

  /** Not yet on a claim the host had already seen Done and reopened: the re-read shows it running, unclaimed. */
  async function notYetOnTheStaleClaim(start: TaskDetail) {
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: start.steps }));
    const notYet = screen.getByRole('button', { name: 'Not yet' });
    fireEvent.click(notYet);
    fireEvent.change(screen.getByRole('textbox', { name: NOT_YET_BOX }), {
      target: { value: 'One redirect is still broken.' },
    });
    const inPlace = document.getElementById(notYet.getAttribute('aria-controls')!)!;
    fireEvent.click(within(inPlace).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull());
  }

  /** Something else reads the task, Done by then; Reopen, and the re-read shows it running, unclaimed. */
  async function doneThenReopen(start: TaskDetail) {
    fireNowMock.mockResolvedValue({ status: 'ok' });
    taskMock.mockResolvedValue(doneTask({ steps: start.steps }));
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }));
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: start.steps }));
    fireEvent.change(screen.getByRole('textbox', { name: NOT_YET_BOX }), {
      target: { value: 'One redirect is still broken.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
  }

  /**
   * Something else reads the task, and it shows a newer claim: between the two reads the claim
   * was taken back (Not yet in another tab) and the agent claimed again. Claimed both times, but
   * not the same claim.
   */
  async function newerClaim(start: TaskDetail) {
    fireNowMock.mockResolvedValue({ status: 'ok' });
    taskMock.mockResolvedValue({
      ...start,
      task: report({
        ask: null,
        doneClaimed: true,
        update: 'Every redirect works now.',
        reportedAt: new Date(2026, 9, 22, 11, 45).toISOString(),
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await within(latestUpdate()).findByText('Every redirect works now.');
  }

  // The press nobody confirmed may have finished the task. Once the page shows the task in another
  // state, a press answers that state: a fresh request, not a replay of the old one's receipt, and
  // nothing of the old press (its alert, or its question, whose Mark done anyway takes focus when it
  // opens) comes back with it.
  it.each<[string, () => TaskDetail, (start: TaskDetail) => Promise<void>]>([
    ['Not yet on the stale claim', () => claimed(), notYetOnTheStaleClaim],
    ['a later read showing it Done, then Reopen', () => claimed(), doneThenReopen],
    [
      'a later read showing it Done, then Reopen, with a step not ticked',
      () => claimed({ steps: STEPS }),
      doneThenReopen,
    ],
    // Never claimed, so only when it was marked done changes between the two presses.
    [
      'a later read showing it Done, then Reopen, never claimed',
      () => claimed({ task: report({ ask: null, doneClaimed: false }) }),
      doneThenReopen,
    ],
    ['a later read showing a newer claim', () => claimed(), newerClaim],
  ])('after an unconfirmed Mark done and %s, the next press is a new one', async (_, start, between) => {
    const first = start();
    taskMock.mockResolvedValue(first);
    await renderReady();
    completeMock.mockRejectedValueOnce(new WorkspaceApiError('/tasks/a1/t1/complete', 502));
    await pressMarkDone();
    await screen.findByText(UNCONFIRMED_DONE);
    await between(first);
    // Mark done carries none of the old press: no alert, no question, and a new request.
    expect(screen.queryByText(UNCONFIRMED_DONE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
    completeMock.mockResolvedValue({ done: true });
    await pressMarkDone();
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(2));
    expect(completeMock.mock.calls[1]![2].requestId).not.toBe(completeMock.mock.calls[0]![2].requestId);
  });

  it('after an unconfirmed Mark done, a later read showing the same claim keeps the press', async () => {
    taskMock.mockResolvedValue(claimed());
    await renderReady();
    completeMock.mockRejectedValueOnce(new WorkspaceApiError('/tasks/a1/t1/complete', 502));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    await screen.findByText(UNCONFIRMED_DONE);
    // Something else reads the task again, and nothing about it changed: a retry is the same request.
    fireNowMock.mockResolvedValue({ status: 'ok' });
    taskMock.mockResolvedValue(claimed());
    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    await settled(check, 2);
    expect(screen.getByText(UNCONFIRMED_DONE)).toBeInTheDocument();
    completeMock.mockResolvedValue({ done: true });
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(2));
    expect(completeMock.mock.calls[1]![2]).toEqual(completeMock.mock.calls[0]![2]);
  });

  it('an unconfirmed Mark done anyway leaves nothing behind when Not yet takes the claim back', async () => {
    taskMock.mockResolvedValue(claimed({ steps: STEPS }));
    await renderReady();
    // The box was opened first, so its Send is still in reach while the question is up.
    const notYet = screen.getByRole('button', { name: 'Not yet' });
    fireEvent.click(notYet);
    const inPlace = document.getElementById(notYet.getAttribute('aria-controls')!)!;
    const box = within(inPlace).getByRole('textbox', { name: NOT_YET_BOX });
    fireEvent.change(box, { target: { value: 'One redirect is still broken.' } });
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    completeMock.mockRejectedValueOnce(new WorkspaceApiError('/tasks/a1/t1/complete', 502));
    fireEvent.click(screen.getByRole('button', { name: 'Mark done anyway' }));
    await screen.findByText(UNCONFIRMED_DONE);

    // Everything the claim going adds to the page, commit by commit.
    const added: string[] = [];
    const record = (records: MutationRecord[]) => {
      for (const r of records) for (const node of r.addedNodes) added.push(node.textContent ?? '');
    };
    const watch = new MutationObserver(record);
    watch.observe(document.body, { childList: true, subtree: true });
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    act(() => box.focus());
    fireEvent.click(within(inPlace).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark done' })).toBeEnabled());
    record(watch.takeRecords());
    watch.disconnect();

    // The old press's alert and question never reach the steps' footer, not for one commit.
    // The successful send closes its box and leaves focus on a visible, stable link.
    expect(added.filter((t) => t.includes(UNCONFIRMED_DONE) || t.includes('Mark done anyway'))).toEqual([]);
    expect(box).toBeInTheDocument();
    expect(box).not.toBeVisible();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to Tasks' }));
  });

  it('a refused Mark done says why in the page’s words', async () => {
    taskMock.mockResolvedValue(claimed());
    await renderReady();
    completeMock.mockRejectedValue(new WorkspaceApiError('/tasks/a1/t1/complete', 403));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MARK_DONE_NOT_ALLOWED);
  });

  it('Not yet opens the box in place, then closes but stays mounted after a successful send', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    const notYet = screen.getByRole('button', { name: 'Not yet' });
    expect(notYet).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(notYet);
    const box = screen.getByRole('textbox', { name: NOT_YET_BOX });
    expect(notYet).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(box);
    expect(screen.getByText('Quill reads this, and sending it starts a check-in, or queues it if one is running.')).toBeInTheDocument();
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: ALL_TICKED }));
    fireEvent.change(box, { target: { value: 'Still two tickets left.' } });
    // The bottom reply box has a Send too; this one is inside the in-place box.
    const inPlace = document.getElementById(notYet.getAttribute('aria-controls')!)!;
    fireEvent.click(within(inPlace).getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(reopenMock).toHaveBeenCalledWith('a1', 't1', {
        text: 'Still two tickets left.',
        requestId: expect.any(String),
      }),
    );
    expect(replyMock).not.toHaveBeenCalled();
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull());
    expect(box).toBeInTheDocument();
    expect(box).not.toBeVisible();
    expect(screen.queryByRole('textbox', { name: NOT_YET_BOX })).toBeNull();
    expect(screen.getByRole('textbox', { name: REPLY_BOX })).toBeVisible();
  });

  it('a new claim after a sent Not yet finds the box closed and empty, its old line gone', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Not yet' }));
    const notYet = screen.getByRole('button', { name: 'Not yet' });
    const inPlace = document.getElementById(notYet.getAttribute('aria-controls')!)!;
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValueOnce(detail({ kind: 'get-done', steps: ALL_TICKED }));
    fireEvent.change(within(inPlace).getByRole('textbox', { name: NOT_YET_BOX }), {
      target: { value: 'Still two tickets left.' },
    });
    fireEvent.click(within(inPlace).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Not yet' })).toBeNull());
    // The composer stays mounted, hidden after its successful send.
    expect(within(inPlace).getByLabelText(NOT_YET_BOX)).not.toBeVisible();
    expect(within(inPlace).getByText('Sent. Quill is checking in now.')).toBeVisible();

    // The agent claims again; the next read shows it.
    fireNowMock.mockResolvedValue({ status: 'ok' });
    taskMock.mockResolvedValue(claimed());
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    const again = await screen.findByRole('button', { name: 'Not yet' });
    expect(again).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Sent. Quill is checking in now.')).toBeNull();
    fireEvent.click(again);
    expect(again).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: NOT_YET_BOX })).toHaveValue('');
  });

  it('a Not yet box left open closes once the task is marked done', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Not yet' }));
    expect(screen.getByRole('textbox', { name: NOT_YET_BOX })).toBeVisible();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockResolvedValue(doneTask({ steps: ALL_TICKED }));
    fireEvent.click(within(claim()).getByRole('button', { name: 'Mark done' }));
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    expect(reopen).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('textbox', { name: NOT_YET_BOX })).toBeNull();
  });

  it('pressing Not yet again closes the box, and it keeps what was typed', async () => {
    taskMock.mockResolvedValue(claimed());
    await renderReady();
    const notYet = screen.getByRole('button', { name: 'Not yet' });
    fireEvent.click(notYet);
    fireEvent.change(screen.getByRole('textbox', { name: NOT_YET_BOX }), { target: { value: 'Hm' } });
    fireEvent.click(notYet);
    expect(notYet).toHaveAttribute('aria-expanded', 'false');
    const hidden = document.getElementById(notYet.getAttribute('aria-controls')!)!.querySelector('form')!;
    expect(hidden).toHaveAttribute('hidden');
    fireEvent.click(notYet);
    expect(hidden).not.toHaveAttribute('hidden');
    expect(screen.getByRole('textbox', { name: NOT_YET_BOX })).toHaveValue('Hm');
  });

  it('without edit, Mark done is disabled and says why; Not yet still works', async () => {
    taskMock.mockResolvedValue(claimed({ permissions: { fire: false, stop: false, edit: false } }));
    await renderReady();
    const mark = within(claim()).getByRole('button', { name: 'Mark done' });
    expect(mark).toBeDisabled();
    const why = document.getElementById(mark.getAttribute('aria-describedby')!)!;
    expect(why).toHaveTextContent(MARK_DONE_NOT_ALLOWED);
    expect(screen.getByRole('button', { name: 'Not yet' })).toBeEnabled();
  });

  it('a running get-done task offers Mark done under its steps; a paused one with the first sentence only', async () => {
    taskMock.mockResolvedValueOnce(detail({ kind: 'get-done', steps: STEPS }));
    const { unmount } = await renderReady();
    const mark = screen.getByRole('button', { name: 'Mark done' });
    expect(mark).not.toHaveClass('ax-bg-action');
    const text = document.getElementById(mark.getAttribute('aria-describedby')!)!;
    expect(text).toHaveTextContent(
      'Only you can mark this task done. When Quill thinks it’s finished, it’ll ask you here and on Today.',
    );
    expect(after(screen.getByRole('heading', { level: 2, name: /^Steps/ }), mark)).toBeTruthy();
    expect(after(mark, screen.getByRole('region', { name: 'About this task' }))).toBeTruthy();
    unmount();
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS, enabled: false, nextCheckAt: null }));
    await renderReady();
    expect(screen.getByText('Only you can mark this task done.')).toBeInTheDocument();
    expect(screen.queryByText(/it’ll ask you here/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark done' })).toBeEnabled();
  });

  it('under the steps, without edit, Mark done is disabled and says only why', async () => {
    taskMock.mockResolvedValue(
      detail({ kind: 'get-done', steps: STEPS, permissions: { fire: false, stop: false, edit: false } }),
    );
    await renderReady();
    const mark = screen.getByRole('button', { name: 'Mark done' });
    expect(mark).toBeDisabled();
    expect(document.getElementById(mark.getAttribute('aria-describedby')!)).toHaveTextContent(
      MARK_DONE_NOT_ALLOWED,
    );
    expect(screen.queryByText(/Only you can mark/)).toBeNull();
  });

  it('a stay-on-top task has no Mark done', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
  });

  it('ticking the last step while Mark done asks closes the question, and the next press finishes', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(screen.getByText('1 step isn’t ticked. It’ll stay on the task as it is.')).toBeInTheDocument();
    // The step's box is right above the question (TASK-949); the answer is the list, now all ticked.
    stepsMock.mockResolvedValue({ steps: STEPS.map((step) => ({ ...step, done: true })), skipped: 0 });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check the redirects' }));
    await waitFor(() => expect(screen.queryByText(/ticked/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
    completeMock.mockResolvedValue({ done: true });
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await waitFor(() => expect(completeMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Mark done anyway' })).toBeNull();
  });

  it('the footer’s Mark done asks first with unticked steps, outline', async () => {
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(screen.getByText('1 step isn’t ticked. It’ll stay on the task as it is.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark done anyway' })).not.toHaveClass('ax-bg-action');
    expect(completeMock).not.toHaveBeenCalled();
  });

  it('a task marked done over a week ago keeps its day on the chip and its time of day in the sentences', async () => {
    // NOW is Thu Oct 22 noon; Oct 14 is eight days back.
    const longAgo = new Date(2026, 9, 14, 10, 2).toISOString();
    taskMock.mockResolvedValue(doneTask({ doneAt: longAgo }));
    await renderReady();
    const full = 'Wed, Oct 14, 2026, 10:02 AM';
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByText(`You marked this done ${full}.`),
    ).toBeInTheDocument();
    const doneChip = chip(`You marked it done ${full}.`);
    expect(doneChip.parentElement).toHaveTextContent(/^Oct 14/);
  });

  it('a weekly task’s next check, exactly a week out, still says 9:00 AM', async () => {
    const nextWeek = new Date(2026, 9, 29, 9, 0).toISOString();
    taskMock.mockResolvedValue(detail({ nextCheckAt: nextWeek }));
    await renderReady();
    expect(
      within(latestUpdate()).getByText(`Checked ${REPORTED_WORDS} · Next check Thu, Oct 29, 2026, 9:00 AM`),
    ).toHaveClass('ax-sr-only');
  });

  it('a Done task: Reopen and ⋯ (TASK-953), the Done line, its steps as they are, no reply box', async () => {
    taskMock.mockResolvedValue(doneTask());
    await renderReady();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'More actions' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeEnabled();
    // The banner is the Done line; the latest card keeps the last update, as the record.
    expect(
      within(screen.getByRole('region', { name: 'Done' })).getByText(`You marked this done ${DONE_WORDS}.`),
    ).toBeInTheDocument();
    // The Done chip shows the moment as the page words it: relative today, the date once it is a week old.
    const doneChip = chip(`You marked it done ${DONE_WORDS}.`);
    expect(doneChip.parentElement).toHaveTextContent(new RegExp(`^${DONE_WORDS}`));
    expect(
      within(latestUpdate()).getByText('3 open. I’m answering #4411 and #4412 now.'),
    ).toBeInTheDocument();
    expect(within(latestUpdate()).getByText(`Last update ${REPORTED_WORDS}`)).toHaveClass('ax-sr-only');
    // Every check-in, one click down.
    const all = screen.getByRole('button', { name: '1 check-in' });
    expect(all).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(all);
    expect(within(screen.getByRole('region', { name: 'Updates' })).getByText('3 open. I’m answering #4411 and #4412 now.')).toBeInTheDocument();
    expect(screen.getByText('Not done:')).toBeInTheDocument();
    // The steps are its record (TASK-949's controls go): no box to tick, no options, nothing to add.
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Step options' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a step' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: REPLY_BOX })).toBeNull();
    expect(screen.queryByText(/Only someone who manages/)).toBeNull();
  });

  it('a step change refused because the task was marked done elsewhere reads it again, and shows it Done', async () => {
    taskMock.mockResolvedValueOnce(detail({ kind: 'get-done', steps: STEPS }));
    await renderReady();
    // Marked done on Today meanwhile: the host refuses the tick, which the route answers as the page's own 404.
    stepsMock.mockRejectedValue(new WorkspaceApiError('/tasks/a1/t1/steps', 404));
    taskMock.mockResolvedValue(doneTask());
    const tick = screen.getByRole('checkbox', { name: 'Check the redirects' });
    act(() => tick.focus());
    fireEvent.click(tick);
    const line = await screen.findByText(/^You marked this done/);
    expect(taskMock).toHaveBeenCalledTimes(2);
    // The refusal's line went with the controls: the steps show as the record they now are, and say the tick didn't land.
    expect(screen.queryByText('We couldn’t find this task any more. It may have been deleted.')).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(screen.getByText('Not done:')).toBeInTheDocument();
    expect(screen.getByText('This task was marked done, so that change wasn’t saved.')).toHaveAttribute(
      'role',
      'status',
    );
    // The box focus was on is gone with the controls: focus goes to the Done line, not `<body>`.
    await waitFor(() => expect(document.activeElement).toBe(line.closest('[tabindex="-1"]')));
  });

  it('a step change refused while the person had moved on leaves focus where they went', async () => {
    taskMock.mockResolvedValueOnce(detail({ kind: 'get-done', steps: STEPS }));
    await renderReady();
    const answer = deferred<never>();
    stepsMock.mockReturnValue(answer.promise);
    taskMock.mockResolvedValue(doneTask());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check the redirects' }));
    // Somewhere that outlives the page's re-read.
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    onTestFinished(() => elsewhere.remove());
    act(() => elsewhere.focus());
    await act(async () => answer.reject(new WorkspaceApiError('/tasks/a1/t1/steps', 404)));
    await screen.findByText(/^You marked this done/);
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(document.activeElement).toBe(elsewhere);
  });

  it('a Done task shows no finish date and no field to set one (TASK-951)', async () => {
    // With a date: neither the line nor Change.
    taskMock.mockResolvedValue(doneTask({ finishBy: { date: '2026-11-14', daysLeft: 23 } }));
    const view = await renderReady();
    expect(screen.queryByText(/Finish by/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    view.unmount();
    // Without one: no Add a finish date either.
    taskMock.mockResolvedValue(doneTask());
    await renderReady();
    expect(screen.queryByRole('button', { name: 'Add a finish date' })).toBeNull();
  });

  it('a Done time it can’t read still says it was marked done', async () => {
    taskMock.mockResolvedValue(doneTask({ doneAt: 'nonsense' }));
    await renderReady();
    expect(screen.getByText('You marked this done.')).toBeInTheDocument();
  });

  it('Reopen opens the what’s-left box, and sending reopens the task', async () => {
    taskMock.mockResolvedValueOnce(doneTask());
    await renderReady();
    const reopen = screen.getByRole('button', { name: 'Reopen' });
    expect(reopen).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(reopen);
    expect(reopen).toHaveAttribute('aria-expanded', 'true');
    const box = screen.getByRole('textbox', { name: NOT_YET_BOX });
    expect(document.activeElement).toBe(box);
    expect(
      screen.getByText('Sending this reopens the task, and Quill starts checking in again.'),
    ).toBeInTheDocument();
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    taskMock.mockResolvedValue(detail({ kind: 'get-done', steps: STEPS }));
    fireEvent.change(box, { target: { value: 'Redo the redirects.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(reopenMock).toHaveBeenCalledWith('a1', 't1', {
        text: 'Redo the redirects.',
        requestId: expect.any(String),
      }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
    expect(box).toBeInTheDocument();
    expect(box).not.toBeVisible();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: REPLY_BOX })).toBeVisible();
  });

  it('a Done task without edit can’t reopen or copy it, and the note says who can', async () => {
    taskMock.mockResolvedValue(doneTask({ permissions: { fire: false, stop: false, edit: false } }));
    await renderReady();
    const reopen = screen.getByRole('button', { name: 'Reopen' });
    const more = screen.getByRole('button', { name: 'More actions' });
    expect(reopen).toBeDisabled();
    expect(more).toHaveAttribute('aria-disabled', 'true');
    const note = pageNote('Done. Only someone who manages this agent’s tasks can reopen or copy it.');
    expect(reopen).toHaveAttribute('aria-describedby', note.id);
    // The icon action describes itself with the same words, once, and no longer points at the page note.
    expect(more).toHaveAccessibleDescription(note.textContent!);
    expect(more).not.toHaveAttribute('aria-describedby', note.id);
  });

  it('a blocked ⋯ shows its label and the note in its tooltip, and its menu will not open', async () => {
    taskMock.mockResolvedValue(doneTask({ permissions: { fire: false, stop: false, edit: false } }));
    await renderReady();
    const more = screen.getByRole('button', { name: 'More actions' });
    act(() => more.focus());
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('More actions');
    expect(tip).toHaveTextContent('Done. Only someone who manages this agent’s tasks can reopen or copy it.');
    expect(more).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(more, { key: 'ArrowDown' });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(more);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

/**
 * The page's note, which must reach assistive tech exactly once. A blocked icon action keeps the same words as its
 * description in a `hidden` node (read only as that button's description, never line by line), and an open tooltip
 * repeats them; neither counts. A second copy that assistive tech can reach fails here.
 */
function pageNote(text: string, options?: { exact?: boolean }): HTMLElement {
  const found = screen
    .getAllByText(text, options)
    .filter((el) => !isInaccessible(el) && el.closest('[data-radix-popper-content-wrapper]') === null);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe('TaskPage: ⋯ › Duplicate and the paused copy (TASK-953)', () => {
  const NOT_CONFIRMED = 'We couldn’t confirm the copy was made. Try again, and it won’t be made twice.';
  const COPY_NOT_ALLOWED = 'You can’t copy this task, because you no longer manage this agent’s tasks.';
  const COPY_LINE = 'This is a paused copy. Change what you need, then press Resume.';
  const GONE = 'We couldn’t find this task. It may have been deleted, or it belongs to someone else.';
  const JUST_NOW = 'We couldn’t copy this task just now. Try again.';

  const more = () => screen.getByRole('button', { name: 'More actions' });

  /** Opens ⋯ from the keyboard (TaskSteps' way) and chooses Duplicate. */
  async function chooseDuplicate() {
    const trigger = more();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
  }

  it('⋯ › Duplicate copies the task with a request id, and hands the copy’s id to the shell without reading the task again', async () => {
    taskMock.mockResolvedValue(detail());
    duplicateMock.mockResolvedValue({ routineId: 'rtn_copy' });
    const { onDuplicated } = await renderReady();
    const reads = taskMock.mock.calls.length;
    await chooseDuplicate();
    await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith('rtn_copy'));
    expect(duplicateMock).toHaveBeenCalledTimes(1);
    expect(duplicateMock).toHaveBeenCalledWith('a1', 't1', { requestId: expect.any(String) });
    expect(taskMock).toHaveBeenCalledTimes(reads);
  });

  /** A Done task, whose header holds Reopen, Duplicate and the ⋯. */
  const doneTask = () =>
    detail({
      kind: 'get-done',
      enabled: false,
      nextCheckAt: null,
      doneAt: new Date(2026, 9, 22, 11, 30).toISOString(),
      steps: [{ id: 's1', text: 'Export every article', done: true, byAgent: true }],
      task: report({ ask: null, doneClaimed: false }),
    });

  it('Duplicate is a Done task’s own button: after Reopen, before ⋯, and it copies it (TASK-950)', async () => {
    // Copying a finished plan is the main use. The copy is the host's: paused and not Done.
    taskMock.mockResolvedValue(doneTask());
    duplicateMock.mockResolvedValue({ routineId: 'rtn_copy' });
    const { onDuplicated } = await renderReady();
    const reopen = screen.getByRole('button', { name: 'Reopen' });
    const copy = screen.getByRole('button', { name: 'Duplicate' });
    expect(more()).toBeEnabled();
    expect(more()).not.toHaveAttribute('aria-describedby');
    expect(reopen.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(copy.compareDocumentPosition(more()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    // Not twice: the ⋯ of a Done task has no Duplicate.
    more().focus();
    fireEvent.keyDown(more(), { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Edit task' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.click(copy);
    await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith('rtn_copy'));
    expect(duplicateMock).toHaveBeenCalledWith('a1', 't1', { requestId: expect.any(String) });
  });

  it('after a failed Duplicate on a Done task, focus goes back to Duplicate', async () => {
    const answer = deferred<{ routineId: string }>();
    taskMock.mockResolvedValue(doneTask());
    duplicateMock.mockReturnValueOnce(answer.promise);
    await renderReady();
    const copy = screen.getByRole('button', { name: 'Duplicate' });
    copy.focus();
    fireEvent.click(copy);
    dropFocusOnBody();
    await act(async () => answer.reject(new WorkspaceApiError('/x', 503)));
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_CONFIRMED);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Duplicate' })));
  });

  it('a press whose answer never came keeps its request id, and the retry sends the same one', async () => {
    taskMock.mockResolvedValue(detail());
    duplicateMock
      .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
      .mockResolvedValueOnce({ routineId: 'rtn_copy' });
    const { onDuplicated } = await renderReady();
    await chooseDuplicate();
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_CONFIRMED);
    await waitFor(() => expect(more()).toBeEnabled());

    await chooseDuplicate();
    await waitFor(() => expect(onDuplicated).toHaveBeenCalledWith('rtn_copy'));
    expect(duplicateMock).toHaveBeenCalledTimes(2);
    expect(duplicateMock.mock.calls[1]![2].requestId).toBe(duplicateMock.mock.calls[0]![2].requestId);
  });

  it('an answered refusal ends the request, so the next press sends a new id', async () => {
    taskMock.mockResolvedValue(detail());
    duplicateMock
      .mockRejectedValueOnce(new WorkspaceApiError('/x', 403))
      .mockResolvedValueOnce({ routineId: 'rtn_copy' });
    await renderReady();
    await chooseDuplicate();
    expect(await screen.findByRole('alert')).toHaveTextContent(COPY_NOT_ALLOWED);
    await waitFor(() => expect(more()).toBeEnabled());

    await chooseDuplicate();
    await waitFor(() => expect(duplicateMock).toHaveBeenCalledTimes(2));
    expect(duplicateMock.mock.calls[1]![2].requestId).not.toBe(
      duplicateMock.mock.calls[0]![2].requestId,
    );
  });

  it('a Check now in between doesn’t end an unconfirmed copy, so the retry still can’t make two', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockResolvedValue({ status: 'ok' });
    duplicateMock
      .mockRejectedValueOnce(new WorkspaceApiError('/x', 503))
      .mockResolvedValueOnce({ routineId: 'rtn_copy' });
    await renderReady();
    await chooseDuplicate();
    await screen.findByRole('alert');
    await waitFor(() => expect(more()).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(fireNowMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(more()).toBeEnabled());

    await chooseDuplicate();
    await waitFor(() => expect(duplicateMock).toHaveBeenCalledTimes(2));
    expect(duplicateMock.mock.calls[1]![2].requestId).toBe(duplicateMock.mock.calls[0]![2].requestId);
  });

  it('a refused copy in between doesn’t end an unconfirmed Check now, so the retry still can’t start two', async () => {
    taskMock.mockResolvedValue(detail());
    fireNowMock.mockRejectedValueOnce(new RoutineApiError(503)).mockResolvedValueOnce({ status: 'ok' });
    duplicateMock.mockRejectedValueOnce(new WorkspaceApiError('/x', 403));
    await renderReady();
    const check = screen.getByRole('button', { name: 'Check now' });
    fireEvent.click(check);
    await screen.findByRole('alert');
    await waitFor(() => expect(more()).toBeEnabled());

    await chooseDuplicate();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(COPY_NOT_ALLOWED));
    await waitFor(() => expect(check).toBeEnabled());

    fireEvent.click(check);
    await waitFor(() => expect(fireNowMock).toHaveBeenCalledTimes(2));
    expect(fireNowMock.mock.calls[1]![0].requestId).toBe(fireNowMock.mock.calls[0]![0].requestId);
  });

  it.each([
    { status: 400, text: 'We couldn’t copy this task as it is. Open Edit to review it first.', destructive: true },
    { status: 404, text: GONE, destructive: true },
    { status: 401, text: HTTP_SESSION_ENDED, destructive: false },
    { status: 409, text: JUST_NOW, destructive: true },
  ])('a refused copy says why: $status', async ({ status, text, destructive }) => {
    taskMock.mockResolvedValue(detail());
    duplicateMock.mockRejectedValue(new WorkspaceApiError('/x', status));
    await renderReady();
    await chooseDuplicate();
    // A refusal interrupts (alert); an ended session is neutral news (status).
    const note = destructive
      ? await screen.findByRole('alert')
      : (await screen.findByText(text)).closest('[role="status"]');
    expect(note).toHaveTextContent(text);
    if (!destructive) expect(screen.queryByRole('alert')).toBeNull();
  });

  it('after a failed Duplicate, focus goes back to the ⋯', async () => {
    const answer = deferred<{ routineId: string }>();
    taskMock.mockResolvedValue(detail());
    duplicateMock.mockReturnValueOnce(answer.promise);
    await renderReady();
    await chooseDuplicate();
    await waitFor(() => expect(duplicateMock).toHaveBeenCalledTimes(1));
    dropFocusOnBody();

    await act(async () => answer.reject(new WorkspaceApiError('/x', 403)));
    await screen.findByRole('alert');
    await waitFor(() => expect(more()).toBeEnabled());
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });

  it('without edit but able to start check-ins, only the ⋯ is off, and the note says why', async () => {
    taskMock.mockResolvedValue(detail({ permissions: { fire: true, stop: true, edit: false } }));
    await renderReady();
    expect(more()).toHaveAttribute('aria-disabled', 'true');
    expect(more()).toHaveAccessibleDescription(COPY_NOT_ALLOWED);
    for (const name of ['Check now', 'Pause']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('aria-describedby');
    }
  });

  it.each([
    { what: 'a paused task', over: { enabled: false, nextCheckAt: null } },
    { what: 'a get-done task', over: { kind: 'get-done' as const } },
  ])('Duplicate is offered on $what', async ({ over }) => {
    taskMock.mockResolvedValue(detail(over));
    await renderReady();
    expect(more()).toBeEnabled();
    const trigger = more();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(await screen.findByRole('menuitem', { name: 'Duplicate' })).toBeInTheDocument();
  });

  it('the copy’s page says once that it’s a paused copy, with the shared Edit action', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    await renderReady({ justCopied: true });
    expect(screen.getByText(COPY_LINE)).toBeInTheDocument();
    const note = screen.getByText(COPY_LINE).closest<HTMLElement>('[role="status"]')!;
    expect(within(note).getByRole('button', { name: 'Edit task' })).toBeEnabled();
  });

  it.each([
    { what: 'it isn’t a fresh copy', justCopied: false, over: { enabled: false, nextCheckAt: null } },
    { what: 'the copy is already running', justCopied: true, over: {} },
    {
      what: 'the copy is Done (marked done while paused, so Resume is gone)',
      justCopied: true,
      over: {
        kind: 'get-done' as const,
        enabled: false,
        nextCheckAt: null,
        doneAt: new Date(2026, 9, 22, 11, 30).toISOString(),
      },
    },
    {
      what: 'the person can’t edit',
      justCopied: true,
      over: {
        enabled: false,
        nextCheckAt: null,
        permissions: { fire: true, stop: true, edit: false },
      },
    },
  ])('no paused-copy line when $what', async ({ justCopied, over }) => {
    taskMock.mockResolvedValue(detail(over));
    await renderReady({ justCopied });
    expect(screen.queryByText(COPY_LINE)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Change it in Edit' })).toBeNull();
  });

  it('Resume uses the line up: it doesn’t come back when the copy is paused again', async () => {
    const paused = detail({ enabled: false, nextCheckAt: null });
    taskMock
      .mockResolvedValueOnce(paused)
      .mockResolvedValueOnce(detail({ revision: 'rev-2' }))
      .mockResolvedValue(detail({ enabled: false, nextCheckAt: null, revision: 'rev-3' }));
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady({ justCopied: true });
    expect(screen.getByText(COPY_LINE)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    const pause = await screen.findByRole('button', { name: 'Pause' });
    await settled(pause, 2);
    expect(screen.queryByText(COPY_LINE)).toBeNull();

    fireEvent.click(pause);
    const resume = await screen.findByRole('button', { name: 'Resume' });
    await settled(resume, 3);
    expect(screen.queryByText(COPY_LINE)).toBeNull();
  });
});


describe('TaskPage: landed-write announcements and form completion (TASK-959)', () => {
  const SPECIAL_BOX = 'What’s left for Quill to do?';
  const NORMAL_BOX = 'Reply to Quill about this task';
  const DONE_AT = new Date(2026, 9, 22, 11, 30).toISOString();
  const DONE_WORDS = '30 min ago';
  const claimed = () => detail({
    kind: 'get-done',
    task: report({ doneClaimed: true }),
  });
  const done = () => detail({ kind: 'get-done', enabled: false, doneAt: DONE_AT });
  const modes = ['Mark done', 'reply', 'Not yet', 'Reopen'] as const;

  function startWrite(mode: typeof modes[number]) {
    if (mode === 'Mark done') {
      fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
      return null;
    }
    if (mode !== 'reply') fireEvent.click(screen.getByRole('button', { name: mode }));
    const box = screen.getByRole('textbox', { name: mode === 'reply' ? NORMAL_BOX : SPECIAL_BOX });
    fireEvent.change(box, { target: { value: 'Still two tickets left.' } });
    fireEvent.click(within(box.closest('form')!).getByRole('button', { name: 'Send' }));
    return box;
  }

  it.each(modes)('%s announces the landed write even when the following detail read fails', async (mode) => {
    taskMock.mockResolvedValueOnce(mode === 'Reopen' ? done() : mode === 'reply' ? detail() : claimed());
    const view = await renderReady();
    const nextRead = deferred<TaskDetail>();
    taskMock.mockImplementation(() => {
      expect(view.onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
      return nextRead.promise;
    });
    completeMock.mockResolvedValue({ done: true });
    replyMock.mockResolvedValue({ checkIn: 'started' });
    reopenMock.mockResolvedValue({ checkIn: 'started' });
    const box = startWrite(mode);
    await waitFor(() => expect(view.onTaskWriteSucceeded).toHaveBeenCalledTimes(1));
    expect(taskMock).toHaveBeenCalledTimes(2);
    if (mode === 'Not yet' || mode === 'Reopen') {
      expect(box).toBeInTheDocument();
      expect(box).not.toBeVisible();
      expect(document.activeElement).not.toBe(box);
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBeVisible();
    }
    await act(async () => nextRead.reject(new Error('detail unavailable')));
    expect(await screen.findByText('We couldn’t refresh this task just now, so what you see may be out of date.')).toBeVisible();
    expect(view.onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
    if (mode === 'Not yet' || mode === 'Reopen') expect(box).not.toBeVisible();
  });

  it.each(modes)('%s never announces a failed write or discards its open draft', async (mode) => {
    taskMock.mockResolvedValue(mode === 'Reopen' ? done() : mode === 'reply' ? detail() : claimed());
    const view = await renderReady();
    const error = new WorkspaceApiError('/tasks/a1/t1/write', 503);
    completeMock.mockRejectedValue(error);
    replyMock.mockRejectedValue(error);
    reopenMock.mockRejectedValue(error);
    const box = startWrite(mode);
    await screen.findByText(mode === 'Mark done'
      ? 'We couldn’t confirm the task was marked done. Try again, and it won’t happen twice.'
      : 'We couldn’t confirm your reply was sent. Try again, and it won’t be sent twice.');
    expect(view.onTaskWriteSucceeded).not.toHaveBeenCalled();
    expect(taskMock).toHaveBeenCalledTimes(1);
    if (box !== null) {
      expect(box).toBeVisible();
      expect(box).toHaveValue('Still two tickets left.');
    }
  });

  it.each(modes)('%s still announces its landed write after the task page unmounts', async (mode) => {
    taskMock.mockResolvedValue(mode === 'Reopen' ? done() : mode === 'reply' ? detail() : claimed());
    const view = await renderReady();
    const completion = deferred<{ done: true }>();
    const reply = deferred<{ checkIn: 'started' }>();
    completeMock.mockReturnValue(completion.promise);
    replyMock.mockReturnValue(reply.promise);
    reopenMock.mockReturnValue(reply.promise);
    startWrite(mode);
    view.unmount();
    await act(async () => {
      if (mode === 'Mark done') completion.resolve({ done: true });
      else reply.resolve({ checkIn: 'started' });
    });
    expect(view.onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
  });

  it.each(['Not yet', 'Reopen'] as const)('%s keeps a mounted accessible live confirmation outside the closed form for every check-in outcome', async (mode) => {
    taskMock.mockResolvedValue(mode === 'Reopen' ? done() : claimed());
    await renderReady();
    const trigger = screen.getByRole('button', { name: mode });
    fireEvent.click(trigger);
    const wrapper = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    const status = within(wrapper).getByRole('status');
    expect(status).toBeEmptyDOMElement();
    for (const [checkIn, line] of [
      ['started', 'Sent. Quill is checking in now.'],
      ['replayed', 'Sent. Quill is checking in now.'],
      ['paused', 'Sent. Quill will read it when you resume the task.'],
      ['not-allowed', 'Sent. Quill will read it at its next check-in.'],
    ] as const) {
      if (trigger.getAttribute('aria-expanded') === 'false') fireEvent.click(trigger);
      const box = screen.getByRole('textbox', { name: SPECIAL_BOX });
      expect(within(wrapper).getByRole('status')).toBe(status);
      reopenMock.mockResolvedValue({ checkIn });
      fireEvent.change(box, { target: { value: `Still needs work: ${checkIn}` } });
      fireEvent.click(within(box.closest('form')!).getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(box).not.toBeVisible());
      expect(status).toBeVisible();
      expect(status).toHaveTextContent(line);
      expect(status.closest('[hidden], [aria-hidden="true"]')).toBeNull();
      expect(screen.getAllByRole('status').filter((node) => node.textContent === line)).toEqual([status]);
    }
  });

  it('an ordinary reply retains exactly one accessible sent announcement', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    const status = screen.getAllByRole('status').find((node) => node.closest('form') !== null)!;
    expect(status).toBeEmptyDOMElement();
    replyMock.mockResolvedValue({ checkIn: 'started' });
    startWrite('reply');
    await waitFor(() => expect(status).toHaveTextContent('Sent. Quill started checking in.'));
    expect(status).toBeVisible();
    expect(screen.getAllByRole('status').filter((node) => node.textContent?.startsWith('Sent.'))).toEqual([status]);
  });

  it.each(['Not yet', 'Reopen'] as const)('%s closes on success without stealing focus from someone who moved on', async (mode) => {
    taskMock.mockResolvedValue(mode === 'Reopen' ? done() : claimed());
    await renderReady({ compact: true });
    const reply = deferred<{ checkIn: 'started' }>();
    reopenMock.mockReturnValue(reply.promise);
    const box = startWrite(mode);
    const elsewhere = screen.getByRole('button', { name: 'Open navigation' });
    act(() => elsewhere.focus());
    await act(async () => reply.resolve({ checkIn: 'started' }));
    expect(box).not.toBeVisible();
    expect(document.activeElement).toBe(elsewhere);
  });

  it('keeps the running schedule, then drops it after Mark done while retaining the dated Done line', async () => {
    taskMock.mockResolvedValueOnce(claimed());
    await renderReady();
    expect(screen.getByText(/checks in every hour/)).toBeVisible();
    completeMock.mockResolvedValue({ done: true });
    taskMock.mockResolvedValue(done());
    startWrite('Mark done');
    await screen.findByRole('button', { name: 'Reopen' });
    expect(screen.queryByText(/checks in every hour/)).toBeNull();
    expect(screen.getByText(`You marked this done ${DONE_WORDS}.`)).toBeVisible();
  });

  it('omits the schedule on an initially Done task', async () => {
    taskMock.mockResolvedValue(done());
    await renderReady();
    expect(screen.queryByText(/checks in every hour/)).toBeNull();
    expect(chip('Get something done')).toBeVisible();
  });
});

describe('TaskPage: the minimal header and the ⋯ menu (2026-10-29)', () => {
  const more = () => screen.getByRole('button', { name: 'More actions' });

  async function openMore() {
    const trigger = more();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    return screen.findByRole('menu');
  }

  async function chooseDelete() {
    await openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete task…' }));
    return screen.findByRole('dialog', { name: 'Delete “Zero open support tickets”?' });
  }

  it('the actions are icons, each named and with its words in a tooltip', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    for (const name of ['Check now', 'Pause', 'More actions']) {
      const button = screen.getByRole('button', { name });
      // No visible words: the name is the label, and the tooltip says it.
      expect(button).toHaveAttribute('aria-label', name);
      expect(button.textContent).toBe('');
      act(() => button.focus());
      expect(await screen.findByRole('tooltip')).toHaveTextContent(name);
      act(() => button.blur());
    }
    // The pill says the state in words, never colour alone.
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('Needs you');
  });

  it.each([
    { what: 'a paused task’s Check now', over: { enabled: false, nextCheckAt: null }, name: 'Check now', why: PAUSED_NOTE },
    {
      what: 'a viewer who can’t manage the tasks: Pause',
      over: { permissions: { fire: false, stop: false, edit: false } },
      name: 'Pause',
      why: NO_MANAGE_NOTE,
    },
    {
      what: 'a Done task’s Duplicate, without edit',
      over: { kind: 'get-done' as const, enabled: false, nextCheckAt: null, doneAt: REPORTED, permissions: { fire: false, stop: false, edit: false } },
      name: 'Duplicate',
      why: 'Done. Only someone who manages this agent’s tasks can reopen or copy it.',
    },
  ])('a disabled icon still says what it is and why, in a tooltip it opens itself: $what', async ({ over, name, why }) => {
    taskMock.mockResolvedValue(detail(over));
    await renderReady();
    const button = screen.getByRole('button', { name });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription(why);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent(name);
    expect(tip).toHaveTextContent(why);
  });

  it('a paused task’s Resume is the page’s one primary action, in words; its paused line shows under the meta row', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null, task: report({ ask: null }) }));
    await renderReady();
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toHaveTextContent('Resume');
    expect(resume).toHaveClass('ax-bg-action');
    expect(screen.getByRole('button', { name: 'Check now' })).not.toHaveClass('ax-bg-action');
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('Paused');
    const paused = pageNote(PAUSED_NOTE);
    expect(paused).toBeVisible();
    expect(paused).not.toHaveClass('ax-sr-only');
    expect(paused).not.toHaveClass('sr-only');
  });

  it('a Repeat job’s pill says Scheduled, or Paused, and its runs past the newest four wait behind N earlier', async () => {
    const run = (day: number, said: string) => ({
      firedAt: new Date(2026, 9, day, 9, 0).toISOString(),
      status: 'ok' as const,
      error: null,
      report: { status: 'on-track' as const, update: said, reading: null },
      conversationId: `c${day}`,
    });
    const repeat = { lastRunAt: REPORTED, status: 'ok' as const, error: null, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false };
    taskMock.mockResolvedValue(
      detail({
        kind: 'repeat',
        task: null,
        repeat,
        updates: [run(21, 'Run 6.'), run(20, 'Run 5.'), run(19, 'Run 4.'), run(18, 'Run 3.'), run(17, 'Run 2.'), run(16, 'Run 1.')],
      }),
    );
    await renderReady();
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveTextContent('Scheduled');
    const runs = screen.getByRole('region', { name: 'Run history' });
    expect(within(runs).getByText('Run 3.')).toBeInTheDocument();
    expect(within(runs).queryByText('Run 2.')).toBeNull();
    fireEvent.click(within(runs).getByRole('button', { name: '2 earlier' }));
    expect(within(runs).getByText('Run 2.')).toBeInTheDocument();
    expect(within(runs).getByText('Run 1.')).toBeInTheDocument();
    // About: instructions and memory, no going-well row and no notes.
    openAboutRow(/^Memory between runs/);
    expect(within(about()).getByText(/Each run starts fresh\./)).toBeInTheDocument();
    expect(within(about()).queryByRole('button', { name: /notes/ })).toBeNull();
  });

  it('a Repeat job’s "N earlier" mounts its runs only while open, inside the box aria-controls names', async () => {
    const run = (day: number, said: string) => ({
      firedAt: new Date(2026, 9, day, 9, 0).toISOString(),
      status: 'ok' as const,
      error: null,
      report: { status: 'on-track' as const, update: said, reading: null },
      conversationId: `c${day}`,
    });
    const repeat = { lastRunAt: REPORTED, status: 'ok' as const, error: null, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false };
    taskMock.mockResolvedValue(
      detail({
        kind: 'repeat',
        task: null,
        repeat,
        updates: [run(21, 'Run 6.'), run(20, 'Run 5.'), run(19, 'Run 4.'), run(18, 'Run 3.'), run(17, 'Run 2.'), run(16, 'Run 1.')],
      }),
    );
    await renderReady();
    const runs = screen.getByRole('region', { name: 'Run history' });
    // A string name is the whole name: the count and "earlier", nothing else.
    const earlier = within(runs).getByRole('button', { name: '2 earlier' });
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    // `hidden: true` counts a list in a hidden box too: closed means not there at all, not just out of sight.
    expect(within(runs).queryByRole('list', { name: 'Earlier runs', hidden: true })).toBeNull();

    fireEvent.click(earlier);
    expect(earlier).toHaveAttribute('aria-expanded', 'true');
    const list = within(runs).getByRole('list', { name: 'Earlier runs' });
    expect(within(list).getAllByRole('listitem').map((item) => within(item).getByText(/^Run \d\.$/).textContent)).toEqual([
      'Run 2.',
      'Run 1.',
    ]);
    const controls = earlier.getAttribute('aria-controls');
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)).toContainElement(list);

    fireEvent.click(earlier);
    expect(earlier).toHaveAttribute('aria-expanded', 'false');
    expect(within(runs).queryByRole('list', { name: 'Earlier runs', hidden: true })).toBeNull();
  });

  it.each([
    { what: 'a get-done task', over: { kind: 'get-done' as const, task: report({ ask: null }) }, steps: true },
    { what: 'a stay-on-top task', over: { task: report({ ask: null }) }, steps: false },
  ])('$what reads in the same order it shows on a phone, with no CSS reordering', async ({ over, steps }) => {
    taskMock.mockResolvedValue(detail(over));
    const { container } = await renderReady();
    const order = [
      latestUpdate(),
      ...(steps ? [screen.getByRole('heading', { level: 2, name: /^Steps/ })] : []),
      screen.getByRole('region', { name: 'Updates' }),
      about(),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // On a phone the visual order is the DOM order (WCAG 1.3.2, 2.4.3): nothing is moved by `order`
    // at any width, or flattened by `display: contents` below the widths that place cards on a grid.
    // Package components' classes (`ax-` prefixed) are checked too, the compact reply box's Composer included.
    const moved = [...container.querySelectorAll('[class]')].filter((el) =>
      /(^|\s)(\S+:)?(ax-)?order-\S+|(^|\s)(ax-)?contents(\s|$)/.test(el.getAttribute('class') ?? ''),
    );
    expect(moved).toEqual([]);
  });

  it('on a phone the way back, the nav trigger, the title and the actions all render, in that order', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady({ compact: true });
    const back = screen.getByRole('link', { name: 'Back to Tasks' });
    const trigger = screen.getByRole('button', { name: 'Open navigation' });
    const title = screen.getByRole('heading', { level: 1, name: 'Zero open support tickets' });
    const check = screen.getByRole('button', { name: 'Check now' });
    const order = [back, trigger, title, check];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('a Repeat job’s Run now is said in run words, once: the runs card’s own line keeps quiet meanwhile', async () => {
    const repeat = { lastRunAt: null, status: null, error: null, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false };
    const job = (over: Partial<TaskDetail> = {}) =>
      detail({ kind: 'repeat', task: null, repeat, updates: [], ...over });
    taskMock
      .mockResolvedValueOnce(job())
      .mockResolvedValueOnce(job({ repeat: { ...repeat, active: 1 } }))
      .mockResolvedValue(
        job({
          updates: [
            {
              firedAt: new Date(Date.now() + 1000).toISOString(),
              status: 'error',
              error: 'Slack wasn’t reachable.',
              report: null,
              conversationId: 'c-run',
            },
          ],
        }),
      );
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady();
    const runLine = within(screen.getByRole('region', { name: 'Run history' })).getByRole('status');
    expect(runLine).not.toHaveAttribute('aria-live', 'off');
    const run = screen.getByRole('button', { name: 'Run now' });
    fireEvent.click(run);
    await settled(run, 2);
    expect(pageStatus()).toHaveTextContent('Running now…');
    expect(pageStatus()).not.toHaveTextContent(/check/i);
    // The runs card shows "Working…", but only the page's line says it out loud.
    expect(runLine).toHaveTextContent('Working… 1 run active');
    expect(runLine).toHaveAttribute('aria-live', 'off');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(pageStatus()).toHaveTextContent('The run didn’t finish. The reason is under Run history.');
    expect(runLine).not.toHaveAttribute('aria-live', 'off');
  });

  it('a Repeat run that finished says so in run words', async () => {
    const repeat = { lastRunAt: null, status: null, error: null, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false };
    const job = (over: Partial<TaskDetail> = {}) =>
      detail({ kind: 'repeat', task: null, repeat, updates: [], ...over });
    taskMock
      .mockResolvedValueOnce(job())
      .mockResolvedValueOnce(job())
      .mockResolvedValue(
        job({
          updates: [
            {
              firedAt: new Date(Date.now() + 1000).toISOString(),
              status: 'ok',
              error: null,
              report: { status: 'on-track', update: 'Posted 6 highlights.', reading: null },
              conversationId: 'c-run',
            },
          ],
        }),
      );
    fireNowMock.mockResolvedValue({ status: 'ok' });
    await renderReady();
    const run = screen.getByRole('button', { name: 'Run now' });
    fireEvent.click(run);
    await settled(run, 2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(pageStatus()).toHaveTextContent('Quill finished the run.');
  });

  it.each([
    ['The routine run was interrupted by a host restart.', 'Stopped early because we restarted. It runs again next time.'],
    ['The routine run closed before it could start.', 'Something went wrong, so this run didn’t finish.'],
  ])('a Repeat run the store ended says so in run words: %s', async (error, said) => {
    taskMock.mockResolvedValue(
      detail({
        kind: 'repeat',
        task: null,
        repeat: { lastRunAt: REPORTED, status: 'error', error, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false },
        updates: [{ firedAt: REPORTED, status: 'error', error, report: null, conversationId: null }],
      }),
    );
    await renderReady();
    expect(within(screen.getByRole('region', { name: 'Run history' })).getByText(said)).toBeInTheDocument();
    expect(screen.queryByText(/check-in/)).toBeNull();
  });

  it('a failed run’s reason is readable in full: never clipped', async () => {
    const reason = 'Slack wasn’t reachable from the workspace network. '.repeat(10).trim();
    taskMock.mockResolvedValue(
      detail({
        kind: 'repeat',
        task: null,
        repeat: { lastRunAt: REPORTED, status: 'error', error: reason, warning: null, active: 0, waiting: 0, sharedThread: false, appUpdates: false },
        updates: [{ firedAt: REPORTED, status: 'error', error: reason, report: null, conversationId: null }],
      }),
    );
    await renderReady();
    const line = within(screen.getByRole('region', { name: 'Run history' })).getByText(reason);
    expect(line.closest('[class*="line-clamp"]')).toBeNull();
    expect(line).toHaveClass('ax-whitespace-pre-wrap', 'ax-break-words');
  });

  it('⋯ holds Edit task, Duplicate and Delete task…, and Delete asks first', async () => {
    taskMock.mockResolvedValue(detail());
    await renderReady();
    await openMore();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Edit task',
      'Duplicate',
      'Delete task…',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete task…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete “Zero open support tickets”?' });
    expect(dialog).toHaveTextContent(
      'It leaves Tasks and no new check-ins will start. A check-in that’s already running may finish.',
    );
    expect(dialog).toHaveTextContent('Just need it to stop for a while? Pause it instead.');
    expect(removeMock).not.toHaveBeenCalled();
    // Cancel deletes nothing and hands focus back to the ⋯.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more()));
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('Delete task deletes against the revision just read, says so to the shell, and goes back to Tasks', async () => {
    taskMock.mockResolvedValue(detail());
    removeMock.mockResolvedValue({ deleted: true, cleanupPending: false });
    const { onNavigate, onTaskWriteSucceeded } = await renderReady();
    const dialog = await chooseDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'tasks' }));
    expect(removeMock).toHaveBeenCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-1',
      requestId: expect.any(String),
    });
    expect(onTaskWriteSucceeded).toHaveBeenCalledTimes(1);
  });

  it('Pause instead pauses the task, closes the confirm and leaves focus on Resume', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValue(detail({ enabled: false, nextCheckAt: null, revision: 'rev-2' }));
    updateMock.mockResolvedValue(ROUTINE);
    await renderReady();
    const dialog = await chooseDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause instead' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(updateMock).toHaveBeenCalledWith({
      agentId: 'a1',
      routineId: 't1',
      expectedRevision: 'rev-1',
      requestId: expect.any(String),
      patch: { enabled: false },
    });
    expect(removeMock).not.toHaveBeenCalled();
    const resume = await screen.findByRole('button', { name: 'Resume' });
    await waitFor(() => expect(document.activeElement).toBe(resume));
  });

  it('a paused task’s confirm has no Pause instead', async () => {
    taskMock.mockResolvedValue(detail({ enabled: false, nextCheckAt: null }));
    await renderReady();
    const dialog = await chooseDelete();
    expect(within(dialog).queryByRole('button', { name: 'Pause instead' })).toBeNull();
    expect(dialog).not.toHaveTextContent('Pause it instead');
  });

  it('a delete nobody could confirm is retried with the same request, even after Cancel', async () => {
    taskMock.mockResolvedValue(detail());
    removeMock
      .mockRejectedValueOnce(new RoutineApiError(503))
      .mockResolvedValueOnce({ deleted: true, cleanupPending: false });
    const { onNavigate } = await renderReady();
    let dialog = await chooseDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'We couldn’t confirm the task was deleted. Try again, and it won’t happen twice.',
    );
    // Pausing a task that may be gone would only confuse it.
    expect(within(dialog).getByRole('button', { name: 'Pause instead' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    dialog = await chooseDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'tasks' }));
    expect(removeMock.mock.calls[1]![0]).toEqual(removeMock.mock.calls[0]![0]);
  });

  it('a delete refused as changed elsewhere reads the task again, and the next press is a new request', async () => {
    taskMock
      .mockResolvedValueOnce(detail())
      .mockResolvedValue(detail({ revision: 'rev-2' }));
    removeMock
      .mockRejectedValueOnce(new RoutineApiError(409, 'revision-conflict'))
      .mockResolvedValueOnce({ deleted: true, cleanupPending: false });
    const { onNavigate, onTaskWriteSucceeded } = await renderReady();
    const dialog = await chooseDelete();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This task changed while you had it open. We’ve loaded the latest, so try again.',
    );
    await waitFor(() => expect(taskMock).toHaveBeenCalledTimes(2));
    expect(onTaskWriteSucceeded).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete task' }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ kind: 'tasks' }));
    const second = removeMock.mock.calls[1]![0];
    expect(second.expectedRevision).toBe('rev-2');
    expect(second.requestId).not.toBe(removeMock.mock.calls[0]![0].requestId);
  });
});
