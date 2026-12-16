/**
 * A composite: the agent view while the agent read is out (S8-3).
 *
 * The new-agent focus restore (TASK-539) finds this pane by the agent's id, so it is a focusable region that carries
 * a data attribute, which no package part is. `tabIndex={-1}` keeps it out of the Tab order; the region role gives its
 * name something to be announced on, and the ring shows where focus went. No heading, deliberately (TASK-446): the
 * pane resolves into a page that carries its own `h1`.
 */
import { useEffect, useState } from 'react';
import { AsyncState, defineComposite } from '@project-ax/ui';
import { AGENT_LOADING_ATTR } from '@/lib/new-agent-return-focus';

/** Blank this long before the skeleton shows: an agent switch remounts the view, and a placeholder that flashes
 *  past on every switch reads as a broken chat. */
const SKELETON_AFTER_MS = 300;
const PANE =
  'ax-flex ax-flex-1 ax-flex-col ax-items-center ax-justify-center ax-box-border ax-p-lg ' +
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
const SKELETON = 'ax-w-full ax-max-w-narrow';

export interface AgentLoadingPaneProps {
  /** The agent being loaded: the new-agent focus restore finds this pane by it (TASK-539). */
  agentId: string;
  /** Focus reached the pane. */
  onFocus: () => void;
}

export const AgentLoadingPane = defineComposite({
  name: 'AgentLoadingPane',
  purpose:
    "The agent view while an agent loads: a focusable region named 'Loading agent', marked with the agent's id for the new-agent focus restore, blank for 300 ms, then a skeleton.",
  render: ({ agentId, onFocus }: AgentLoadingPaneProps) => {
    const [shown, setShown] = useState(false);
    useEffect(() => {
      const t = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
      return () => clearTimeout(t);
    }, []);
    return (
      <div tabIndex={-1} role="region" aria-label="Loading agent" {...{ [AGENT_LOADING_ATTR]: agentId }} onFocus={onFocus} className={PANE}>
        {shown ? (
          <div className={SKELETON}>
            <AsyncState status="loading" skeleton="lines" loadingLabel="Loading agent" />
          </div>
        ) : null}
      </div>
    );
  },
});
