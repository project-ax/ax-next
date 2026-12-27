import { useState } from 'react';
import { RoutinesList } from './RoutinesList';
import { AgentDefaultControls } from './AgentDefaultControls';
import { RoutineConsentSection } from './RoutineConsentSection';
import { Button, Inline, ListPage, Stack, Tabs, Text } from '@project-ax/ui';
import { useAdminPage } from '@/components/admin/admin-page';
import { DefaultRoutinesSection } from '@/components/admin/DefaultRoutinesSection';
import type { RoutineCategory } from '@/lib/settings-route';

const CATEGORIES: readonly RoutineCategory[] = ['scheduled', 'defaults'];
const isCategory = (value: string): value is RoutineCategory => (CATEGORIES as readonly string[]).includes(value);

export function RoutinesTab({
  isAdmin,
  agentId,
  agentName,
  category = 'scheduled',
  onCategory,
}: {
  isAdmin: boolean;
  agentId?: string | undefined;
  agentName?: string | undefined;
  /**
   * Settings' Routines (no `agentId`): the category on screen and the way to another, both from the address
   * (`/workspace/settings/routines/<category>`), so a category links, reloads and goes Back.
   */
  category?: RoutineCategory | undefined;
  onCategory?: ((category: RoutineCategory) => void) | undefined;
}) {
  const page = useAdminPage('routines');
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((n) => n + 1);
  if (!agentId) {
    const scheduled = <RoutinesList refreshKey={refreshKey} isAdmin={isAdmin} onFired={refresh} />;
    // Only an admin has a second category to choose.
    if (!isAdmin) return <ListPage {...page}>{scheduled}</ListPage>;
    return (
      <ListPage {...page}>
        <Tabs
          label="Routine categories"
          value={category}
          onChange={(value) => {
            if (isCategory(value)) onCategory?.(value);
          }}
          tabs={[
            { value: 'scheduled', label: 'Scheduled', panel: scheduled },
            { value: 'defaults', label: 'Workspace defaults', panel: <DefaultRoutinesSection /> },
          ]}
        />
      </ListPage>
    );
  }
  return (
    <Stack gap="lg">
      <Text role="meta">Scheduled work you create lives in Tasks. Housekeeping keeps this agent’s built-in maintenance running.</Text>
      <Inline>
        <Button href="/workspace/tasks">Open Tasks</Button>
      </Inline>
      <RoutineConsentSection agentId={agentId} agentName={agentName ?? 'This agent'} />
      <AgentDefaultControls agentId={agentId} onChanged={refresh} />
      <RoutinesList origin="default" agentId={agentId} agentName={agentName} refreshKey={refreshKey} onFired={refresh} />
    </Stack>
  );
}
