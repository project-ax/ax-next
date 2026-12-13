/**
 * AudienceDialog — choose who can use an agent (TASK-1247, design §3).
 *
 * One field, like document sharing: Just me and Everyone first, then people
 * found by name. What's chosen so far shows as removable rows, and removing
 * the last person leaves Just me. "Same people as…" copies another of your
 * shared agents' lists into the draft (a copy, not a link: design §8 Q4).
 *
 * Saving depends on the change, judged against the audience as saved when
 * Save is pressed (read fresh, since another owner may have changed it):
 *  - widening (anyone new can use it) opens ShareConfirmDialog first, which
 *    names the agent's connections. Its Cancel comes back here, draft intact;
 *    a Share that lands closes both;
 *  - anything else saves straight away. Narrowing also says people may still
 *    remember what the agent told them.
 *
 * Both are package FormDialogs: they own busy, the failure Notice, closing on
 * success, Escape and the overlay while a request is pending, and focus
 * return. The confirmation is a second dialog drawn while this one stays open.
 *
 * Owners can always use the agent, so they're never offered and never listed,
 * and once there's more than one owner the "Just me" choice reads "Just its
 * owners" (the ux-designer pass).
 *
 * The state lives in the open half, which mounts each time the dialog opens,
 * so a reopen starts from what's saved. Every name goes through `personLabel`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { Button, FormDialog, IconButton, Inline, List, ListRow, Menu, MenuGroup, MenuItem, Notice, Text } from '@project-ax/ui';
import type { SharingView } from '@ax/agents';
import { getAdminAgent, listAdminAgents, type AdminAgent } from '@/lib/admin';
import {
  AUDIENCE_MEMBERS_MAX,
  addedPeople,
  draftFrom,
  isNarrowing,
  isWidening,
  sameAudience,
  sharedAgentChoices,
  toAudienceBody,
  type DraftAudience,
} from '@/lib/agent-sharing';
import { setAudience, sharingErrorMessage, type PersonMatch } from '@/lib/agent-sharing-api';
import { HttpError, logRequestFailure } from '@/lib/http';
import { SHARING_COPY, personLabel } from '@/lib/sharing-copy';
import { PeoplePicker } from './PeoplePicker';
import { ShareConfirmDialog, type ShareConfirmDialogProps } from './ShareConfirmDialog';

export interface AudienceDialogProps {
  open: boolean;
  agentId: string;
  agentName: string;
  saved: SharingView['audience'];
  /** Owners can always use it: never offered, never listed. */
  ownerIds: ReadonlySet<string>;
  onSaved: (sharing: SharingView) => void;
  onOpenConnections: () => void;
  onClose: () => void;
}

/** A failed fresh read, carrying the words already chosen for it. */
class ReadFailure extends Error {
  constructor(readonly shown: string) {
    super(shown);
    this.name = 'ReadFailure';
  }
}

const JUST_ME = 'just-me';
const EVERYONE = 'everyone';

/** A copied audience without this agent's owners. Nobody left means Just me. */
function withoutOwners(d: DraftAudience, ownerIds: ReadonlySet<string>): DraftAudience {
  if (d.kind !== 'list') return d;
  const members = d.members.filter((m) => !ownerIds.has(m.id));
  return members.length === 0 ? { kind: 'just-me' } : { kind: 'list', members };
}

export function AudienceDialog(props: AudienceDialogProps) {
  if (!props.open) return null;
  return <OpenAudienceDialog {...props} />;
}

function OpenAudienceDialog({
  agentId,
  agentName,
  saved,
  ownerIds,
  onSaved,
  onOpenConnections,
  onClose,
}: AudienceDialogProps) {
  const savedDraft = useMemo(() => draftFrom(saved), [saved]);
  const [draft, setDraft] = useState<DraftAudience>(savedDraft);
  /** What the audience was when last read: the prop, then each Save's fresh read. */
  const [baseline, setBaseline] = useState<DraftAudience>(savedDraft);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ShareConfirmDialogProps['who'] | null>(null);
  const [choices, setChoices] = useState<AdminAgent[]>([]);
  /** The agent's attached connector ids, from the read Save makes. */
  const [attachedConnectorIds, setAttachedConnectorIds] = useState<readonly string[]>([]);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // "Same people as…" is a shortcut: if the list can't be read, it just isn't
  // offered (and the failure is logged for an operator).
  useEffect(() => {
    listAdminAgents().then(
      (agents) => {
        if (live.current) setChoices(sharedAgentChoices(agents, agentId));
      },
      (e: unknown) => logRequestFailure(e, 'sharing: list agents for Same people as'),
    );
  }, [agentId]);

  const excludeIds = useMemo(() => {
    const ids = new Set(ownerIds);
    if (draft.kind === 'list') for (const m of draft.members) ids.add(m.id);
    return ids;
  }, [ownerIds, draft]);

  const edit = (next: DraftAudience) => {
    setDraft(next);
    setCopyError(null);
  };

  const pickPerson = (person: PersonMatch) => {
    const view = { id: person.id, displayName: person.displayName };
    if (draft.kind !== 'list') return edit({ kind: 'list', members: [view] });
    if (draft.members.some((m) => m.id === person.id)) return;
    edit({ kind: 'list', members: [...draft.members, view] });
  };

  const removePerson = (id: string) => {
    if (draft.kind !== 'list') return;
    const members = draft.members.filter((m) => m.id !== id);
    edit(members.length === 0 ? { kind: 'just-me' } : { kind: 'list', members });
  };

  const copyFrom = async (source: AdminAgent) => {
    setCopyError(null);
    try {
      const audience = (await getAdminAgent(source.id)).sharing?.audience;
      if (audience === undefined) throw new Error('no sharing on the source agent');
      if (live.current) edit(withoutOwners(draftFrom(audience), ownerIds));
    } catch (e) {
      logRequestFailure(e, 'sharing: read the agent to copy from');
      if (live.current) setCopyError(SHARING_COPY.picker.copyFailed(personLabel(source.displayName)));
    }
  };

  /** Writes the draft. Throws on a refusal, for the dialog it was pressed in to show. */
  const write = async () => {
    let sharing: SharingView;
    try {
      sharing = await setAudience(agentId, toAudienceBody(draft));
    } catch (e) {
      logRequestFailure(e, 'sharing: save audience');
      throw e;
    }
    if (live.current) onSaved(sharing);
  };

  // Widening is judged against the audience as saved NOW, not as the section
  // last read it: another owner may have narrowed it in another tab, and a
  // widening from there must still ask first. If that read fails, nothing is
  // written. Resolving closes the dialog; 'keep-open' leaves it under the
  // confirmation.
  const save = async (): Promise<void | 'keep-open'> => {
    let fresh: AdminAgent;
    try {
      fresh = await getAdminAgent(agentId);
    } catch (e) {
      logRequestFailure(e, 'sharing: read the audience as saved');
      throw new ReadFailure(
        e instanceof HttpError && e.status === 404
          ? SHARING_COPY.errors.notFound(agentName)
          : e instanceof HttpError && e.status === 403
            ? SHARING_COPY.errors.forbidden(agentName)
            : SHARING_COPY.errors.generic,
      );
    }
    // The server leaves `sharing` out for someone who isn't an owner (any more).
    if (fresh.sharing === undefined) {
      console.warn('[sharing: read the audience as saved] the agent came back without sharing');
      throw new ReadFailure(SHARING_COPY.errors.forbidden(agentName));
    }
    if (!live.current) return;
    const current = draftFrom(fresh.sharing.audience);
    const attached = fresh.connectorAttachments ?? [];
    // From here on "unchanged" and "narrowed" are judged against what was just read.
    setBaseline(current);
    // Someone already saved exactly this: nothing to write.
    if (sameAudience(current, draft)) {
      onSaved(fresh.sharing);
      return;
    }
    if (isWidening(current, draft)) {
      setAttachedConnectorIds(attached);
      setConfirming(
        draft.kind === 'everyone'
          ? { kind: 'everyone' }
          : { kind: 'people', added: addedPeople(current, draft) },
      );
      return 'keep-open' as const;
    }
    await write();
  };

  const atCap = draft.kind === 'list' && draft.members.length >= AUDIENCE_MEMBERS_MAX;
  const unchanged = sameAudience(baseline, draft);
  const narrowed = isNarrowing(baseline, draft);

  return (
    <>
      <FormDialog
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        size="md"
        title={SHARING_COPY.picker.title(agentName)}
        submitLabel={SHARING_COPY.picker.save}
        submitDisabled={unchanged}
        onSubmit={save}
        errorMessage={(e) => (e instanceof ReadFailure ? e.shown : sharingErrorMessage(e, agentName))}
      >
        <PeoplePicker
          label={SHARING_COPY.picker.fieldLabel}
          placeholder={SHARING_COPY.picker.placeholder}
          excludeIds={excludeIds}
          fixedOptions={[
            // Owners can always use it, so with co-owners this reads "Just its owners".
            { id: JUST_ME, label: SHARING_COPY.audience.justMe(ownerIds.size) },
            {
              id: EVERYONE,
              label: SHARING_COPY.picker.everyoneOption,
              hint: SHARING_COPY.picker.everyoneHint,
            },
          ]}
          onPickFixed={(id) => edit(id === EVERYONE ? { kind: 'everyone' } : { kind: 'just-me' })}
          onPickPerson={pickPerson}
          peopleDisabled={atCap}
        />
        {atCap && <Text role="meta">{SHARING_COPY.picker.peopleCap}</Text>}
        {choices.length > 0 && (
          <Inline justify="end">
            <Menu
              trigger={
                <Button size="sm" intent="secondary">
                  {SHARING_COPY.picker.sameAs}
                  <ChevronDown aria-hidden="true" />
                </Button>
              }
            >
              <MenuGroup>
                {choices.map((a) => (
                  <MenuItem key={a.id} onSelect={() => void copyFrom(a)}>
                    {SHARING_COPY.picker.sameAsItem(personLabel(a.displayName))}
                  </MenuItem>
                ))}
              </MenuGroup>
            </Menu>
          </Inline>
        )}
        <DraftRows
          agentName={agentName}
          draft={draft}
          onRemovePerson={removePerson}
          onRemoveEveryone={() => edit({ kind: 'just-me' })}
        />
        {copyError !== null && <Notice tone="danger">{copyError}</Notice>}
        {narrowed && <Notice tone="info">{SHARING_COPY.picker.narrowed(agentName)}</Notice>}
      </FormDialog>
      {/* Drawn after the picker, which stays open under it. A Share that lands
          closes both at once: focus goes back to what opened the picker.
          When the picker's Save returns 'keep-open' and opens this, focus lands in the confirm, not back in the picker,
          only because the confirm renders after the picker (Radix's focus-scope stack: the last one mounted wins). */}
      {confirming !== null && (
        <ShareConfirmDialog
          open
          agentId={agentId}
          agentName={agentName}
          attachedConnectorIds={attachedConnectorIds}
          who={confirming}
          onShare={async () => {
            await write();
            if (live.current) onClose();
          }}
          onRemoveConnectionsFirst={() => {
            setConfirming(null);
            onClose();
            onOpenConnections();
          }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  );
}

function DraftRows({
  agentName,
  draft,
  onRemovePerson,
  onRemoveEveryone,
}: {
  agentName: string;
  draft: DraftAudience;
  onRemovePerson: (id: string) => void;
  onRemoveEveryone: () => void;
}) {
  if (draft.kind === 'just-me') {
    return <Text role="meta">{SHARING_COPY.picker.emptyDraft(agentName)}</Text>;
  }
  // Everyone is one row of the same list, so it reads (and removes) like a person.
  const rows =
    draft.kind === 'everyone'
      ? [{ id: EVERYONE, label: SHARING_COPY.audience.everyone, hint: SHARING_COPY.picker.everyoneHint, onRemove: onRemoveEveryone }]
      : draft.members.map((m) => ({ id: m.id, label: personLabel(m.displayName), hint: undefined, onRemove: () => onRemovePerson(m.id) }));
  return (
    <List label={SHARING_COPY.picker.fieldLabel}>
      {rows.map((r) => (
        <ListRow
          key={r.id}
          title={r.label}
          {...(r.hint !== undefined ? { description: r.hint } : {})}
          trailing={
            <IconButton label={SHARING_COPY.picker.remove(r.label)} icon={X} onClick={r.onRemove} />
          }
        />
      ))}
    </List>
  );
}
