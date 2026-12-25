/** What an admin rarely needs of a company skill: the connectors it names, its id, and its raw text. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Checkbox, Combobox, Disclosure, IconButton, Inline, Stack, StatusBadge, Text } from '@project-ax/ui';
import type { RawProblem } from '@/lib/company-skill-draft';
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

const NEEDS = 'Between the dashes it needs a line with “title:” and one with “description:”.';
const PROBLEM: Partial<Record<RawProblem, string>> = {
  'no-fence': 'It has to start with a line of three dashes, then “title:” and “description:”, then three dashes again.',
  'invalid-yaml':
    'Something between the dashes is in the way. Most often it’s a text with a colon in it and no quotes around it, a missing quote, or a tab or too many spaces before a line.',
  doubled: 'Something is there twice between the dashes. What stands before the colon can be there only once.',
  'invalid-description': 'It needs a “description:” of up to 240 characters.',
  'invalid-version': 'What comes after “version:” has to be a whole number.',
  'invalid-connector': 'What comes after “connectors:” has to be a list of up to 64 connector ids.',
  'bad-link': 'What comes after “sourceUrl:” has to be a web address with https:// and a name, such as https://example.com. A number won’t do.',
  'inline-secret-forbidden': 'It has a line for a password, a token or a key. Those are for a connector, and never go in a skill.',
  'capability-block-forbidden':
    'Sites, passwords and tools are for a connector now. Take out “capabilities:”, “allowedHosts:”, “credentials:”, “mcpServers:” and “packages:”.',
};

interface Props {
  /** Null for a new skill. */
  id: string | null;
  /** Null where we can't tell which ones it names. */
  connectors: readonly string[] | null;
  names: ReadonlyMap<string, string>;
  onConnectors: (ids: readonly string[]) => void;
  isRaw: boolean;
  /** They want the raw text, or the fields back. */
  onRaw: (raw: boolean) => void;
  /** Why the raw text can't be shown as fields. */
  rawProblem: RawProblem | null;
  busy: boolean;
}

export function CompanySkillAdvanced({ id, connectors, names, onConnectors, isRaw, onRaw, rawProblem, busy }: Props) {
  const nameOf = (connector: string) => names.get(connector) ?? connector;
  const others = [...names].filter(([connector]) => connectors?.includes(connector) !== true);
  return (
    <Disclosure summary="Advanced">
      <Stack gap="md">
        {/* In the raw text they are in there. */}
        {!isRaw && connectors !== null && (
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
          error={rawProblem === null ? undefined : `We can’t read this as fields yet. ${PROBLEM[rawProblem] ?? NEEDS}`}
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
