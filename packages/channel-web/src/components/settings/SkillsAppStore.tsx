/**
 * SkillsAppStore — the Settings "Skills" surface as an app-store (TASK-126,
 * settings-unified epic, design card 3). Replaced the flat "My Skills" list
 * (formerly UserSkillsPanelBody, deleted in TASK-138) with two shelves:
 *
 *   INSTALLED (n)                      — skills active on the CURRENT agent:
 *                                        🏢 admin defaults + agent-global +
 *                                        the user's own user-scoped attachments.
 *                                        Per-row Remove (only removable / user
 *                                        source). Your own PRIVATE skills also
 *                                        get Edit / Delete / Submit-to-workspace.
 *   NOT INSTALLED · available (n)      — the workspace's vetted GLOBAL catalog
 *                                        NOT yet installed on this agent.
 *                                        Searchable. Per-row Install (with a
 *                                        capability-consent card). THIS SHELF IS
 *                                        THE OLD CATALOG (invariant #4: the
 *                                        catalog renders in exactly one place).
 *
 * Admin curation folds inline (gated on `isAdmin`), absorbing the logic of the
 * former standalone Catalog / Awaiting-review admin tabs — there is NO separate
 * Catalog / Awaiting-review nav surface anymore (TASK-125 dropped the nav; their
 * components were deleted in TASK-138):
 *   - per NOT-INSTALLED row: ⚙ set-as-default · remove-from-workspace · edit
 *   - section: "+ Add to workspace" · "Awaiting review (n)" approve/reject
 *
 * INSTALLED is per-(user, agent) — exactly the existing `/api/chat/connections/
 * :agentId` union (source: default|agent|user + removable). An agent selector
 * (like ConnectorsTab's allowed-sites switcher) scopes both shelves.
 *
 * SECURITY: the access gate is entirely server-side — every /admin/* curation
 * route is role-gated regardless of what this shell shows (`isAdmin` here is UX
 * convenience). Self-install posts to the server-forced, catalog-validated
 * attach route. Untrusted skill text (id / description / connector ids) renders
 * through React text nodes (auto-escaped) — never raw HTML.
 *
 * shadcn primitives + semantic tokens only (invariant #6).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AsyncState, Button as AxButton, ConfirmAction, EmptyState, IconButton, List, ListPage, ListRow, Menu, MenuGroup, MenuItem, Notice, Section, Select, Stack, StatusBadge, Tabs, Text, TextField } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { MoreHorizontal, Plus, Search } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { listChatAgents, type ChatAgentSummary } from '@/lib/agents';
import {
  attachConnectionSkill,
  getConnections,
  detachConnectionSkill,
  listCatalogSkills,
  type ConnectionSkill,
  type CatalogSkillListing,
} from '@/lib/connections';
import {
  listUserSkills,
  listAuthoredSkills,
  getUserSkill,
  createUserSkill,
  updateUserSkill,
  deleteUserSkill,
  shareUserSkill,
  adoptAuthoredSkill,
  deleteAuthoredSkill,
} from '@/lib/user-skills';
import {
  setSkillDefaultAttached,
  deleteSkill as deleteCatalogSkill,
} from '@/lib/skills';
import { listAdminAgents, patchAgentSkillAttachments } from '@/lib/admin';
import type { SkillSummary, AuthoredSkillListing } from '@ax/skills';
import { SkillForm } from './SkillForm';
import { useAdminPage } from '@/components/admin/admin-page';
import { DialogDescription } from '@/components/ui/dialog';
import { humanizeId } from '@/lib/humanize';
import type { SkillEditorApi } from '@/components/admin/SkillEditor';
import { SkillInstallConsentDialog } from './SkillInstallConsentDialog';
import { AwaitingReviewSection } from './AwaitingReviewSection';

/** Stable user-route api for the SkillEditor (own private skills). */
const userSkillsApi: SkillEditorApi = {
  getSkill: getUserSkill,
  upsertSkill: createUserSkill,
  updateSkill: updateUserSkill,
};

type EditorTarget =
  | { mode: 'create-user' }
  | { mode: 'edit-user'; skillId: string }
  | { mode: 'create-admin' }
  | { mode: 'edit-admin'; skillId: string };

export function SkillsAppStore({ isAdmin, agentId: fixedAgentId, agentName }: { isAdmin: boolean; agentId?: string; agentName?: string }) {
  const [tab, setTab] = useState('installed');
  const page = useAdminPage('skills');
  // The page's primary action (or, in an agent's settings, the tabs' action): where focus parks after a removal.
  const createRef = useRef<HTMLButtonElement>(null);
  const currentAgent = useRef(fixedAgentId ?? '');
  const scopedApi = useMemo<SkillEditorApi>(() => ({
    ...userSkillsApi,
    upsertSkill: async (md, opts) => {
      const out = await createUserSkill(md, opts);
      if (fixedAgentId) await attachConnectionSkill(fixedAgentId, out.skillId);
      return out;
    },
  }), [fixedAgentId]);
  // Agent selector (the app-store is per-agent). `agentsLoaded` distinguishes
  // "still fetching the agent list" from "fetched, and there are none" so a
  // zero-agent account doesn't get stuck on a permanent INSTALLED spinner.
  const [agents, setAgents] = useState<ChatAgentSummary[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentId, setAgentId] = useState<string>(fixedAgentId ?? '');

  const [installed, setInstalled] = useState<ConnectionSkill[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogSkillListing[] | null>(null);
  // The user's own private skill DEFINITIONS (a side-lookup so an installed
  // user-source row can expose Edit / Delete / Submit). Keyed by id.
  const [ownSkills, setOwnSkills] = useState<Map<string, SkillSummary>>(new Map());
  const [authored, setAuthored] = useState<AuthoredSkillListing[]>([]);
  // A failed WRITE (install, delete, submit …) and a failed READ (agents,
  // installed, catalog) are different things: the read has a Try again.
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [retryingReads, setRetryingReads] = useState(false);
  const [search, setSearch] = useState('');

  // Dialog / confirmation state.
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ skillId: string; scope: 'user' | 'workspace' } | null>(null);
  const [pendingShare, setPendingShare] = useState<string | null>(null);
  const [shareResult, setShareResult] = useState<{ kind: 'submitted' | 'pending'; skillId: string } | null>(null);
  const [installing, setInstalling] = useState<CatalogSkillListing | null>(null);
  // The authored draft currently being adopted (its `agentId/skillId` key), so
  // its Edit button shows an in-flight state and can't be double-clicked.
  const [adopting, setAdopting] = useState<string | null>(null);
  // The authored draft awaiting delete confirmation, and the one whose delete is
  // in flight (its `agentId/skillId` key) — mirrors pendingDelete / adopting.
  const [pendingDismiss, setPendingDismiss] = useState<AuthoredSkillListing | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  // The skills whose workspace-default change is out (the request and the re-read), so their menu triggers show busy.
  // A set: two changes can overlap, and the first to finish must not clear the other's busy state.
  const [defaulting, setDefaulting] = useState<ReadonlySet<string>>(new Set());

  // ---- data loads -------------------------------------------------------

  const refreshInstalled = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const r = await getConnections(id);
      if (currentAgent.current === id) setInstalled(r.skills);
    } catch (err) {
      if (currentAgent.current === id) {
        setReadError(err instanceof Error ? err.message : String(err));
        setInstalled([]);
      }
    }
  }, []);

  const refreshCatalog = useCallback(async () => {
    try {
      setCatalog(await listCatalogSkills());
    } catch (err) {
      setReadError(err instanceof Error ? err.message : String(err));
      setCatalog([]);
    }
  }, []);

  const refreshOwn = useCallback(async () => {
    // Soft surfaces — a failure here must not blank the shelves.
    try {
      const items = await listUserSkills();
      setOwnSkills(new Map(items.filter((s) => s.scope === 'user').map((s) => [s.id, s])));
    } catch {
      setOwnSkills(new Map());
    }
    try {
      setAuthored(await listAuthoredSkills());
    } catch {
      setAuthored([]);
    }
  }, []);

  const loadAgents = useCallback((isCancelled: () => boolean) => {
    return listChatAgents()
      .then((a) => {
        if (isCancelled()) return;
        setAgents(a);
        setAgentsLoaded(true);
        // Keep a selection already made; a retry after a failed first read has none yet.
        if (a[0]) setAgentId((prev) => prev || a[0]!.agentId);
      })
      .catch((e: unknown) => {
        if (!isCancelled()) {
          setAgentsLoaded(true);
          setReadError(e instanceof Error ? e.message : String(e));
        }
      });
  }, []);

  // Load the agent list once; default to the first agent.
  useEffect(() => {
    let cancelled = false;
    if (fixedAgentId) {
      setAgentsLoaded(true);
      void refreshCatalog(); void refreshOwn();
      return () => { cancelled = true; };
    }
    void loadAgents(() => cancelled);
    void refreshCatalog();
    void refreshOwn();
    return () => {
      cancelled = true;
    };
  }, [fixedAgentId, loadAgents, refreshCatalog, refreshOwn]);

  // (Re)load installed whenever the selected agent changes.
  useEffect(() => {
    currentAgent.current = agentId;
    setInstalled(null);
    setInstalling(null); setEditor(null);
    void refreshInstalled(agentId);
  }, [agentId, refreshInstalled]);

  useEffect(() => {
    if (fixedAgentId) setAgentId(fixedAgentId);
  }, [fixedAgentId]);

  /** Try again for a failed read: re-run every read the tab depends on. */
  const retryReads = (): void => {
    setReadError(null);
    setRetryingReads(true);
    setInstalled(null);
    setCatalog(null);
    // With no agent chosen yet (the first agent read failed) the installed read
    // happens in the [agentId] effect once loadAgents picks one.
    const reads: Array<Promise<unknown>> = [refreshCatalog(), refreshInstalled(agentId)];
    if (!fixedAgentId) reads.push(loadAgents(() => false));
    void Promise.all(reads).finally(() => setRetryingReads(false));
  };

  // ---- derived ----------------------------------------------------------

  const installedIds = useMemo(
    () => new Set((installed ?? []).map((s) => s.skillId)),
    [installed],
  );

  // OWN-NOT-IN-CONNECTIONS = user-owned skills (created or adopted) that are not
  // already surfaced by the connections union. These have no explicit attachment and
  // are not default-attached via the connections response, so without this they
  // would become invisible after the editor closes. Shown in the Installed section
  // so the user can edit or delete them.
  const ownNotInstalled = useMemo(
    () => [...ownSkills.values()].filter((s) => !installedIds.has(s.id)),
    [ownSkills, installedIds],
  );

  // NOT-INSTALLED = catalog minus what's already installed on this agent, then
  // filtered by the search box (id or description).
  const notInstalled = useMemo(() => {
    const q = search.trim().toLowerCase();
    const available = new Map((catalog ?? []).map((c) => [c.skillId, c]));
    if (fixedAgentId) for (const skill of ownSkills.values()) available.set(skill.id, { skillId: skill.id, description: skill.description, defaultAttached: skill.defaultAttached, connectors: skill.connectors });
    return [...available.values()]
      .filter((c) => !installedIds.has(c.skillId))
      .filter(
        (c) =>
          q.length === 0 ||
          c.skillId.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q),
      );
  }, [catalog, installedIds, search, fixedAgentId, ownSkills]);

  // ---- actions ----------------------------------------------------------

  async function handleRemove(skillId: string): Promise<void> {
    try {
      await detachConnectionSkill(agentId, skillId);
      await refreshInstalled(agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(skillId: string, scope: 'user' | 'workspace'): Promise<void> {
    // A failure is shown inside the confirmation and leaves the skill listed.
    if (scope === 'user') {
      await deleteUserSkill(skillId);
    } else {
      await deleteCatalogSkill(skillId);
    }
    await Promise.all([refreshInstalled(agentId), refreshCatalog(), refreshOwn()]);
    // The row that opened the confirmation is gone; park focus on the page's primary action.
    focusAfterRemoval(() => createRef.current);
  }

  async function handleShare(skillId: string): Promise<void> {
    // A failure is shown inside the confirmation (the dialog stays open, and Submit retries).
    const out = await shareUserSkill(skillId);
    setPendingShare(null);
    setShareResult({ kind: out.created ? 'submitted' : 'pending', skillId });
  }

  async function handleSetDefault(skillId: string, next: boolean): Promise<void> {
    setError(null);
    setDefaulting((d) => new Set(d).add(skillId));
    try {
      await setSkillDefaultAttached(skillId, next);
      await Promise.all([refreshCatalog(), refreshInstalled(agentId)]);
      // A row that moved shelves took its menu trigger with it; park focus on the page's primary action. A row that
      // stayed keeps focus (this waits for the trigger to leave, and gives up after a few seconds).
      focusAfterRemoval(() => createRef.current);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDefaulting((d) => {
        const rest = new Set(d);
        rest.delete(skillId);
        return rest;
      });
    }
  }

  /**
   * Admin: detach a skill the admin attached to THIS agent (an 'agent'-source
   * installed row). We must read the agent's REAL `skillAttachments` — NOT the
   * connections union, which collapses an agent-attachment under a colliding
   * user-attachment (precedence user > agent), so reconstructing from the union
   * would silently drop hidden agent rows. Read the truth, drop just the target
   * (preserving every other attachment's credentialBindings), and PATCH the rest.
   */
  async function handleRemoveAgentSkill(skillId: string): Promise<void> {
    try {
      const agent = (await listAdminAgents()).find((a) => a.id === agentId);
      if (!agent) {
        setError(`Agent ${agentId} is no longer available.`);
        return;
      }
      const remaining = agent.skillAttachments.filter((att) => att.skillId !== skillId);
      await patchAgentSkillAttachments(agentId, remaining);
      await refreshInstalled(agentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Adopt-&-edit (TASK-134): copy an agent-authored draft into the user's own
   * editable user-scoped skill, then open the form-first editor on the copy. The
   * server copies manifest + body + extra files and marks the draft adopted (so
   * it drops off the authored list on the next refresh). On success we refresh
   * and open `edit-user` on the returned skill id; on failure (e.g. the draft is
   * no longer adoptable) we surface the error and leave the list as-is.
   */
  async function handleAdopt(a: AuthoredSkillListing): Promise<void> {
    const key = `${a.agentId}/${a.skillId}`;
    setAdopting(key);
    setError(null);
    try {
      const out = await adoptAuthoredSkill(a.agentId, a.skillId);
      if (fixedAgentId) await attachConnectionSkill(fixedAgentId, out.skillId);
      await refreshInstalled(agentId);
      // The copy now lives in the user's own skills; refresh both the authored
      // list (the draft drops off) and the installed/own surfaces, then open the
      // editor on the adopted copy for further editing.
      await refreshOwn();
      setEditor({ mode: 'edit-user', skillId: out.skillId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdopting(null);
    }
  }

  /**
   * Delete an agent-authored draft (the authored shelf's Delete button). Unlike
   * Adopt (which copies the draft into an editable user skill), this just removes
   * the draft outright. There's no tombstone — if the agent re-authors the same
   * id later it can re-appear. On success we drop it from the local list and
   * refresh `own`; on failure we surface the error.
   */
  async function handleDismiss(a: AuthoredSkillListing): Promise<void> {
    const key = `${a.agentId}/${a.skillId}`;
    setDismissing(key);
    try {
      await deleteAuthoredSkill(a.agentId, a.skillId);
      await refreshOwn();
      // The draft's row is gone; park focus on the page's primary action.
      focusAfterRemoval(() => createRef.current);
    } finally {
      setDismissing(null);
    }
  }

  function editorApiFor(target: EditorTarget): SkillEditorApi | undefined {
    // The admin variant uses the SkillEditor's default (admin /admin/skills*)
    // api; the user variant injects the /settings/skills* api.
    return target.mode === 'create-user' || target.mode === 'edit-user'
      ? scopedApi
      : undefined;
  }

  async function onEditorSaved(): Promise<void> {
    setEditor(null);
    await Promise.all([refreshInstalled(agentId), refreshCatalog(), refreshOwn()]);
  }

  // ---- render -----------------------------------------------------------

  const visibleAuthored = authored.filter((a) => !fixedAgentId || a.agentId === fixedAgentId);
  const installedCount = (installed?.length ?? 0) + ownNotInstalled.length;
  const notInstalledCount = notInstalled.length;
  const hasPendingAuthored = visibleAuthored.some((a) => a.status !== 'active');

  // The three things a person can do to a skill they own. Called as a function (not rendered), so a Menu sees its items.
  // The global page's rows used to open a sheet that showed the whole description; the row clamps it to two lines, so
  // the full text sits in the row's own expand (a text node, under the clamp). The agent page never showed more.
  const fullDescription = (d: string) => (fixedAgentId ? {} : { expandable: { content: <Text wrap="words">{d}</Text> } });

  const ownItems = (skillId: string) => (
    <>
      <MenuItem onSelect={() => setEditor({ mode: 'edit-user', skillId })}>Edit skill</MenuItem>
      <MenuItem onSelect={() => { setShareResult(null); setPendingShare(skillId); }}>Submit to workspace</MenuItem>
      <MenuItem tone="danger" onSelect={() => setPendingDelete({ skillId, scope: 'user' })}>Delete skill</MenuItem>
    </>
  );

  function renderAuthored(rows: AuthoredSkillListing[]) {
    return rows.length > 0 && (
            <Section
              title="Authored by your agents"
              description="Skills your agents drafted. Edit one to make an editable copy you own."
            >
              <List label="Authored by your agents">
                {rows.map((a) => {
                  const key = `${a.agentId}/${a.skillId}`;
                  const isAdopting = adopting === key;
                  const isDismissing = dismissing === key;
                  const busy = adopting !== null || dismissing !== null;
                  return (
                    <ListRow
                      key={key}
                      title={a.description || a.skillId}
                      meta={fixedAgentId ? `${a.skillId} · ${a.agentId}` : `${a.skillId} · ${a.agentId} · ${a.status === 'active' ? 'Active' : 'Pending review'}`}
                      trailing={<>
                        <StatusBadge tone={a.status === 'active' ? 'success' : 'neutral'} dot>
                          {a.status === 'active' ? 'active' : 'pending review'}
                        </StatusBadge>
                        {/* Named by the skill id: the title is the agent's own words and never goes into a label. */}
                        <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${a.skillId}`} intent="quiet" busy={isAdopting || isDismissing} disabled={busy && !isAdopting && !isDismissing} />}>
                          <MenuItem onSelect={() => void handleAdopt(a)}>Edit</MenuItem>
                          <MenuItem tone="danger" onSelect={() => setPendingDismiss(a)}>Delete</MenuItem>
                        </Menu>
                      </>}
                    />
                  );
                })}
              </List>
            </Section>
          );
  }

  const installedBody = (
    <Stack gap="md">
          {readError ? null : !fixedAgentId && agentsLoaded && agents.length === 0 ? (
            <EmptyState
              title="You don’t have an assistant yet"
              description="Create one on the Agents tab, then come back here to install skills onto it."
            />
          ) : installed === null ? (
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading installed skills" />
          ) : installed.length === 0 && (fixedAgentId || ownNotInstalled.length === 0) ? (
            // Don't send a first-run reader "below" to a shelf that is also
            // empty — the other half of the walk finding at the catalog
            // empty state. With nothing in the workspace, Create is the only
            // door that opens.
            <EmptyState
              title="No skills installed yet"
              description={
                catalog !== null && catalog.length === 0
                  ? 'Create one to get started.'
                  : 'Install one from Browse, or create your own.'
              }
            />
          ) : (
            <List label="Installed skills">
              {/* User-created or adopted skills that have no agent attachment yet.
                  They exist in ownSkills but aren't returned by getConnections, so
                  without this they'd be invisible after the editor closes (the bug). */}
              {(fixedAgentId ? [] : ownNotInstalled).map((s) => (
                <ListRow
                  key={`own-${s.id}`}
                  title={humanizeId(s.id)}
                  meta="Your own · not attached"
                  description={s.description}
                  {...fullDescription(s.description)}
                  trailing={
                    <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${s.id}`} intent="quiet" />}>
                      {ownItems(s.id)}
                    </Menu>}
                />
              ))}
              {installed.map((s) => {
                const own = ownSkills.get(s.skillId);
                // Show Edit/Share/Delete for any installed skill the user owns —
                // not just source='user' (explicit attachment), but also
                // source='default' when the user created a default-attached skill.
                const isOwn = own !== undefined;
                const adminCanUnset = isAdmin && (s.source === 'default' || s.source === 'agent');
                const items = <>
                  {isOwn && ownItems(s.skillId)}
                  {!isOwn && isAdmin && fixedAgentId && <MenuItem onSelect={() => setEditor({ mode: 'edit-admin', skillId: s.skillId })}>Edit workspace skill</MenuItem>}
                  {s.removable ? <MenuItem onSelect={() => void handleRemove(s.skillId)}>Remove from this agent</MenuItem>
                    // A workspace default is on EVERY agent; the only way to uninstall it is to unset the default
                    // (workspace-wide, not just this agent), and the label says so.
                    : isAdmin && s.source === 'default' ? <MenuItem onSelect={() => void handleSetDefault(s.skillId, false)}>Unset workspace default</MenuItem>
                    // An admin per-agent attachment: detach it from THIS agent.
                    : isAdmin && s.source === 'agent' ? <MenuItem onSelect={() => void handleRemoveAgentSkill(s.skillId)}>Remove from this agent</MenuItem>
                    : null}
                </>;
                return <ListRow
                  key={s.skillId}
                  title={humanizeId(s.skillId)}
                  meta={fixedAgentId ? 'Enabled' : [s.source === 'default' ? 'Workspace default' : null, isOwn ? 'Your own' : null].filter(Boolean).join(' · ') || 'Enabled'}
                  {...(fixedAgentId ? {} : { description: s.description })}
                  {...fullDescription(s.description)}
                  trailing={
                  /* Menu is never modal: Delete skill's dialog removes this row, and a modal menu would leave <body> unclickable. */
                  <Menu
                    trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${s.skillId}`} intent="quiet" busy={defaulting.has(s.skillId)} />}
                    note={s.removable || adminCanUnset ? undefined : s.source === 'default' ? 'From workspace defaults' : 'Managed by an admin'}
                  >
                    {fixedAgentId ? <MenuGroup label={s.description}>{items}</MenuGroup> : items}
                  </Menu>}
                />;
              })}
            </List>
          )}

          {/* Authored-by-your-agents — skills an agent wrote in its workspace.
              "Edit" adopts the draft into your OWN editable copy (TASK-134),
              replacing the old approve-only affordance: it copies the draft
              (manifest + body + files) into your installed skills and opens the
              editor on the copy. */}
          {renderAuthored(visibleAuthored.filter((a) => a.status === 'active'))}
    </Stack>
  );
  const installedPanel = fixedAgentId ? installedBody : (
    <Section title={`Installed${installedCount > 0 ? ` (${installedCount})` : ''}`} titleHidden>
      {installedBody}
    </Section>
  );
  const reviewPanel = (
    <Stack gap="lg">
          {renderAuthored(visibleAuthored.filter((a) => a.status !== 'active'))}
          {fixedAgentId && !visibleAuthored.some((a) => a.status !== 'active') && !isAdmin && <Text role="meta">No skills awaiting review.</Text>}
          {isAdmin && (
            <AwaitingReviewSection
              onReviewed={() => {
                void refreshCatalog();
              }}
            />
          )}
    </Stack>
  );
  const browsePanel = (
    <Section
      title={
        catalog !== null &&
        agentsLoaded &&
        (installed !== null || agents.length === 0)
          ? (fixedAgentId ? 'Available in your workspace' : `Not installed · available in your workspace (${notInstalledCount})`)
          : 'Not installed · available in your workspace'
      }
      action={isAdmin && (
        <AxButton size="sm" icon={Plus} onClick={() => setEditor({ mode: 'create-admin' })}>
          Add to workspace
        </AxButton>
      )}
    >
          {fixedAgentId && <Text role="meta">Install a skill for {agentName ?? 'this agent'}. Review the services it uses before adding it.</Text>}
          <TextField
            type="search"
            icon={Search}
            label="Search the workspace catalog"
            hideLabel
            value={search}
            onChange={setSearch}
            placeholder="Search the workspace catalog…"
          />

          {/* No agent → install is impossible. Say why and where to fix it, once, above the list. */}
          {!readError && agentsLoaded && agentId === '' && (
            <Notice tone="info">
              Create an assistant on the Agents tab first, then install skills onto it.
            </Notice>
          )}

          {readError ? null : catalog === null ||
          !agentsLoaded ||
          ((fixedAgentId || agents.length > 0) && installed === null) ? (
            // Wait for the catalog, the agent list, and — when there's an agent —
            // the installed set, so we never flash an already-installed skill as
            // "installable" before the exclusion lands. With no agent, the catalog
            // is browsable (Install is disabled until an agent exists).
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading the workspace catalog" />
          ) : notInstalled.length === 0 ? (
            /*
                Three situations, not two. `notInstalled.length === 0` used to
                collapse the first-run one into the congratulatory one, so a
                brand-new workspace was told "everything in your workspace is
                already on this assistant" — vacuously true at 0 of 0, and it
                reads as having finished something never started. Worse, the
                Installed section directly above says "install one from your
                workspace below", pointing at this very line. A walk on a fresh
                cluster hit both sentences stacked on one screen.
              */
            <EmptyState
              title={
                search.trim().length > 0
                  ? 'No matching skills in your workspace'
                  : catalog.length === 0
                    ? 'Your workspace catalog is empty'
                    : 'Nothing left to install'
              }
              {...(search.trim().length > 0
                ? {}
                : {
                    description:
                      catalog.length === 0
                        ? 'Add a skill to the workspace and it shows up here, ready to install.'
                        : 'Everything in your workspace is already on this assistant.',
                  })}
            />
          ) : (
            <List label="Available in your workspace">
              {notInstalled.map((c) => (
                <ListRow
                  key={c.skillId}
                  title={humanizeId(c.skillId)}
                  meta={c.defaultAttached ? 'Not installed · Workspace default' : 'Not installed'}
                  description={c.description}
                  {...fullDescription(c.description)}
                  trailing={<>
                    {/* No agent yet: Install is off, and the notice above the list says why. */}
                    <AxButton intent="secondary" size="sm" disabled={agentId === ''} onClick={() => setInstalling(c)}>
                      Install
                    </AxButton>
                    {isAdmin && !ownSkills.has(c.skillId) && (
                      <Menu trigger={<IconButton icon={MoreHorizontal} label={`Actions for ${c.skillId}`} intent="quiet" busy={defaulting.has(c.skillId)} />}>
                        <MenuItem onSelect={() => void handleSetDefault(c.skillId, !c.defaultAttached)}>
                          {c.defaultAttached ? 'Unset workspace default' : 'Set as workspace default'}
                        </MenuItem>
                        <MenuItem onSelect={() => setEditor({ mode: 'edit-admin', skillId: c.skillId })}>Edit workspace skill</MenuItem>
                        <MenuItem tone="danger" onSelect={() => setPendingDelete({ skillId: c.skillId, scope: 'workspace' })}>Remove from workspace</MenuItem>
                      </Menu>
                    )}
                  </>}
                />
              ))}
            </List>
          )}

    </Section>
  );

  // A tab that is not rendered (Review, once nothing awaits review) can't stay selected: the package Tabs hides every
  // panel whose tab isn't the value. The fallback is computed for this render and then stored, so a later re-read that
  // brings Review back doesn't switch the page to it by itself.
  const reviewShown = Boolean(fixedAgentId) || isAdmin || hasPendingAuthored;
  const activeTab = tab === 'review' && !reviewShown ? 'installed' : tab;
  useEffect(() => {
    if (activeTab !== tab) setTab(activeTab);
  }, [activeTab, tab]);
  // Agent settings mounts only the active panel (lazy); the workspace surface keeps every panel mounted.
  const panelFor = (name: string, panel: ReactNode) => (fixedAgentId && activeTab !== name ? null : panel);
  const createButton = <AxButton intent="primary" ref={createRef} onClick={() => setEditor({ mode: 'create-user' })}>Create</AxButton>;
  const agentPicker = agents.length > 1 ? (
    // Switches which agent's skills the page shows (a view, not an action), so a native select is right.
    <Select
      label="Agent"
      hideLabel
      value={agentId}
      onChange={setAgentId}
      placeholder="Select an agent"
      options={agents.map((a) => ({ value: a.agentId, label: a.displayName }))}
    />
  ) : undefined;

  const body = (
    <>
      <Stack gap={fixedAgentId ? 'lg' : 'xl'}>
        {readError && (
          <Notice tone="danger" action={{ label: 'Try again', busy: retryingReads, onClick: retryReads }}>
            {readError}
          </Notice>
        )}

        {error && <Notice tone="danger">{error}</Notice>}

        {shareResult && (
          <Notice tone="info">
            {shareResult.kind === 'submitted' ? (
              <>
                <code className="font-mono">{shareResult.skillId}</code> was
                submitted for admin review. Once admitted, it ships to everyone
                and your editable copy is retired.
              </>
            ) : (
              <>
                <code className="font-mono">{shareResult.skillId}</code> is
                already submitted and pending admin review.
              </>
            )}
          </Notice>
        )}

        <Tabs
          label={fixedAgentId ? 'Skills views' : 'Skill categories'}
          value={activeTab}
          onChange={setTab}
          {...(fixedAgentId ? { action: createButton } : agentPicker ? { action: agentPicker } : {})}
          tabs={[
            { value: 'installed', label: 'Installed', panel: panelFor('installed', installedPanel) },
            { value: 'browse', label: 'Browse', panel: panelFor('browse', browsePanel) },
            ...(reviewShown ? [{ value: 'review', label: 'Review', panel: panelFor('review', reviewPanel) }] : []),
          ]}
        />
      </Stack>

      {/* ---------------------------- dialogs --------------------------- */}

      {editor !== null && (
        <Dialog open onOpenChange={(o) => { if (!o) setEditor(null); }}>
          <DialogContent className="settings-dialog max-w-[640px]">
            <DialogHeader>
              <DialogTitle>
                {editor.mode === 'create-user' && 'Create skill'}
                {editor.mode === 'edit-user' && 'Edit skill'}
                {editor.mode === 'create-admin' && 'Add a skill to the workspace'}
                {editor.mode === 'edit-admin' && `Edit workspace skill: ${editor.skillId}`}
              </DialogTitle>
              <DialogDescription>Write instructions {agentName ?? 'your agent'} can use again.</DialogDescription>
            </DialogHeader>
            {(() => {
              // Build the optional props as a single object so
              // exactOptionalPropertyTypes is happy (a `key: undefined` spread
              // would otherwise violate it). The admin variant omits `api`
              // entirely → SkillEditor's default admin (/admin/skills*) api.
              const editorProps: {
                skillId?: string;
                api?: SkillEditorApi;
              } = {};
              if (editor.mode === 'edit-user' || editor.mode === 'edit-admin') {
                editorProps.skillId = editor.skillId;
              }
              const api = editorApiFor(editor);
              if (api !== undefined) editorProps.api = api;
              return (
                <SkillForm
                  {...editorProps}
                  onSaved={() => void onEditorSaved()}
                  onCancel={() => setEditor(null)}
                />
              );
            })()}
          </DialogContent>
        </Dialog>
      )}

      {/* One dialog per opening (a fresh one each time), so a retry never starts from the last one's error or busy state. */}
      {pendingDelete !== null && (
        <ConfirmAction
          open
          onOpenChange={(open) => {
            if (!open) setPendingDelete(null);
          }}
          title={pendingDelete.scope === 'workspace' ? 'Remove from workspace?' : 'Delete skill?'}
          description={
            pendingDelete.scope === 'workspace'
              ? `Remove ${pendingDelete.skillId} from the workspace catalog? It will no longer be available for anyone to install.`
              : `Delete ${pendingDelete.skillId}? This cannot be undone. If it's attached to any agent, the delete will fail and you'll need to remove it first.`
          }
          confirmLabel={pendingDelete.scope === 'workspace' ? 'Remove' : 'Delete'}
          errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
          onConfirm={() => handleDelete(pendingDelete.skillId, pendingDelete.scope)}
        />
      )}

      {pendingDismiss !== null && (
        <ConfirmAction
          open
          onOpenChange={(open) => {
            if (!open) setPendingDismiss(null);
          }}
          title="Delete authored draft?"
          description={`Delete the draft ${pendingDismiss.skillId} authored by your agent? This removes the draft only — it doesn't touch any editable copy you've already adopted. If the agent authors it again later, it can re-appear here.`}
          confirmLabel="Delete"
          errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
          onConfirm={() => handleDismiss(pendingDismiss)}
        />
      )}

      {pendingShare !== null && (
        <ConfirmAction
          open
          onOpenChange={(open) => {
            if (!open) setPendingShare(null);
          }}
          tone="neutral"
          title="Submit to workspace?"
          description={`Submit ${pendingShare} for org-wide use. An admin reviews it before it goes live. Once admitted, it ships to everyone read-only and your editable copy is retired.`}
          confirmLabel="Submit"
          errorMessage={(err) => (err instanceof Error ? err.message : String(err))}
          onConfirm={() => handleShare(pendingShare)}
        />
      )}

      {installing !== null && (
        <SkillInstallConsentDialog
          skill={installing}
          agentId={agentId}
          agentName={agentName}
          open
          onOpenChange={(o) => {
            if (!o) setInstalling(null);
          }}
          onInstalled={() => {
            setInstalling(null);
            void refreshInstalled(agentId);
          }}
        />
      )}
    </>
  );

  // In an agent's settings the body sits under that page's own title; the workspace's Skills is a page of its own.
  return fixedAgentId ? body : <ListPage {...page} primaryAction={createButton}>{body}</ListPage>;
}
