/** "Works with Mail and Calendar". */
import { Fragment } from 'react';
import { Text } from '@project-ax/ui';

const NAMES = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

export function WorksWith({ names }: { names: readonly string[] }) {
  return (
    <Text role="meta" wrap="words">
      Works with{' '}
      {names.length === 0 && 'nothing'}
      {NAMES.formatToParts(names).map((part, i) =>
        part.type === 'element' ? <bdi key={i}>{part.value}</bdi> : <Fragment key={i}>{part.value}</Fragment>,
      )}
    </Text>
  );
}
