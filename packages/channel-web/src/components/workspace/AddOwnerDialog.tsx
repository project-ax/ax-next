/**
 * AddOwnerDialog — make someone an owner of an agent (TASK-1247, design §3, §7).
 *
 * Two steps in one dialog. First, find the person by name; people who already
 * own the agent are never offered. Then a plain confirmation, because owners
 * are fully trusted: they can change everything the agent does with its
 * creator's connections, and its routines run as the creator, so an owner's
 * changes also change what those routines do. The words are
 * `SHARING_COPY.owners.consequences`, shown as they are, and they're also what
 * the dialog announces. Nothing is written until the confirmation's Add
 * owner; Cancel writes nothing.
 *
 * The write is the whole owner list: every owner as the server last said them
 * (creator first), then the new person. A refusal shows inside the dialog, and
 * the list behind it stays as it was until a save's answer replaces it.
 *
 * One dialog whose props follow the step: the search is view-only (Cancel
 * alone), and the confirmation is a form whose submit is Add owner. The state
 * lives in the open half, which mounts each time the dialog opens, so a reopen
 * starts from the search. Every name goes through `personLabel`.
 */
import { useMemo, useState } from 'react';
import { FormDialog } from '@project-ax/ui';
import type { SharingView } from '@ax/agents';
import { setOwners, sharingErrorMessage, type PersonMatch } from '@/lib/agent-sharing-api';
import { logRequestFailure } from '@/lib/http';
import { SHARING_COPY, personLabel, type RoutinesRunAs } from '@/lib/sharing-copy';
import { useUser } from '@/lib/user-context';
import { PeoplePicker } from './PeoplePicker';

export interface AddOwnerDialogProps {
  open: boolean;
  agentId: string;
  agentName: string;
  /** The owners as the server last said them, creator first. */
  owners: SharingView['owners'];
  onSaved: (sharing: SharingView) => void;
  onClose: () => void;
}

export function AddOwnerDialog(props: AddOwnerDialogProps) {
  if (!props.open) return null;
  return <OpenAddOwnerDialog {...props} />;
}

function OpenAddOwnerDialog({ agentId, agentName, owners, onSaved, onClose }: AddOwnerDialogProps) {
  const me = useUser()?.id ?? null;
  const [person, setPerson] = useState<PersonMatch | null>(null);

  const ownerIds = useMemo(() => new Set(owners.map((o) => o.id)), [owners]);
  // The routines run as the creator: "you" when that's who is reading.
  const creator = owners.find((o) => o.creator);
  const routinesRunAs: RoutinesRunAs =
    creator !== undefined && creator.id === me
      ? { kind: 'you' }
      : { kind: 'name', name: personLabel(creator?.displayName) };

  // Step 1, the search, is view-only; step 2, the confirmation, is a form whose submit writes.
  const step =
    person === null
      ? { title: SHARING_COPY.owners.addTitle(agentName), closeLabel: SHARING_COPY.owners.cancel }
      : {
          title: SHARING_COPY.owners.confirmTitle(personLabel(person.displayName), agentName),
          // What the confirmation says, and what it announces.
          description: SHARING_COPY.owners.consequences(agentName, routinesRunAs),
          submitLabel: SHARING_COPY.owners.confirm,
          onSubmit: async () => {
            try {
              onSaved(await setOwners(agentId, [...owners.map((o) => o.id), person.id]));
            } catch (e) {
              logRequestFailure(e, 'sharing: add owner');
              throw e;
            }
          },
          errorMessage: (e: unknown) => sharingErrorMessage(e, agentName),
        };

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      size="md"
      {...step}
    >
      {person === null && (
        <PeoplePicker
          label={SHARING_COPY.owners.fieldLabel}
          placeholder={SHARING_COPY.owners.placeholder}
          excludeIds={ownerIds}
          onPickPerson={setPerson}
        />
      )}
    </FormDialog>
  );
}
