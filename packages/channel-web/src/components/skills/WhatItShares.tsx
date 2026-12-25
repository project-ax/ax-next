/**
 * All of what sharing a skill gives everyone, and for a change what they have now: on the card an admin answers, before
 * an author shares their own again, and where an admin and somebody else have changed a company skill at the same time.
 *
 * SECURITY: it is somebody's words, on their way to everybody's agents. So all of it is here to read, as plain text, and
 * what everyone has now is always of the version that a yes replaces, its files too.
 */
import type { ReactNode } from 'react';
import type { ShareComparison, ShareFile } from '@ax/skills';
import { CustomSection, Stack, Text } from '@project-ax/ui';
import { ReadingBox } from '@/composites/ReadingBox';
import type { FileTexts } from '@/lib/file-texts';
import { PlainText } from './PlainText';
import { FileRows, WORDS, type FileWords } from './SkillFiles';
import { WorksWith } from './WorksWith';

/** Whom it reaches that nobody would think of. */
export const REACH = 'Agents also follow it when they answer other people, such as in Slack.';

/** What somebody hears who had both versions open while everyone's changed. Another time is other words, or nobody would notice. */
export function compareAgain(changes: number): string {
  return `Everyone’s version has changed${changes > 1 ? ` ${changes} times` : ''} since you read it. Compare them again.`;
}

interface Props {
  /** Yours or theirs, next to everyone's. */
  comparison: ShareComparison;
  texts: FileTexts;
  /** What the one that would be shared is called, next to everyone's. */
  called: 'The new version' | 'Your version';
  /** They choose between two versions, and neither came first: so nothing about them is new, or was removed. */
  isChoice?: boolean;
}

export function WhatItShares({ comparison, texts, called, isChoice = false }: Props) {
  const { title, description, steps, worksWith, files, replacesTitle, replacesDescription, replacesSteps, replacesWorksWith } = comparison;
  const isChange = replacesTitle !== null;
  const known = replacesTitle ?? title;
  const othersWork = replacesWorksWith !== null && JSON.stringify(replacesWorksWith) !== JSON.stringify(worksWith);
  const words = WORDS[isChoice ? 'choice' : 'change'];
  const whatChanges = isChange ? changesIn(files, words) : '';
  const everyones = isChoice ? 'Everyone’s version' : 'What everyone has now';
  const come = files.filter((f) => f.change !== 'removed').length;
  const more = come === 0 ? '' : come === 1 ? ' 1 file comes with it.' : ` ${come} files come with it.`;
  return (
    <>
      <Stack gap="xs">
        {isChange && replacesTitle !== title && (
          <Text role="meta" wrap="words">
            {isChoice ? (
              <>
                {called} is called “<bdi>{title}</bdi>”, and everyone’s version is called “<bdi>{replacesTitle}</bdi>”.
              </>
            ) : (
              <>
                It will be called “<bdi>{title}</bdi>”.
              </>
            )}
          </Text>
        )}
        <PlainText role="meta" text={description} />
        {(worksWith.length > 0 || othersWork) && <WorksWith names={worksWith} />}
        {whatChanges !== '' && <Text role="meta">{whatChanges}</Text>}
      </Stack>
      <Reading
        label={isChange ? `${called} of ${known}` : `How to do ${known}`}
        heading={isChange ? called : null}
        more={`Scroll to read all of it.${more}`}
      >
        <PlainText text={steps} />
        {files.length > 0 && <FileRows files={files} texts={texts} words={words} />}
      </Reading>
      {isChange && (
        <Reading label={`${everyones} of ${known}`} heading={everyones} more="Scroll to read all of it.">
          {replacesDescription !== null && replacesDescription !== description && <PlainText role="meta" text={replacesDescription} />}
          {othersWork && <WorksWith names={replacesWorksWith} />}
          {replacesSteps === steps ? <Text role="meta">The steps are the same.</Text> : <PlainText text={replacesSteps ?? ''} />}
        </Reading>
      )}
    </>
  );
}

/** What happens to the files, before any scrolling: "Files: 1 new, 2 removed." Empty when nothing does. */
function changesIn(files: readonly ShareFile[], words: FileWords): string {
  const counts = (['new', 'changed', 'removed'] as const)
    .map((change) => ({ change, count: files.filter((f) => f.change === change).length }))
    .filter(({ count }) => count > 0)
    .map(({ change, count }) => `${count} ${words[change]}`);
  return counts.length === 0 ? '' : `Files: ${counts.join(', ')}.`;
}

/** Something to read in a box that scrolls. The heading is for where there are two to tell apart. */
function Reading({ label, heading, more, children }: { label: string; heading: string | null; more: string; children: ReactNode }) {
  return (
    <Stack gap="xs">
      {heading !== null && <Text role="body-strong">{heading}</Text>}
      <CustomSection reason="No package part holds text to read in a box that scrolls, that the keyboard can scroll, and that says when there is more.">
        <ReadingBox label={label} more={more}>
          <Stack gap="md">{children}</Stack>
        </ReadingBox>
      </CustomSection>
    </Stack>
  );
}
