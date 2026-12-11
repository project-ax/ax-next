/**
 * A composite: "Thinking…" under a live reply whose words have stopped
 * arriving. While text streams, the growing text is the indicator; a line
 * under every word would flicker, so it waits until `text` has sat still,
 * and starts the wait again whenever it grows.
 */
import { useEffect, useState } from 'react';
import { defineComposite, Text } from '@project-ax/ui';

/** How long words must sit still before "Thinking…" appears under them. */
const STILL_WORKING_AFTER_MS = 1200;

export interface StillWorkingProps {
  /** The live message's text. The wait starts again whenever it grows. */
  text: string;
}

export const StillWorking = defineComposite({
  name: 'StillWorking',
  purpose: "Says 'Thinking…' under a live reply whose words have stopped arriving, until its next step or word.",
  render: ({ text }: StillWorkingProps) => {
    const [quiet, setQuiet] = useState(false);
    useEffect(() => {
      setQuiet(false);
      const t = setTimeout(() => setQuiet(true), STILL_WORKING_AFTER_MS);
      return () => clearTimeout(t);
    }, [text]);
    if (!quiet) return null;
    return (
      <div data-testid="still-working">
        <Text role="meta" working>
          Thinking…
        </Text>
      </div>
    );
  },
});
