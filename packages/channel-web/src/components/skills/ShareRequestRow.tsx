/**
 * A skill somebody wants to share with everyone, as an admin sees it on Today, and the question whether to.
 *
 * SECURITY: a yes puts one person's words, which an agent may have helped with, in front of everybody's agents, also when
 * someone who can't see the skill is the one asking them. So all that a yes shares is here to read, as plain text: the
 * name, what it's for, what it works with, the steps and each file, and for a change what everyone has now. A yes covers
 * exactly that and is refused for anything else, and a card that came in the place of another says it is newer. What
 * everyone has now is always of the version a yes names, the files too: while those are read again, there is no yes.
 */
import { useState } from 'react';
import type { ShareRequest } from '@ax/skills';
import { Announcer, Button, Inline, ListRow, Notice, Stack, Text } from '@project-ax/ui';
import { useAskingCard } from '@/lib/asking-card';
import { useFileTexts } from '@/lib/file-texts';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import {
  changesSinceCompared, hasCompared, holdShareRequest, isNewerThanSeen, letGoOfShareRequest, refreshShareRequests, settleShareRequest,
} from '@/lib/skill-sharing';
import { acceptShareRequest, declineShareRequest, readShareRequestFiles, SkillRefused } from '@/lib/skills-api';
import { useIsTooSoon } from '@/lib/stray-press';
import { NameTakenText } from './NameTakenText';
import { compareAgain, REACH, WhatItShares } from './WhatItShares';

const SHARED = 'Shared. Everyone’s agents know it.';
const NO_ADMIN = 'Only an admin can answer this, and you aren’t one any more.';
const NEWER = 'This is newer than the one that was here. Read it again before you answer.';
const DELETED = 'Everyone’s version was deleted while this was open. A yes shares this one as new.';
const UNREADABLE = {
  request: 'We can’t open this one’s files, so it can’t be shared.',
  everyones: 'We can’t open the files everyone has now, so we can’t compare them.',
} as const;
/** The refusals that leave it waiting, and that the card shows the reason for once the list has been read again. */
const STILL_WAITS = ['name-taken', 'changed', 'unreadable'];

/** An answer that didn't work, with the question still open. */
interface Trouble {
  message: string;
  tone?: 'info';
  /** The server refused a yes. Once the list has been read again, the card itself shows why. */
  refused?: true;
}

/** What the card asks. In it are names, and never the steps. */
export function shareQuestionOf({ title, author, replacesTitle }: ShareRequest): string {
  if (replacesTitle === null) return `Share ${author === null ? 'the' : `${author}’s`} skill “${title}” with everyone?`;
  return `Share ${author === null ? 'a' : `${author}’s`} change to the skill “${replacesTitle}” with everyone?`;
}

export function ShareRequestRow({ request }: { request: ShareRequest }) {
  const { requestId, title, author, replacesTitle, replacesVersion, nameTaken, warning, unreadable } = request;
  const [doing, setDoing] = useState<'yes' | 'no' | null>(null);
  /** How it ended, in words, for as long as the card is on screen. */
  const [outcome, setOutcome] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [isNewer] = useState(() => isNewerThanSeen(request));
  /** A yes replaces what everyone had when the admin compared the two, and nothing else. */
  const changes = changesSinceCompared(request);
  const changed = changes === 0 ? null : replacesVersion === null ? DELETED : compareAgain(changes);
  const cantOpen = unreadable === null ? null : UNREADABLE[unreadable];
  const texts = useFileTexts({
    read: () => readShareRequestFiles(requestId),
    // The list says whether the request is gone.
    onGone: () => void refreshShareRequests(),
    compared: { version: replacesVersion, refresh: refreshShareRequests },
  });
  // The same button, and another thing to say yes to: also at the moment that the texts of its files are here.
  const isTooSoon = useIsTooSoon(JSON.stringify([replacesVersion, warning, nameTaken !== null, unreadable, texts.outdated]));
  const problem = trouble?.refused === true && (changed !== null || nameTaken !== null || unreadable !== null) ? null : trouble;
  const { row, land, armForResolution } = useAskingCard({
    item: request,
    id: requestId,
    list: { hold: holdShareRequest, letGo: letGoOfShareRequest },
    busy: doing !== null || outcome !== null,
    answer: outcome ?? problem?.message ?? cantOpen ?? (nameTaken !== null ? 'taken' : changed === null ? null : `${changed} ${replacesVersion}`),
  });

  function end(words: string, askedAgain?: boolean): void {
    settleShareRequest(request, askedAgain);
    setOutcome(words);
  }

  async function answer(yes: boolean): Promise<void> {
    if (isTooSoon()) return;
    armForResolution();
    if (yes) hasCompared(request);
    setDoing(yes ? 'yes' : 'no');
    setTrouble(null);
    let gone = false;
    try {
      if (yes) {
        await acceptShareRequest(request);
        end(SHARED);
      } else {
        await declineShareRequest(requestId);
        gone = true;
      }
    } catch (e) {
      logRequestFailure(e, 'skill-share-request');
      if (e instanceof HttpError && e.status === 404) gone = true;
      else await learnFrom(e, yes);
    }
    if (gone) {
      letGoOfShareRequest(requestId);
      settleShareRequest(request);
    } else setDoing(null);
  }

  async function learnFrom(e: unknown, yes: boolean): Promise<void> {
    if (e instanceof HttpError && e.status === 403) {
      end(NO_ADMIN);
      // Nor can they answer the others.
      return refreshShareRequests();
    }
    if (e instanceof SkillRefused) {
      const waits = STILL_WAITS.includes(e.code);
      if (!waits) end(e.message, e.code === 'asked-again');
      // The list has what is different by now, or the newer version of this one.
      await refreshShareRequests();
      if (waits) setTrouble({ message: e.message, tone: 'info', refused: true });
      return;
    }
    if (isSessionEnded(e)) return setTrouble({ message: HTTP_SESSION_ENDED, tone: 'info' });
    setTrouble({ message: `We couldn’t ${yes ? 'share this' : 'send your answer'} just now. Try again.` });
  }

  const name = replacesTitle ?? title;
  const yes = replacesTitle === null ? 'Share with everyone' : 'Share the change';
  if (outcome !== null) {
    return (
      <ListRow
        title={title}
        titleRef={row}
        below={
          <Text role="meta" landing ref={land}>
            {outcome}
          </Text>
        }
      />
    );
  }
  return (
    <ListRow
      title={shareQuestionOf(request)}
      titleRef={row}
      below={
        <Stack gap="md">
          {isNewer && <Notice tone="warning">{NEWER}</Notice>}
          {author === null && <Text role="meta">We can’t tell who asked. They may have left.</Text>}
          <WhatItShares comparison={request} texts={texts} called="The new version" />
          <Text role="meta">{REACH}</Text>
          {warning !== null && <Notice tone="warning">{warning}</Notice>}
          <Announcer sequence={replacesVersion ?? ''}>{changed ?? ''}</Announcer>
          {changed !== null && (
            <Notice tone="info" announce={false} tabIndex={-1} ref={land}>
              {changed}
            </Notice>
          )}
          {nameTaken !== null && (
            <Notice tone="info" tabIndex={-1} ref={land}>
              <NameTakenText
                taken={nameTaken}
                then={
                  author === null ? (
                    'You can rename the other one in Admin › Skills.'
                  ) : (
                    <>
                      <bdi>{author}</bdi> can rename theirs, or you can rename the other one in Admin › Skills.
                    </>
                  )
                }
              />
            </Notice>
          )}
          {cantOpen !== null && (
            <Notice tone="info" tabIndex={-1} ref={land}>
              {cantOpen}
            </Notice>
          )}
          {problem !== null && (
            <Notice tone={problem.tone ?? 'danger'} tabIndex={-1} ref={land}>
              {problem.message}
            </Notice>
          )}
          <Inline gap="sm" wrap>
            {nameTaken === null && unreadable === null && (
              <Button
                intent="primary"
                size="sm"
                aria-label={`${yes}, ${name}`}
                busy={doing === 'yes' || texts.outdated}
                disabled={doing === 'no'}
                onClick={() => void answer(true)}
              >
                {yes}
              </Button>
            )}
            <Button
              intent="quiet"
              size="sm"
              aria-label={`No, ${name}`}
              busy={doing === 'no'}
              disabled={doing === 'yes'}
              onClick={() => void answer(false)}
            >
              No
            </Button>
          </Inline>
        </Stack>
      }
    />
  );
}
