import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { RoutinesList } from './RoutinesList';
import {
  AgentSelfImprovementSection,
  AgentDefaultControls,
} from './AgentSelfImprovementSection';
import { RoutineConsentSection } from './RoutineConsentSection';
import { ListPage, Stack, Tabs, Text } from '@project-ax/ui';
import { useAdminPage } from '@/components/admin/admin-page';
import { DefaultRoutinesSection } from '@/components/admin/DefaultRoutinesSection';
import type { RoutineCategory } from '@/lib/settings-route';

const CATEGORIES: readonly RoutineCategory[] = ['scheduled', 'self-improvement', 'defaults'];
const isCategory = (value: string): value is RoutineCategory => (CATEGORIES as readonly string[]).includes(value);

export function RoutinesTab({
  isAdmin,
  agentId,
  agentName,
  onViewSkills,
  category = 'scheduled',
  onCategory,
}: {
  isAdmin: boolean;
  agentId?: string | undefined;
  agentName?: string | undefined;
  onViewSkills?: (() => void) | undefined;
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
    return (
      <ListPage {...page}>
        <Tabs
          label="Routine categories"
          value={category}
          onChange={(value) => {
            if (isCategory(value)) onCategory?.(value);
          }}
          tabs={[
            { value: 'scheduled', label: 'Scheduled', panel: <RoutinesList refreshKey={refreshKey} isAdmin={isAdmin} onFired={refresh} /> },
            { value: 'self-improvement', label: 'Self-improvement', panel: <AgentSelfImprovementSection onChanged={refresh} /> },
            ...(isAdmin ? [{ value: 'defaults', label: 'Workspace defaults', panel: <DefaultRoutinesSection /> }] : []),
          ]}
        />
      </ListPage>
    );
  }
  return (
    <Stack gap="lg">
      <Text role="meta">Scheduled work you create lives in Tasks. Housekeeping keeps this agent’s built-in maintenance running.</Text>
      <Button variant="outline" className="self-start" asChild><a href="/workspace/tasks">Open Tasks</a></Button>
      <RoutineConsentSection agentId={agentId} agentName={agentName ?? 'This agent'} />
      <AgentSelfImprovementSection agentId={agentId} agentName={agentName} onChanged={refresh} onViewSkills={onViewSkills} />
      <AgentDefaultControls agentId={agentId} onChanged={refresh} />
      <RoutinesList origin="default" agentId={agentId} agentName={agentName} refreshKey={refreshKey} onFired={refresh} />
    </Stack>
  );
}
