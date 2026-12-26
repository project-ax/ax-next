/**
 * Share a skill with everyone. Anyone but an admin asks for it here, and the page then waits with them. An admin asks
 * nobody, so what the safety check says comes up here instead, and leaves it to them.
 *
 * What goes out is the skill as they read it, in the place of what everyone had then. Where everyone has another version
 * already, both are here to read, as an admin would on Today, and those two are what counts. Otherwise it is the skill
 * on the page behind, and one that changed since can't be shared from here any more: the page says so.
 *
 * SECURITY: nobody but the admin who shares one reads it before everybody's agents have it. The page behind draws its
 * steps, and leaves out what draws as nothing. So all that goes out is here, as plain text, the first time too.
 */
import { useEffect, useRef, useState } from 'react';
import type { SharePreview, SkillPageData } from '@ax/skills';
import { titleInQuotes } from '@ax/skills-parser';
import { Announcer, AsyncState, FormDialog, Notice, Text, type DialogFailure } from '@project-ax/ui';
import { useCompanyName } from '@/lib/branding-context';
import { useFileTexts } from '@/lib/file-texts';
import { HttpError, HTTP_SESSION_ENDED, isSessionEnded, logRequestFailure } from '@/lib/http';
import { readNoticeTone, toReadOutcome, type ReadOutcome } from '@/lib/read-register';
import { isConcern, readShareComparison, readShareComparisonFiles, shareSkill, SkillRefused, type Concern } from '@/lib/skills-api';
import { useIsTooSoon } from '@/lib/stray-press';
import { useIsAdmin } from '@/lib/user-context';
import { LOOK_AGAIN, REACH, WhatItShares } from './WhatItShares';

const DELETED = 'Everyone’s version was deleted while this was open. Share this one as a new skill?';
const LOAD_COPY: Record<ReadOutcome, string> = {
  expired: HTTP_SESSION_ENDED,
  gone: 'We couldn’t find this skill. It may have been deleted.',
  failed: 'We couldn’t load this skill just now.',
};
const COULDNT_LOAD_BOTH = 'We couldn’t load the two versions just now.';

interface Props {
  /** As it was when they pressed Share. */
  skill: SkillPageData;
  onShared: (how: 'waiting' | 'shared') => void | Promise<void>;
  /** They want to give it another name first. */
  onRename: () => void;
  /** It can't be shared from here any more. `why` is for the page to say, and null when the page shows it anyway. */
  onChanged: (why: string | null) => void | Promise<void>;
  onClose: () => void;
}

export function ShareSkillDialog({ skill, onShared, onRename, onChanged, onClose }: Props) {
  const company = useCompanyName();
  const isAdmin = useIsAdmin();
  // Everyone has another version, so there are two to read.
  const compares = skill.sharing === 'shared';
  const reads = compares || isAdmin;
  const { shown, isNews, failed, read, hasSeen, texts } = useComparison(skill.id, reads);
  /** What the safety check made of it. They can share it in spite of that. */
  const [warning, setWarning] = useState<{ code: Concern; message: string } | null>(null);
  const [nameTaken, setNameTaken] = useState(false);
  // The same button, and another thing to share: also at the moment that the texts of its files are here.
  const isTooSoon = useIsTooSoon(JSON.stringify([shown === null, shown?.replacesVersion, warning?.code, texts.outdated]));
  /** What there is to say about a press, for the keyboard to land on: another Enter there does nothing. */
  const said = useRef<HTMLDivElement>(null);
  // A press isn't all that can bring a newer version: opening a file does too. What says so stands after all there is
  // to read, while Share is always in view, so the keyboard goes there each time, and the dialog scrolls with it. The
  // texts of the files come after that and push it down, so it is kept in view until they go somewhere else.
  useEffect(() => {
    const notice = said.current;
    if (!isNews || notice === null) return;
    notice.focus();
    const grown = new ResizeObserver(() => {
      if (notice === document.activeElement) notice.scrollIntoView({ block: 'nearest' });
    });
    grown.observe(notice.parentElement!);
    return () => grown.disconnect();
  }, [isNews, shown?.replacesVersion]);

  const replaces = shown === null ? compares : shown.replacesVersion !== null;
  const what = replaces ? 'It takes the place of the one everyone else has' : `Every agent at ${company} will know it`;
  const changed = !isNews ? null : replaces ? LOOK_AGAIN : DELETED;

  async function share(): Promise<void | 'keep-open'> {
    if (nameTaken) return onRename();
    if (isTooSoon()) return 'keep-open' as const;
    const anyway = warning === null ? {} : { anyway: warning.code };
    setWarning(null);
    hasSeen();
    const { revision, replacesVersion } = shown ?? { revision: skill.revision, replacesVersion: null };
    let how: 'waiting' | 'shared';
    try {
      how = await shareSkill(skill.id, { revision, replacesVersion, ...anyway });
    } catch (e) {
      if (isConcern(e)) {
        setWarning({ code: e.code, message: e.message });
        return 'keep-open' as const;
      }
      if (e instanceof SkillRefused) {
        if (e.code === 'changed') {
          // Everyone's version is another one now: here it is. Anything else is for the page to say.
          const now = reads ? await read() : null;
          if (now !== null && now.revision === revision) return 'keep-open' as const;
          return onChanged(e.message);
        }
        setNameTaken(e.code === 'name-taken');
      } else if (e instanceof HttpError && e.status === 404) return onChanged(null);
      else if (e instanceof HttpError && e.status === 403) return onChanged('You can’t share this skill any more.');
      throw e;
    }
    await onShared(how);
  }

  return (
    <FormDialog
      open
      onOpenChange={onClose}
      size={reads ? 'lg' : 'sm'}
      title={replaces ? 'Share this version?' : 'Share with everyone?'}
      description={isAdmin ? `${what}.` : `${what}, once an admin says yes.`}
      submitLabel={nameTaken ? 'Rename' : warning === null ? 'Share' : 'Share anyway'}
      // Nobody has read what it says yes to now, or can yet.
      submitDisabled={reads && (shown === null || texts.outdated)}
      onSubmit={share}
      failureFocus={said}
      errorMessage={failure}
    >
      {reads && shown === null && (
        <AsyncState
          status={failed === null ? 'loading' : 'error'}
          skeleton="block"
          loadingLabel={compares ? 'Loading both versions' : 'Loading skill'}
          {...(failed === null
            ? {}
            : {
                error: {
                  message: compares && failed === 'failed' ? COULDNT_LOAD_BOTH : LOAD_COPY[failed],
                  tone: readNoticeTone(failed),
                  ...(failed === 'failed' ? { onRetry: () => void read() } : {}),
                },
              })}
        />
      )}
      {shown !== null && shown.replacesVersion === null && (
        <Text role="body-strong" wrap="words">
          “<bdi>{titleInQuotes(shown.title)}</bdi>”
        </Text>
      )}
      {shown !== null && <WhatItShares comparison={shown} texts={texts} called="Your version" />}
      {isAdmin && <Text role="meta">{REACH}</Text>}
      <Announcer sequence={shown?.replacesVersion ?? ''}>{changed ?? ''}</Announcer>
      {changed !== null && (
        <Notice tone="info" announce={false} tabIndex={-1} ref={said}>
          {changed}
        </Notice>
      )}
      {warning !== null && (
        <Notice tone="warning" tabIndex={-1} ref={said}>
          {warning.message}
        </Notice>
      )}
    </FormDialog>
  );
}

/** Theirs, next to everyone's if there is one, with the files, for as long as the dialog is open. */
function useComparison(id: string, reads: boolean) {
  /** `seen` has everyone's version as it was when the two first came up, or when they last pressed Share. */
  const [{ shown, seen }, setState] = useState<Record<'shown' | 'seen', SharePreview | null>>({ shown: null, seen: null });
  const [failed, setFailed] = useState<ReadOutcome | null>(null);
  const newest = useRef(0);

  /** Null when there is no answer, or a newer one is on its way. What was here then stays. */
  async function read(): Promise<SharePreview | null> {
    const mine = ++newest.current;
    setFailed(null);
    try {
      const next = await readShareComparison(id);
      if (mine !== newest.current) return null;
      setState((s) => ({ shown: next, seen: s.seen ?? next }));
      return next;
    } catch (e) {
      logRequestFailure(e, 'skill-share-comparison');
      if (mine === newest.current) setFailed(toReadOutcome(e));
      return null;
    }
  }

  const start = useRef(read);
  useEffect(() => {
    if (reads) void start.current();
    return () => {
      newest.current += 1;
    };
  }, [reads]);

  const texts = useFileTexts({
    read: () => readShareComparisonFiles(id),
    onGone: () => void read(),
    compared: { version: shown?.replacesVersion ?? null, refresh: async () => void (await read()) },
  });

  return {
    shown,
    /** Everyone's is another version than the one they saw. */
    isNews: shown?.replacesVersion !== seen?.replacesVersion,
    failed,
    read,
    /** Of what is on screen: a newer one may have arrived that isn’t drawn yet. */
    hasSeen: () => setState((s) => ({ ...s, seen: shown })),
    texts,
  };
}

function failure(e: unknown): DialogFailure {
  logRequestFailure(e, 'skill-share');
  if (isSessionEnded(e)) return { message: HTTP_SESSION_ENDED, tone: 'info' };
  return e instanceof SkillRefused ? e.message : 'We couldn’t share this just now. Try again.';
}
