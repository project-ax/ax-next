/**
 * A composite: the skills picked for the message being written, as tags above the message box, each with a button that
 * takes it off. They wrap, and so does a long name inside its tag, so none is cut short on a phone.
 *
 * MANY OF THEM SCROLL, past the height a message box grows to, so that the box and the chat stay on screen. It is a little
 * wider than the tags are, or it would cut off their edges.
 *
 * A LIST TO A SCREEN READER, named by us. Each button names its skill, so no two are called the same.
 *
 * THE KEYBOARD STAYS HERE. The button that was pressed goes with its tag, so focus goes on to the next tag first, or
 * the one before, or where the caller says when it was the last.
 *
 * SOMEBODY ELSE'S WORDS. A name is only ever text, in a `bdi` of its own, or part of the button's name.
 */
import { useRef } from 'react';
import { Sparkles, X } from 'lucide-react';
import { defineComposite, IconButton } from '@project-ax/ui';

export interface SkillTagsProps {
  /** Names the list. */
  label: string;
  tags: readonly { key: string; title: string }[];
  onRemove: (key: string) => void;
  /** Moves focus when the last tag goes. */
  onLastRemoved: () => void;
  /** The message is on its way, with these. */
  disabled?: boolean | undefined;
}

const LIST = '-ax-m-xs ax-relative ax-flex ax-max-h-composer ax-min-w-none ax-flex-wrap ax-gap-sm ax-overflow-y-auto ax-p-xs';
const TAG = 'ax-flex ax-min-w-none ax-max-w-full ax-items-center ax-gap-sm ax-rounded-md ax-ring-1 ax-ring-line-border ax-ps-sm ax-font-sans ax-text-subheading ax-text-fg';

export const SkillTags = defineComposite({
  name: 'SkillTags',
  purpose: 'The skills picked for a message, as tags above the message box that wrap and can each be taken off.',
  render: ({ label, tags, onRemove, onLastRemoved, disabled = false }: SkillTagsProps) => {
    const buttons = useRef(new Map<string, HTMLButtonElement>());
    const remove = (i: number) => {
      const next = tags[i + 1] ?? tags[i - 1];
      if (next === undefined) onLastRemoved();
      else buttons.current.get(next.key)?.focus();
      onRemove(tags[i]!.key);
    };
    return (
      <ul role="list" aria-label={label} className={LIST}>
        {tags.map(({ key, title }, i) => (
          <li key={key} className={TAG}>
            <Sparkles aria-hidden="true" className="ax-h-lg ax-w-lg ax-shrink-0 ax-text-fg-muted" />
            <bdi className="ax-min-w-none ax-break-words">{title}</bdi>
            <IconButton
              icon={X}
              label={`Remove ${title}`}
              size="sm"
              disabled={disabled}
              ref={(node) => {
                if (node === null) buttons.current.delete(key);
                else buttons.current.set(key, node);
              }}
              onClick={() => remove(i)}
            />
          </li>
        ))}
      </ul>
    );
  },
});
