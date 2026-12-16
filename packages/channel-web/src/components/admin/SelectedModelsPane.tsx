import { useEffect, useRef } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { EmptyState, IconButton, List, ListRow, Menu, MenuItem, Section, StatusBadge, Text } from '@project-ax/ui';
import type { CatalogProvider } from '@/lib/models-admin';
import { selectedInfo, type Draft } from '@/lib/models-picker';
import { DEFAULT_HELP, NEEDS_KEY, NONE_SELECTED_BODY, NONE_SELECTED_TITLE, NO_LONGER_LISTED } from '@/lib/models-copy';

export interface SelectedModelsPaneProps {
  draft: Draft;
  providers: readonly CatalogProvider[];
  onSetDefault(ref: string): void;
  onRemove(ref: string): void;
}

export function SelectedModelsPane({ draft, providers, onSetDefault, onRemove }: SelectedModelsPaneProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const actions = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterRemove = useRef<number | null>(null);

  // The remove button the admin just pressed is gone after the re-render, so keyboard
  // and screen-reader users would land on <body>. Put focus on the actions button of the
  // row that took its place (or the one above it), and on the section's title when nothing is left.
  useEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const next = draft.allowed[Math.min(index, draft.allowed.length - 1)];
    const target = next !== undefined ? actions.current.get(next) : titleRef.current;
    target?.focus();
  }, [draft.allowed]);

  function remove(ref: string) {
    focusAfterRemove.current = draft.allowed.indexOf(ref);
    onRemove(ref);
  }

  return (
    <Section title={`Available to users (${draft.allowed.length})`} titleHidden titleRef={titleRef}>
      {draft.allowed.length === 0 ? (
        <EmptyState title={NONE_SELECTED_TITLE} description={NONE_SELECTED_BODY} />
      ) : <List label="Available to users">{draft.allowed.map((ref) => {
        const info = selectedInfo(ref, providers);
        const isDefault = ref === draft.default;
        const detail = [info.providerName, info.noLongerListed && NO_LONGER_LISTED, info.needsKey && NEEDS_KEY]
          .filter(Boolean).join(' · ');
        return (
          <ListRow
            key={ref}
            title={info.label}
            meta={detail}
            description={ref}
            trailing={<>
              <StatusBadge tone={isDefault ? 'info' : 'neutral'}>{isDefault ? 'Default' : 'Enabled'}</StatusBadge>
              <Menu
                trigger={
                  <IconButton
                    ref={(el) => {
                      if (el) actions.current.set(ref, el);
                      else actions.current.delete(ref);
                    }}
                    icon={MoreHorizontal}
                    label={`Actions for ${info.label}`}
                    intent="quiet"
                  />
                }
              >
                {!isDefault && <MenuItem onSelect={() => onSetDefault(ref)}>Make default</MenuItem>}
                <MenuItem tone="danger" onSelect={() => remove(ref)}>Remove model</MenuItem>
              </Menu>
            </>}
          />
        );
      })}</List>}
      {draft.allowed.length > 0 && <Text role="meta">{DEFAULT_HELP}</Text>}
    </Section>
  );
}
