/**
 * The "Allowed tools" picker for the agent form (TASK-1214). Offers only tool
 * names this deployment really has, grouped by area; ticking an area ticks
 * everything in it. A saved name the list doesn't have is called out with a
 * Remove button; a plain save keeps it, because a successful read only proves
 * it is missing from this boot. Names are the host's own words; rendered as text.
 */
import { AsyncState, Checkbox, Fieldset, Notice, Stack, Text } from '@project-ax/ui';
import {
  AUTOMATIC_TOOLS,
  groupAgentTools,
  setTools,
  unknownTools,
  type ToolCatalogState,
} from '@/lib/agent-tool-areas';

export interface AgentToolPickerProps {
  catalog: ToolCatalogState;
  selected: readonly string[];
  onChange: (next: string[]) => void;
  /** An existing agent saved with no tools (the wildcard) and still nothing picked. */
  unrestricted: boolean;
  /** Re-read a failed tool list. */
  onRetry?: () => void;
}

function unknownMessage(names: readonly string[]): string {
  const quoted = names.map((n) => `“${n}”`);
  return names.length === 1
    ? `${quoted[0]} isn’t available here, so listing it does nothing right now. It may be a tool this deployment doesn’t run, or one this list doesn’t control.`
    : `These aren’t available here, so listing them does nothing right now: ${quoted.join(', ')}. They may be tools this deployment doesn’t run, or ones this list doesn’t control.`;
}

export function AgentToolPicker({
  catalog,
  selected,
  onChange,
  unrestricted,
  onRetry,
}: AgentToolPickerProps) {
  // Display only: the tools AX adds itself are plumbing, so the failed-read
  // line leaves them out. The saved list still carries them unchanged.
  const kept = selected.filter((n) => !AUTOMATIC_TOOLS.has(n));

  return (
    <Fieldset legend="Allowed tools">
      <Text role="caption">Pick what this agent can use.</Text>
      {unrestricted && (
        <Text role="caption">
          Right now this agent can use every tool, because none are picked. Picking any limits it
          to just those.
        </Text>
      )}
      {catalog.status === 'loading' ? (
        <AsyncState status="loading" skeleton="lines" loadingLabel="Loading the list of tools…" />
      ) : catalog.status === 'failed' ? (
        <AsyncState
          status="error"
          skeleton="lines"
          loadingLabel="Loading the list of tools…"
          error={{
            ...(onRetry ? { onRetry } : {}),
            message:
              kept.length > 0
                ? `We couldn’t load the list of tools, so this agent keeps the ones it has: ${kept.join(', ')}.`
                : 'We couldn’t load the list of tools.',
          }}
        />
      ) : (
        <PickerBody catalog={catalog} selected={selected} onChange={onChange} />
      )}
    </Fieldset>
  );
}

function PickerBody({
  catalog,
  selected,
  onChange,
}: {
  catalog: Extract<ToolCatalogState, { status: 'ok' }>;
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const unknown = unknownTools(selected, catalog);
  const areas = groupAgentTools(catalog);
  return (
    <>
      {unknown.length > 0 && (
        <Notice
          tone="info"
          action={{
            label: unknown.length === 1 ? 'Remove it' : 'Remove them',
            onClick: () => onChange(setTools(selected, unknown, false)),
          }}
        >
          {unknownMessage(unknown)}
        </Notice>
      )}
      {areas.map((area) => {
        const picked = area.tools.filter((t) => selected.includes(t)).length;
        const allOn = picked === area.tools.length;
        return (
          <Stack key={area.id} gap="sm">
            <Checkbox
              label={area.label}
              description={area.hint}
              checked={allOn}
              onChange={() => onChange(setTools(selected, area.tools, !allOn))}
            />
            {picked > 0 && !allOn && (
              <Text role="caption">{`${picked} of ${area.tools.length} picked`}</Text>
            )}
            <ul
              aria-label={`${area.label} tools`}
              className="m-0 grid list-none grid-cols-2 gap-2 p-0 pl-6 sm:grid-cols-3"
            >
              {area.tools.map((name) => (
                <li key={name}>
                  <Checkbox
                    label={name}
                    checked={selected.includes(name)}
                    onChange={(on) => onChange(setTools(selected, [name], on))}
                  />
                </li>
              ))}
            </ul>
          </Stack>
        );
      })}
    </>
  );
}
