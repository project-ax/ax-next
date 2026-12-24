# Shared skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teach one agent a skill and every agent you use knows it, with nothing to install and nothing saved unseen.

**Architecture:** `@ax/skills` owns two kinds of skill, a person's and the company's, and works out each turn's list. The
runner fetches that list and its text from the host at start; the orchestrator only watches whether the list changed.
Agents *offer* skills; a person's yes saves the exact text. Connectors are asked for by name and never arrive with a skill.

**Tech Stack:** TypeScript, pnpm workspace, Kysely/Postgres (Testcontainers in tests), zod, vitest, React 19, `@project-ax/ui`.

**Spec:** `docs/superpowers/specs/2026-12-23-shared-skills-design.md`. Screens: Storybook group 9 in the
`/Users/vpulim/dev/ai/ax-next-simpler-ui` worktree (`packages/channel-web/stories/simpler/Look.tsx`, read-only reference
for wording and flow, not for code or styling).

## Global Constraints

- Branch `feat/shared-skills` in `/Users/vpulim/dev/ai/ax-next-shared-skills`. Commit locally. Never push, open a PR, deploy, or touch a cluster or the task board.
- The six invariants in `CLAUDE.md`. In particular: no cross-plugin imports, and no storage or transport words in hook payloads.
- Database changes are additive only. New tables use the owning plugin's prefix.
- Skill text is untrusted. Render it as text, never as markup. Never log skill text, names or descriptions; log ids and codes.
- Names people see: at most 60 characters. Descriptions: at most 240. Bundles: at most 16 extra text files, 256 KiB each, 512 KiB in all.
- Skill ids match `/^[a-z][a-z0-9-]{0,63}$/` and are never in `CLI_COMMAND_NAMES`.
- "Outsider" always means `isOutsiderTurn(ctx)` from `@ax/core`, worked out by the host, never sent by the runner.
- UI: `@project-ax/ui` parts only, through the `ax-ui` skill. `eslint-suppressions.json` stays empty. No writes under `packages/ui`.
- Copy: plain, warm, "we", no jokes on approvals. Quoted copy below is exact.
- A bug found on the way gets a failing test before its fix.
- Tests: `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter <pkg> test`. Also run `pnpm --filter <pkg> build` for every package touched, and `pnpm exec eslint <changed files>`.

## Review Focus

1. A skill is saved while a reply is still streaming: the reply finishes, and the next message knows the skill. (Task 5)
2. The same offer is answered in two tabs, or after its agent was deleted: the first answer counts, and the second is told so. (Task 8)
3. Skill text contains `---`, HTML, or a very long line: the card shows it as plain text, and saving keeps it byte for byte. (Tasks 8, 9)
4. The author of a company skill leaves: the skill stays, works, and shows no author. (Task 3)
5. One skill's text can't be fetched: the chat starts, other skills work, and the agent can say which one failed. (Task 4)

## File map

| Area | Files |
|---|---|
| Ask for a connector | `packages/skill-broker/src/tools/request-connector.ts` (new), `packages/tool-policy/src/rules.ts`, `packages/channel-web/src/**` (card), `packages/channel-slack/src/{turn-registry,permission-prompts,turn}.ts` |
| The list for a turn | `packages/skills/src/turn-list.ts` (new), `packages/skills/src/{store,user-store,types,plugin,migrations}.ts`, `packages/skills-parser/src/{manifest,build}.ts` |
| Delivery | `packages/ipc-protocol/src/actions.ts`, `packages/ipc-core/src/handlers/{skill-list,skill-open}.ts` (new), `packages/agent-runner-core/src/fetched-skills.ts` (new), both runners |
| Session | `packages/chat-orchestrator/src/{orchestrator,connector-union,plugin}.ts` |
| The move | `packages/skills/src/move-to-shared.ts`, `packages/agents/src/shared-skills-move.ts` (new) |
| Offers | `packages/skills/src/offers-store.ts` (new), `packages/skills/src/plugin.ts`, `packages/ipc-core/src/handlers/skill-propose.ts`, `packages/tool-skill-propose/src/descriptor.ts` |
| Sharing | `packages/skills/src/sharing.ts` (new), `packages/skills/src/catalog-requests-store.ts` |
| HTTP | `packages/skills/src/skills-routes.ts` (new; replaces `settings-routes.ts` and `catalog-routes.ts`) |
| Screens | `packages/channel-web/src/components/skills/*` (new), `lib/skills-api.ts` (new), `lib/workspace-route.ts`, `components/workspace/{WorkspaceSidebar,TodayView,AgentConversation,HomeComposer}.tsx` |

---

### Task 1: The agent asks for a connector by name

**Files:** Create `packages/skill-broker/src/tools/request-connector.ts`, test `packages/skill-broker/src/__tests__/request-connector.test.ts`. Modify `packages/skill-broker/src/plugin.ts`, `packages/tool-policy/src/rules.ts`, `packages/chat-orchestrator/src/orchestrator.ts` (`ALWAYS_ON_BROKER_TOOLS`), `packages/channel-web/src/lib/agent-tool-areas.ts`.

**Interfaces:**
- Consumes: `connectors:list`, `connectors:get`, `agents:resolve`, `agents:can-manage-connectors`.
- Produces: host tool `request_connector { connectorId: string }`, returning
  `{ status: 'requested' | 'already-added' | 'not-allowed' | 'not-found', connectorId, message, available?: { id, name }[] }`; and the card
  `{ kind: 'connector'; connectorId: string; name: string; needs: 'nothing' | 'sign-in' | 'key' }` on `chat:permission-request`.

- [ ] **Step 1: Failing tests**, one per outcome:
  - connector exists and isn't on the agent: fires exactly one `chat:permission-request` with the card; returns `requested`.
  - `needs`: an OAuth credential gives `sign-in`; `keyMode: 'personal'` with an api-key slot gives `key`; a shared key or none gives `nothing`.
  - already effective on the agent: `already-added`, no card.
  - `agents:can-manage-connectors` answers `allowed: false`: `not-allowed`, no card, and `message` names the agent's owners.
  - unknown id: `not-found`, no card, `available` lists at most 50 connectors the person can see, id and name only.
  - an outsider's turn: refused with a fixed sentence, no card, no `available`.
- [ ] **Step 2:** Run `pnpm --filter @ax/skill-broker test`; expect the new file to fail.
- [ ] **Step 3: Implement.** The description tells the model: use it when a skill or a request needs a connector this agent lacks; it adds nothing by itself; end the turn with one short sentence. Rule `connectors.request` in `rules.ts`: `verdict: 'hold'`, `holdsOnlyUnattended: true`, capability `use a connector it doesn't have yet`. `request_capability` and `search_catalog` stay until Task 7.
- [ ] **Step 4:** Run the tests for `@ax/skill-broker`, `@ax/tool-policy`, `@ax/chat-orchestrator`; expect pass. Commit `feat(skills): an agent can ask for a connector by name`.

### Task 2: The connector card, on the web and in Slack

**Files:** Modify channel-web `src/server/{types,sse,chunk-buffer,grant-declines,routes-workspace}.ts`, `src/wire/*` where the card is mirrored, `src/lib/grant-copy.ts`, `src/components/workspace/{GrantRow,AddConnector}.tsx`; channel-slack `src/{turn-registry,turn,permission-prompts,prompts,copy}.ts`; `packages/conversations` where cards are stored, if it narrows on `kind`. Tests beside each. Add a story to `stories/Chat.stories.tsx` and `stories/Today.stories.tsx`.

**Interfaces:**
- Consumes: the Task 1 card; `POST /api/workspace/agents/:agentId/connectors` and the existing sign-in and key dialogs.
- Produces: a `connector` card that shows in the chat and on Today, survives a reload, and resumes the turn after **Add**, as skill grants do.

- [ ] **Step 1: Failing tests:**
  - web: the row's title is `Let Juniper use Help desk?` with buttons `Add` and `Not now`; `needs: 'nothing'` calls the attach route once and then resumes; `sign-in` and `key` open the existing dialogs and resume only after success; `Not now` is recorded like a declined skill grant; a 409 `already-attached` counts as success.
  - web: the card is replayed on Today after a reload and is gone once answered.
  - Slack: `needs: 'nothing'` offers Allow and Deny; Allow calls `agents:attach-connector` as the prompt's user after the same two ownership checks the skill prompt makes; other `needs` give a link to AX and no buttons; nobody but the asker can answer.
- [ ] **Step 2:** Run both packages' tests; expect the new ones to fail.
- [ ] **Step 3: Implement.** The connector's name is outside text: `<bdi>` on the web, plain text in Slack.
- [ ] **Step 4:** Tests, `tsc`, lint pass. Commit `feat(skills): one card to let an agent use a connector`.

### Task 3: One list of skills for a turn

**Files:** Create `packages/skills/src/turn-list.ts`, `packages/skills/src/__tests__/turn-list.test.ts`. Modify `migrations.ts` (`skills_v1_skills.author_user_id TEXT NULL`), `store.ts`, `types.ts`, `plugin.ts`, `_row-mappers.ts`; `packages/skills-parser/src/{manifest,build}.ts`.

**Interfaces:**
- Produces:
  - Manifest key `title` (optional string, trimmed, 1–60 characters, no control or hidden characters), kept by `buildSkillManifestYaml`. `titleOf(manifest)` falls back to the id in words: `weekly-report` gives `Weekly report`.
  - `skillIdFromTitle(title: string, taken: ReadonlySet<string>): string` in `@ax/skills-parser`: slugs, avoids `taken` and reserved names, never starts with `ax-` or `cx-` (built-ins and connectors), adds `-2`, `-3` when needed, and gives `skill` for a title with no Latin letters. Reserved names move to `@ax/skills-parser` as `RESERVED_SKILL_IDS`, which `projected-skills.ts` uses for `CLI_COMMAND_NAMES`.
  - `skills:for-turn { userId: string; outsider: boolean }` → `{ skills: TurnSkill[] }`, with
    `TurnSkill = { id: string; title: string; description: string; from: 'person' | 'company'; authorUserId?: string; connectors: string[]; revision: string }`. `revision` changes when the text or files change.
  - `skills:open { userId: string; outsider: boolean; id: string }` → `{ id: string; files: { path: string; contents: string }[] }`, `SKILL.md` first. Throws `PluginError('not-found')` for anything not on that list.

- [ ] **Step 1: Failing tests** (real Postgres, as in `store.test.ts`):
  - a person gets their own and the company's; another person's never appear.
  - `outsider: true` gives the company's only, and `skills:open` on a private skill is `not-found`.
  - an author of a shared skill sees one entry, their own version; everyone else sees the company version.
  - same id, different author: both listed, the company one as `<id>-company` (then `-company-2`) titled `Meeting notes (Dana)`; opening each returns its own text with `name:` rewritten to the listed id.
  - `auth:get-user` missing or failing: the title loses the brackets' name and becomes `Meeting notes (company)`; `authorUserId` for a person who no longer exists is dropped.
  - order: yours first, then the company's, each by title.
  - the list survives one corrupt manifest: that skill is left out and its id logged.
- [ ] **Step 2:** Run `pnpm --filter @ax/skills test` and `pnpm --filter @ax/skills-parser test`; expect the new tests to fail.
- [ ] **Step 3: Implement** as a pure `buildTurnList(personal, company, viewer, names)` plus two thin hooks.
- [ ] **Step 4:** Pass. Commit `feat(skills): work out one list of skills for a turn`.

### Task 4: The runner fetches skills from AX

**Files:** Create `packages/ipc-core/src/handlers/skill-list.ts`, `skill-open.ts`, `packages/agent-runner-core/src/fetched-skills.ts`, tests for each. Modify `packages/ipc-protocol/src/actions.ts`, `packages/ipc-core/src/{dispatcher,dependencies}.ts`, `packages/agent-runner-core/src/{run-runner,installed-skills}.ts`, `packages/agent-claude-sdk-runner/src/main.ts`, `packages/agent-aisdk-runner/src/skills-index.ts`.

**Interfaces:**
- Consumes: `skills:for-turn`, `skills:open`.
- Produces: IPC `POST /skill.list {}` → `{ skills: { id, title, description, revision }[] }` and `POST /skill.open { id }` → `{ id, files }`. Both read the person and `isOutsiderTurn` from the session's own context; a body that carries either is rejected.
  `materializeFetchedSkills(client: IpcClient, configDir: string): Promise<{ loaded: number; failed: string[] }>`.

- [ ] **Step 1: Failing tests:**
  - handlers: ownerless session gives an empty list; unknown id gives a 404 without echoing it; a private skill can't be opened from an outsider's session.
  - materialize: writes the same tree, modes and path checks as `installed-skills.ts` (share the code), beside connectors and built-ins, then locks the folder; fetches at most 8 at a time.
  - an id already on disk (a connector or built-in) is never overwritten.
  - one failed open: a stub `SKILL.md` with the real name and description and the body `We couldn't load this skill just now. Tell the person, and carry on without it.`; the runner still starts.
  - a failed list: the runner starts with no fetched skills and logs `skill_list_failed`.
  - 100 skills with 240-character descriptions, 300 KiB in all: every description reaches the prompt in both runners. For the Claude runner, assert the environment passed to the SDK sets `SLASH_COMMAND_TOOL_CHAR_BUDGET` to `40000`.
- [ ] **Step 2:** Run the four packages' tests; expect failures.
- [ ] **Step 3: Implement.** Fetch after the IPC client exists and before either runner reads the skills folder.
- [ ] **Step 4:** Pass. Commit `feat(skills): the runner fetches skill text from AX, so size never stops a chat`.

### Task 5: The session uses the new list, and the connector bridge goes

**Files:** Modify `packages/chat-orchestrator/src/{orchestrator,connector-union,plugin}.ts`, `packages/agent-runner-core/src/system-prompt.ts`, and their tests.

**Interfaces:**
- Consumes: `skills:for-turn`.
- Produces: `installedSkills` carries only connectors and built-ins. A session records `turnSkillsKey` (ids and revisions, sorted) at spawn; routing re-reads the list and starts the sandbox again when the key differs and the session is idle, or at its next turn when busy.

- [ ] **Step 1: Failing tests:**
  - a skill naming a connector the agent lacks adds no host, credential, MCP server or package (replaces the TASK-111 bridge tests); detaching the connector sticks. This is TASK-1391's test.
  - the list changes between two messages: the second message gets a fresh sandbox. Unchanged: the same one is reused.
  - it changes while a reply is running: that reply finishes and is stored; the next message gets a fresh sandbox.
  - `skills:for-turn` fails at routing: the warm session is kept; at spawn: the chat still starts.
  - an outsider's turn asks with `outsider: true`.
  - the prompt contains: `If a skill and your Instructions disagree, follow your Instructions.`
- [ ] **Step 2:** Run `pnpm --filter @ax/chat-orchestrator test`; expect failures.
- [ ] **Step 3: Implement.** Remove the attachment, default and authored-draft reads, `resolveSkillReferencedConnectors`, and the skill-reference half of the connector fingerprint. `skills:proposed` stays until Task 8.
- [ ] **Step 4:** Pass. Commit `feat(skills): every agent gets your skills and the company's; a skill never brings a connector`.

### Task 6: Move what exists

**Files:** Create `packages/skills/src/move-to-shared.ts`, `packages/skills/src/__tests__/move-to-shared.test.ts`, `packages/agents/src/shared-skills-move.ts`, `packages/agents/src/__tests__/shared-skills-move.test.ts`. Modify `packages/skills/src/plugin.ts`, `packages/agents/src/{plugin,migrations}.ts` (`agents_v1_moves(name TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL)`).

`@ax/skills` starts before `@ax/agents` and can't call it, so agents drives the move at the end of its own start, where `legacy-default-conversion.ts` already runs.

**Interfaces:**
- Produces: `skills:move-to-shared { agents: { agentId: string; ownerUserId: string | null; usedByOthers: boolean; displayName: string; skillIds: string[] }[] }` → `{ connectors: { agentId: string; connectorId: string }[]; skillsMoved: number; skipped: number }`. Running it twice gives the same `connectors` and moves nothing more; a moved draft's row gets status `moved`.
- `runSharedSkillsMove(deps): Promise<{ ran: boolean; connectorsAdded: number }>` in `@ax/agents`: under a Postgres advisory lock, return if `agents_v1_moves` holds `shared-skills-1`; call the hook; attach; write the marker last. A failure is logged and never stops the start.

- [ ] **Step 1: Failing tests**, each starting from the old tables:
  - connectors named by an agent's own attached skills and by on-by-default skills are attached to it; ones in `connectorExclusions` aren't; `usedByOthers` agents don't get connectors that came from one person's skills.
  - an active authored draft becomes its owner's skill and keeps its files; quarantined, pending and adopted ones don't move.
  - same id and text: one skill. Same id, different text: the second becomes `Meeting notes (Fern)` with a free id.
  - a pending share request is untouched.
  - a second run changes nothing, and a connector removed after the move stays removed.
  - a failure halfway: the marker isn't written, and the next run finishes without duplicates.
- [ ] **Step 2:** Run; expect failures. **Step 3:** Implement; log counts and ids only.
- [ ] **Step 4:** Pass. Commit `feat(skills): move existing skills and connectors to the new home once`.

### Task 7: The Skills pages, and the old screens go

**Files:** Create `packages/skills/src/skills-routes.ts`, `packages/channel-web/src/lib/skills-api.ts`, `components/skills/{SkillsPage,SkillPage,SkillEditDialog}.tsx`, `stories/Skills.stories.tsx`, tests. Modify `workspace-route.ts`, `WorkspaceSidebar.tsx`, `App.tsx`, `AdminShell.tsx`, `AdminSidebar.tsx`, `AgentSettings.tsx`, `AgentEditorPage.tsx`, `settings-route.ts`, `packages/skills/src/admin-routes.ts`, `packages/skill-broker/src/plugin.ts`. Delete the screens listed in Step 3.

**Interfaces:**
- Produces: routes `{ kind: 'skills' }` at `/workspace/skills` and `{ kind: 'skill'; id }` at `/workspace/skills/:id`. HTTP, all for the signed-in person:
  - `GET /api/skills` → `{ canTeach: boolean; skills: SkillItem[] }`, with `SkillItem = { id, title, description, mine: boolean, author: string | null, sharing: 'private' | 'waiting' | 'shared', worksWith: { id, name }[] }`
  - `GET /api/skills/:id` → `SkillItem & { steps: string }`; `PUT` `{ title, description, steps }`; `DELETE`. Only your own can be changed.

- [ ] **Step 1: Failing tests:** routes (someone else's private skill is 404; a company skill can't be edited or deleted here, 403; `canTeach` follows `allowUserInstalledSkills`; an edit that fails the safety scan is refused with its reason and changes nothing); pages (own first, then `From your team`; first-day state; `…` menu only on your own; the edit field round-trips `---`, HTML and trailing newlines exactly; past eight skills a search field filters both groups by name, description and author, and `Nothing called “zebra”.` shows when none match).
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3: Implement.** Copy: title `Skills`, lede `Teach it once. All your agents will know it.`, button `Teach a skill` (opens a new chat with the text `I want to teach you a skill.`), section `From your team`, row meta `From Noor.`, delete confirms `Your agents will forget it.` and `Everyone's agents will forget it.`, first day `Teach it once` / `Show one agent how you like something done. All your agents will know it.` Remove `SkillsAppStore`, `SkillForm` (keep what Admin needs), `SkillEditorPage`, `SkillsTab`, `AwaitingReviewSection`, `SkillInstallConsentDialog`, `SkillAttachmentsSection`, `AuthoredSkillsSection`, `PromoteSkillPage`, `BundleReviewDialog`, the agent Settings › Skills section, `/settings/skills*`, and the tools `request_capability` and `search_catalog` with their web and Slack skill cards. Old URLs lead to `/workspace/skills`. Admin › Skills keeps add, edit and remove.
- [ ] **Step 4:** Tests, `tsc`, lint, and the app-story check pass. Commit `feat(skills): one Skills page, nothing to install`.

### Task 8: An agent offers a skill, and only a yes saves it

**Files:** Create `packages/skills/src/offers-store.ts`, tests. Modify `migrations.ts` (`skills_v1_offers`), `plugin.ts`, `types.ts`, `blob-refs-store.ts`, `skills-routes.ts`; `packages/ipc-protocol/src/actions.ts`; `packages/ipc-core/src/handlers/skill-propose.ts`; `packages/agent-runner-core/src/{skill-propose-executor,system-prompt}.ts`; `packages/tool-skill-propose/src/descriptor.ts`; `packages/tool-policy/src/rules.ts`; `presets/k8s/src/builtin-skills/ax-skill-creator`; `packages/chat-orchestrator`.

**Interfaces:**
- Produces:
  - tool `skill_propose { path: string; asked: boolean; replaces?: string }`, now `allow` in policy, because it saves nothing.
  - `skills:propose` → `{ status: 'offered' | 'refused'; offerId?: string; reason?: string }`. It fires `skills:offered { offerId, ownerUserId, agentId, conversationId, kind }`.
  - `Offer = { offerId, ownerUserId, agentId, conversationId: string | null, kind: 'asked' | 'offered' | 'suggested', title, description, steps, files: string[], replaces: string | null, createdAt }`.
  - `skills:offers { ownerUserId }` → `{ offers: Offer[] }`; `skills:answer-offer { ownerUserId, offerId, answer: 'save' | 'no', edit?: { title, description, steps } }` → `{ status: 'saved' | 'declined' | 'already-answered' | 'refused'; skillId?; reason? }`.
  - HTTP `GET /api/skills/offers`, `POST /api/skills/offers/:offerId`. Event `skills:changed { ownerUserId: string | null }` after any change to a skill; `null` means everyone's.

- [ ] **Step 1: Failing tests:**
  - propose saves nothing: `skills:for-turn` is unchanged until `save`, and then holds exactly the offered bytes and files. Changing the draft file afterwards changes nothing.
  - refused, with a reason the agent can act on: a scan hit; a taken name without `replaces`; `replaces` naming a colleague's or unknown skill; text mentioning a path under `/files`, `/agent` or `/workspace`; a reserved name; `allowUserInstalledSkills` off.
  - `kind` is the host's: a routine's turn is always `suggested`; a second `offered` in the same conversation is refused with `You already offered a skill in this chat.`; `asked` isn't limited.
  - outsider and ownerless turns: refused, no offer.
  - answering: someone else's offer is 404; two answers at once save once, and the loser gets `already-answered`; `edit` is scanned again; an offer whose agent was deleted can still be saved; storage full is `refused` with words to show.
  - an `offered` or `suggested` offer older than 30 days isn't listed.
- [ ] **Step 2:** Run; expect failures. **Step 3:** Implement. Retire the authored-draft path (`skills:list-authored`, `authored-activate`, `adopt-authored`, `delete-authored`, `quarantine-*`, `agents:resolve-authored-skills`, `skills:proposed`). The agent is told: offer once, only after doing the job well; say the card is there; carry on.
- [ ] **Step 4:** Pass. Commit `feat(skills): agents offer skills; your yes saves exactly what you saw`.

### Task 9: The card with the steps

**Files:** Create `packages/channel-web/src/components/skills/{SkillOfferCard,SkillOfferRow}.tsx`, tests, stories. Modify `src/server/{plugin,sse,routes-workspace}.ts`, `AgentConversation.tsx`, `TodayView.tsx`, `packages/channel-slack/src/turn.ts`, `packages/conversations` if the card is stored there.

**Interfaces:** Consumes Task 8's HTTP and `skills:offered`. Produces an SSE frame `skillOffer { offerId }`; the browser then reads the offer over HTTP, so no skill text rides the stream.

- [ ] **Step 1: Failing tests:**
  - in the chat, under the reply that raised it: `Do it this way every time?` for `offered`, `Save “Compare quotes” as a skill?` for `asked`, `Change “Meeting notes”?` with `replaces`; numbered steps as plain text; buttons `Save as a skill` (`Save the change` with `replaces`), `Edit`, `No`; names of extra files listed; long text scrolls inside the card with the buttons in view.
  - Save shows `Saved. All your agents know it.` linking to the skill; No removes it; a failure keeps the card and says why; `already-answered` says `This was answered somewhere else.`
  - it survives a reload, and the reply can still be streaming.
  - Today: `asked` is a question that needs you; `offered` and `suggested` are lines under `While you were away`: `“Compare quotes” could be a skill`, opening the card.
  - Slack: `I've written it up as a skill. Have a look and save it here:` with a link; the name and steps never appear in the channel.
- [ ] **Step 2–4:** Fail, implement, pass. Commit `feat(skills): see the steps before you save a skill`.

### Task 10: Suggestions in the background

**Files:** Modify `packages/routines/src/{reflection-prompt,reflection-prompt-history,migrations,plugin}.ts`, `packages/skills/src/{offers-store,plugin}.ts`, channel-web `AgentSelfImprovementSection.tsx` and the agent's Advanced settings.

- [ ] **Step 1: Failing tests:** the seeded routine is on and weekly for existing and new installs, unless an admin changed the row; it never fires for an agent someone else can use, nor for one whose owner switched it off; at three waiting suggestions a fourth is refused; a declined title or the same steps isn't suggested again; the prompt proposes and never claims to have saved; the switch reads `Suggest skills`, sits in Advanced, and shows off when the workspace setting is off.
- [ ] **Step 2–4:** Fail, implement, pass. Commit `feat(skills): agents notice repeated work and suggest a skill`.

### Task 11: Share with everyone

**Files:** Create `packages/skills/src/sharing.ts`, channel-web `components/skills/{ShareSkillDialog,ShareRequestRow}.tsx`, tests, stories. Modify `catalog-requests-store.ts`, `skills-routes.ts`, `plugin.ts`, `SkillPage.tsx`, `TodayView.tsx`.

**Interfaces:** `skills:share { userId, isAdmin, skillId }` → `{ status: 'waiting' | 'shared' | 'name-taken'; takenBy?: string }`; `skills:stop-sharing { userId, isAdmin, skillId }`; `skills:share-requests {}` → `{ requests: { requestId, title, author, description, steps, files, replacesSteps: string | null }[] }`; `skills:answer-share { requestId, adminUserId, answer: 'yes' | 'no' }` → `{ status: 'shared' | 'declined' | 'already-answered' }`. HTTP: `POST` and `DELETE /api/skills/:id/share`; `GET /api/skills/share-requests` and `POST /api/skills/share-requests/:requestId`, admins only.

- [ ] **Step 1: Failing tests:**
  - yes publishes the exact snapshot with its author; the author's later edit reaches the author at once, others only after another yes, and replaces an earlier waiting request.
  - an admin sharing their own skips the wait; a non-admin calling the admin routes gets 403.
  - `name-taken` says `There's already a “Meeting notes”, from Dana. Rename yours first.`
  - two admins answer: one wins. A no leaves the skill private and puts `Noor's admin kept “Ticket triage” private.` nowhere but the author's own Today, as `“Ticket triage” wasn't shared.`
  - stop sharing: everyone else loses it at their next message; the author keeps theirs. Deleting your shared skill removes both, and any waiting request.
  - an author who leaves: the skill stays; admins can still edit and remove it.
  - pending requests from the old queue show up and can be answered.
- [ ] **Step 2–4:** Fail, implement, pass. Copy: dialog `Share with everyone?` / `Every agent at Example Co will know it, once an admin says yes.`; Today `Share Noor's “Ticket triage” with everyone?` with the steps and `Agents also use this when someone without access to them asks, such as in Slack.` Remove `catalog:*` hooks and routes. Commit `feat(skills): share a skill with everyone, with an admin's yes`.

### Task 12: Use one on purpose

**Files:** Modify `HomeComposer.tsx`, `AgentConversation.tsx`, the message list, `lib/skills-api.ts`; create `components/skills/SkillPicker.tsx`, tests, stories.

- [ ] **Step 1: Failing tests:** `+` holds `Upload a file` and `Use a skill`; **several skills can be picked for one message** (Vinay, 2026-12-24): `Use a skill` opens a small dialog (`FormDialog`, one `Done` button) of tick boxes, `Yours` then `From your team`, A to Z, with a search field past eight skills; a tick adds a removable tag at once, in the order ticked, and clearing it takes the tag off; it stays open until `Done` or Escape, then focus is in the message box and typed text is still there; `Nothing called “zebra”.` when a search finds none; tags wrap on a phone; sending puts `Use the skill “Compare quotes”.`, or `Use the skills “Compare quotes”, “Brand voice” and “Ticket triage”.`, on its own line above the text, and works with no other text; two skills with the same title are told apart by their author, in the menu, the tags and that line; the sent message shows only what the person typed, live and after a reload, or that line itself when they typed nothing; a skill deleted while it is picked is left out, and we say so; a skill button under the message box adds to the picks and never replaces them; **Use it** on a skill's page opens a new chat with the tag set; nothing about skills shows above the person's own message.
- [ ] **Step 2–4:** Fail, implement, pass. Commit `feat(skills): use skills by name`.

### Task 12b: Skills in the steps above a reply

Vinay, 2026-12-24: each skill has its own row in the opened steps. The closed line counts them first: "Used 2 skills, ran 3 commands". Memories leave the steps (Task 12c shows them).

**Files:** Modify `packages/channel-web/src/lib/workspace-steps.ts`, `lib/reply-groups.ts`, `composites/ActivitySteps.tsx`, `components/workspace/AgentConversation.tsx`, tests, stories.

**Interfaces:** Consumes the skill list from Task 7's `/api/skills`. `ActivitySteps` stays a composite and imports nothing from `components/`.

- [ ] **Step 1: Failing tests:**
  - closed title: skills first, then the rest as today: `Used 2 skills, ran 3 commands`, `Used a skill, ran a command`. Only skills: `Used a skill`, `Used 4 skills`. No word about memory. A skill counts once however often it was opened. A hold still adds `, 1 waiting for you`.
  - opened: one row per skill, `Used Ticket triage, from Noor` (no author for your own), in the place it was first used, never folded into a run or into the agent's own summary row. The name links to its page; one the reader can't open, or that was deleted, is plain text. Every other row keeps its order and its folding.
  - more than three different skills in one line: one closed row, `Used 5 skills`, in the place of the first, opening to their names in the order used. Three stay separate. When skills are the only rows, the closed line opens straight to their names, without `Used` and never folded again.
  - live: `Using Friday client update…` and `Searching memory…`; the agent's own words still win when it gives some.
  - a refused, failed or held skill call isn't "used": it keeps its own marked row.
  - finished memory steps (`memory_recall`, `memory_use`) have no row and no count, unless one failed or is held. A reply whose only steps were those has no line. `PLUMBING_TOOL_NAMES` doesn't change (channel-slack has a twin).
  - a reply in several stretches: a skill shows in the stretch that opened it.
  - live and after a reload read the same. A skill's name is a text child only, fenced like other step words.
- [ ] **Step 2–4:** Fail, implement, pass. Commit `feat(channel-web): the steps above a reply name the skills it used`.

### Task 12c: Copy and memories, as icons under a reply

Vinay, 2026-12-24: a row of small icons under a finished reply, with Copy and a brain for the memories it used. The "Used 2 memories" line goes.

**Files:** Create `packages/channel-web/src/components/workspace/ReplyActions.tsx` and its test. Modify `AgentConversation.tsx`, `MemoryUsedChip.tsx` (rename it to what it becomes), `memory-copy.ts`, stories. No change to `packages/ui`: leave out `Message`'s `time` and draw the clock at the end of this row, so the time and the icons share one line.

- [ ] **Step 1: Failing tests:**
  - the row shows once a reply is finished, never while it is being written, and is the same after a reload. Order: `Copy`, `Memories used`, the time.
  - `Copy` copies the words of the whole reply as written (its Markdown), not steps, cards or files; the icon becomes a tick named `Copied` for a moment, and a screen reader hears it once. Refused by the browser: `We couldn’t copy that. Select the text and copy it instead.` A reply with no words has no `Copy`.
  - the brain shows only when the reply used memories. It opens a `Popover` titled `Memories used` with today's list: `Fix`, its receipt, undo, focus returns and the shared fix ledger all work as they do now. The popover stays open while the Fix dialog is open and while a receipt can still be undone; Escape closes one layer at a time, checked in a real browser.
  - a long list scrolls inside the popover; at 320 and 390 px nothing is cut off or touches the screen's edge.
  - icons are quiet `IconButton`s with 44 px targets on touch, visible without hover, reachable by keyboard.
- [ ] **Step 2–4:** Fail, implement, pass. Remove what only the old memory line used. Commit `feat(channel-web): copy a reply, and see the memories it used, from icons under it`.

### Task 13: Clear out and prove it end to end

**Files:** Every remaining reader of `skills:attach-for-user`, `skills:list-user-attachments`, `skills:detach-for-user`, `skills:list-defaults`, `skills:resolve`, `skills:search-catalog`, `skills:approved-caps-*`, `agents:set-skill-attachments`, `agents:any-attached-to-skill`; `presets/k8s/src/__tests__/acceptance.test.ts`; `docs/plans/2026-05-24-current-architecture.md`; the memory shards from `scripts/memory-write-target.sh --shard`.

- [ ] **Step 1:** Remove each hook and column writer nothing calls. Keep the old tables and `skills:move-to-shared`.
- [ ] **Step 2:** Acceptance test, booted preset, both runners: teach through agent A, save, and agent B's sandbox receives exactly that text; an outsider's session doesn't; 100 skills over 96 KiB start.
- [ ] **Step 3:** Run every package's tests with `--no-bail`, `test:eslint-rules`, `test:scripts`, `pnpm build`, `pnpm lint`; rerun Docker packages one at a time if slots run out. Commit.
- [ ] **Step 4:** Run the eleven walks in the spec's "How we'll know it works" against the local kind cluster, on both runners, always with `--context kind-ax-next-dev`. Record results in `deploy/MANUAL-ACCEPTANCE.md`.
