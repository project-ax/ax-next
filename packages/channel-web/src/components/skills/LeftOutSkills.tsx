/** What a message went without: skills that were picked for it and are gone. Their names are other people's words. */
import { Fragment } from 'react';
import { titleInQuotes } from '@ax/skills-parser';
import { Text } from '@project-ax/ui';

const before = (i: number, count: number): string => (i === 0 ? '' : i === count - 1 ? ' and ' : ', ');
const after = (count: number): string =>
  count === 1 ? ' isn’t there any more, so your message went without it.' : ' aren’t there any more, so your message went without them.';

/** The same, for a screen reader's announcement. */
export const leftOutWords = (titles: readonly string[]): string =>
  titles.map((title, i) => `${before(i, titles.length)}“${titleInQuotes(title)}”`).join('') + after(titles.length);

export function LeftOutSkills({ titles }: { titles: readonly string[] }) {
  return (
    <Text role="meta" wrap="words">
      {titles.map((title, i) => (
        <Fragment key={i}>
          {before(i, titles.length)}“<bdi>{titleInQuotes(title)}</bdi>”
        </Fragment>
      ))}
      {after(titles.length)}
    </Text>
  );
}
