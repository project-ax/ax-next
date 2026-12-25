/** What an admin sees of a skill somebody wants to share, through the real client and list, with only the server stood in for. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { List } from '@project-ax/ui';
import { ConsentRegion } from '@/composites/ConsentRegion';
import { refreshShareRequests, resetSharing, useShareRequests } from '@/lib/skill-sharing';
import { ShareRequestRow } from '../ShareRequestRow';
import { refusal, shareRequest, skillsServer, type StoredRequest } from './skills-server';

let warn: MockInstance;
beforeEach(() => {
  resetSharing();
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
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};
const names = () => screen.queryAllByRole('button').map((b) => b.textContent);
const box = (name: string) => screen.getByRole('group', { name });
const text = (words: string) => screen.getByText((_t, el) => el?.tagName === 'P' && el.textContent === words);
const region = () => screen.getByRole('group', { name: 'Your queue' });
const gone = () => waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
const SLACK = 'Agents also use this when someone without access to them asks, such as in Slack.';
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
    expect(screen.getByText('Share Noor’s “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getByText('Urgent tickets first.')).toBeInTheDocument();
    expect(text('Works with Help desk and Mail')).toBeInTheDocument();
    expect(box('How to do it')).toHaveTextContent('1. Read the thread. 2. Sort it.');
    expect(screen.getByText(SLACK)).toBeInTheDocument();
    expect(names()).toEqual(['Share with everyone', 'No']);
  });

  it('is the files too, before any answer', async () => {
    const server = await show(shareRequest({ contents: { 'tone.md': 'Kind' } }));
    fireEvent.click(button('tone.md · new'));
    expect(await screen.findByText('Kind')).toBeInTheDocument();
    expect(server.shareAnswers).toEqual([]);
  });

  it('doesn’t make up a name when there is none', async () => {
    await show(shareRequest({ author: null }), shareRequest({ ...CHANGE, requestId: NEXT, author: null }));
    expect(screen.getByText('Share “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getByText('Share a change to “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(screen.getAllByText('We can’t tell who asked. They may have left.')).toHaveLength(2);
  });

  it('draws nothing they wrote: no markup, no links', async () => {
    const steps = '# Big\n<img src=x onerror=alert(1)>\n[go](https://example.com) **now**\n<script>alert(2)</script>';
    await show(shareRequest({ title: '<b>Bold</b>', author: '<i>Noor</i>', description: '<i>why</i>', steps, worksWith: ['<u>x</u>'] }));
    expect(screen.getByText('Share <i>Noor</i>’s “<b>Bold</b>” with everyone?')).toBeInTheDocument();
    expect(within(box('How to do it')).getByText((_t, el) => el?.tagName === 'BDI' && el.textContent === steps)).toBeInTheDocument();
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
    expect(screen.getByText('Share Noor’s change to “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(box('The new version')).toHaveTextContent('1. Read the thread. 2. Sort it.');
    expect(box('What everyone has now')).toHaveTextContent('1. Read the thread.');
    expect(box('What everyone has now')).not.toHaveTextContent('Sort it');
    expect(names()).toEqual(['Share the change', 'No']);
    // What stays as it is isn't said twice.
    expect(screen.getAllByText('Urgent tickets first.')).toHaveLength(1);
    expect(screen.queryByText(/It will be called|^Before/)).toBeNull();
  });

  it('says what else would be different: its name, what it’s for and what it works with', async () => {
    await show(shareRequest({ ...CHANGE, title: 'Triage', description: 'Every ticket.', worksWith: ['Mail'], replacesWorksWith: ['Help desk'] }));
    // The name everyone knows it by.
    expect(screen.getByText('Share Noor’s change to “Ticket triage” with everyone?')).toBeInTheDocument();
    expect(text('It will be called “Triage”.')).toBeInTheDocument();
    expect(screen.getByText('Triage', { selector: 'bdi' })).toBeInTheDocument();
    expect(screen.getByText('Every ticket.')).toBeInTheDocument();
    expect(text('Works with Mail')).toBeInTheDocument();
    expect(box('What everyone has now')).toHaveTextContent(/^Urgent tickets first\.\s*Works with Help desk\s*1\. Read the thread\.$/);
  });

  it('says so when only something else changes, and shows the steps once', async () => {
    await show(shareRequest({ ...CHANGE, replacesSteps: shareRequest().steps, worksWith: ['Mail'] }));
    expect(box('The new version')).toHaveTextContent('Sort it.');
    expect(box('What everyone has now')).toHaveTextContent(/^Works with nothing\s*The steps are the same\.$/);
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
    fireEvent.click(button('What everyone has now'));
    expect(screen.getByText('Kind')).toBeInTheDocument();
    fireEvent.click(button('gone.md · removed'));
    expect(screen.getByText('Old words')).toBeInTheDocument();
    expect(button('1 file stays as it is')).toBeInTheDocument();
  });

  it('never leaves out what it couldn’t read of the earlier text', async () => {
    await show(shareRequest({ ...CHANGE, files: [{ path: 'gone.md', change: 'removed' }], replaces: {} }));
    fireEvent.click(button('gone.md · removed'));
    expect(await screen.findByText('We couldn’t open this just now.')).toBeInTheDocument();
  });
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
    expect(screen.getByRole('status')).toHaveTextContent('There’s already a “Ticket triage”, from Dana. One of the two needs another name first.');
    expect(names()).toEqual(['No']);
  });

  it('says so when the name was taken a moment ago', async () => {
    const server = await show(shareRequest());
    server.shareRequests[0]!.nameTaken = { title: 'Ticket triage', by: null };
    press('Share with everyone');
    const taken = await screen.findByRole('status');
    expect(taken).toHaveTextContent('There’s already a “Ticket triage”. One of the two needs another name first.');
    await waitFor(() => expect(taken).toHaveFocus());
    expect(names()).toEqual(['No']);
  });

  it('asks to compare again when everyone’s version changed while it was open, and then shares over that one', async () => {
    const server = await show(shareRequest(CHANGE));
    Object.assign(server.shareRequests[0]!, { replacesSteps: 'An admin’s steps', replacesVersion: 'v2' });
    press('Share the change');
    const words = 'What everyone has changed while this was open. Compare them again.';
    const said = await screen.findByText(words);
    await waitFor(() => expect(box('What everyone has now')).toHaveTextContent('An admin’s steps'));
    expect(said.closest('[tabindex="-1"]')).toHaveFocus();
    expect(screen.getAllByText(words)).toHaveLength(1);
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
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    expect(screen.getByRole('status')).toHaveTextContent(why);
    expect(names()).toEqual(['Share the change', 'No']);
  });

  it('says so too when the list noticed first', async () => {
    const server = await show(shareRequest(CHANGE));
    Object.assign(server.shareRequests[0]!, { replacesSteps: 'An admin’s steps', replacesVersion: 'v2' });
    await act(refreshShareRequests);
    expect(screen.getByText('What everyone has changed while this was open. Compare them again.')).toBeInTheDocument();
  });

  it.each([
    ['already-answered', 'This was answered somewhere else.'],
    ['taken-back', 'The person who asked took this back.'],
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
    const server = await show(shareRequest());
    server.admin = false;
    press('Share with everyone');
    expect(await screen.findByText('Only an admin can answer this, and you aren’t one any more.')).toHaveFocus();
    expect(names()).toEqual([]);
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
