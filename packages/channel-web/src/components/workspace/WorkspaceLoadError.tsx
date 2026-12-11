/**
 * WorkspaceLoadError — the workspace could not be read: say what we know, and
 * offer the one action that always helps.
 *
 * The raw detail used to print here (`workspace /board → 401`). It is a request
 * path and a number — nothing a reader can act on — and `lib/http.ts` sends it
 * to the console for operators now (TASK-288).
 */
import { Button, FocusPage } from '@project-ax/ui';

const COPY = {
  failed: {
    title: 'We could not load your workspace.',
    description:
      'The server did not answer when we asked what your agents are up to. It is usually a blip. Nothing is lost — your agents keep whatever they were doing, and this page only reads.',
  },
  empty: {
    title: 'We couldn’t find anything to load.',
    description: 'Refreshing usually sorts it.',
  },
} as const;

export function WorkspaceLoadError({
  reason,
  onRetry,
}: {
  reason: 'failed' | 'empty';
  onRetry: () => void;
}) {
  const { title, description } = COPY[reason];
  return (
    <FocusPage title={title} description={description}>
      <Button intent="primary" onClick={onRetry}>
        Try again
      </Button>
    </FocusPage>
  );
}
