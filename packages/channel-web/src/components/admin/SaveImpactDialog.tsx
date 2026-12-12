import { ConfirmAction, Stack, Text } from '@project-ax/ui';
import { impactExplain, impactLine, impactTitle } from '@/lib/models-copy';

export interface ImpactLine {
  label: string;
  agentCount: number;
}

export interface SaveImpactDialogProps {
  open: boolean;
  /** `null` = we could not count; say so honestly instead of guessing. */
  lines: ImpactLine[] | null;
  defaultLabel: string;
  /** The page owns the save's failure (its own Notice), so this resolves either way. */
  onConfirm(): Promise<void>;
  onCancel(): void;
}

export function SaveImpactDialog({ open, lines, defaultLabel, onConfirm, onCancel }: SaveImpactDialogProps) {
  const total = lines === null ? null : lines.reduce((n, l) => n + l.agentCount, 0);
  return (
    <ConfirmAction
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      tone="neutral"
      title={impactTitle(total, defaultLabel)}
      description={impactExplain(defaultLabel, lines !== null)}
      confirmLabel="Save and move them"
      onConfirm={onConfirm}
    >
      {lines !== null && (
        <Stack gap="xs">
          {lines.map((l) => (
            <Text key={l.label} role="body">
              {impactLine(l.label, l.agentCount)}
            </Text>
          ))}
        </Stack>
      )}
    </ConfirmAction>
  );
}
