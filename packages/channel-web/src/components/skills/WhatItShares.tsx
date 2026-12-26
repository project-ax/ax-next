/**
 * All of what sharing a skill gives everyone, and for a change what they have now: on the card an admin answers, and
 * before an author shares their own again.
 *
 * SECURITY: it is somebody's words, on their way to everybody's agents. So all of it is here to read, as plain text, and
 * what everyone has now is always of the version that a yes replaces, its files too. Their sentences are in the boxes:
 * what stands outside those is ours, with their names in it.
 */
import type { ReactNode } from 'react';
import type { ShareComparison, ShareFile } from '@ax/skills';
import { titleInQuotes } from '@ax/skills-parser';
import { CustomSection, Stack, Text } from '@project-ax/ui';
import { ReadingBox } from '@/composites/ReadingBox';
import type { FileTexts } from '@/lib/file-texts';
import { PlainText } from './PlainText';
import { FileRows } from './SkillFiles';
import { WorksWith } from './WorksWith';

/** Whom it reaches that nobody would think of. */
export const REACH = 'Agents also follow it when they answer other people, such as in Slack.';

/** What somebody hears who had both versions open while everyone's changed. */
export const LOOK_AGAIN = 'Everyone’s version changed. Have another look.';

interface Props {
  /** Yours or theirs, next to everyone's. */
  comparison: ShareComparison;
  texts: FileTexts;
  /** What the one that would be shared is called, next to everyone's. */
  called: 'The new version' | 'Your version';
}

export function WhatItShares({ comparison, texts, called }: Props) {
  const { title, description, steps, worksWith, files, replacesTitle, replacesDescription, replacesSteps, replacesWorksWith } = comparison;
  const isChange = replacesTitle !== null;
  const known = replacesTitle ?? title;
  const othersWork = replacesWorksWith !== null && JSON.stringify(replacesWorksWith) !== JSON.stringify(worksWith);
  const whatChanges = isChange ? changesIn(files) : '';
  const renamed = isChange && replacesTitle !== title;
  const works = worksWith.length > 0 || othersWork;
  const come = files.filter((f) => f.change !== 'removed').length;
  const more = come === 0 ? '' : come === 1 ? ' 1 file comes with it.' : ` ${come} files come with it.`;
  return (
    <>
      {(renamed || works || whatChanges !== '') && (
        <Stack gap="xs">
          {renamed && (
            <Text role="meta" wrap="words">
              It will be called “<bdi>{titleInQuotes(title)}</bdi>”.
            </Text>
          )}
          {works && <WorksWith names={worksWith} />}
          {whatChanges !== '' && <Text role="meta">{whatChanges}</Text>}
        </Stack>
      )}
      <Reading
        label={isChange ? `${called} of ${known}` : `How to do ${known}`}
        heading={isChange ? called : null}
        more={`Scroll to read all of it.${more}`}
      >
        <PlainText role="meta" text={description} />
        <PlainText text={steps} />
        {files.length > 0 && <FileRows files={files} texts={texts} />}
      </Reading>
      {isChange && (
        <Reading label={`What everyone has now of ${known}`} heading="What everyone has now" more="Scroll to read all of it.">
          {replacesDescription !== null && replacesDescription !== description && <PlainText role="meta" text={replacesDescription} />}
          {othersWork && <WorksWith names={replacesWorksWith} />}
          {replacesSteps === steps ? <Text role="meta">The steps are the same.</Text> : <PlainText text={replacesSteps ?? ''} />}
        </Reading>
      )}
    </>
  );
}

/** What happens to the files, before any scrolling: "Files: 1 new, 2 removed." Empty when nothing does. */
function changesIn(files: readonly ShareFile[]): string {
  const counts = (['new', 'changed', 'removed'] as const)
    .map((change) => ({ change, count: files.filter((f) => f.change === change).length }))
    .filter(({ count }) => count > 0)
    .map(({ change, count }) => `${count} ${change}`);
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
