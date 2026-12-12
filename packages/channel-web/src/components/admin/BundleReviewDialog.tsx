import { useEffect, useState } from 'react';
import { getSkillOrNull } from '@/lib/skills';
import { humanizeId } from '@/lib/humanize';
import { decideCatalogRequest } from '@/lib/catalog';
import { compareBundles, reconstructSkillMd, type BundleFileEntry } from '@/lib/bundle-diff';
import { BundleDiffView } from './BundleDiffView';
import type { CatalogRequest } from '@ax/skills';
import { AsyncState, ConfirmAction, FormDialog, Notice, Text } from '@project-ax/ui';

export interface BundleReviewDialogProps {
  request: CatalogRequest;
  onClose: () => void;
  onDecided: () => void;
}

/** Build a path→contents map from a request's snapshot (SKILL.md first).
 *
 * Uses a NULL-PROTOTYPE map: a submitted bundle path is untrusted and the magic
 * keys (proto/constructor/prototype) are all VALID bundle paths (lowercase + the
 * server PATH_RE accepts them) that catalog:admit promotes verbatim. On a plain
 * object map, assigning the proto magic key hits the prototype setter instead of
 * creating an own key, so `Object.keys` (used by compareBundles) would silently
 * drop that file from the review diff — admitted but never shown to the
 * reviewer. `Object.create(null)` makes every path a plain own key. */
function submittedFiles(req: CatalogRequest): Record<string, string> {
  const map = Object.create(null) as Record<string, string>;
  if (req.manifestYaml !== null && req.bodyMd !== null) {
    map['SKILL.md'] = reconstructSkillMd(req.manifestYaml, req.bodyMd);
  }
  for (const f of req.files) map[f.path] = f.contents;
  return map;
}

export function BundleReviewDialog({ request, onClose, onDecided }: BundleReviewDialogProps) {
  const isShare = request.kind === 'share' && request.manifestYaml !== null;
  const [entries, setEntries] = useState<BundleFileEntry[] | null>(isShare ? null : []);
  // loadError = the bundle couldn't be assembled for review (blocks Admit — you
  // can't admit bytes you couldn't see). A failed admit/reject call is the
  // dialog's own failure (post-review; doesn't block re-trying).
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadTick, setLoadTick] = useState(0);

  useEffect(() => {
    if (!isShare) return;
    let cancelled = false;
    void (async () => {
      try {
        // Diff the submitted bundle against the current catalog version (if any).
        const current = await getSkillOrNull(request.skillId);
        if (cancelled) return;
        // Null-prototype for the same magic-key reason as submittedFiles().
        const before = Object.create(null) as Record<string, string>;
        if (current !== null) {
          before['SKILL.md'] = reconstructSkillMd(current.manifestYaml, current.bodyMd);
          for (const f of current.files) before[f.path] = f.contents;
        }
        setEntries(compareBundles(before, submittedFiles(request)));
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [request, isShare, loadTick]);

  // Throws on failure: Approve's dialog, or Reject's confirm, says why and stays open.
  async function decide(decision: 'admit' | 'reject') {
    await decideCatalogRequest(request.requestId, decision);
    onDecided();
  }

  // Admit promotes the submitted (untrusted) bytes org-wide, so it must be
  // gated on the reviewer having actually SEEN them: only enable once this is
  // a share AND the diff loaded successfully (entries !== null) AND there was
  // no load error. Otherwise an admin could admit from the loading/error state
  // and bypass the review surface this dialog exists to enforce. A *decide*
  // error (the admit/reject call failed) does not block — the bytes were seen.
  // While a decision is in flight the dialog itself locks Approve.
  const canAdmit = isShare && entries !== null && loadError === null;

  return (
    <FormDialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      size="lg"
      // (TASK-343 / audit D10) "Review share request: linear-issues" put a wire
      // enum and a slug in the heading. Reuses TASK-334's shared humanizer,
      // which falls back to the raw id when there is nothing readable in it.
      title={`${isShare ? 'Review shared skill' : 'Review skill request'}: ${humanizeId(request.skillId)}`}
      // Untrusted: the dialog renders it as a text node, and wires it as the
      // dialog's description so AT users hear the request's own words.
      description={request.description}
      // Label only — the decision value posted to the API stays 'admit'.
      submitLabel="Approve"
      submitDisabled={!canAdmit}
      onSubmit={() => decide('admit')}
      errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
    >
      {!isShare ? (
        // (D10) This pointed at the Catalog tab, which TASK-125 REMOVED
        // from the nav — an instruction to visit a surface that no longer
        // exists. Skills → "+ Add to workspace" is where authoring lives now.
        <Notice tone="info">
          There's nothing to review yet — this request arrived without any
          skill files. You can write the skill yourself under Skills, with
          “+ Add to workspace”, then reject this request to clear it.
        </Notice>
      ) : entries === null ? (
        <AsyncState status="loading" skeleton="block" loadingLabel="Loading bundle…" />
      ) : (
        <BundleDiffView entries={entries} />
      )}

      {loadError !== null && (
        <Notice
          tone="danger"
          action={{
            label: 'Try again',
            onClick: () => {
              setLoadError(null);
              setEntries(null);
              setLoadTick((n) => n + 1);
            },
          }}
        >
          {loadError}
        </Notice>
      )}

      {/* (D10) Say how far approval reaches. "Admit" gave no clue that the
          decision is org-wide rather than about this reviewer's own
          workspace, which is the single fact a reviewer needs. */}
      {isShare && (
        <Text role="meta">
          Approving puts this skill in your organisation's catalog, where
          anyone here can install it.
        </Text>
      )}

      {/* Reject is destructive (the request leaves the queue), so it asks first. */}
      <ConfirmAction
        trigger={{ label: 'Reject', intent: 'secondary' }}
        title={`Reject ${humanizeId(request.skillId)}?`}
        description="It leaves the review queue, and nothing is added to your organisation's catalog."
        confirmLabel="Reject"
        onConfirm={() => decide('reject')}
        errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
      />
    </FormDialog>
  );
}
