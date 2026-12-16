/**
 * AuthProvidersTab — admin OAuth identity provider CRUD.
 *
 * Lists `auth_providers` rows from `@ax/auth-better`, lets an admin add /
 * toggle / remove Google and GitHub identity providers.
 * Each mutation triggers `auth:providers-changed` server-side and the
 * better-auth handler hot-reloads — no kernel restart needed (I10).
 */
import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { AsyncState, Button as AxButton, ConfirmAction, IconButton, List, ListPage, ListRow, Menu, MenuItem, Notice, Switch, Text } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import {
  listAuthProviders,
  setAuthProviderEnabled,
  deleteAuthProvider,
  type AuthProviderEntry,
  type AuthProviderKind,
} from '@/lib/auth-providers';
import { AddProviderForm } from './AddProviderForm';
import { useAdminPage } from './admin-page';

const KIND_LABEL: Record<AuthProviderKind, string> = {
  google: 'Google',
  github: 'GitHub',
};

/**
 * Google and GitHub are the only kinds the server signs anyone in with. The
 * list can still hold another (a leftover `oidc` row, TASK-1116): the server
 * skips it at sign-in whatever its switch says, refuses to toggle it, and
 * still lets it be removed.
 */
function isWiredKind(kind: string): kind is AuthProviderKind {
  return Object.hasOwn(KIND_LABEL, kind);
}

/** An unknown kind shows as stored. */
function labelFor(kind: string): string {
  return isWiredKind(kind) ? KIND_LABEL[kind] : kind;
}

export function AuthProvidersTab() {
  const [providers, setProviders] = useState<AuthProviderEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Switch changes still out, kind → the value being set. The state renders `busy`; the refs are what the guard and
  // the double-press check read, so two presses before React re-renders still see each other. `providersRef` is the
  // list the guard reads: a landed change writes it at once, and so does the newest re-read (`readSeq` drops an
  // older one that comes back late). A kind stays in `inFlight` until its re-read is back, so the guard can see the
  // same switch-off both in the list and in flight; it reads them as one state, never as a sum.
  const [toggling, setToggling] = useState<ReadonlyMap<string, boolean>>(new Map());
  const inFlight = useRef(new Map<string, boolean>());
  const providersRef = useRef<AuthProviderEntry[]>([]);
  const readSeq = useRef(0);
  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Providers awaiting confirmation (null = no dialog). Styled-confirm pattern
  // (TASK-117: project-wide styled Dialog) — no OS `window.confirm`.
  // `pendingDisable` is the last-enabled-provider lockout guard (TASK-342/D5).
  const [pendingDisable, setPendingDisable] = useState<AuthProviderEntry | null>(
    null,
  );
  const [pendingDelete, setPendingDelete] = useState<AuthProviderEntry | null>(
    null,
  );
  const addRef = useRef<HTMLButtonElement>(null);

  const fetchProviders = async () => {
    // Only the newest read applies: an older one can come back last with a list from before a change that landed.
    const seq = ++readSeq.current;
    setLoading(true);
    try {
      const list = await listAuthProviders();
      if (seq !== readSeq.current) return;
      providersRef.current = list;
      setProviders(list);
      setLoadError(null);
    } catch (err) {
      if (seq !== readSeq.current) return;
      // The detail belongs in the console, not in a banner an admin has to
      // read past to find the Try again button.
      console.warn('[auth-providers] could not load sign-in methods', err);
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === readSeq.current) setLoading(false);
    }
  };

  /** Writes a change that has landed into the list, so a re-read that fails can't leave the guard on the old one. */
  const applyLanded = (next: AuthProviderEntry[]) => {
    providersRef.current = next;
    setProviders(next);
  };

  useEffect(() => {
    void fetchProviders();
  }, []);

  /**
   * (TASK-342 / audit D5) Disabling the last enabled provider locks EVERY user
   * out of this deployment, including the admin doing it — there is no other
   * way in, and no way back through the UI once you are out. It used to be one
   * unremarkable click on a toggle that looked exactly like the other toggles.
   *
   * So the last one asks first. Any other toggle still flips immediately: a
   * confirmation on every switch would train people to click through this one.
   *
   * Only Google and GitHub count. A leftover row of another kind signs nobody
   * in, enabled or not, so counting it hid this warning on the real last
   * method (TASK-1116).
   *
   * A switch-off still in flight counts as off. The list isn't re-read until a change lands, so two quick
   * switch-offs both saw two methods on, and neither asked (S6b-2). A method is a way in only if the list says it
   * is on AND no switch-off for it is out; a switch-on still out isn't one yet. A change that fails, or that the
   * re-read shows didn't stick, leaves `inFlight` and counts as the list says. `<= 1`, so a count that ever comes
   * up short asks rather than skips.
   */
  const isLastEnabled = (p: AuthProviderEntry): boolean => {
    const waysIn = providersRef.current.filter(
      (x) => isWiredKind(x.kind) && x.enabled && inFlight.current.get(x.kind) !== false,
    ).length;
    return p.enabled && isWiredKind(p.kind) && waysIn <= 1;
  };

  const markToggling = (kind: string, value: boolean | null) => {
    if (value === null) inFlight.current.delete(kind);
    else inFlight.current.set(kind, value);
    setToggling(new Map(inFlight.current));
  };

  const applyToggle = async (p: AuthProviderEntry) => {
    setActionError(null);
    const value = !p.enabled;
    markToggling(p.kind, value);
    try {
      await setAuthProviderEnabled(p.kind, value);
      // A re-read that fails keeps this list (and shows its own error).
      applyLanded(providersRef.current.map((x) => (x.kind === p.kind ? { ...x, enabled: value } : x)));
      await fetchProviders();
    } catch (err) {
      console.warn('[auth-providers] could not change that sign-in method', err);
      setActionError('We couldn’t change that sign-in method. Give it another try in a moment.');
    } finally {
      // After the re-read: the list already says what this change did, so it stops counting here.
      markToggling(p.kind, null);
    }
  };

  const handleToggle = async (p: AuthProviderEntry) => {
    // The switch is busy, but a press can land before it re-renders.
    if (inFlight.current.has(p.kind)) return;
    if (isLastEnabled(p)) {
      setPendingDisable(p);
      return;
    }
    await applyToggle(p);
  };

  const confirmDisable = async () => {
    if (!pendingDisable) return;
    // applyToggle reports its own failure on the page, so the dialog always closes.
    await applyToggle(pendingDisable);
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setActionError(null);
    const { kind } = pendingDelete;
    await deleteAuthProvider(kind);
    applyLanded(providersRef.current.filter((x) => x.kind !== kind));
    await fetchProviders();
    // The provider's row is gone with it; park focus on the page's primary action.
    focusAfterRemoval(() => addRef.current);
  };

  return (
    <ListPage
      {...useAdminPage('auth-providers')}
      primaryAction={<AxButton intent="primary" ref={addRef} onClick={() => setAdding(true)}>Add provider</AxButton>}
    >
      {loading && <AsyncState status="loading" skeleton="rows" loadingLabel="Loading providers…" />}

      {/* The raw message went to the console with TASK-342; the button says "Try again", the label the audit and
          the track's copy spec settle on (TASK-341 introduced the same pair in ModelConfigTab). */}
      {loadError && (
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel="Loading providers…"
          error={{ message: 'We couldn’t load your sign-in methods.', onRetry: () => void fetchProviders() }}
        />
      )}

      {actionError && (
        <Notice tone="danger">{actionError}</Notice>
      )}

      {!loading && !loadError && providers.length === 0 && !adding && (
        <AsyncState
          status="empty"
          skeleton="rows"
          loadingLabel="Loading providers…"
          empty={{
            title: 'No identity providers configured',
            description: 'Add one to let users sign in with Google or GitHub.',
          }}
        />
      )}

      {providers.length > 0 && <List label="Sign-in methods">
        {providers.map((p, i) => {
          const wired = isWiredKind(p.kind);
          // A leftover kind shows as off whatever its stored flag says:
          // nobody signs in through it, so it must never look like a way in.
          const on = wired && p.enabled;
          const hintId = `auth-provider-unsupported-${i}`;
          return (
            <ListRow
              key={p.kind}
              title={labelFor(p.kind)}
              {...(wired ? {} : { meta: <Text role="meta" inline id={hintId}>No longer supported, so it does nothing. You can remove it.</Text> })}
              // Under the row, not its description: a description is clamped to two lines, and a Client ID is one
              // long run an admin must be able to read whole, on a phone too (S6-walk). It wraps anywhere instead.
              below={<Text role="meta" wrap="words">{`Client ID: ${p.clientId}`}</Text>}
              trailing={<>
                {/* (D5) Was a hand-rolled switch — two divs and a translate. The
                    primitive is installed and brings its own keyboard handling.
                    A leftover kind's switch is off and disabled: the server
                    skips it at sign-in and refuses to toggle it. The flip is the
                    save, so the switch is busy while its change is out. */}
                <Switch
                  label={`${on ? 'Disable' : 'Enable'} ${labelFor(p.kind)}`}
                  hideLabel
                  checked={on}
                  disabled={!wired}
                  busy={toggling.has(p.kind)}
                  aria-describedby={wired ? undefined : hintId}
                  onChange={() => void handleToggle(p)}
                />
                <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${labelFor(p.kind)}`} intent="quiet" />}>
                  <MenuItem tone="danger" onSelect={() => setPendingDelete(p)}>{`Remove ${labelFor(p.kind)}`}</MenuItem>
                </Menu>
              </>}
            />
          );
        })}
      </List>}

      {adding ? (
        <AddProviderForm
          onSaved={() => {
            setAdding(false);
            void fetchProviders();
          }}
          onCancel={() => setAdding(false)}
        />
      ) : null}

      {/* (D5) The last sign-in method asks before it goes. Nothing else on this
          page can lock every user, including this admin, out of the product. */}
      <ConfirmAction
        open={pendingDisable !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDisable(null);
        }}
        title="Turn off the only way to sign in?"
        description={`${labelFor(pendingDisable?.kind ?? '')} is the only sign-in method still switched on. Turning it off will lock everyone out — including you, and including this page. Add another method first if you can.`}
        confirmLabel="Turn it off anyway"
        onConfirm={confirmDisable}
      />

      <ConfirmAction
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
        title="Remove provider?"
        description={`Remove the ${labelFor(pendingDelete?.kind ?? '')} identity provider? Users will no longer be able to sign in with it.`}
        confirmLabel="Remove"
        errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
        onConfirm={confirmDelete}
      />
    </ListPage>
  );
}
