/**
 * Words somebody else wrote, exactly as they are: no markup is drawn and a link is only its letters. What would push the
 * rest out of sight is folded away under words that say what it is (`foldText`), so nothing in it goes unsaid.
 */
import { Disclosure, Stack, Text } from '@project-ax/ui';
import { foldText } from '@/lib/fold-text';

interface Props {
  text: string;
  role?: 'body' | 'meta' | 'code';
  /** The text is what is left of a longer one, whose start shows already. */
  isRest?: boolean;
}

export function PlainText({ text, role = 'body', isRest = false }: Props) {
  return (
    <Stack gap="xs">
      {foldText(text, isRest).map((part, i) => {
        const words = (
          <Text role={role} wrap="lines">
            <bdi>{part.text}</bdi>
          </Text>
        );
        return part.fold === null ? (
          <Stack key={i}>{words}</Stack>
        ) : (
          <Disclosure key={i} summary={part.fold}>
            {part.isRest ? <PlainText text={part.text} role={role} isRest /> : words}
          </Disclosure>
        );
      })}
    </Stack>
  );
}
