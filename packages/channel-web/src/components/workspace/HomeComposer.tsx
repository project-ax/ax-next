/**
 * The home composer — ask for something without first deciding who to ask.
 *
 * Restored from the source design, with one deliberate change: **Auto proposes,
 * it does not silently dispatch.**
 *
 * In the source prototype the picker was decorative — every send went to
 * Scheduler regardless. Once it is real, the failure mode is that a
 * free-text request reaches the wrong agent and that agent starts acting on it.
 * A confirmation step costs one click on the Auto path only (picking an agent
 * explicitly sends straight away) and turns a silent misroute into a visible
 * one. It also gives the routing a place to show its reasoning, which is the
 * only way a user ever learns to trust or distrust it.
 *
 * All of which presumes there is a routing decision to make. With exactly ONE
 * agent there is not, and the confirmation became a step that asked the person
 * to approve the only possible answer — see `sole` below (TASK-250). The rule
 * above holds unchanged from two agents up.
 */
import { useRef, useState } from 'react';
import {
  ChevronDown,
  Zap,
} from 'lucide-react';
import { Avatar, Button, Card, Composer, Icon, Inline, Menu, MenuItem, Notice, Stack, Text } from '@project-ax/ui';
import { isConfirmedRefusal } from '@/lib/http';
import { StorageFullError } from '@/lib/storage-full';
import { UploadExpiredError, workspaceApi, type WorkspaceAgent } from '@/lib/workspace-api';
import {
  asExpired,
  composerSendBlock,
  useWorkspaceAttachments,
} from '@/lib/workspace-attachments';
import { messageText } from '@/lib/skill-line';
import { lookAgain, nothingLeft } from '@/lib/skill-picks';
import { changeDraft, clearSent, maybeArrived, readDraft, START_PAGE, useDraft, type Written } from '@/lib/workspace-draft-store';
import { AddToMessage, PickedSkills } from './AddToMessage';
import { WorkspaceAttachmentChip } from './WorkspaceAttachmentChip';
import { AxDesignMark } from '@/components/AxDesignMark';

interface Proposal {
  agentId: string;
  agentName: string;
  why: string;
  confident: boolean;
}

export function HomeComposer({
  agents,
  onSend,
}: {
  agents: WorkspaceAgent[];
  /**
   * Awaited, and its rejection is the caller's news to hear. Returning `void`
   * here is what let a failed send reject unhandled while the draft was
   * already gone — see `dispatch`.
   *
   * `text` is all the agent gets, with the line that asks for the skills they
   * picked. With nothing but words that is all there is to say, and this is
   * called with two arguments. Otherwise `sent.written` is what they wrote,
   * files and skills included, and `sent.leftOut` names the skills that were
   * gone by then, to say so where the message is shown.
   */
  onSend: (
    agentId: string,
    text: string,
    sent?: { written: Written; leftOut: readonly string[] },
  ) => void | Promise<void>;
}) {
  // Kept with the draft, not here: this page goes when somebody looks at another, and what they began must not.
  const { text: draft, files, skills, forAgent: pick, sending, problem: error } = useDraft(START_PAGE);
  const setDraft = (text: string) => changeDraft(START_PAGE, () => ({ text }));
  const setPick = (forAgent: string | null) => changeDraft(START_PAGE, () => ({ forAgent }));
  const setError = (problem: string | null) => changeDraft(START_PAGE, () => ({ problem }));
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [routing, setRouting] = useState(false);
  const { attachments, add, remove, retry, sendBlock } = useWorkspaceAttachments(START_PAGE);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  /**
   * ONE AGENT IS NOT A CHOICE (TASK-250).
   *
   * `Auto` used to be the default whatever the roster looked like, so a
   * brand-new account's very first message went out to
   * `POST /api/workspace/route` — which for a single agent answers, in its own
   * words, `why: "it's your only agent"` — and came back as a confirmation
   * strip reading *"Auto picked Quill — it's your only agent."* with a
   * `Send to Quill` button. A first-timer was asked to confirm a decision that
   * had one option, and told so, at the cost of a round-trip and a second
   * click.
   *
   * So with one agent, that agent simply IS the pick. The menu goes away
   * (nothing to pick from), the placeholder names them, and `submit` takes the
   * explicit-agent branch — no routing call, no proposal step. Nothing changes
   * for two or more, where Auto has a real question to answer; the server's
   * own contract says as much, claiming `confident` only "when there is
   * literally no other agent to choose".
   *
   * DERIVED, not seeded into `pick`'s initial state: the roster is fetched, so
   * an initialiser would have read whatever `agents` was on the first render
   * and then gone stale the moment a second agent was created.
   */
  const sole = agents.length === 1 ? agents[0]! : null;

  const picked = sole ?? agents.find((a) => a.id === pick) ?? null;
  const nameOf = (id: string) =>
    agents.find((a) => a.id === id)?.name ?? 'that agent';

  /*
    THE ONE REASON THE SEND IS HELD RIGHT NOW, or null. The rule itself lives
    in `lib/workspace-attachments` because the thread composer asks the exact
    same question and the two must never answer it differently.
  */
  const hasMessage = draft.trim() !== '' || skills.length > 0;
  const blocked = composerSendBlock(sendBlock, hasMessage, attachments.length);

  /** What there was to send can still be taken away while Auto's proposal waits for an answer. */
  const held = blocked !== null || !hasMessage;

  /*
    THE DRAFT IS ONLY CLEARED ONCE THE SEND HAS RESOLVED.

    Both of these used to be un-caught awaits, and the draft was cleared before
    the handoff. A 503, a 404 or a dropped connection rejected a promise nobody
    was listening to: nothing rendered, and the sentence the user had just
    typed was already wiped out of the box. Losing someone's words because a
    server hiccuped is not an acceptable failure mode at any severity.
  */
  const dispatch = async (agentId: string) => {
    // Every send funnels through here — the explicit-agent one, the Auto
    // confirmation, and the "Someone else" items — so the hold is checked once,
    // here, rather than once per button and forgotten on the fourth. Whether it
    // is on its way already is read from the draft itself: a second press can come
    // before the first one is drawn.
    const words = draft.trim();
    if (held || readDraft(START_PAGE).sending) return;
    changeDraft(START_PAGE, () => ({ sending: true, problem: null }));
    try {
      const { there, gone } = skills.length > 0 ? await lookAgain(skills) : { there: [], gone: [] };
      if (words === '' && there.length === 0) {
        changeDraft(START_PAGE, () => ({ sending: false, problem: nothingLeft(gone.length) }));
        return;
      }
      const text = messageText(words, there.map((s) => s.title));
      // Two arguments when there are only words: see the prop doc.
      await (files.length > 0 || skills.length > 0
        ? onSend(agentId, text, { written: { text: words, files, skills }, leftOut: gone.map((s) => s.title) })
        : onSend(agentId, text));
      // The files leave on the same terms as the words, and for the same
      // reason: only once the send has RESOLVED. The `catch` below clears
      // neither, so a 503 leaves the message and the files both sitting there
      // and the retry is one click rather than a re-pick.
      clearSent(START_PAGE, { text: draft, files, skills });
    } catch (e) {
      // The files say it themselves, each with a way to try again.
      if (e instanceof UploadExpiredError) {
        changeDraft(START_PAGE, ({ files: waited }) => ({ sending: false, files: asExpired(waited) }));
        return;
      }
      changeDraft(START_PAGE, () => ({
        sending: false,
        // A full storage is not a blip: "try again in a moment" would be a
        // false hope. The refusal carries its own sentence (TASK-690) — what
        // happened, and who can give more room. And without an answer from the
        // host the message can have arrived.
        problem: e instanceof StorageFullError
          ? e.sentence
          : !isConfirmedRefusal(e)
          ? maybeArrived(nameOf(agentId))
          : `We could not get that to ${nameOf(agentId)}. Nothing was sent, and your message is still here — try again in a moment.`,
      }));
    } finally {
      setProposal(null);
    }
  };

  const submit = async () => {
    if (held || routing || sending) return;

    if (picked) {
      await dispatch(picked.id);
      return;
    }

    setRouting(true);
    setError(null);
    try {
      const r = await workspaceApi.route(messageText(draft.trim(), skills.map((s) => s.title)));
      setProposal(r);
    } catch {
      setError(
        'We could not work out which agent should take this. Your message is still here — pick an agent from the menu, or try again in a moment.',
      );
    } finally {
      setRouting(false);
    }
  };

  // No width or padding of its own: Today's page footer is the padded `wide` column, as wide as the chat's Thread.
  return (
    <Stack gap="sm">
      {error !== null && (
        <Notice tone="danger" onDismiss={() => setError(null)}>{error}</Notice>
      )}
      {proposal && (
        <Card>
          <Stack gap="sm">
            <Text wrap="words">
              <Icon icon={Zap} tone="accent" />{' '}
              {proposal.confident ? (
                <>
                  Auto picked <Text inline role="body-strong">{proposal.agentName}</Text>{' '}
                  <Text inline role="meta">— {proposal.why}.</Text>
                </>
              ) : (
                <>
                  Auto is not sure — <Text inline role="meta">{proposal.why}.</Text>{' '}
                  Best guess is <Text inline role="body-strong">{proposal.agentName}</Text>.
                </>
              )}
            </Text>
            <Inline gap="xs" wrap>
              <Button
                size="sm"
                intent="primary"
                disabled={held}
                onClick={() => void dispatch(proposal.agentId)}
              >
                Send to {proposal.agentName}
              </Button>
              {/*
                Held for the same reason "Send to X" beside it is: `dispatch`
                already refuses while `blocked` stands, so an enabled item
                here would be a live-looking control whose only answer is
                nothing happening. The sentence above the field says why.
              */}
              <Menu
                trigger={
                  <Button size="sm" intent="secondary">
                    Someone else
                  </Button>
                }
              >
                {agents.map((a) => (
                  <MenuItem
                    key={a.id}
                    leading={<Avatar name={a.name} size="xs" />}
                    disabled={held}
                    onSelect={() => void dispatch(a.id)}
                  >
                    {a.name}
                  </MenuItem>
                ))}
              </Menu>
              <Button size="sm" intent="quiet" onClick={() => setProposal(null)}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        </Card>
      )}

      {attachments.length > 0 && (
        <Inline gap="sm" wrap>
          {attachments.map((a) => (
            <WorkspaceAttachmentChip
              key={a.id}
              attachment={a}
              onRemove={() => remove(a.id)}
              onRetry={() => retry(a.id)}
            />
          ))}
        </Inline>
      )}
      {/*
        The reason, as REAL DOM TEXT above the field — the same shape
        `AgentConversation` uses for its approval hold. Not a tooltip and not a
        `title=`: both are invisible on touch and invisible to anyone who does
        not hover, and this sentence is the only thing standing between a
        disabled Send and a person wondering what they did wrong.
        One node: the line people see is the region a screen reader hears.
      */}
      <Text role="meta" live="polite">{blocked ?? ''}</Text>
      <PickedSkills place={START_PAGE} fieldRef={fieldRef} disabled={routing || sending} />

      <Composer
        label={picked ? `Message ${picked.name}` : 'Message an agent'}
        hideLabel
        value={draft}
        onChange={setDraft}
        placeholder={
          picked
            ? `Ask ${picked.name} to do something — or just say hi to get started`
            : 'Ask for something — or just say hi to get started'
        }
        // Routing or sending is `busy`, not `disabled`: the field goes read-only and Send goes busy, so a
        // failed send leaves the keyboard in the field with the words still in it.
        busy={routing || sending}
        fieldRef={fieldRef}
        leading={<AxDesignMark small />}
        onSend={() => void submit()}
        sendDisabled={blocked !== null}
        tools={
          <>
            <AddToMessage place={START_PAGE} fieldRef={fieldRef} disabled={routing || sending} onFiles={add} />
            {sole ? (
              /*
                With one agent there is nothing to pick, so this is a label rather
                than a menu — it still says who you are talking to, which is worth
                having on day one, without dressing a foregone conclusion up as a
                decision. A label, not a disabled `<button>`: a control that
                cannot be used is still a control the eye has to rule out.
              */
              <Inline gap="xs">
                <Avatar name={sole.name} size="xs" />
                <Text inline role="body-strong">{sole.name}</Text>
              </Inline>
            ) : (
              <Menu
                trigger={
                  <Button size="sm" intent="secondary">
                    {picked ? <Avatar name={picked.name} size="xs" /> : <Zap size={11} aria-hidden="true" />}
                    {picked ? picked.name : 'Auto'}
                    <ChevronDown size={11} aria-hidden="true" />
                  </Button>
                }
              >
                <MenuItem icon={Zap} onSelect={() => setPick(null)}>
                  Anyone — pick for me
                </MenuItem>
                {agents.map((a) => (
                  <MenuItem key={a.id} leading={<Avatar name={a.name} size="xs" />} onSelect={() => setPick(a.id)}>
                    {a.name}
                  </MenuItem>
                ))}
              </Menu>
            )}
          </>
        }
      />
    </Stack>
  );
}
