import { Button } from '@project-ax/ui';
import { SetupShell } from './SetupShell';

export function StepDone() {
  return (
    <SetupShell
      title="You're all set"
      description="Setup complete — your workspace is ready."
    >
      {/*
        `/`, not `/chat`: chat was deleted in TASK-360 and `/chat` only
        redirects here now. A link should not point at a redirect.
      */}
      <Button href="/" intent="primary">
        Open your workspace →
      </Button>
    </SetupShell>
  );
}
