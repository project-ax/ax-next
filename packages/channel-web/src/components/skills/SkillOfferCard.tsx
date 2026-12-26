/**
 * A skill an agent wrote for a person, and the question whether to keep it: in the chat, on Today and on its own page.
 *
 * SECURITY: a web page may have talked the agent into this, and a yes puts it in front of every agent the person has.
 * So all of it is here to read, as plain text, exactly as it will be saved: the name, what it's for, the steps and each
 * file. What was folded away or scrolled out of sight says so. The agent's sentences are in the box: what stands outside
 * that is ours, with its names in it.
 *
 * It takes its own answer. Another place may have answered first: then it says so, or goes away the next time the list
 * is read. While it's being answered or edited, and while it says how that went, the list keeps it (`holdSkillOffer`).
 */
import { useRef, useState, type ReactNode } from 'react';
import type { Offer } from '@ax/skills';
import { titleInQuotes } from '@ax/skills-parser';
import { Button, CustomSection, Inline, ListRow, Notice, Stack, Text } from '@project-ax/ui';
import { ReadingBox } from '@/composites/ReadingBox';
import { useAskingCard } from '@/lib/asking-card';
import { consentRegionOf } from '@/lib/consent-focus';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { useKeepsChat } from '@/lib/kept-chat';
import { linkOf, openRoute, routeLinkProps } from '@/lib/route-link';
import { holdSkillOffer, letGoOfSkillOffer, refreshSkillOffers, settleSkillOffer } from '@/lib/skill-offers';
import { declineOffer, isConcern, readOfferFiles, saveOffer, SkillRefused, type Concern } from '@/lib/skills-api';
import { useIsTooSoon } from '@/lib/stray-press';
import { useIsAdmin } from '@/lib/user-context';
import { PlainText } from './PlainText';
import { COPY_IT, OTHERS_KEEP, saveReaches, SkillEditDialog } from './SkillEditDialog';
import { SkillFiles } from './SkillFiles';

const SAVED = 'Saved. All your agents know it.';
/** Of a change to a skill everyone has: how far a yes goes, and what is true once it was given. */
function reachOf(everyoneHas: NonNullable<Offer['everyoneHas']>, isAdmin: boolean): { before: string; after: string } {
  if (!isAdmin) {
    return {
      before: 'Everyone else gets this change once an admin says yes.',
      after: 'Saved. Your agents know it. Everyone else gets it once an admin says yes.',
    };
  }
  // It stays with them when somebody else's skill has its new name. The skill's page says that.
  return { before: everyoneHas === 'this' ? 'Everyone gets this change at once.' : OTHERS_KEEP, after: SAVED };
}
const ELSEWHERE = 'This was answered somewhere else.';
const DELETED = 'This skill was deleted after your agent wrote this.';
const CHANGED = 'This skill changed after your agent wrote this. Ask it to try again.';
const CANT_ADD = 'You can’t add skills here any more.';

interface Props {
  offer: Offer;
  /** Whose idea it was, where nothing around the card says so. */
  agentName?: string | null | undefined;
  /** Instead of the question: a line that opens onto the card. */
  line?: string | undefined;
}

/** How it ended, for as long as the card is on screen. A person can save it under another name than it was offered with. */
type Outcome = { kind: 'saved'; skillId: string; title: string } | { kind: 'elsewhere' };

/** An answer that didn't work, with the question still open. */
interface Trouble {
  message: string;
  tone?: 'info';
}

/** What the card asks. In it are names, and never the steps. */
export function questionOf({ kind, title, replaces, replacesTitle }: Offer): string {
  if (replaces !== null) return `Change “${titleInQuotes(replacesTitle ?? title)}”?`;
  return kind === 'asked' ? `Save “${titleInQuotes(title)}” as a skill?` : 'Do it this way every time?';
}

export function SkillOfferCard({ offer, agentName, line }: Props) {
  const { offerId, replaces, replacesTitle } = offer;
  const [doing, setDoing] = useState<'save' | 'no' | null>(null);
  const [editing, setEditing] = useState(false);
  useKeepsChat(editing);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** The skill it would change isn't the one the agent read any more. */
  const [changed, setChanged] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  /** What the safety check says about it, when a yes puts it before everyone at once. They can say yes in spite of that. */
  const [warning, setWarning] = useState<{ code: Concern; message: string } | null>(null);
  const isTooSoon = useIsTooSoon(warning?.code ?? '');
  /** The server has no such offer any more. */
  const gone = useRef(false);
  const isAdmin = useIsAdmin();
  const reach = offer.everyoneHas === null ? null : reachOf(offer.everyoneHas, isAdmin);
  const deleted = replaces !== null && replacesTitle === null;
  /** Why a yes can't work any more. */
  const stale = deleted ? DELETED : changed ? CHANGED : null;
  const { row, landing, land, armForResolution } = useAskingCard({
    item: offer,
    id: offerId,
    list: { hold: holdSkillOffer, letGo: letGoOfSkillOffer },
    busy: doing !== null || editing || outcome !== null,
    answer: outcome?.kind ?? stale ?? (warning ?? trouble)?.message ?? null,
  });

  function leave(): void {
    letGoOfSkillOffer(offerId);
    settleSkillOffer(offerId);
  }

  function end(how: Outcome): void {
    settleSkillOffer(offerId);
    setOutcome(how);
  }

  /** What a refusal says about the offer itself, whichever way it was answered. True when that is all there is to say. */
  function learnFrom(e: unknown): boolean {
    if (e instanceof SkillRefused && e.code === 'already-answered') end({ kind: 'elsewhere' });
    else if (e instanceof SkillRefused && e.code === 'changed') setChanged(true);
    else if (e instanceof HttpError && e.status === 404) gone.current = true;
    else return false;
    return true;
  }

  async function answer(yes: boolean): Promise<void> {
    if (isTooSoon()) return;
    armForResolution();
    setDoing(yes ? 'save' : 'no');
    setTrouble(null);
    try {
      if (yes) {
        const skillId = await saveOffer(offerId, warning === null ? {} : { anyway: warning.code });
        end({ kind: 'saved', skillId, title: offer.title });
      } else {
        await declineOffer(offerId);
        gone.current = true;
      }
    } catch (e) {
      logRequestFailure(e, 'skill-offer');
      setWarning(isConcern(e) ? { code: e.code, message: e.message } : null);
      if (!isConcern(e) && !learnFrom(e)) setTrouble(troubleFrom(e, yes));
    }
    if (gone.current) leave();
    else setDoing(null);
  }

  function closeEditor(): void {
    const region = consentRegionOf(row.current);
    setEditing(false);
    if (gone.current) leave();
    // Edit, which opened it, may have gone with the buttons, or the card with it.
    focusAfterRemoval(() => landing.current, () => region);
  }

  /** Two of these can be on screen, so each button and box says which one it is of. */
  const name = replacesTitle ?? offer.title;
  const openIt = (id: string, intent: 'secondary' | 'quiet') => (
    <Button intent={intent} size="sm" aria-label={`Open the skill, ${name}`} {...linkOf(routeLinkProps({ kind: 'skill', id }, openRoute))}>
      Open the skill
    </Button>
  );
  const saveIt = replaces === null ? 'Save as a skill' : 'Save the change';
  const yesLabel = warning === null ? saveIt : 'Save anyway';
  // The question names it, unless it is about something else: a line that may be cut short, or an idea without a name.
  const named = line === undefined && (replaces !== null || offer.kind === 'asked');
  const renamed = replacesTitle !== null && replacesTitle !== offer.title;
  const files = offer.files.length;

  const body = (
    <Stack gap="md">
      {(!named || renamed) && (
        <Stack gap="xs">
          {!named && (
            <Text role="body-strong" wrap="words">
              {offer.title}
            </Text>
          )}
          {renamed && (
            <Text role="meta" wrap="words">
              It will be called “<bdi>{titleInQuotes(offer.title)}</bdi>”.
            </Text>
          )}
        </Stack>
      )}
      <CustomSection reason="No package part holds text to read in a box that scrolls, that the keyboard can scroll, and that says when there is more.">
        <ReadingBox
          label={`How to do ${name}`}
          more={files === 0 ? 'Scroll to read all of it.' : `Scroll to read all of it. ${files === 1 ? '1 file comes' : `${files} files come`} with it.`}
        >
          <Stack gap="md">
            <PlainText role="meta" text={offer.description} />
            <PlainText text={offer.steps} />
            {files > 0 && (
              // The list says whether the offer is gone. The card may be saying that it was saved, or be open in Edit.
              <SkillFiles files={offer.files} read={async () => ({ files: await readOfferFiles(offerId) })} onGone={() => void refreshSkillOffers()} />
            )}
          </Stack>
        </ReadingBox>
      </CustomSection>
      {reach !== null && stale === null && <Text role="meta">{reach.before}</Text>}
      {stale !== null && (
        <Notice tone="info" tabIndex={-1} ref={land}>
          {stale}
        </Notice>
      )}
      {warning !== null && stale === null && (
        <Notice tone="warning" tabIndex={-1} ref={land}>
          {warning.message}
        </Notice>
      )}
      {trouble !== null && (
        <Notice tone={trouble.tone ?? 'danger'} tabIndex={-1} ref={land}>
          {trouble.message}
        </Notice>
      )}
      <Inline gap="sm" wrap>
        {stale === null && (
          <>
            <Button
              intent="primary"
              size="sm"
              aria-label={`${yesLabel}, ${name}`}
              busy={doing === 'save'}
              disabled={doing === 'no'}
              onClick={() => void answer(true)}
            >
              {yesLabel}
            </Button>
            <Button size="sm" aria-label={`Edit, ${name}`} disabled={doing !== null} onClick={() => setEditing(true)}>
              Edit
            </Button>
          </>
        )}
        {changed && !deleted && replaces !== null && openIt(replaces, 'secondary')}
        <Button
          intent="quiet"
          size="sm"
          aria-label={`No, ${name}`}
          busy={doing === 'no'}
          disabled={doing === 'save'}
          onClick={() => void answer(false)}
        >
          No
        </Button>
      </Inline>
    </Stack>
  );

  const meta = agentName ? <bdi>{agentName}</bdi> : undefined;
  let card: ReactNode;
  if (outcome !== null) {
    card = (
      <ListRow
        title={outcome.kind === 'saved' ? outcome.title : offer.title}
        titleRef={row}
        meta={meta}
        below={
          <Inline gap="sm" wrap>
            <Text role="meta" landing ref={land}>
              {outcome.kind === 'saved' ? (reach?.after ?? SAVED) : ELSEWHERE}
            </Text>
            {outcome.kind === 'saved' && openIt(outcome.skillId, 'quiet')}
          </Inline>
        }
      />
    );
  } else if (line !== undefined) {
    card = <ListRow title={line} titleRef={row} meta={meta} expandable={{ content: body }} />;
  } else {
    card = <ListRow title={questionOf(offer)} titleRef={row} meta={meta} below={body} />;
  }

  return (
    <>
      {card}
      {editing && (
        <SkillEditDialog
          text={offer}
          reach={offer.everyoneHas === null ? undefined : saveReaches(offer.everyoneHas, isAdmin)}
          submitLabel={saveIt}
          save={async (edit, more) => {
            try {
              end({ kind: 'saved', skillId: await saveOffer(offerId, { edit, ...more }), title: edit.title.trim() });
            } catch (e) {
              learnFrom(e);
              throw e;
            }
          }}
          onSaved={() => undefined}
          failure={editFailure}
          onClose={closeEditor}
        />
      )}
    </>
  );
}

function troubleFrom(e: unknown, yes: boolean): Trouble {
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  if (e instanceof SkillRefused) {
    return { message: e.code === 'title-taken' ? `${e.message} Choose Edit to give this one another name.` : e.message };
  }
  if (e instanceof HttpError && e.status === 403) return { message: CANT_ADD };
  return { message: yes ? 'We couldn’t save this just now. Try again.' : 'We couldn’t send your answer just now. Try again.' };
}

/** What was typed is still in the dialog, and can't be saved from there any more. */
function editFailure(e: unknown): string | null {
  if (e instanceof SkillRefused) return e.code === 'already-answered' || e.code === 'changed' ? `${e.message} ${COPY_IT}` : null;
  if (e instanceof HttpError && e.status === 404) return `This isn’t waiting for an answer any more. ${COPY_IT}`;
  if (e instanceof HttpError && e.status === 403) return `${CANT_ADD} ${COPY_IT}`;
  return null;
}
