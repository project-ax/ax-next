/**
 * A skill somebody wants to share with everyone, as an admin sees it on Today, and the question whether to.
 *
 * SECURITY: a yes puts one person's words, which an agent may have helped with, in front of everybody's agents, also when
 * someone who can't see the skill is the one asking them. So all that a yes shares is here to read, as plain text: the
 * name, what it's for, what it works with, the steps and each file, and for a change what everyone has now. A yes covers
 * exactly that and is refused for anything else, and a card that came in the place of another says it is newer. What
 * everyone has now is always of the version a yes names, the files too: while those are read again, there is no yes.
 */
import { useState, type ReactNode } from 'react';
import type { ShareRequest } from '@ax/skills';
import { Button, CustomSection, Inline, ListRow, Notice, Stack, Text } from '@project-ax/ui';
import { ReadingBox } from '@/composites/ReadingBox';
import { useAskingCard } from '@/lib/asking-card';
import { useFileTexts, type FileTexts } from '@/lib/file-texts';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { holdShareRequest, isNewerThanSeen, letGoOfShareRequest, refreshShareRequests, settleShareRequest } from '@/lib/skill-sharing';
import { acceptShareRequest, declineShareRequest, readShareRequestFiles, SkillRefused } from '@/lib/skills-api';
import { NameTakenText } from './NameTakenText';
import { PlainText } from './PlainText';
import { FileRows, NOW } from './SkillFiles';
import { WorksWith } from './WorksWith';

const SHARED = 'Shared. Everyone’s agents know it.';
const NO_ADMIN = 'Only an admin can answer this, and you aren’t one any more.';
const NEWER = 'This is newer than the one that was here. Read it again before you answer.';
const COMPARE = 'What everyone has changed while this was open. Compare them again.';
const DELETED = 'Everyone’s version was deleted while this was open. A yes shares this one as new.';
const REACH = 'Agents also use this when someone without access to them asks, such as in Slack.';

/** An answer that didn't work, with the question still open. */
interface Trouble {
  message: string;
  tone?: 'info';
  /** The server refused a yes. Once the list has been read again, the card itself shows why. */
  refused?: true;
}

/** What the card asks. In it are names, and never the steps. */
export function shareQuestionOf({ title, author, replacesTitle }: ShareRequest): string {
  const name = `“${replacesTitle ?? title}”`;
  if (replacesTitle === null) return `Share ${author === null ? name : `${author}’s ${name}`} with everyone?`;
  return `Share ${author === null ? 'a' : `${author}’s`} change to ${name} with everyone?`;
}

export function ShareRequestRow({ request }: { request: ShareRequest }) {
  const { requestId, replacesVersion, nameTaken, warning } = request;
  const [doing, setDoing] = useState<'yes' | 'no' | null>(null);
  /** How it ended, in words, for as long as the card is on screen. */
  const [outcome, setOutcome] = useState<string | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  // What everyone had when this card came up. A yes replaces that and nothing else.
  const [compared, setCompared] = useState(replacesVersion);
  const [isNewer] = useState(() => isNewerThanSeen(request));
  const compareAgain = compared !== replacesVersion;
  const texts = useFileTexts({
    read: () => readShareRequestFiles(requestId),
    // The list says whether the request is gone.
    onGone: () => void refreshShareRequests(),
    compared: { version: replacesVersion, refresh: refreshShareRequests },
  });
  const problem = trouble?.refused === true && (compareAgain || nameTaken !== null) ? null : trouble;
  const { row, land, armForResolution } = useAskingCard({
    item: request,
    id: requestId,
    list: { hold: holdShareRequest, letGo: letGoOfShareRequest },
    busy: doing !== null || outcome !== null,
    answer: outcome ?? problem?.message ?? (nameTaken !== null ? 'taken' : compareAgain ? `compare ${replacesVersion}` : null),
  });

  function end(words: string, askedAgain?: boolean): void {
    settleShareRequest(request, askedAgain);
    setOutcome(words);
  }

  async function answer(yes: boolean): Promise<void> {
    armForResolution();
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
    if (e instanceof HttpError && e.status === 403) return end(NO_ADMIN);
    if (e instanceof SkillRefused) {
      const waits = e.code === 'name-taken' || e.code === 'changed';
      if (!waits) end(e.message, e.code === 'asked-again');
      // The list has what is different by now, or the newer version of this one.
      await refreshShareRequests();
      if (waits) setTrouble({ message: e.message, tone: 'info', refused: true });
      return;
    }
    if (isSessionEnded(e)) return setTrouble({ message: HTTP_SESSION_ENDED, tone: 'info' });
    setTrouble({ message: `We couldn’t ${yes ? 'share this' : 'send your answer'} just now. Try again.` });
  }

  if (outcome !== null) {
    return (
      <ListRow
        title={request.title}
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
          <WhatItShares request={request} texts={texts} />
          <Text role="meta">{REACH}</Text>
          {warning !== null && <Notice tone="warning">{warning}</Notice>}
          {compareAgain && (
            <Notice tone="info" tabIndex={-1} ref={land}>
              {replacesVersion === null ? DELETED : COMPARE}
            </Notice>
          )}
          {nameTaken !== null && (
            <Notice tone="info" tabIndex={-1} ref={land}>
              <NameTakenText taken={nameTaken} then="One of the two needs another name first." />
            </Notice>
          )}
          {problem !== null && (
            <Notice tone={problem.tone ?? 'danger'} tabIndex={-1} ref={land}>
              {problem.message}
            </Notice>
          )}
          <Inline gap="sm" wrap>
            {nameTaken === null && (
              <Button
                intent="primary"
                size="sm"
                busy={doing === 'yes' || texts.outdated}
                disabled={doing === 'no'}
                onClick={() => {
                  setCompared(replacesVersion);
                  void answer(true);
                }}
              >
                {request.replacesTitle === null ? 'Share with everyone' : 'Share the change'}
              </Button>
            )}
            <Button intent="quiet" size="sm" busy={doing === 'no'} disabled={doing === 'yes'} onClick={() => void answer(false)}>
              No
            </Button>
          </Inline>
        </Stack>
      }
    />
  );
}

/** All of it: what a yes gives everyone, and for a change what they have now. */
function WhatItShares({ request, texts }: { request: ShareRequest; texts: FileTexts }) {
  const { title, author, description, steps, worksWith, files, replacesTitle, replacesDescription, replacesSteps, replacesWorksWith } = request;
  const isChange = replacesTitle !== null;
  const othersWork = replacesWorksWith !== null && JSON.stringify(replacesWorksWith) !== JSON.stringify(worksWith);
  const come = files.filter((f) => f.change !== 'removed').length;
  const more = come === 0 ? '' : come === 1 ? ' 1 file comes with it.' : ` ${come} files come with it.`;
  return (
    <>
      <Stack gap="xs">
        {author === null && <Text role="meta">We can’t tell who asked. They may have left.</Text>}
        {isChange && replacesTitle !== title && (
          <Text role="meta" wrap="words">
            It will be called “<bdi>{title}</bdi>”.
          </Text>
        )}
        <PlainText role="meta" text={description} />
        {(worksWith.length > 0 || othersWork) && <WorksWith names={worksWith} />}
      </Stack>
      <Reading label={isChange ? 'The new version' : 'How to do it'} titled={isChange} more={`Scroll to read all of it.${more}`}>
        <PlainText text={steps} />
        {files.length > 0 && <FileRows files={files} texts={texts} />}
      </Reading>
      {isChange && (
        <Reading label={NOW} titled more="Scroll to read all of it.">
          {replacesDescription !== null && replacesDescription !== description && <PlainText role="meta" text={replacesDescription} />}
          {othersWork && <WorksWith names={replacesWorksWith} />}
          {replacesSteps === steps || replacesSteps === null ? <Text role="meta">The steps are the same.</Text> : <PlainText text={replacesSteps} />}
        </Reading>
      )}
    </>
  );
}

/** Something to read in a box that scrolls. `titled` puts its name above it, where there are two to tell apart. */
function Reading({ label, titled, more, children }: { label: string; titled: boolean; more: string; children: ReactNode }) {
  return (
    <Stack gap="xs">
      {titled && <Text role="body-strong">{label}</Text>}
      <CustomSection reason="No package part holds text to read in a box that scrolls, that the keyboard can scroll, and that says when there is more.">
        <ReadingBox label={label} more={more}>
          <Stack gap="md">{children}</Stack>
        </ReadingBox>
      </CustomSection>
    </Stack>
  );
}
