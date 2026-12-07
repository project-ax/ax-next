import { Users } from 'lucide-react';
import { Inline } from '../layout/Inline.js';
import { Text } from '../components/Text.js';

// Internal: the one meta line a page type or Section shows for a setting that applies to the whole workspace.
export function ScopeMarker() {
  return (
    <Inline gap="xs">
      <Users aria-hidden="true" focusable="false" className="ax-h-md ax-w-md ax-text-fg-muted" />
      <Text role="meta" inline>
        Workspace setting — applies to everyone
      </Text>
    </Inline>
  );
}
