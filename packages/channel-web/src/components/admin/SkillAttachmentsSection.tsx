import { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2, Plus } from 'lucide-react';
import { listSkills, listUserSkills } from '@/lib/skills';
import { humanizeId } from '@/lib/humanize';
import { patchAgentSkillAttachments } from '@/lib/admin';
import type { SkillSummary } from '@ax/skills';
import { afterDialogCloses } from '@/lib/focus-after-removal';
import { focusFirst, type FocusTarget } from '@/lib/focus-when-ready';
import { useLeaveGuard } from '@/lib/leave-guard';
import {
  Button,
  Card,
  Combobox,
  IconButton,
  Inline,
  List,
  ListRow,
  Notice,
  SaveBar,
  Section,
  Stack,
  Text,
  toast,
} from '@project-ax/ui';

interface Attachment {
  skillId: string;
  credentialBindings: Record<string, string>;
}

interface Props {
  agentId: string;
  initialAttachments: Attachment[];
  /**
   * Admins pick from the workspace catalog (`/admin/skills`); a non-admin can't
   * reach that, so they pick from THEIR OWN user-scoped skills (`/settings/skills`).
   * The server's owner-scoped attachment guard rejects any skill that would pull
   * in a workspace/shared connector either way.
   */
  isAdmin: boolean;
  onSaved?: (attachments: Attachment[]) => void;
}

// TASK-100 — a skill declares no credential slots, so an attachment carries no
// credential bindings (the per-slot buildBindings/refForDestination helper was
// removed). A skill's reach is its connectors, configured under the Connectors
// tab.

export function SkillAttachmentsSection({
  agentId,
  initialAttachments,
  isAdmin,
  onSaved,
}: Props) {
  const [attachments, setAttachments] = useState<Attachment[]>(initialAttachments);
  const [allSkills, setAllSkills] = useState<SkillSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [readTick, setReadTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  // What the list held when it was loaded or last saved: what Discard puts back, and what "changed" compares to.
  const [baseline, setBaseline] = useState<Attachment[]>(initialAttachments);
  const attachRef = useRef<HTMLButtonElement>(null);
  const dirty =
    attachments.length !== baseline.length ||
    attachments.some((a, i) => a.skillId !== baseline[i]?.skillId);
  // Leaving the page with attachments unsaved, or while they save, asks first: they used to be dropped silently.
  useLeaveGuard(dirty || saving);

  useEffect(() => {
    setReadError(null);
    void (async () => {
      try {
        const skills = isAdmin ? await listSkills() : await listUserSkills();
        setAllSkills(skills);
      } catch (err) {
        setReadError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [isAdmin, readTick]);

  const skillById = useMemo(
    () => new Map(allSkills.map((s) => [s.id, s])),
    [allSkills],
  );
  const attachedIds = useMemo(
    () => new Set(attachments.map((a) => a.skillId)),
    [attachments],
  );
  const availableToAttach = allSkills.filter((s) => !attachedIds.has(s.id));

  // The Attach button, or (when it isn't on the page) a row's Detach, found by its name as a value.
  const attachButton: FocusTarget = () => attachRef.current;
  const detachButton = (skillId: string): FocusTarget => (root) =>
    Array.from(root.querySelectorAll<HTMLElement>('button')).find(
      (b) => b.getAttribute('aria-label') === `Detach ${skillId}`,
    ) ?? null;

  function attachSkill(skillId: string) {
    setAttachments([...attachments, { skillId, credentialBindings: {} }]);
    setPicking(false);
    // The picker's popover returns focus to its trigger, which has just left; once that has run, put it on
    // "Attach skill", or on the new row's Detach when there is nothing left to attach.
    afterDialogCloses(() => focusFirst([attachButton, detachButton(skillId)]));
  }

  function cancelPicking() {
    setPicking(false);
    afterDialogCloses(() => focusFirst([attachButton]));
  }

  function detach(skillId: string) {
    const at = attachments.findIndex((a) => a.skillId === skillId);
    const next = attachments[at + 1] ?? attachments[at - 1];
    setAttachments(attachments.filter((a) => a.skillId !== skillId));
    afterDialogCloses(() =>
      focusFirst([...(next ? [detachButton(next.skillId)] : []), attachButton]),
    );
  }

  function discard() {
    setAttachments(baseline);
    setError(null);
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Guard: if any attachment is missing skill metadata, abort rather than
      // emitting credentialBindings: {} which would silently erase prior bindings.
      const missingIds = attachments
        .filter((a) => !skillById.has(a.skillId))
        .map((a) => a.skillId);
      if (missingIds.length > 0) {
        // (D9) "Cannot save: missing skill metadata for x,y" names our own
        // internal shortfall and leaves the reader with no move. The ids go to
        // the console; the message says what to do.
        console.warn('[skill-attachments] missing skill metadata for', missingIds);
        setError(
          missingIds.length === 1
            ? `We couldn’t load the details for “${humanizeId(missingIds[0]!)}”, so we can’t save yet. Remove it from the list and try again.`
            : 'We couldn’t load the details for some of these skills, so we can’t save yet. Remove the ones that show only an id, and try again.',
        );
        setSaving(false);
        return;
      }
      // TASK-100 — a skill declares no credential slots (its reach is the
      // connectors it references), so an attachment carries no credential
      // bindings; the agent attaches the skill's instruction body only.
      const withBindings = attachments.map((a) => ({
        ...a,
        credentialBindings: {} as Record<string, string>,
      }));
      await patchAgentSkillAttachments(agentId, withBindings);
      setBaseline(withBindings);
      toast.show({ title: 'Skills saved' });
      onSaved?.(withBindings);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Skills">
      <Card>
        <Stack gap="md">
          {readError && (
            <Notice tone="danger" action={{ label: 'Try again', onClick: () => setReadTick((n) => n + 1) }}>
              {readError}
            </Notice>
          )}
          {error && <Notice tone="danger">{error}</Notice>}

          {/* (TASK-343 / audit D9) "No skills attached." states a fact and teaches
              nothing — least of all to the reader most likely to see it, who has
              never attached one and does not know what it would do. */}
          {attachments.length === 0 && (
            <Text role="meta">
              No skills attached. Attaching a skill teaches this agent a specific
              job — how to file a ticket, or read your calendar — and it can use it
              from then on.
            </Text>
          )}

          {attachments.length > 0 && (
            <List label="Attached skills">
              {attachments.map((a) => {
                const skill = skillById.get(a.skillId);
                return (
                  <ListRow
                    key={a.skillId}
                    title={humanizeId(a.skillId)}
                    description={skill ? skill.description : a.skillId}
                    trailing={
                      <IconButton
                        icon={Trash2}
                        label={`Detach ${a.skillId}`}
                        intent="quiet"
                        size="sm"
                        onClick={() => detach(a.skillId)}
                      />
                    }
                  />
                );
              })}
            </List>
          )}

          {!picking ? (
            availableToAttach.length > 0 && (
              <Inline gap="sm">
                <Button intent="secondary" size="sm" icon={Plus} ref={attachRef} onClick={() => setPicking(true)}>
                  Attach skill
                </Button>
              </Inline>
            )
          ) : (
            <Inline gap="sm" align="end">
              {/* A Combobox, not a native select: it acts only on an explicit pick (click or Enter), so arrowing
                  through the skills never attaches the first one on the way. */}
              <Combobox
                label="Skill to attach"
                hideLabel
                value={null}
                placeholder="Pick a skill…"
                searchLabel="Search skills"
                emptyText="No skill matches."
                onChange={attachSkill}
                options={availableToAttach.map((s) => ({ value: s.id, label: s.id }))}
              />
              <Button intent="quiet" size="sm" onClick={cancelPicking}>
                Cancel
              </Button>
            </Inline>
          )}
        </Stack>
      </Card>
      {/* Discard can take away the row focus came from (a Detach): "Attach skill" is where it lands then. */}
      <SaveBar dirty={dirty} onSave={() => void save()} busy={saving} onDiscard={discard} fallbackFocus={() => attachRef.current} />
    </Section>
  );
}
