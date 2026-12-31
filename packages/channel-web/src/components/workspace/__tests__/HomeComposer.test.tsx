import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { shared, skill, skillsServer, type SkillsServer } from '@/components/skills/__tests__/skills-server';
import type { PickedSkill } from '@/lib/skill-picks';
import { pickSkill, START_PAGE } from '@/lib/workspace-draft-store';
import { HomeComposer } from '../HomeComposer';
import { AgentConversation } from '../AgentConversation';
import { ATTACHMENT_NEEDS_MESSAGE } from '@/lib/workspace-attachments';
import { HttpError } from '@/lib/http';
import { StorageFullError } from '@/lib/storage-full';
import { STORAGE_FULL_SEND } from '@/lib/storage-copy';
import { UploadExpiredError, workspaceApi, type WorkspaceAgent } from '@/lib/workspace-api';
import {
  ATTACHMENT_ACCEPT,
  AttachmentUploadError,
  uploadAttachment,
  type AttachmentUploadResult,
} from '@/lib/attachment-upload';
import {
  ATTACHMENT_FAILED_EXPIRED,
  ATTACHMENT_FAILED_UNSUPPORTED,
  ATTACHMENT_SEND_BLOCKED_FAILED,
} from '@/lib/workspace-attachments';

vi.mock('@/lib/workspace-api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/lib/workspace-api',
  );
  return { ...actual, workspaceApi: { route: vi.fn() } };
});

/*
  Only the POST is faked. `ATTACHMENT_ACCEPT` stays real because the picker's
  `accept` hint is one of the things asserted below, and `attachmentRefBlock`
  stays real because `workspace-api` builds the wire block with it.
*/
vi.mock('@/lib/attachment-upload', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/attachment-upload')>();
  return { ...actual, uploadAttachment: vi.fn() };
});

const routeMock = vi.mocked(workspaceApi.route);
const upload = vi.mocked(uploadAttachment);

function agent(over: Partial<WorkspaceAgent> = {}): WorkspaceAgent {
  return {
    id: 'scheduler',
    name: 'Scheduler',
    state: 'waiting',
    now: null,
    counter: null,
    startedAt: null,
    stoppedReason: null,
    ...over,
  };
}

/**
 * ROUTING NEEDS SOMETHING TO ROUTE BETWEEN.
 *
 * This whole file used to run on a one-agent roster, which is the one roster
 * where Auto has no question to answer — see `sole` in `HomeComposer`
 * (TASK-250). The Auto suite therefore uses TWO agents now, and the one-agent
 * case gets its own suite below. Testing Auto against a single agent was how
 * "Auto picked Scheduler — it's your only agent" survived as long as it did.
 */
const twoAgents: WorkspaceAgent[] = [
  agent(),
  agent({ id: 'scribe', name: 'Scribe' }),
];

const oneAgent: WorkspaceAgent[] = [agent()];

it('shares the composer with the chat, with agent selection only on Today', () => {
  render(<HomeComposer agents={oneAgent} onSend={vi.fn()} />);
  const todayFrame = screen.getByRole('group', { name: 'Message Scheduler' });
  const todayInput = within(todayFrame).getByRole('textbox', { name: 'Message Scheduler' });
  const agentView = render(
    <AgentConversation
      agent={oneAgent[0]!}
      thread={[]}
      conversationId="c1"
      decisions={[]}
      readOnly={false}
      onSend={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      approvalRead="ok"
      onRetryApprovals={vi.fn()}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
    />,
  );
  const agentFrame = within(agentView.container).getByRole('group', { name: 'Message Scheduler' });
  expect(agentFrame).not.toBe(todayFrame);
  const agentInput = within(agentFrame).getByRole('textbox', { name: 'Message Scheduler' });
  // One composer, not two lookalikes: both fields are the same component's.
  expect(agentInput.tagName).toBe('TEXTAREA');
  expect(agentInput.className).toBe(todayInput.className);
  for (const frame of [todayFrame, agentFrame]) {
    const input = within(frame).getByRole('textbox');
    const add = within(frame).getByRole('button', { name: 'Add to your message' });
    // The plus comes first, before the text.
    expect(add.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(within(todayFrame).getByText('Scheduler')).toBeInTheDocument();
  expect(within(agentFrame).queryByText('Scheduler')).not.toBeInTheDocument();
});

function setup(agents: WorkspaceAgent[] = twoAgents) {
  const onSend = vi.fn();
  render(<HomeComposer agents={agents} onSend={onSend} />);
  return { onSend };
}

/**
 * Radix's DropdownMenuTrigger opens on pointerdown, and jsdom's `click` does not
 * synthesize one — a plain click leaves the menu closed and the failure looks
 * like a missing menu item rather than an unopened menu.
 */
function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
}

/**
 * The placeholder names the picked agent, so match on the shape rather than on
 * one phrasing of it.
 */
function composer(): HTMLElement {
  return screen.getByPlaceholderText(/^Ask /);
}

function ask(text: string) {
  const input = composer();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

/**
 * The picker's `<input type="file">` is sr-only plumbing behind the paperclip
 * Button and is deliberately out of the accessibility tree, so there is no role
 * or label to reach it by — the DOM is the honest way in.
 */
function filePicker(): HTMLInputElement {
  const el = document.querySelector('input[type="file"]');
  if (el === null) throw new Error('the composer has no file picker');
  return el as HTMLInputElement;
}

function pickFile(name = 'notes.pdf') {
  fireEvent.change(filePicker(), {
    target: { files: [new File(['x'], name, { type: 'application/pdf' })] },
  });
}

function uploadedAs(attachmentId: string): AttachmentUploadResult {
  return {
    attachmentId,
    sizeBytes: 1,
    mediaType: 'application/pdf',
    displayName: 'notes.pdf',
    expiresAt: '2026-01-01T00:00:00.000Z',
  };
}

/**
 * What the composer hands up for one uploaded file.
 *
 * The id alone was enough while the wire was the only consumer. It is not
 * enough for the TRANSCRIPT (TASK-424): the chips are cleared the instant the
 * send resolves, so the name and type have to travel with the id or the
 * person's own message renders with no trace of the file they attached.
 */
const withFile = (attachmentId = 'att-1') => ({
  written: expect.objectContaining({
    files: [expect.objectContaining({ attachmentId, name: 'notes.pdf', contentType: 'application/pdf' })],
    skills: [],
  }),
  leftOut: [],
});

function sendButton() {
  return screen.getByRole('button', { name: 'Send' });
}

/**
 * A held send says its reason ONCE: the line above the field is itself the
 * polite live region, so the words people see are the words a screen reader
 * hears — no visible line plus a hidden twin. This asserts there is exactly
 * one such node, that it is the `status` region, and that it is real, visible
 * DOM text rather than an announcement nobody looking at the screen would
 * ever get.
 */
function saysOnceVisibly(sentence: string) {
  const said = screen.getAllByText(sentence);
  expect(said).toHaveLength(1);
  expect(said[0]!.getAttribute('role')).toBe('status');
  expect(said[0]!.classList.contains('ax-sr-only')).toBe(false);
}

beforeEach(() => {
  routeMock.mockReset();
  upload.mockReset();
});

/** Choose Scheduler in the open selector; its action runs after the menu closes, so wait for the trigger to say so. */
async function pickScheduler() {
  fireEvent.click(await screen.findByRole('menuitem', { name: /Scheduler/ }));
  await waitFor(() => expect(screen.getByRole('button', { name: /Scheduler/ })).toBeInTheDocument());
}

describe('Auto routing', () => {
  it('confirms before dispatching, however confident the route is', async () => {
    // No opt-out: a confident route is still a routing decision the human gets
    // to see before an agent starts acting on their request.
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'it is about your calendar',
      confident: true,
    });
    const { onSend } = setup();

    ask('find me 30 minutes with Marcus');

    expect(await screen.findByText(/Auto picked/)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('says so plainly when it cannot tell', async () => {
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'nothing in it pointed anywhere in particular',
      confident: false,
    });
    const { onSend } = setup();

    ask('can you look into that thing from yesterday');

    expect(await screen.findByText(/Auto is not sure/)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('dispatches on confirmation', async () => {
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'it is about your calendar',
      confident: true,
    });
    const { onSend } = setup();

    ask('find me 30 minutes with Marcus');
    fireEvent.click(await screen.findByRole('button', { name: /Send to Scheduler/ }));

    expect(onSend).toHaveBeenCalledWith(
      'scheduler',
      'find me 30 minutes with Marcus',
    );
  });

  it('promises nothing in the placeholder', () => {
    // The old placeholder suggested "find me 30 minutes with Marcus", which
    // presumes a scheduler, a calendar grant and a person named Marcus. A
    // brand-new agent has none of the three.
    setup();
    const placeholder = composer().getAttribute('placeholder') ?? '';
    expect(placeholder).not.toMatch(/Marcus/);
    expect(placeholder).not.toMatch(/30 minutes/);
    expect(placeholder).toMatch(/say hi/);
  });

  it('never routes at all when an agent was picked explicitly', async () => {
    const { onSend } = setup();

    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    ask('keep Thursdays clear');

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith('scheduler', 'keep Thursdays clear'),
    );
    expect(routeMock).not.toHaveBeenCalled();
  });
});

/**
 * ONE AGENT IS NOT A CHOICE (TASK-250).
 *
 * A brand-new account has exactly one agent, and its first message used to go
 * through `POST /api/workspace/route` — whose single-agent answer is, verbatim,
 * `why: "it's your only agent"` — and come back as a confirmation strip reading
 * "Auto picked Scheduler — it's your only agent." with a Send button. A
 * first-timer confirming the only possible answer, told in so many words that
 * it was the only one.
 */
describe('a roster of one', () => {
  it('sends straight away, with no route call and nothing to confirm', async () => {
    const { onSend } = setup(oneAgent);

    ask('hi');

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('scheduler', 'hi'));
    expect(routeMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/Auto picked/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Send to/ })).toBeNull();
  });

  it('offers no picker, because there is nothing to pick', () => {
    setup(oneAgent);

    expect(screen.queryByRole('button', { name: /Auto/ })).toBeNull();
    // Not a disabled control either: one that cannot be used is still one the
    // eye has to rule out.
    expect(
      screen.queryByRole('button', { name: /Scheduler/ }),
    ).toBeNull();
  });

  it('still says who you are talking to', () => {
    setup(oneAgent);

    expect(screen.getByText('Scheduler')).toBeTruthy();
    expect(composer().getAttribute('placeholder')).toMatch(/^Ask Scheduler /);
  });

  it('goes quiet while the send is on its way, without dropping the keyboard', async () => {
    let resolve!: () => void;
    const onSend = vi.fn(() => new Promise<void>((r) => { resolve = r; }));
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);
    composer().focus();

    ask('hi');

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    // Read-only and busy rather than disabled: a disabled field would drop
    // focus on <body> the moment Enter sent.
    expect(composer()).toHaveAttribute('readonly');
    expect(composer()).not.toBeDisabled();
    expect(document.activeElement).toBe(composer());
    expect(sendButton()).toHaveAttribute('aria-busy', 'true');
    // A second Enter or click while it is on its way sends nothing more.
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledTimes(1);
    await act(async () => resolve());
  });

  it('keeps the draft when the send fails', async () => {
    const onSend = vi.fn().mockRejectedValue(new HttpError('/api/chat/messages', 400));
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);

    ask('draft the reply to Dana');

    expect(await screen.findByText(/could not get that to/i)).toBeTruthy();
    expect((composer() as HTMLInputElement).value).toBe('draft the reply to Dana');
  });
});

/**
 * The composer used to `await` both the routing call and the send with no
 * catch. A 503 rejected an unhandled promise, nothing rendered, and the draft
 * had already been cleared — the user's words were simply gone.
 */
describe('when the send does not go through', () => {
  it('keeps the draft and says so when routing fails', async () => {
    routeMock.mockRejectedValue(new Error('workspace /route → 503'));
    const { onSend } = setup();

    ask('please look at the roof quote');

    expect(
      await screen.findByText(/could not work out which agent/i),
    ).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    // The words survive. Retyping them is the one outcome we cannot ship.
    expect((composer() as HTMLInputElement).value).toBe(
      'please look at the roof quote',
    );
  });

  it('keeps the draft and says so when the send itself fails', async () => {
    const onSend = vi.fn().mockRejectedValue(new HttpError('/api/chat/messages', 403));
    render(<HomeComposer agents={twoAgents} onSend={onSend} />);

    // Pick the agent explicitly so the send is the only call in play.
    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    ask('draft the reply to Dana');

    expect(await screen.findByText(/could not get that to/i)).toBeTruthy();
    expect((composer() as HTMLInputElement).value).toBe('draft the reply to Dana');
  });

  // The host can have it, with the agent at work on it: only the answer didn't come through.
  it.each([
    ['nobody answered', new TypeError('Failed to fetch')],
    ['something on the way did', new HttpError('/api/chat/messages', 502)],
    ['the answer couldn’t be read', new SyntaxError('Unexpected token <')],
  ])('doesn’t say that nothing was sent when %s', async (_name, error) => {
    render(<HomeComposer agents={oneAgent} onSend={vi.fn().mockRejectedValue(error)} />);
    ask('draft the reply to Dana');
    expect(await screen.findByText('We couldn’t tell whether that reached Scheduler. Check its chats before sending again.')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing was sent/)).toBeNull();
    expect(composer()).toHaveValue('draft the reply to Dana');
  });

  /*
    TASK-690 — a full storage is not a blip. The generic sentence promises
    "try again in a moment", which is a false hope when the fix is an admin
    giving more room; the refusal carries its own sentence and that is the one
    the person must read. The draft still survives (same rule as any failed
    send).
  */
  it('says the storage is full, in the refusal\'s own words, and keeps the draft', async () => {
    const onSend = vi
      .fn()
      .mockRejectedValue(
        new StorageFullError('/api/chat/messages', 'Your storage is full. Ask an admin for more room.'),
      );
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);

    ask('here is the big file');

    expect(await screen.findByText('Your storage is full. Ask an admin for more room.')).toBeTruthy();
    // Not the blip sentence, and not its false promise.
    expect(screen.queryByText(/could not get that to/i)).toBeNull();
    expect(screen.queryByText(/try again in a moment/i)).toBeNull();
    expect((composer() as HTMLInputElement).value).toBe('here is the big file');
  });

  it('falls back to our own storage-full sentence when the refusal has none of its own', async () => {
    const onSend = vi
      .fn()
      .mockRejectedValue(new StorageFullError('/api/chat/messages', STORAGE_FULL_SEND));
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);

    ask('here is the big file');

    expect(await screen.findByText(STORAGE_FULL_SEND)).toBeTruthy();
  });

  it('keeps the draft when the send fails after an Auto confirmation', async () => {
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'it is about your calendar',
      confident: true,
    });
    const onSend = vi.fn().mockRejectedValue(new HttpError('/api/chat/messages', 400));
    render(<HomeComposer agents={twoAgents} onSend={onSend} />);

    ask('find me a slot on Thursday');
    fireEvent.click(await screen.findByRole('button', { name: /Send to Scheduler/ }));

    expect(await screen.findByText(/could not get that to/i)).toBeTruthy();
    expect((composer() as HTMLInputElement).value).toBe('find me a slot on Thursday');
  });

  it('clears the draft once the send resolves', async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<HomeComposer agents={twoAgents} onSend={onSend} />);

    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    ask('keep Thursdays clear');

    await waitFor(() => expect((composer() as HTMLInputElement).value).toBe(''));
  });
});


/**
 * TASK-353 — handing an agent a file from the home composer.
 *
 * The card this closes is "a user cannot give an agent a file from the
 * workspace". Everything below the UI shipped first: the uploader, the hook,
 * the chip, `sendMessage`'s `attachmentIds`. What was missing was the last
 * mile — a picker, chips, and a send that refuses to quietly drop the file.
 *
 * The assertions worth keeping honest are the NEGATIVE ones. A disabled Send
 * proves nothing on its own: `disabled` stops a click and does nothing at all
 * about the Enter key, which is how most people send. So every blocked case
 * drives BOTH paths and then asserts `onSend` was not called.
 */
describe('attaching a file', () => {
  it('shows a chip for the picked file and sends its id with the message', async () => {
    upload.mockResolvedValue(uploadedAs('att-1'));
    const { onSend } = setup();

    expect(screen.getByRole('button', { name: 'Add to your message' })).toBeTruthy();
    // The picker's hint is the server's allowlist, not a hand-typed second copy.
    expect(filePicker().accept).toBe(ATTACHMENT_ACCEPT);

    pickFile();
    expect(await screen.findByTitle('notes.pdf')).toBeTruthy();
    await screen.findByText('Ready to send');

    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    ask('have a look at this');

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith('scheduler', 'have a look at this', withFile()),
    );
    // The chips go with the words once the send resolves — otherwise the same
    // file rides along on the next message too.
    await waitFor(() => expect(screen.queryByTitle('notes.pdf')).toBeNull());
  });

  it('carries the file through the Auto confirmation step', async () => {
    // The file has to survive the "Send to X" step, which is a second render
    // and a different button from the one the person picked the file next to.
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'it is about your calendar',
      confident: true,
    });
    upload.mockResolvedValue(uploadedAs('att-1'));
    const { onSend } = setup();

    pickFile();
    await screen.findByText('Ready to send');
    ask('can you read this quote');

    fireEvent.click(
      await screen.findByRole('button', { name: /Send to Scheduler/ }),
    );

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        'scheduler',
        'can you read this quote',
        withFile(),
      ),
    );
  });

  it('holds the send when a file did not upload — click and Enter both', async () => {
    upload.mockRejectedValue(
      new AttachmentUploadError('unsupported-media-type', 'http', 415),
    );
    const { onSend } = setup();

    pickFile();
    expect(await screen.findByText(ATTACHMENT_FAILED_UNSUPPORTED)).toBeTruthy();
    // The server's own `{error}` string is never what the reader sees.
    expect(document.body.textContent).not.toContain('unsupported-media-type');

    // Explicit agent, so an unheld send would reach `onSend` directly rather
    // than stopping at the Auto proposal for unrelated reasons.
    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    fireEvent.change(composer(), { target: { value: 'have a look at this' } });

    saysOnceVisibly(ATTACHMENT_SEND_BLOCKED_FAILED);
    expect(sendButton()).toBeDisabled();

    fireEvent.click(sendButton());
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(onSend).not.toHaveBeenCalled();
    expect(routeMock).not.toHaveBeenCalled();
    // And the words are still there for after they deal with the file.
    expect((composer() as HTMLInputElement).value).toBe('have a look at this');
  });

  it('sends plain text once the failed file is removed, with no id list at all', async () => {
    upload.mockRejectedValue(
      new AttachmentUploadError('unsupported-media-type', 'http', 415),
    );
    const { onSend } = setup();

    pickFile();
    await screen.findByText(ATTACHMENT_FAILED_UNSUPPORTED);
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.pdf' }));

    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    ask('never mind the file');

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith('scheduler', 'never mind the file'),
    );
    /*
      EXACTLY TWO ARGUMENTS. An empty list and no list mean the same send, and
      the text-only path passes no list — which is what keeps every caller that
      predates attachments (and the tests above) seeing the call they always
      saw.
    */
    expect(onSend.mock.calls.at(0)?.length).toBe(2);
    expect(onSend.mock.calls.at(0)?.[2]).toBeUndefined();
  });

  it('will not send a file with no message, and says why', async () => {
    // A picker with a dead Send and no explanation is the same silent failure
    // this card is about, one step earlier.
    upload.mockResolvedValue(uploadedAs('att-1'));
    const { onSend } = setup();

    pickFile();
    await screen.findByText('Ready to send');

    saysOnceVisibly(ATTACHMENT_NEEDS_MESSAGE);
    expect(sendButton()).toBeDisabled();

    fireEvent.click(sendButton());
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(onSend).not.toHaveBeenCalled();
  });
});

/*
  THE HOLD REACHES EVERY WAY OUT OF THE PROPOSAL ROW, not just the obvious one.

  Auto's row offers three: "Send to X", a "Someone else" menu of every agent,
  and Cancel. A file can fail AFTER the row is on screen, and when it does the
  hold has to cover the menu too — `dispatch` already refuses, so an item left
  enabled is a control that looks live and answers with nothing at all. That is
  the dead-button offer TASK-276 spent a card removing, and it is the kind of
  gap that survives review because the button next to it IS disabled.
*/
describe('a file that fails while Auto is proposing', () => {
  it('holds every send in the proposal row, not just the primary button', async () => {
    routeMock.mockResolvedValue({
      agentId: 'scheduler',
      agentName: 'Scheduler',
      why: 'it is about your calendar',
      confident: true,
    });
    upload.mockRejectedValue(
      new AttachmentUploadError('unsupported-media-type', 'http', 415),
    );
    const { onSend } = setup();

    ask('book me a room');
    const primary = await screen.findByRole('button', {
      name: 'Send to Scheduler',
    });
    expect(primary).not.toBeDisabled();

    pickFile();
    await screen.findByText(ATTACHMENT_FAILED_UNSUPPORTED);
    saysOnceVisibly(ATTACHMENT_SEND_BLOCKED_FAILED);
    expect(primary).toBeDisabled();

    openMenu(screen.getByRole('button', { name: 'Someone else' }));
    const item = await screen.findByRole('menuitem', { name: /Scheduler/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');

    // And belt-and-braces: even if a click gets through the disabled state,
    // nothing is dispatched. `aria-disabled` alone is a claim, not a guard.
    fireEvent.click(item);
    expect(onSend).not.toHaveBeenCalled();
  });
});

/** Looking at another page takes the start page away, and coming back makes a new one. */
describe('leaving the start page and coming back', () => {
  const open = (onSend: (...sent: unknown[]) => Promise<void> = vi.fn(async () => {}), agents = twoAgents) =>
    render(<HomeComposer agents={agents} onSend={onSend} />);
  const typed = () => (composer() as HTMLTextAreaElement).value;
  const chip = (name: string) => screen.getByRole('button', { name: `Remove ${name}` });

  it('finds the words, the files and the agent it was for', async () => {
    let finish!: (r: AttachmentUploadResult) => void;
    upload.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const first = open();
    openMenu(screen.getByRole('button', { name: /Auto/ }));
    await pickScheduler();
    fireEvent.change(composer(), { target: { value: 'have a look' } });
    pickFile();
    first.unmount();
    // It gets there while nobody is looking, and once is enough.
    await act(async () => finish(uploadedAs('att-1')));

    const onSend = vi.fn(async () => {});
    open(onSend);
    expect(typed()).toBe('have a look');
    expect(chip('notes.pdf')).toBeInTheDocument();
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledExactlyOnceWith('scheduler', 'have a look', withFile()));
    expect(upload).toHaveBeenCalledOnce();
    await waitFor(() => expect(typed()).toBe(''));
    expect(screen.queryByRole('button', { name: 'Remove notes.pdf' })).toBeNull();
  });

  it('can try a file again that did not go up', async () => {
    upload.mockRejectedValueOnce(new AttachmentUploadError('unsupported-media-type', 'http', 415)).mockResolvedValueOnce(uploadedAs('att-1'));
    const first = open();
    pickFile();
    await screen.findByText(ATTACHMENT_FAILED_UNSUPPORTED);
    first.unmount();

    open();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(ATTACHMENT_FAILED_UNSUPPORTED)).toBeNull());
    expect((upload.mock.calls[1]![0] as File).name).toBe('notes.pdf');
  });

  it('can’t send a message again that is on its way, and has an empty box once it is there', async () => {
    let arrive!: () => void;
    const onSend = vi.fn(() => new Promise<void>((resolve) => (arrive = resolve)));
    const first = open(onSend, oneAgent);
    ask('book the room');
    first.unmount();

    open(onSend, oneAgent);
    expect(typed()).toBe('book the room');
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledOnce();
    await act(async () => arrive());
    expect(typed()).toBe('');
  });

  it('has the words, and why they did not go, when it failed in the meantime', async () => {
    let fail!: (e: Error) => void;
    const first = open(vi.fn(() => new Promise<void>((_, reject) => (fail = reject))), oneAgent);
    ask('book the room');
    first.unmount();
    await act(async () => fail(new HttpError('/api/chat/messages', 400)));

    const onSend = vi.fn(async () => {});
    open(onSend, oneAgent);
    expect(typed()).toBe('book the room');
    expect(screen.getByText(/We could not get that to Scheduler/)).toBeInTheDocument();
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
  });
});

it('sends what the box says by the time Auto’s choice is confirmed, and nothing when it says nothing', async () => {
  routeMock.mockResolvedValue({ agentId: 'scribe', agentName: 'Scribe', why: 'it writes', confident: true });
  const { onSend } = setup();
  ask('write to Dana');
  const confirm = await screen.findByRole('button', { name: 'Send to Scribe' });
  fireEvent.change(composer(), { target: { value: '' } });
  expect(confirm).toBeDisabled();
  fireEvent.change(composer(), { target: { value: 'write to Dana and Noor' } });
  fireEvent.click(confirm);
  await waitFor(() => expect(onSend).toHaveBeenCalledExactlyOnceWith('scribe', 'write to Dana and Noor'));
  await waitFor(() => expect((composer() as HTMLTextAreaElement).value).toBe(''));
});

it('sends once when Auto’s choice is confirmed twice', async () => {
  routeMock.mockResolvedValue({ agentId: 'scribe', agentName: 'Scribe', why: 'it writes', confident: true });
  const onSend = vi.fn(() => new Promise<void>(() => {}));
  render(<HomeComposer agents={twoAgents} onSend={onSend} />);
  ask('write to Dana');
  const confirm = await screen.findByRole('button', { name: 'Send to Scribe' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(onSend).toHaveBeenCalledOnce();
});

it('sends a file up again that waited too long for its message', async () => {
  upload.mockResolvedValueOnce(uploadedAs('att-1')).mockResolvedValueOnce(uploadedAs('att-2'));
  const onSend = vi.fn(async () => {}).mockRejectedValueOnce(new UploadExpiredError('/api/chat/messages', 400));
  render(<HomeComposer agents={oneAgent} onSend={onSend} />);
  pickFile();
  await screen.findByText('Ready to send');
  ask('have a look');
  expect(await screen.findByText(ATTACHMENT_FAILED_EXPIRED)).toBeInTheDocument();
  expect((composer() as HTMLTextAreaElement).value).toBe('have a look');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Ready to send');
  fireEvent.click(sendButton());
  await waitFor(() => expect(onSend).toHaveBeenLastCalledWith('scheduler', 'have a look', withFile('att-2')));
});

describe('skills picked on the start page', () => {
  const QUOTES = skill('compare-quotes', { title: 'Compare quotes' });
  const VOICE = shared('brand-voice', 'Noor', { title: 'Brand voice' });
  const tags = () => screen.queryAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label'));
  const picked = (...skills: PickedSkill[]) => skills.forEach((s) => pickSkill(START_PAGE, s));
  /** Only what a pick keeps of a skill. */
  const kept = ({ id, mine, title }: PickedSkill) => ({ id, mine, title });
  let server: SkillsServer;
  let warn: MockInstance;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    server = skillsServer([QUOTES, VOICE]);
  });
  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  it('are picked from the same menu, with the agent beside it, and go above the words', async () => {
    const { onSend } = setup(oneAgent);
    openMenu(screen.getByRole('button', { name: 'Add to your message' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Use a skill' }));
    for (const name of ['Brand voice', 'Compare quotes']) fireEvent.click(await screen.findByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(composer()).toHaveFocus());
    expect(tags()).toEqual(['Remove Brand voice', 'Remove Compare quotes']);
    ask('Which one?');
    await waitFor(() => expect(onSend).toHaveBeenCalledExactlyOnceWith(
      'scheduler',
      'Use the skills “Brand voice” and “Compare quotes”.\n\nWhich one?',
      { written: { text: 'Which one?', files: [], skills: [kept(VOICE), kept(QUOTES)] }, leftOut: [] },
    ));
    await waitFor(() => expect(tags()).toEqual([]));
    expect(composer()).toHaveValue('');
  });

  it('are enough by themselves, and help to pick the agent', async () => {
    routeMock.mockResolvedValue({ agentId: 'scribe', agentName: 'Scribe', why: 'it writes', confident: true });
    picked(QUOTES);
    const { onSend } = setup();
    fireEvent.click(sendButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Send to Scribe' }));
    expect(routeMock).toHaveBeenCalledWith('Use the skill “Compare quotes”.');
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('scribe', 'Use the skill “Compare quotes”.', expect.anything()));
  });

  it('are left out when they went away, and whoever shows the message is told which', async () => {
    picked(QUOTES, VOICE);
    server.skills = [QUOTES];
    const { onSend } = setup(oneAgent);
    ask('Which one?');
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'scheduler', 'Use the skill “Compare quotes”.\n\nWhich one?', expect.objectContaining({ leftOut: ['Brand voice'] }),
    ));
  });

  it('keep the message when they were all of it and went away', async () => {
    picked(VOICE);
    server.skills = [QUOTES];
    const { onSend } = setup(oneAgent);
    fireEvent.click(sendButton());
    expect(await screen.findByText('That skill isn’t there any more, so nothing was sent.')).toBeInTheDocument();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Brand voice' }));
    expect(composer()).toHaveFocus();
    expect(screen.queryByText(/nothing was sent/)).toBeNull();
  });

  it('stay when the message didn’t go, and go once when it does', async () => {
    picked(QUOTES);
    const onSend = vi.fn(async () => {}).mockRejectedValueOnce(new HttpError('/api/chat/messages', 400));
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);
    ask('Which one?');
    await screen.findByText(/Nothing was sent, and your message is still here/);
    expect(tags()).toEqual(['Remove Compare quotes']);
    expect(composer()).toHaveValue('Which one?');
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    await waitFor(() => expect(tags()).toEqual([]));
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1]).toEqual(onSend.mock.calls[0]);
  });

  it('are still there after a look at another page, also when it was sent on the way', async () => {
    picked(QUOTES);
    const { unmount } = render(<HomeComposer agents={oneAgent} onSend={vi.fn()} />);
    fireEvent.change(composer(), { target: { value: 'Which one?' } });
    unmount();
    let land!: () => void;
    const onSend = vi.fn(() => new Promise<void>((resolve) => (land = resolve)));
    const again = render(<HomeComposer agents={oneAgent} onSend={onSend} />);
    expect(tags()).toEqual(['Remove Compare quotes']);
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    again.unmount();
    render(<HomeComposer agents={oneAgent} onSend={onSend} />);
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Remove Compare quotes' })).toBeDisabled();
    await act(async () => land());
    expect(tags()).toEqual([]);
  });
});
