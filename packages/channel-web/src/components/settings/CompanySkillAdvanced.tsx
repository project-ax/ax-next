/** What an admin rarely needs of a company skill: the connectors it names, its id, and its raw text. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Checkbox, Combobox, Disclosure, IconButton, Inline, Stack, StatusBadge, Text } from '@project-ax/ui';
import { listConnectors } from '@/lib/connectors';

/** The connectors this admin can see, by id. Without them an id stands for itself, and can still be typed. */
export function useConnectorNames(): ReadonlyMap<string, string> {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let over = false;
    listConnectors('/settings/connectors')
      .then((list) => {
        if (!over) setNames(new Map(list.map((c) => [c.id, c.name])));
      })
      .catch(() => {});
    return () => {
      over = true;
    };
  }, []);
  return names;
}

interface Props {
  /** Null for a new skill. */
  id: string | null;
  connectors: readonly string[];
  names: ReadonlyMap<string, string>;
  onConnectors: (ids: readonly string[]) => void;
  isRaw: boolean;
  /** They want the raw text, or the fields back. */
  onRaw: (raw: boolean) => void;
  /** The raw text can't be shown as fields. */
  isStuck: boolean;
  busy: boolean;
}

export function CompanySkillAdvanced({ id, connectors, names, onConnectors, isRaw, onRaw, isStuck, busy }: Props) {
  const nameOf = (connector: string) => names.get(connector) ?? connector;
  const others = [...names].filter(([connector]) => !connectors.includes(connector));
  return (
    <Disclosure summary="Advanced">
      <Stack gap="md">
        {/* In the raw text they are in there. */}
        {!isRaw && (
          <Stack gap="sm">
            <Combobox
              label="Connectors it works with"
              // An action picker: it stays empty, and a pick adds that connector.
              value={null}
              placeholder="Add connector"
              searchLabel="Search, or type a connector’s id"
              emptyText="No connectors found."
              options={others.map(([value, label]) => ({ value, label }))}
              custom={(typed) => (connectors.includes(typed) ? null : `Add “${typed}”`)}
              onChange={(connector) => {
                if (!connectors.includes(connector)) onConnectors([...connectors, connector]);
              }}
              description="The ones its steps use. This gives nobody a connector they don’t have."
              disabled={busy}
            />
            {connectors.length > 0 && (
              <Inline gap="xs" wrap>
                {connectors.map((connector) => (
                  // The button is beside the badge: a long name is cut short in there.
                  <Inline key={connector} gap="xs">
                    <StatusBadge tone="neutral">{nameOf(connector)}</StatusBadge>
                    <IconButton
                      label={`Remove ${nameOf(connector)}`}
                      icon={X}
                      intent="quiet"
                      size="sm"
                      disabled={busy}
                      onClick={() => onConnectors(connectors.filter((c) => c !== connector))}
                    />
                  </Inline>
                ))}
              </Inline>
            )}
          </Stack>
        )}
        <Checkbox
          label="Edit the raw text"
          description="All of it as agents get it, instead of the fields above."
          checked={isRaw}
          onChange={onRaw}
          disabled={busy}
          error={isStuck ? 'We can’t show this as fields. Between the dashes it needs a “title:” and a “description:”.' : undefined}
        />
        {id !== null && (
          <Text role="meta" wrap="words">
            Agents know this skill by its id, {id}. That stays the same when you rename it.
          </Text>
        )}
      </Stack>
    </Disclosure>
  );
}
