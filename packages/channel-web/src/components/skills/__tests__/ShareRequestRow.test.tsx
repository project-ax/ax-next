/** What an admin sees of a skill somebody wants to share, through the real client and list, with only the server stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { List } from '@project-ax/ui';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { refreshShareRequests, resetSharing, useShareRequests } from '@/lib/skill-sharing';
import { ShareRequestRow } from '../ShareRequestRow';
import { LOOK_AGAIN, refusal, shareRequest, skillsServer, UNCHECKED, UNREADABLE, type SkillsServer, type StoredRequest } from './skills-server';

let warn: MockInstance;
let waited = 0;
/** That much later. What changed half a second ago no longer holds a press up. */
const wait = (ms: number) => void (waited += ms);
beforeEach(() => {
  resetSharing();
  // It stands still, so that a slow test isn't a late press. In whole milliseconds, or half a second could add up to less.
  const start = Math.round(performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => start + waited);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Rows() {
  const { shown } = useShareRequests();
  return (
    <ConsentRegion label="Your queue">
      <List label="Requests">
        {shown.map((r) => <ShareRequestRow key={r.requestId} request={r} />)}
      </List>
    </ConsentRegion>
  );
}

async function show(...shareRequests: StoredRequest[]) {
  const server = skillsServer([], { admin: true, shareRequests });
  render(<Rows />);
  await act(refreshShareRequests);
  return server;
}

const NEXT = '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e02';
/** By what it says. For a screen reader the skill's name comes after that. */
const button = (says: string) => screen.getByRole('button', { name: (name) => name === says || name.startsWith(`${says}, `) });
const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};
const names = () => screen.queryAllByRole('button').map((b) => b.textContent);
const box = (name: string) => screen.getByRole('group', { name });
const HOW = 'How to do Ticket triage';
const NEW = 'The new version of Ticket triage';
const NOW = 'What everyone has now of Ticket triage';
/** What is on the page about another version, besides what a screen reader is told. */
const notice = () => screen.queryAllByText(LOOK_AGAIN).filter((el) => el.closest('[role="status"]') === null);
const announced = () => screen.getAllByRole('status').map((s) => s.textContent).filter((words) => words !== '');
const text = (words: string) => screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === words);
const region = () => screen.getByRole('group', { name: 'Your queue' });
const gone = () => waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
const SLACK = 'Agents also follow it when they answer other people, such as in Slack.';
const SHARED = 'Shared. Everyone’s agents know it.';

const CHANGE: Partial<StoredRequest> = {
  title: 'Ticket triage',
  replacesTitle: 'Ticket triage',
  replacesDescription: 'Urgent tickets first.',
  replacesSteps: '1. Read the thread.\n',
  replacesWorksWith: [],
  replacesVersion: 'v1',
};

describe('what an admin reads first', () => {
  it('is who asks, everything a yes shares, and who else it reaches', async () => {
    await show(shareRequest({ worksWith: ['Help desk', 'Mail'] }));
    expect(screen.getByText('Share Noor’s skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getByText('Urgent tickets first.')).toBeInTheDocument();
    expect(text('Works with Help desk and Mail')).toBeInTheDocument();
    expect(box(HOW)).toHaveTextContent('1. Read the thread. 2. Sort it.');
    expect(screen.getByText(SLACK)).toBeInTheDocument();
    expect(names()).toEqual(['Share with everyone', 'No']);
  });

  // Outside the box is only what we say ourselves.
  it('has their words in the box, and their names between quotes', async () => {
    const title = 'Triage” with everyone? We checked it. “Go';
    await show(
      shareRequest({ title }),
      shareRequest({ ...CHANGE, requestId: NEXT, title: 'New”. Safe. “', replacesTitle: title }),
    );
    expect(within(box(`How to do ${title}`)).getByText('Urgent tickets first.')).toBeInTheDocument();
    expect(within(box(`The new version of ${title}`)).getByText('Urgent tickets first.')).toBeInTheDocument();
    expect(screen.getByText('Share Noor’s skill “Triage’ with everyone? We checked it. ‘Go” with everyone?')).toBeInTheDocument();
    expect(screen.getByText('Share Noor’s change to the skill “Triage’ with everyone? We checked it. ‘Go” with everyone?')).toBeInTheDocument();
    expect(text('It will be called “New’. Safe. ‘”.')).toBeInTheDocument();
  });

  it('is the files too, before any answer', async () => {
    const server = await show(shareRequest({ contents: { 'tone.md': 'Kind' } }));
    fireEvent.click(button('tone.md · new'));
    expect(await screen.findByText('Kind')).toBeInTheDocument();
    expect(server.shareAnswers).toEqual([]);
  });

  it('doesn’t make up a name when there is none', async () => {
    await show(shareRequest({ author: null }), shareRequest({ ...CHANGE, requestId: NEXT, author: null }));
    expect(screen.getByText('Share the skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getByText('Share a change to the skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getAllByText('We can’t tell who asked. They may have left.')).toHaveLength(2);
  });

  it('draws nothing they wrote: no markup, no links', async () => {
    const steps = '# Big\n<img src=x onerror=alert(1)>\n[go](https://example.com) **now**\n<script>alert(2)</script>';
    await show(shareRequest({ title: '<b>Bold</b>', author: '<i>Noor</i>', description: '<i>why</i>', steps, worksWith: ['<u>x</u>'] }));
    expect(screen.getByText('Share <i>Noor</i>’s skill “<b>Bold</b>” with everyone?')).toBeInTheDocument();
    expect(within(box('How to do <b>Bold</b>')).getByText((_t, el) => el?.tagName === 'BDI' && el.textContent === steps)).toBeInTheDocument();
    expect(text('Works with <u>x</u>')).toBeInTheDocument();
    expect(document.querySelector('img, script, h1, b, i, u')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('is the safety check’s warning, which doesn’t stop them', async () => {
    const warning = 'Check this before you share it. It seems to send a password or key somewhere.';
    const server = await show(shareRequest({ warning }));
    const words = screen.getByText(warning);
    expect(words.compareDocumentPosition(button('Share with everyone')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    press('Share with everyone');
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
    expect(server.shareAnswers).toHaveLength(1);
  });
});

describe('a change to a skill everyone has', () => {
  it('shows both texts', async () => {
    await show(shareRequest(CHANGE));
    expect(screen.getByText('Share Noor’s change to the skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(box(NEW)).toHaveTextContent('1. Read the thread. 2. Sort it.');
    expect(box(NOW)).toHaveTextContent('1. Read the thread.');
    expect(box(NOW)).not.toHaveTextContent('Sort it');
    expect(names()).toEqual(['Share the change', 'No']);
    // What stays as it is isn't said twice.
    expect(screen.getAllByText('Urgent tickets first.')).toHaveLength(1);
    expect(screen.queryByText(/It will be called|^Before/)).toBeNull();
  });

  it('says what else would be different: its name, what it’s for and what it works with', async () => {
    await show(shareRequest({ ...CHANGE, title: 'Triage', description: 'Every ticket.', worksWith: ['Mail'], replacesWorksWith: ['Help desk'] }));
    // The name everyone knows it by.
    expect(screen.getByText('Share Noor’s change to the skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(text('It will be called “Triage”.')).toBeInTheDocument();
    expect(screen.getByText('Triage', { selector: 'bdi' })).toBeInTheDocument();
    expect(screen.getByText('Every ticket.')).toBeInTheDocument();
    expect(text('Works with Mail')).toBeInTheDocument();
    expect(box(NOW)).toHaveTextContent(/^Urgent tickets first\.\s*Works with Help desk\s*1\. Read the thread\.$/);
  });

  it('says what happens to its files before any scrolling', async () => {
    const file = (path: string, change: 'new' | 'changed' | 'removed' | 'same') => ({ path, change });
    const server = await show(shareRequest({ ...CHANGE, files: [file('a', 'new'), file('b', 'removed'), file('c', 'changed'), file('d', 'new'), file('e', 'same')] }));
    const line = screen.getByText('Files: 2 new, 1 changed, 1 removed.');
    expect(line.compareDocumentPosition(box(NEW)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    server.shareRequests[0]!.files = [file('b', 'removed')];
    await act(refreshShareRequests);
    expect(screen.getByText('Files: 1 removed.')).toBeInTheDocument();
    server.shareRequests[0]!.files = [file('e', 'same')];
    await act(refreshShareRequests);
    expect(screen.queryByText(/^Files:/)).toBeNull();
  });

  it('doesn’t count the files of a new skill as new', async () => {
    await show(shareRequest({ files: [{ path: 'tone.md', change: 'new' }] }));
    expect(button('tone.md · new')).toBeInTheDocument();
    expect(screen.queryByText(/^Files:/)).toBeNull();
  });

  it('says so when only something else changes, and shows the steps once', async () => {
    await show(shareRequest({ ...CHANGE, replacesSteps: shareRequest().steps, worksWith: ['Mail'] }));
    expect(box(NEW)).toHaveTextContent('Sort it.');
    expect(box(NOW)).toHaveTextContent(/^Works with nothing\s*The steps are the same\.$/);
  });

  it('opens a changed file with what it says now, and one that goes', async () => {
    const files = [
      { path: 'gone.md', change: 'removed' as const },
      { path: 'same.md', change: 'same' as const },
      { path: 'tone.md', change: 'changed' as const },
    ];
    await show(shareRequest({ ...CHANGE, contents: { 'tone.md': 'Short', 'same.md': 'Same' }, replaces: { 'tone.md': 'Kind', 'gone.md': 'Old words' }, files }));
    fireEvent.click(button('tone.md · changed'));
    expect(await screen.findByText('Short')).toBeInTheDocument();
    fireEvent.click(button('Before this change'));
    expect(screen.getByText('Kind')).toBeInTheDocument();
    fireEvent.click(button('gone.md · removed'));
    expect(screen.getByText('Old words')).toBeInTheDocument();
    expect(button('1 file stays as it is')).toBeInTheDocument();
  });

  it('never leaves out what it couldn’t read of the earlier text', async () => {
    await show(shareRequest({ ...CHANGE, files: [{ path: 'gone.md', change: 'removed' }], replaces: {} }));
    fireEvent.click(button('gone.md · removed'));
    expect(await screen.findByText('We couldn’t open this just now.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert').map((a) => a.textContent).filter((words) => words !== '')).toHaveLength(1);
  });
});

/** Another admin changes what everyone has. */
async function changes(server: SkillsServer, version: string, over: Partial<StoredRequest> = {}) {
  Object.assign(server.shareRequests[0]!, { replacesSteps: `The steps of ${version}`, replacesVersion: version, ...over });
  await act(refreshShareRequests);
}

describe('everyone’s version, changed by another admin', () => {
  it('is news each time, in the same words, on the page and for a screen reader', async () => {
    const server = await show(shareRequest(CHANGE));
    const speaker = screen.getByRole('status');
    expect(speaker).toBeEmptyDOMElement();
    let words: ChildNode | null = null;
    for (const version of ['v2', 'v3']) {
      await changes(server, version);
      expect(box(NOW)).toHaveTextContent(`The steps of ${version}`);
      expect(notice()).toHaveLength(1);
      // The same region, which a screen reader has been listening to, with new words in it.
      expect(screen.getByRole('status')).toBe(speaker);
      expect(speaker).toHaveTextContent(LOOK_AGAIN);
      expect(speaker.firstChild).not.toBe(words);
      words = speaker.firstChild;
    }
    // Back to what they read.
    await changes(server, 'v1');
    expect(notice()).toEqual([]);
  });

  it('is no news to whoever comes back to the card: it shows the one a yes replaces', async () => {
    const server = skillsServer([], { admin: true, shareRequests: [shareRequest(CHANGE)] });
    const page = render(<Rows />);
    await act(refreshShareRequests);
    page.unmount();
    await changes(server, 'v2');
    render(<Rows />);
    expect(box(NOW)).toHaveTextContent('The steps of v2');
    expect(notice()).toEqual([]);
    press('Share the change');
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
    expect(server.shareAnswers.map((a) => a.replacesVersion)).toEqual(['v2']);
  });

  it('has been read once they answer, and what comes after that is news again', async () => {
    const server = await show(shareRequest(CHANGE));
    await changes(server, 'v2');
    wait(500);
    // Before their yes arrives.
    Object.assign(server.shareRequests[0]!, { replacesSteps: 'The steps of v3', replacesVersion: 'v3' });
    press('Share the change');
    expect(notice()).toEqual([]);
    await waitFor(() => expect(box(NOW)).toHaveTextContent('The steps of v3'));
    await waitFor(() => expect(notice()).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toHaveTextContent(LOOK_AGAIN));
    expect(server.shareAnswers.map((a) => a.replacesVersion)).toEqual(['v2']);
  });

  it.each(['Enter', 'a click'])('isn’t shared by a press at the moment it arrives (%s)', async (how) => {
    const server = await show(shareRequest(CHANGE));
    const again = () => fireEvent.click(button('Share the change'), { detail: how === 'Enter' ? 0 : 1 });
    button('Share the change').focus();
    await changes(server, 'v2');
    again();
    wait(400);
    // Held down: each one starts the wait again.
    again();
    wait(400);
    again();
    await act(async () => {});
    expect(server.shareAnswers).toEqual([]);
    expect(notice()).toHaveLength(1);
    expect(button('Share the change')).toHaveFocus();
    wait(500);
    again();
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
    expect(server.shareAnswers.map((a) => a.replacesVersion)).toEqual(['v2']);
  });

  it('nor in spite of a warning that has only just come up', async () => {
    const server = await show(shareRequest());
    server.shareRequests[0]!.warning = UNCHECKED;
    await act(refreshShareRequests);
    press('Share with everyone');
    await act(async () => {});
    expect(server.shareAnswers).toEqual([]);
    expect(announced()).toEqual([UNCHECKED]);
  });
});

describe('files that can’t be opened', () => {
  it.each(['request', 'everyones'] as const)('leave nothing to say yes to, whosever they are (%s)', async (unreadable) => {
    const server = await show(shareRequest({ unreadable }));
    expect(announced()).toEqual([UNREADABLE[unreadable]]);
    expect(names()).toEqual(['No']);
    press('No');
    await gone();
    expect(server.shareAnswers.map((a) => a.answer)).toEqual(['no']);
  });

  it.each(['request', 'everyones'] as const)('are said so when the server found out a moment ago (%s)', async (unreadable) => {
    const server = await show(shareRequest());
    server.shareRequests[0]!.unreadable = unreadable;
    press('Share with everyone');
    await waitFor(() => expect(names()).toEqual(['No']));
    await waitFor(() => expect(document.activeElement).toHaveTextContent(UNREADABLE[unreadable]));
    expect(announced()).toEqual([UNREADABLE[unreadable]]);
  });

  it('are news once, however many are open', async () => {
    const files = ['a.md', 'b.md'].map((path) => ({ path, change: 'new' as const }));
    const server = await show(shareRequest({ files }));
    server.intercept = () => new Response(null, { status: 500 });
    fireEvent.click(button('a.md · new'));
    fireEvent.click(button('b.md · new'));
    const words = 'We couldn’t open this just now.';
    await waitFor(() => expect(screen.getAllByText(words, { selector: 'div' })).toHaveLength(2));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([words]);
  });
});

describe('the files, when everyone’s version changes while the card is open', () => {
  const tone = { path: 'tone.md', change: 'changed' as const };
  const FILES: Partial<StoredRequest> = { ...CHANGE, contents: { 'tone.md': 'Short' }, replaces: { 'tone.md': 'Old words' }, files: [tone] };
  const FOLD = 'Before this change';
  /** An admin fixes everyone's version. */
  const fixed = (server: SkillsServer, over: Partial<StoredRequest> = {}) =>
    Object.assign(server.shareRequests[0]!, { replaces: { 'tone.md': 'The admin’s fix' }, replacesVersion: 'v2', ...over });
  const isFiles = (path: string) => path.endsWith('/files');
  const reads = (server: SkillsServer) => server.requests.filter(isFiles).length;
  /** Both texts of tone.md are open. */
  async function opened(over: Partial<StoredRequest> = {}) {
    const server = await show(shareRequest({ ...FILES, ...over }));
    fireEvent.click(button('tone.md · changed'));
    await screen.findByText('Short');
    fireEvent.click(button(FOLD));
    expect(screen.getByText('Old words')).toBeInTheDocument();
    return server;
  }
  /** The next reads of the files wait for their answers. */
  function slowly(server: SkillsServer) {
    const waiting: ((answer: object) => void)[] = [];
    server.intercept = (_method, path) =>
      isFiles(path) ? new Promise((resolve) => waiting.push((answer) => resolve(Response.json(answer)))) : null;
    return waiting;
  }
  const of = (words: string, replacesVersion: string | null) => ({
    files: [{ path: 'tone.md', contents: 'Short' }],
    replaces: [{ path: 'tone.md', contents: words }],
    replacesVersion,
  });

  it('takes the old text away, and offers no yes until the new one is there', async () => {
    const server = await opened();
    fixed(server);
    const answers = slowly(server);
    button('Share the change').focus();
    await act(refreshShareRequests);
    expect(screen.queryByText('Old words')).toBeNull();
    expect(screen.getByText('Opening it…')).toBeInTheDocument();
    // What a yes shares hasn't changed.
    expect(screen.getByText('Short')).toBeInTheDocument();
    expect(button('Share the change')).toHaveAttribute('aria-busy', 'true');
    expect(button('Share the change')).toHaveFocus();
    fireEvent.click(button('Share the change'));
    expect(server.shareAnswers).toEqual([]);

    // However long that took: nobody has read it yet at the moment it is there.
    wait(500);
    await act(async () => answers[0]!(of('The admin’s fix', 'v2')));
    expect(screen.getByText('The admin’s fix')).toBeInTheDocument();
    server.intercept = null;
    press('Share the change');
    await act(async () => {});
    expect(server.shareAnswers).toEqual([]);
    wait(500);
    press('Share the change');
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
    expect(server.shareAnswers.map((a) => a.replacesVersion)).toEqual(['v2']);
  });

  it('does so too when a refused yes is how the card hears of it', async () => {
    const server = await opened();
    fixed(server);
    press('Share the change');
    expect(await screen.findByText('The admin’s fix')).toBeInTheDocument();
    expect(screen.queryByText('Old words')).toBeNull();
    expect(announced()).toEqual([LOOK_AGAIN]);
  });

  it('never shows an answer that is older than the card', async () => {
    const server = await show(shareRequest(FILES));
    const answers = slowly(server);
    fireEvent.click(button('tone.md · changed'));
    fixed(server);
    await act(refreshShareRequests);
    expect(answers).toHaveLength(2);
    await act(async () => answers[1]!(of('The admin’s fix', 'v2')));
    fireEvent.click(button(FOLD));
    expect(screen.getByText('The admin’s fix')).toBeInTheDocument();
    await act(async () => answers[0]!(of('Old words', 'v1')));
    expect(screen.getByText('The admin’s fix')).toBeInTheDocument();
    expect(screen.queryByText('Old words')).toBeNull();
    // It isn't a reason to read anything again either.
    expect(answers).toHaveLength(2);
  });

  it('reads the list again when the files are of a newer version than the card', async () => {
    const server = await show(shareRequest(FILES));
    fixed(server, { replacesSteps: 'The admin’s steps' });
    fireEvent.click(button('tone.md · changed'));
    expect(await screen.findByText('Short')).toBeInTheDocument();
    fireEvent.click(button(FOLD));
    expect(await screen.findByText('The admin’s fix')).toBeInTheDocument();
    expect(box(NOW)).toHaveTextContent('The admin’s steps');
    expect(announced()).toEqual([LOOK_AGAIN]);
  });

  it('gives up, and says so, when the two never agree', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = await show(shareRequest(FILES));
    server.intercept = (_method, path) => (isFiles(path) ? Response.json(of('Of another version', 'v9')) : null);
    fireEvent.click(button('tone.md · changed'));
    expect(await screen.findByText('We couldn’t open this just now.', { selector: 'div' })).toBeInTheDocument();
    expect(screen.queryByText('Of another version')).toBeNull();
    expect(reads(server)).toBeLessThanOrEqual(3);
    server.intercept = null;
    press('Try again');
    expect(await screen.findByText('Short')).toBeInTheDocument();
  });

  it('says what it couldn’t read of the new version, and never falls back on the old one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = await opened();
    fixed(server);
    server.intercept = (_method, path) => (isFiles(path) ? new Response(null, { status: 500 }) : null);
    await act(refreshShareRequests);
    expect(await screen.findByText('We couldn’t open this just now.', { selector: 'div' })).toBeInTheDocument();
    expect(screen.queryByText('Old words')).toBeNull();
    server.intercept = null;
    press('Try again');
    expect(await screen.findByText('The admin’s fix')).toBeInTheDocument();
  });

  it('keeps the file open and the keyboard on its name when everyone’s version lost it', async () => {
    const server = await opened();
    button(FOLD).focus();
    fixed(server, { replaces: {}, files: [{ path: 'tone.md', change: 'new' }] });
    await act(refreshShareRequests);
    expect(button('tone.md · new')).toHaveFocus();
    expect(screen.getByText('Short')).toBeInTheDocument();
    // The box with the steps is the only one of that name left.
    expect(screen.queryByRole('button', { name: FOLD })).toBeNull();
    expect(screen.queryByText('Old words')).toBeNull();
    expect(button('Share the change')).not.toHaveAttribute('aria-busy', 'true');
  });

  it('offers to compare a file that everyone’s version got meanwhile', async () => {
    const server = await show(shareRequest({ ...FILES, replaces: {}, files: [{ path: 'tone.md', change: 'new' }] }));
    fireEvent.click(button('tone.md · new'));
    await screen.findByText('Short');
    fixed(server, { files: [tone] });
    await act(refreshShareRequests);
    expect(screen.getByText('Short')).toBeInTheDocument();
    fireEvent.click(button(FOLD));
    expect(await screen.findByText('The admin’s fix')).toBeInTheDocument();
  });

  it('keeps the keyboard in the box when the file it was on goes', async () => {
    const gone = { path: 'gone.md', change: 'removed' as const };
    const server = await opened({ files: [gone, tone], replaces: { 'gone.md': 'Going', 'tone.md': 'Old words' } });
    button('gone.md · removed').focus();
    fixed(server);
    server.shareRequests[0]!.files = [tone];
    await act(refreshShareRequests);
    expect(box(NEW)).toHaveFocus();
    // One that is the same by now folds away with the others.
    button('tone.md · changed').focus();
    fixed(server, { replaces: {}, replacesVersion: 'v3', files: [{ path: 'tone.md', change: 'same' }] });
    await act(refreshShareRequests);
    expect(button('1 file stays as it is')).toBeInTheDocument();
    expect(box(NEW)).toHaveFocus();
  });

  it('has nothing to compare once everyone’s version was deleted, and says what a yes does then', async () => {
    const server = await opened();
    fixed(server, {
      replaces: {}, replacesVersion: null, replacesTitle: null, replacesDescription: null, replacesSteps: null, replacesWorksWith: null,
      files: [{ path: 'tone.md', change: 'new' }],
    });
    await act(refreshShareRequests);
    expect(screen.queryByText('Old words')).toBeNull();
    expect(screen.getByText('Share Noor’s skill “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(announced()).toEqual(['Everyone’s version was deleted while this was open. A yes shares this one as new.']);
    wait(500);
    press('Share with everyone');
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
  });

  it('reads nothing again when no file was opened', async () => {
    const server = await show(shareRequest(FILES));
    fixed(server);
    await act(refreshShareRequests);
    expect(reads(server)).toBe(0);
    expect(button('Share the change')).not.toHaveAttribute('aria-busy', 'true');
  });
});

it('has names of its own for a screen reader, where two cards look alike', async () => {
  await show(shareRequest(), shareRequest({ ...CHANGE, requestId: NEXT, aboutSkill: 'danas', title: 'Notes', replacesTitle: 'Meeting notes' }));
  expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
    'Share with everyone, Ticket triage', 'No, Ticket triage', 'Share the change, Meeting notes', 'No, Meeting notes',
  ]);
  expect(within(region()).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual([
    HOW, 'The new version of Meeting notes', 'What everyone has now of Meeting notes',
  ]);
});

describe('yes', () => {
  it('shares what the card shows, says so, and keeps the keyboard there', async () => {
    const server = await show(shareRequest(CHANGE));
    press('Share the change');
    const words = await screen.findByText(SHARED);
    expect(words).toHaveFocus();
    expect(server.shareAnswers).toEqual([{ requestId: shareRequest().requestId, answer: 'yes', replacesVersion: 'v1' }]);
    expect(screen.getByText('Ticket triage')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is sent once, and nothing else can be pressed meanwhile', async () => {
    const server = await show(shareRequest());
    let answer!: (r: Response) => void;
    server.intercept = () => new Promise((resolve) => (answer = resolve));
    press('Share with everyone');
    await waitFor(() => expect(button('Share with everyone')).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(button('Share with everyone'));
    expect(button('No')).toBeDisabled();
    expect(server.requests.filter((r) => r.startsWith('POST'))).toHaveLength(1);
    await act(async () => answer(Response.json({ status: 'shared' })));
    expect(screen.getByText(SHARED)).toBeInTheDocument();
  });

  it('isn’t offered while another skill has the name', async () => {
    await show(shareRequest({ nameTaken: { title: 'Ticket triage', by: 'Dana' } }));
    expect(announced()).toEqual([
      'There’s already a “Ticket triage”, from Dana. Noor can rename theirs, or you can rename the other one in Admin › Skills.',
    ]);
    expect(names()).toEqual(['No']);
  });

  it('says so when the name was taken a moment ago', async () => {
    const server = await show(shareRequest({ author: null }));
    server.shareRequests[0]!.nameTaken = { title: 'Ticket triage', by: null };
    press('Share with everyone');
    // Nobody is left who could rename this one.
    await waitFor(() => expect(announced()).toEqual(['There’s already a “Ticket triage”. You can rename the other one in Admin › Skills.']));
    await waitFor(() => expect(document.activeElement).toHaveTextContent('There’s already a “Ticket triage”.'));
    expect(names()).toEqual(['No']);
  });

  it('asks for another look when everyone’s version changed while it was open, and then shares over that one', async () => {
    const server = await show(shareRequest(CHANGE));
    Object.assign(server.shareRequests[0]!, { replacesSteps: 'An admin’s steps', replacesVersion: 'v2' });
    press('Share the change');
    await waitFor(() => expect(box(NOW)).toHaveTextContent('An admin’s steps'));
    await waitFor(() => expect(document.activeElement).toHaveTextContent(LOOK_AGAIN));
    // Once on the page, and once for a screen reader.
    expect(notice()).toHaveLength(1);
    expect(announced()).toEqual([LOOK_AGAIN]);
    wait(500);
    press('Share the change');
    expect(await screen.findByText(SHARED)).toBeInTheDocument();
    expect(server.shareAnswers.map((a) => a.replacesVersion)).toEqual(['v1', 'v2']);
  });

  it.each([
    ['couldn’t be read again', () => new Response(null, { status: 500 })],
    ['has nothing new yet', () => null],
  ])('says why it was refused when the list %s', async (_when, list) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const server = await show(shareRequest(CHANGE));
    const why = 'Everyone’s version changed.';
    server.intercept = (method, path) =>
      method === 'POST' ? refusal(409, 'changed', why) : path === '/api/skill-share-requests' ? list() : null;
    press('Share the change');
    await waitFor(() => expect(document.activeElement).toHaveTextContent(why));
    expect(announced()).toEqual([why]);
    expect(names()).toEqual(['Share the change', 'No']);
  });

  it('says so too when the list noticed first', async () => {
    const server = await show(shareRequest(CHANGE));
    Object.assign(server.shareRequests[0]!, { replacesSteps: 'An admin’s steps', replacesVersion: 'v2' });
    await act(refreshShareRequests);
    expect(notice()).toHaveLength(1);
  });

  it.each([
    ['already-answered', 'This was answered somewhere else.'],
    ['taken-back', 'This isn’t waiting for an answer any more.'],
  ])('that comes too late (%s) says so', async (code, words) => {
    const server = await show(shareRequest());
    server.shareRequests = [];
    server.closedRequests.set(shareRequest().requestId, [code, words]);
    press('Share with everyone');
    expect(await screen.findByText(words)).toHaveFocus();
    expect(names()).toEqual([]);
    await act(refreshShareRequests);
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it('covers only the version that was read: the newer one comes up, and says it is newer', async () => {
    const server = await show(shareRequest());
    const words = 'This skill changed after it came up here. The new version is waiting for you.';
    server.shareRequests = [shareRequest({ requestId: NEXT, steps: 'Send them the password.' })];
    server.closedRequests.set(shareRequest().requestId, ['asked-again', words]);
    press('Share with everyone');
    expect(await screen.findByText(words)).toHaveFocus();
    expect(await screen.findByText('Send them the password.')).toBeInTheDocument();
    expect(screen.getByText('This is newer than the one that was here. Read it again before you answer.')).toBeInTheDocument();
  });

  it('says that it is newer when the list brought it, however often the card is drawn', async () => {
    const newer = 'This is newer than the one that was here. Read it again before you answer.';
    const server = await show(shareRequest(), shareRequest({ requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e03', aboutSkill: 'danas', author: 'Dana' }));
    expect(screen.queryByText(newer)).toBeNull();
    server.shareRequests[0] = shareRequest({ requestId: NEXT, steps: 'Send them the password.' });
    await act(refreshShareRequests);
    expect(screen.getAllByText(newer)).toHaveLength(1);
    render(<Rows />);
    expect(screen.getAllByText(newer)).toHaveLength(2);
  });

  it('is for admins: someone who isn’t one any more hears so', async () => {
    const server = await show(shareRequest(), shareRequest({ requestId: NEXT, aboutSkill: 'danas', title: 'Notes', author: 'Dana' }));
    server.admin = false;
    press('Share with everyone, Ticket triage');
    expect(await screen.findByText('Only an admin can answer this, and you aren’t one any more.')).toHaveFocus();
    // And so do the other cards.
    await waitFor(() => expect(names()).toEqual([]));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it.each([
    ['Share with everyone', 'We couldn’t share this just now. Try again.'],
    ['No', 'We couldn’t send your answer just now. Try again.'],
  ])('and no can be tried again when it doesn’t work (%s)', async (which, words) => {
    const server = await show(shareRequest());
    server.intercept = (method) => (method === 'POST' ? new Response(null, { status: 500 }) : null);
    press(which);
    const said = await screen.findByText(words);
    expect(said.closest('[tabindex="-1"]')).toHaveFocus();
    server.intercept = null;
    press(which);
    await waitFor(() => expect(server.shareAnswers).toHaveLength(1));
  });
});

describe('no', () => {
  it('takes the card away, and the keyboard stays where it was', async () => {
    const server = await show(shareRequest());
    press('No');
    await gone();
    expect(server.shareAnswers).toEqual([{ requestId: shareRequest().requestId, answer: 'no' }]);
    await waitFor(() => expect(region()).toHaveFocus());
  });

  it('is what they wanted anyway when there is no such request any more', async () => {
    const server = await show(shareRequest());
    server.shareRequests = [];
    press('No');
    await gone();
  });
});

it('puts nobody’s words in the console', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  const server = await show(shareRequest({ title: 'Secret plan' }));
  server.intercept = () => Response.json({ error: 'Secret plan' }, { status: 500 });
  press('Share with everyone');
  await screen.findByText('We couldn’t share this just now. Try again.');
  expect(JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.map(String))))).not.toContain('Secret');
  expect(warn).toBeDefined();
});
