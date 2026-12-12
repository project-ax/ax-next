/**
 * SkillInstallConsentDialog — the capability-consent moment shown when a user
 * self-installs a skill from the workspace catalog (Skills app-store, TASK-126).
 *
 * Before the user-scoped attach completes, show what the skill is and what reach it brings, then let the user
 * confirm. A skill declares NO capability block of its own (TASK-100) — its
 * reach is the connectors it references — so the consent surface lists those
 * connectors. The item is admin-vetted (it's on the workspace catalog), so this
 * is a consent card, NOT an approval wall: confirming writes the attachment
 * directly (design §#5 / card acceptance).
 *
 * SECURITY: no secret is entered here — a skill's keys live on its connectors,
 * connected separately under Connectors. The attach is server-forced to the
 * caller's identity and validated against the global catalog (routes-connections
 * `attach`); the browser cannot install an arbitrary id. Untrusted text
 * (description / connector ids) renders through React text nodes (auto-escaped).
 *
 * Built on the package ConfirmAction (invariant #6).
 */
import { humanizeId } from '@/lib/humanize';
import { ConfirmAction, Inline, Stack, StatusBadge, Text } from '@project-ax/ui';
import {
  attachConnectionSkill,
  type CatalogSkillListing,
} from '@/lib/connections';

export interface SkillInstallConsentDialogProps {
  skill: CatalogSkillListing;
  /** The agent the skill is being installed onto (the app-store's current agent). */
  agentId: string;
  agentName?: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the attach succeeds, so the caller can re-list. */
  onInstalled: () => void;
}

export function SkillInstallConsentDialog({
  skill,
  agentId,
  agentName,
  open,
  onOpenChange,
  onInstalled,
}: SkillInstallConsentDialogProps) {
  return (
    <ConfirmAction
      open={open}
      onOpenChange={onOpenChange}
      tone="neutral"
      // (TASK-344 / audit E4) The title embedded the raw slug. The consent copy in the body is exemplary and
      // deliberately untouched: this is only the heading above it.
      title={`Install ${humanizeId(skill.skillId)}`}
      description={`Add this skill to ${agentName ?? 'this agent'}.`}
      confirmLabel={agentName ? `Install for ${agentName}` : 'Install'}
      errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
      onConfirm={async () => {
        await attachConnectionSkill(agentId, skill.skillId);
        onInstalled();
      }}
    >
      <Stack gap="lg">
        <Text role="meta">{skill.description}</Text>
        {skill.connectors.length > 0 && (
          <Stack gap="xs">
            <Text role="meta">Uses these services</Text>
            <Inline gap="xs" wrap>
              {/* (E4) These were raw connector ids in a row labelled "Uses these services", so the label promised a
                  service name and the badge delivered a slug. */}
              {skill.connectors.map((c) => (
                <StatusBadge key={c} tone="neutral">
                  {humanizeId(c)}
                </StatusBadge>
              ))}
            </Inline>
            <Text role="meta">
              Connect any services that need sign-in under Connectors. Installing a skill keeps their existing permissions.
            </Text>
          </Stack>
        )}
      </Stack>
    </ConfirmAction>
  );
}
