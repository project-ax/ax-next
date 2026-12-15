// AX v2 — flat ESLint config.
//
// The important rule here is `no-restricted-imports`, which enforces CLAUDE.md
// invariant 2: "plugins talk through the hook bus, not direct imports."
//
// Allowed @ax/* imports:
//   @ax/routines-contract — browser-safe routine schemas and tool contracts.
//                           Its one @ax import is @ax/core/surface-text, which
//                           imports nothing; no other core, plugin, database
//                           or Node imports.
//   @ax/apps-bridge-contract — zod-only apps bridge shapes: wire.ts (the
//                           external contract v1, vendored by the apps
//                           platform) and settings.ts (the Apps settings and
//                           approve-page shapes shared by @ax/apps-bridge and
//                           @ax/channel-web). Imports only zod; no @ax, Node
//                           or plugin imports.
//   @ax/core              — the kernel, every plugin depends on it
//   @ax/test-harness      — test-only, not in plugin runtime paths
//   @ax/ipc-protocol      — pure-types wire-schema package; both host-side
//                           plugins and sandbox-side runners need it to
//                           speak the IPC contract. It has no runtime
//                           behavior, just Zod schemas + inferred types.
//   @ax/sandbox-protocol  — same class again: the shared zod contract for the
//                            `sandbox:open-session` payload (ProxyConfig,
//                            installed skills, MCP server specs, the input
//                            envelope). Pure schemas + inferred types, no
//                            @ax/core dep. Imported by both sandbox backends
//                            (@ax/sandbox-k8s, @ax/sandbox-subprocess) for
//                            boundary re-validation and by @ax/chat-orchestrator
//                            (type-only) to construct the payload. Single
//                            source of truth that keeps the two backends from
//                            drifting in validation strictness.
//   @ax/ipc-core          — kernel-adjacent shared library: transport-agnostic
//                           IPC dispatcher, auth middleware, body reader,
//                           response/error helpers, and per-action handlers.
//                           Built on by transport-specific listener packages
//                           (@ax/ipc-server for unix sockets, @ax/ipc-http
//                           for TCP). It is NOT a hook-bus plugin — no init,
//                           no manifest — just a library of pure functions.
//   @ax/agent-claude-sdk-runner-host
//                         — pure-function jsonl→Turn[] parser library used
//                           by the conversations plugin to source transcripts
//                           from the workspace's runner-native format. No
//                           manifest, no hooks, no kernel dependency — same
//                           library-not-plugin shape as the other allow-listed
//                           packages above.
//   @ax/skills-parser     — pure-function SKILL.md parser (parseSkillManifest,
//                           splitSkillMd) + the neutral capability shape
//                           (Capabilities, plus CapabilitySlot, McpServerSpec,
//                           PackagesSpec; SkillCapabilities is a back-compat
//                           alias of Capabilities). No @ax/core dependency —
//                           shared between @ax/skills (host-side store) and
//                           @ax/agents (future scanner), and the home of the
//                           shared shape a future connector references without
//                           a cross-plugin import. No manifest, no hooks, no
//                           runtime behavior beyond parsing.
//   @ax/user-files-read   — the ONE confined reader (a per-component, no-follow
//                           walk) for an agent's durable user-files subtree.
//                           Shared by BOTH realizations of BOTH read hooks,
//                           `sandbox:read-user-files` (previews and listings)
//                           and `sandbox:read-user-file-range` (downloads, one
//                           byte range per call): @ax/sandbox-subprocess's
//                           shared-FS read and @ax/sandbox-k8s's host-mounted
//                           read. No manifest, no hooks, no @ax/core dep — it
//                           takes a root the caller has already ACL'd and a
//                           relative path, and answers with the hooks' output
//                           shapes. It is a library rather than a copy because
//                           path confinement is the load-bearing cross-tenant
//                           property here, and a third copy of it would mean a
//                           third place a fix has to land.
//   @ax/frame-guard       — pure-library guard for agent-authored HTML that runs
//                           in a sandboxed frame: the in-page script that
//                           locks WebRTC and child browsing contexts
//                           (FRAME_GUARD_SOURCE), the child-frame tag and
//                           declarative-shadow-root attribute lists, and the
//                           server-side page transform that cuts that markup
//                           and puts the script first in <head>
//                           (prepareArtifactHtml), and the worker process that
//                           runs it away from the thread that serves requests
//                           (createHtmlPreparer). Shared by @ax/attachments
//                           (artifact content origin) and @ax/channel-web
//                           (chat visuals) so the two can't drift. No
//                           manifest, no hooks, no @ax/core dep.
//
// These shared-import expansions of the kernel-only allowlist form the
// documented one-way boundary between host-side plugins and sandbox-side
// code.
//
// Path-scoped exceptions (rule turned off):
//   packages/cli/**                 — the CLI loads plugins per ax.config.ts
//   presets/**                      — meta-packages that reference plugins
//   packages/agent-*-runner/**,
//   packages/agent-runner-core/**   — runner binaries (and the loop-agnostic
//                                     machinery shared between them,
//                                     @ax/agent-runner-core) legitimately wire
//                                     sandbox-side tool-impl packages (e.g.
//                                     @ax/tool-artifact-publish,
//                                     @ax/tool-skill-propose) into the local
//                                     dispatcher; they live on the sandbox
//                                     side of the trust boundary and aren't
//                                     host-side plugins. agent-runner-core
//                                     doesn't match the `agent-*-runner` glob
//                                     (it ends in `-core`, not `-runner`), so
//                                     it needs its own line.
//   packages/*/src/**/__tests__/**  — test files may reach into peer
//                                     plugins to drive realistic integration
//                                     scenarios. Glob covers nested test
//                                     dirs (e.g. a nested server/__tests__/).

import tseslint from 'typescript-eslint';
import axUi from '@project-ax/eslint-plugin-ui';

import noBareTenantTables from './eslint-rules/no-bare-tenant-tables.js';

/**
 * CLAUDE.md invariant 2, as one object shared by every block that needs it.
 *
 * A flat-config block REPLACES a rule's options for the files it matches
 * rather than merging them, so each scoped `no-restricted-imports` block
 * below has to carry this group itself or the files it matches quietly stop
 * being checked for cross-plugin imports. That used to mean three hand-kept
 * verbatim copies: allow-list a new @ax/* package in one and forget the
 * others, and two trees disagree with nothing failing.
 *
 * One binding removes that. `eslint-rules/__tests__/workspace-chat-tree-guard.test.js`
 * lints through this file and asserts a forbidden @ax/* import still errors
 * from both a scoped tree and an unscoped one, so the sharing is checked
 * rather than trusted.
 */
const crossPluginImports = {
group: [
  '@ax/*',
  '!@ax/core',
  '!@ax/test-harness',
  '!@ax/ipc-protocol',
  '!@ax/sandbox-protocol',
  '!@ax/ipc-core',
  '!@ax/agent-claude-sdk-runner-host',
  '!@ax/routines-contract',
  '!@ax/apps-bridge-contract',
  '!@ax/skills-parser',
  '!@ax/frame-guard',
  '!@ax/agent-identity-templates',
  '!@ax/user-files-read',
],
allowTypeImports: true,
message:
  'Cross-plugin runtime imports are forbidden. Plugins communicate through the hook bus only. See CLAUDE.md invariant 2. Type-only imports (`import type {...}` / `export type {...}`) are allowed — boundary types are how plugins agree on a shared contract without runtime coupling. The only @ax/* runtime imports allowed in plugin code are @ax/core, @ax/test-harness, @ax/ipc-protocol + @ax/sandbox-protocol + @ax/routines-contract + @ax/apps-bridge-contract (wire / hook-bus contracts), @ax/ipc-core (transport-agnostic IPC library), @ax/agent-claude-sdk-runner-host (pure-function jsonl→Turn[] parser), @ax/skills-parser (pure-function SKILL.md parser + capability types shared between @ax/skills and @ax/agents), @ax/agent-identity-templates (pure-data bootstrap/identity template strings shared between @ax/agent-claude-sdk-runner and @ax/channel-web), @ax/frame-guard (pure-library WebRTC and child-frame guard for agent-authored HTML, shared between @ax/attachments and @ax/channel-web), and @ax/user-files-read (the one confined reader, a per-component no-follow walk, for an agent durable user-files subtree, shared by both sandbox providers)',
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      // channel-web ships TWO build outputs: dist/ (tsc, server-side) and
      // dist-web/ (vite, SPA bundle — the minified JS would otherwise drown
      // lint runs in thousands of unrelated errors). @ax/onboarding does the
      // same thing under dist-spa/ for its wizard bundle.
      '**/dist-web/**',
      '**/dist-spa/**',
      // @project-ax/ui's `storybook build` output (minified bundles, gitignored).
      '**/storybook-static/**',
      '**/node_modules/**',
      '**/*.tsbuildinfo',
      '**/coverage/**',
      // Local kind-dev mount; built JS bundles only, not source.
      '.dev-mount/**',
      // Agent worktree copies. Dispatch here is mandatorily worktree-isolated,
      // so a FULL second copy of this repo is usually sitting under one of
      // these directories -- linting it double-reports every finding and
      // resurrects code that was deleted on main. `.gitignore` already ignores
      // them; eslint has to be told separately. BOTH globs are needed:
      // `**/worktrees/**` covers `worktrees/`, `.claude/worktrees/` and
      // `.claire/worktrees/`, but `.worktrees` is a DIFFERENT directory name
      // and only the second glob matches it. Guarded by
      // scripts/__tests__/eslint-ignores-worktrees.test.js -- including an
      // over-ignore assertion, so don't collapse these into something broader.
      '**/worktrees/**',
      '**/.worktrees/**',
      // Standalone npm sub-project with its own toolchain (npm, vitest, its own
      // tsconfig) per docs/plans DEM design -- deliberately outside the pnpm
      // workspace and this lint config; it lints itself via `npm run typecheck`.
      'dem-memory/**',
    ],
  },

  ...tseslint.configs.recommended,

  {
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  {
    rules: {
      // Use the @typescript-eslint variant so we can opt-in to
      // `allowTypeImports: true`. Type-only imports across plugins are
      // allowed because they're erased at compile time and don't create
      // runtime coupling — they're how plugins agree on a shared boundary
      // contract (e.g. `User` from auth-oidc, `HttpRequest` from http-server)
      // without one plugin depending on another's runtime. Runtime imports
      // across plugins remain forbidden everywhere; that's invariant I2.
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            crossPluginImports,
          ],
        },
      ],
    },
  },

  // Local plugin: tenant-table query guard (invariant I7).
  // Forbids `db.selectFrom('agents_v1_*' | 'auth_v1_*' | 'teams_v1_*')`
  // outside `store.ts` / `scope.ts` / `__tests__/`. The rule's allow-list
  // is path-based and lives inside the rule itself; no per-file overrides
  // here. See `eslint-rules/no-bare-tenant-tables.js`.
  {
    plugins: {
      local: {
        rules: {
          'no-bare-tenant-tables': noBareTenantTables,
        },
      },
    },
    rules: {
      'local/no-bare-tenant-tables': 'error',
    },
  },

  {
    // .cjs/.cts files are CommonJS by design (e.g. NODE_OPTIONS=--require
    // bootstraps that must load synchronously) and need require(). .cts is
    // the TypeScript-source counterpart — tsc (module: NodeNext) compiles
    // it to a plain .cjs output — so it needs the same carve-out.
    files: ['**/*.cjs', '**/*.cts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  {
    files: [
      'packages/cli/**',
      'presets/**',
      'packages/agent-*-runner/**',
      // agent-runner-core doesn't match the `agent-*-runner` glob above (it
      // ends in `-core`, not `-runner`) — see the file-header note.
      'packages/agent-runner-core/**',
      // Glob includes both `src/__tests__/**` and `src/**/__tests__/**` so
      // nested test dirs (e.g. `src/server/__tests__/`) are covered.
      'packages/*/src/__tests__/**',
      'packages/*/src/**/__tests__/**',
      // @ax/test-harness is test infrastructure — its production source
      // (e.g. signInAsAdmin) needs to import workspace plugin packages
      // (http-server's signCookieValue, etc.) so test code can drive the
      // bus surface without re-implementing crypto. Not subject to I2.
      'packages/test-harness/src/**',
    ],
    rules: {
      '@typescript-eslint/no-restricted-imports': 'off',
    },
  },
  {
    // TASK-349 — the shared SSE frame reader owns the wire and nothing else.
    //
    // It exists because chat's parser was welded to assistant-ui chunk emission,
    // which is why the agent workspace grew a second parser rather than reuse
    // it. Chat is gone (TASK-360), but the lesson stands: the module stays
    // usable by any consumer only while it imports no renderer. An `ai` or
    // `@assistant-ui/*` import would drag a runtime back in, and a `react`
    // import makes it unusable outside a component tree.
    //
    // Its docblock claims all three. This is the claim being checked rather
    // than asserted — the next person to add "just one" render helper here gets
    // told at lint time, not after the workspace has quietly grown a bundle.
    //
    // NOTE: a flat-config block REPLACES this rule's options for the matched
    // files rather than merging, so `crossPluginImports` is listed here too.
    // Dropping it would silently exempt this file from invariant 2.
    files: ['packages/channel-web/src/lib/sse-frames.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['ai', 'ai/*', '@assistant-ui/*', 'react', 'react-dom'],
              message:
                'sse-frames.ts is the shared SSE wire reader: bytes in, typed frames out. Rendering belongs to its consumers — lib/workspace-api.ts turns frames into callbacks for the agent workspace. If this module needs a renderer, the thing you are adding belongs in a consumer instead. See TASK-349 / docs/plans/2026-09-12-workspace-as-sole-interface.md Tier 2.',
            },
            crossPluginImports,
          ],
        },
      ],
    },
  },
  {
    // Project AX UI rules: channel-web app code composes @project-ax/ui rather
    // than styling raw elements. Existing violations are frozen in
    // eslint-suppressions.json (ESLint bulk suppressions) and can only go down
    // (CI: scripts/ui-suppressions-ratchet.mjs); run `pnpm lint:ui:prune` after
    // fixing some. shadcn internals and tests are exempt. The import ban lives
    // in the plugin (not core no-restricted-imports) so it can't replace the
    // invariant-2 entry above.
    //
    // Rules switch on as their replacements ship (ruling R15, 2026-11-24).
    // no-arbitrary-values and no-style-prop are on in full. no-classname and
    // no-raw-elements are on only as far as replacements have shipped
    // (ruling R12): className on intrinsic (lowercase) elements, and the raw
    // tags a shipped component replaces: Stack / Inline / Text / Heading
    // (S2a), List / ListRow / KeyValueList / Timestamp (S4), Sidebar /
    // AppShell / NavSection for aside, main, footer and nav (S5a),
    // DataTable for table, thead, tbody, tr, td and th (S6a-1), the
    // field components, Form and Fieldset for input, textarea, select, label,
    // form, fieldset and legend (S6a-2), and Image, Frame and Progress for
    // img, iframe and progress (S7-2; a raw iframe would skip Frame's
    // sandbox, permissions and referrer policy and its message gate), and
    // CodeBlock for pre (S7b-1; a raw pre would draw tool input,
    // file text or a bundle diff without CodeBlock's text-node, ltr and
    // translate="no" handling). The element list and component className
    // widen as replacements ship, per area in S5b–S8; S8 ends with the full
    // lists. Existing violations are frozen either way; neither S7-2's nor
    // S7b-1's widening froze any.
    // no-internal-imports is on for Radix, @project-ax/ui internals and the
    // shadcn modules replaced so far (alert, skeleton, empty — S3; badge,
    // card — S4; dropdown-menu, tooltip, tabs, table — S6a-1, by Menu,
    // Tooltip, Tabs and DataTable; input, textarea, label, select, checkbox,
    // switch, radio-group, field, input-group, command — S6a-2, by TextField,
    // TextArea, Select, Checkbox, Switch, RadioGroup, Fieldset and Combobox;
    // progress — S7-2, by Progress; the modules themselves are deleted as of
    // S7-3, when the chat and task-reply composers moved to Composer); its
    // `uiModules` list widens per area as S5–S8 replace each shadcn primitive.
    // custom-section, composites-only-preset and define-composite are on in
    // full (S2c, the composites escape hatch): CustomSection takes a static
    // reason and exactly one composite, ax- preset classes appear only inside
    // src/composites/, and every composite is a defineComposite. Only
    // composites-only-preset has violations to freeze (hand-written ax-*
    // classes in src/index.css). src/composites/ has its own block below.
    // Each switch-on adds its rule to the root `lint:ui:suppress` script and
    // regenerates eslint-suppressions.json. See
    // docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md.
    files: ['packages/channel-web/src/**/*.tsx'],
    // S8-1 deleted src/components/ui/; its ignore stays until S8-6 re-targets components.json (the shadcn CLI's
    // destination) at packages/ui.
    ignores: ['packages/channel-web/src/components/ui/**', '**/__tests__/**', '**/*.test.tsx'],
    plugins: { 'ax-ui': axUi },
    rules: {
      'ax-ui/no-arbitrary-values': 'error',
      'ax-ui/no-style-prop': 'error',
      // Intrinsic elements only: a banned module's components can't be imported, so
      // they carry no className. S8-1 banned and deleted the last shadcn modules
      // (shadcn Button included); the rest of S8 is in the roadmap.
      'ax-ui/no-classname': ['error', { intrinsicOnly: true }],
      // Banned so far: div, span, p, h2–h6 (S2a); ul, ol, li, dl, dt, dd, time
      // (S4); aside, main, footer, nav (S5a); table, thead, tbody, tr, td, th
      // (S6a-1); input, textarea, select, label, form, fieldset, legend
      // (S6a-2; file inputs stay raw and frozen); img, iframe, progress
      // (S7-2, none frozen); pre (S7b-1, by CodeBlock, none frozen); header
      // and h1 (S5b-2b, by the page types' PageHeader, none frozen). section
      // and article wait for S5b's Section; button comes later.
      'ax-ui/no-raw-elements': ['error', { elements: ['div', 'span', 'p', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'time', 'h2', 'h3', 'h4', 'h5', 'h6', 'aside', 'main', 'footer', 'nav', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'input', 'textarea', 'select', 'label', 'form', 'fieldset', 'legend', 'img', 'iframe', 'progress', 'pre', 'header', 'h1'] }],
      // Radix, @project-ax/ui internals, and the shadcn modules S3, S4, S6a-1, S6a-2, S7-2, S5b-2b (breadcrumb),
      // S6b-4 (dialog, sheet, popover, collapsible) and S8-1 (button, separator, spinner, toggle, toggle-group;
      // alert was already listed) replaced. S8-1 also deleted src/components/ui/, so channel-web has no shadcn
      // module left; the list keeps every name so a re-added one stays banned.
      'ax-ui/no-internal-imports': ['error', { uiModules: ['alert', 'skeleton', 'empty', 'badge', 'card', 'dropdown-menu', 'tooltip', 'tabs', 'table', 'input', 'textarea', 'label', 'select', 'checkbox', 'switch', 'radio-group', 'field', 'input-group', 'command', 'progress', 'breadcrumb', 'dialog', 'sheet', 'popover', 'collapsible', 'button', 'separator', 'spinner', 'toggle', 'toggle-group'] }],
      'ax-ui/custom-section': 'error',
      'ax-ui/composites-only-preset': 'error',
      'ax-ui/define-composite': 'error',
    },
  },
  {
    // Composites (src/composites/) are where channel-web writes Tailwind,
    // through the restricted preset (@project-ax/ui/tailwind-preset); raw
    // elements and className are how they apply it, so those two rules are
    // off here. style, arbitrary values and the three S2c rules
    // (custom-section, composites-only-preset, define-composite) are
    // inherited from the block above.
    //
    // The import ban runs at full scope here, because composites use only
    // public exports (spec section 9). Its options are written `{}` on purpose:
    // flat config keeps an earlier block's options when a later one gives only
    // a severity, so a bare 'error' would keep the page-side `uiModules` list.
    //
    // The ax-ui plugin comes from the block above; don't declare it again.
    // Keep this `files` glob different from the block above: the ratchet
    // (scripts/ui-suppressions-ratchet.mjs) reads that one block only.
    files: ['packages/channel-web/src/composites/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    rules: {
      'ax-ui/no-classname': 'off',
      'ax-ui/no-raw-elements': 'off',
      'ax-ui/no-internal-imports': ['error', {}],
    },
  },
);
