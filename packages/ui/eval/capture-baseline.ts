/**
 * Baseline capture: full-page screenshots + axe counts of channel-web.
 * Re-run for the "after" set, through the identical path, so only CSS differs.
 *
 * Two modes:
 *
 *  --kind (the real baseline): a production build of channel-web served by `vite preview`, which
 *    proxies /api and /auth to a backend, signed in as an existing admin. The script itself only
 *    navigates and GETs.
 *      kubectl --context kind-ax-next-dev -n ax-next port-forward svc/ax-next-host 19090:9090
 *      pnpm --filter @ax/channel-web exec vite build
 *      AX_BACKEND_URL=http://localhost:19090 pnpm --filter @ax/channel-web exec vite preview --port 5173 --strictPort
 *      AX_SESSION_TOKEN=<live session token> AX_HTTP_COOKIE_KEY=<64 hex> \
 *        pnpm --filter @project-ax/ui exec tsx eval/capture-baseline.ts [<outDir>] --kind
 *    Why `vite preview` and not `vite dev`: dev's dependency optimizer cannot serve the chat-visuals
 *    `ax-vendor/*?raw` imports, so the agent page crashes under `dev`. Preview reuses the same proxy
 *    config, so the browser still talks to http://localhost:5173.
 *    The token and key come from the environment only. The `ax_auth_session` cookie is signed in
 *    memory by the local `signSessionCookie` below (it mirrors http-server's `signCookieValue`) and is
 *    never written or logged.
 *
 *  default (mock): channel-web's dev server with its mock backend (AX_BACKEND_URL unset); reaches
 *    only the sign-in page and error states. Kept for offline use.
 *
 * Output: <outDir>/<route>-<width>-<theme>.png; <outDir>/axe.json (raw, local only); and
 * <outDir>/axe-summary.json (rule, impact and node count only, safe to commit). Axe counts
 * serious + critical violation nodes per route, light theme at 1440 wide only.
 *
 * Exits non-zero if any shot failed.
 *
 * Never use waitUntil 'networkidle': the app holds an SSE stream open.
 */
import { chromium, type BrowserContext, type Page } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const kind = args.includes('--kind');
const positional = args.filter((a) => !a.startsWith('--'));
const onlyArg = args.find((a) => a.startsWith('--only='));
const only = onlyArg ? new Set(onlyArg.slice(7).split(',')) : null;
// Kind captures hold real data from a dev cluster and must never be committed: by default they
// go outside the repo. Only axe-summary.json (rule ids, impacts, counts) is safe to commit.
const outDir = resolve(positional[0] ?? (kind ? join(homedir(), 'ax-ui-eval', 'capture') : 'eval/results/baseline'));
const baseUrl = positional[1] ?? 'http://localhost:5173';

interface Route {
  name: string;
  /** Put the page in the state to shoot (navigate, click). Must be read-only. */
  go: (page: Page, ctx: BrowserContext) => Promise<unknown>;
  /** Visible text that proves the state is ready. */
  expect: string | RegExp;
  /** A heading of the page itself (not the sidebar), checked by role. Stricter than `expect`. */
  heading?: string | RegExp | undefined;
  signedIn: boolean;
}

const SETTLE_MS = 1200;
const nav = (page: Page, path: string) => page.goto(`${baseUrl}${path}`, { waitUntil: 'load' });

async function getJson<T>(ctx: BrowserContext, path: string): Promise<T> {
  const r = await ctx.request.get(`${baseUrl}${path}`);
  if (!r.ok()) throw new Error(`GET ${path} -> ${r.status()}`);
  return (await r.json()) as T;
}

const openSettings = async (page: Page) => {
  await nav(page, '/workspace');
  await page.getByRole('button', { name: /Open navigation|Admin/ }).first().waitFor();
  // On a narrow screen the sidebar (and the user menu in it) sits behind a button.
  const burger = page.getByRole('button', { name: 'Open navigation' });
  if (await burger.isVisible()) await burger.click();
  await page.getByRole('button', { name: /Admin/ }).last().click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Back to workspace' }).waitFor();
};
const settingsTab = (label: string, admin: boolean): Route['go'] => async (page) => {
  await openSettings(page);
  // On a narrow screen the settings list sits behind a button.
  const opener = page.getByRole('button', { name: 'Open settings navigation' });
  if (await opener.isVisible()) await opener.click();
  const nav_ = page.getByRole('navigation', { name: 'Settings' });
  if (admin) {
    const trigger = nav_.getByRole('button', { name: 'Administration' });
    // Collapsible: only expand when its items are hidden.
    if (!(await nav_.getByRole('button', { name: label, exact: true }).isVisible())) await trigger.click();
  }
  await nav_.getByRole('button', { name: label, exact: true }).click();
};

/** The heading each Settings tab renders in its own pane (the tab label alone also matches the sidebar). */
const TAB_HEADING: Record<string, string | RegExp> = {
  Skills: 'Skills', Sites: 'Sites', Agents: 'Agents', Routines: 'Routines', Storage: 'Storage',
  Connectors: 'Connectors', 'AI model keys': 'AI model keys', Models: 'Available models',
  'Helper model': 'Helper model', 'Sign-in methods': 'Sign-in methods', Teams: 'Teams', Slack: 'Slack',
  Branding: 'Branding', Usage: 'Usage and limits',
};

const SETTINGS_USER_TABS = ['Skills', 'Sites', 'Agents', 'Routines', 'Storage'];
const SETTINGS_ADMIN_TABS = [
  'Connectors', 'AI model keys', 'Models', 'Helper model', 'Sign-in methods', 'Teams', 'Slack', 'Branding', 'Usage',
];
const AGENT_SETTINGS = ['instructions', 'model', 'connectors', 'slack', 'apps', 'memory', 'skills', 'routines'];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** The first agent the signed-in user can see; the agent routes are shot on it. */
async function firstAgent(ctx: BrowserContext): Promise<{ agentId: string }> {
  const [a] = await getJson<{ agentId: string }[]>(ctx, '/api/chat/agents');
  if (!a) throw new Error('no agents on this backend');
  return a;
}

function kindRoutes(): Route[] {
  const r: Route[] = [
    { name: 'sign-in', signedIn: false, expect: 'Sign in with Google', go: (p) => nav(p, '/') },
    { name: 'today', signedIn: true, expect: 'Today', go: (p) => nav(p, '/workspace') },
    {
      // The agent's page opens on its most recent existing conversation. Nothing is sent.
      name: 'agent-conversation', signedIn: true, expect: 'Conversation',
      go: async (p, c) => {
        const a = await firstAgent(c);
        await nav(p, `/workspace/agents/${encodeURIComponent(a.agentId)}`);
      },
    },
    {
      name: 'agent-files', signedIn: true, expect: 'Files',
      go: async (p, c) => {
        const a = await firstAgent(c);
        await nav(p, `/workspace/agents/${encodeURIComponent(a.agentId)}`);
        await p.getByRole('radio', { name: 'Files' }).click();
      },
    },
    { name: 'tasks', signedIn: true, expect: 'Tasks', go: (p) => nav(p, '/workspace/tasks') },
    {
      name: 'task', signedIn: true, expect: /./, heading: /./,
      go: async (p, c) => {
        const { tasks } = await getJson<{ tasks: { agentId: string; routineId: string }[] }>(c, '/api/workspace/tasks');
        const t = tasks[0];
        if (!t) throw new Error('no tasks on this backend');
        await nav(p, `/workspace/tasks/${encodeURIComponent(t.agentId)}/${encodeURIComponent(t.routineId)}`);
      },
    },
  ];
  for (const s of AGENT_SETTINGS) {
    r.push({
      name: `agent-settings-${s}`, signedIn: true, expect: /./, heading: / settings$/, // "<agent name> settings": any first agent
      go: async (p, c) => {
        const a = await firstAgent(c);
        await nav(p, `/workspace/agents/${encodeURIComponent(a.agentId)}/settings/${s}`);
      },
    });
  }
  for (const t of SETTINGS_USER_TABS) r.push({ name: `settings-${slug(t)}`, signedIn: true, expect: t, heading: TAB_HEADING[t], go: settingsTab(t, false) });
  for (const t of SETTINGS_ADMIN_TABS) r.push({ name: `admin-${slug(t)}`, signedIn: true, expect: t, heading: TAB_HEADING[t], go: settingsTab(t, true) });
  return r;
}

const SHARE_CODE = 'A'.repeat(32);
const mockRoutes: Route[] = [
  { name: 'sign-in', path: '/', signedIn: false, expect: 'Sign in with Google' },
  { name: 'workspace-load-error', path: '/', signedIn: true, expect: 'We could not load your workspace' },
  { name: 'shared-artifact-load-error', path: `/a/${SHARE_CODE}`, signedIn: true, expect: 'We couldn’t open this' },
  { name: 'apps-approve-load-error', path: '/apps/approve/slack/app1/c0123456789', signedIn: true, expect: "We couldn't load this" },
].map((m) => ({
  name: m.name, signedIn: m.signedIn, expect: m.expect,
  go: async (p: Page) => {
    if (m.signedIn) {
      await nav(p, '/auth/sign-in/google');
      await p.waitForTimeout(1500);
    }
    await nav(p, m.path);
  },
}));

const ROUTES: Route[] = (kind ? kindRoutes() : mockRoutes).filter((r) => !only || only.has(r.name));
const VIEWPORTS = [{ w: 1440, h: 900 }, { w: 390, h: 844 }];
const THEMES = ['light', 'dark'] as const;

/**
 * The `ax_auth_session` wire value: `<base64url(token)>.<base64url(HMAC-SHA256(key, token))>`, key =
 * the 32 bytes behind AX_HTTP_COOKIE_KEY (64 hex chars). Source of truth for the format:
 * packages/http-server/src/cookies.ts (`signCookieValue`). Kept local so this script does not reach
 * into another package's dist.
 */
function signSessionCookie(keyHex: string, token: string): string {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error('AX_HTTP_COOKIE_KEY must be 64 hex characters (32 bytes)');
  const payload = Buffer.from(token, 'utf8');
  const sig = createHmac('sha256', Buffer.from(keyHex, 'hex')).update(payload).digest();
  return `${payload.toString('base64url')}.${sig.toString('base64url')}`;
}

async function addSession(ctx: BrowserContext) {
  const token = process.env.AX_SESSION_TOKEN;
  const keyHex = process.env.AX_HTTP_COOKIE_KEY;
  if (!token || !keyHex) throw new Error('--kind needs AX_SESSION_TOKEN and AX_HTTP_COOKIE_KEY in the environment');
  const wire = signSessionCookie(keyHex, token);
  await ctx.addCookies([{
    name: 'ax_auth_session', value: wire,
    domain: 'localhost', path: '/', httpOnly: true, secure: false, sameSite: 'Lax',
  }]);
}

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const axe: Record<string, { serious: number; critical: number; rules: string[] }> = {};
const failed: string[] = [];
for (const route of ROUTES) {
  for (const vp of VIEWPORTS) {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
      try {
        if (kind && route.signedIn) await addSession(ctx);
        // The app re-reads its persisted theme when the workspace shell mounts (hydrateTheme), which wipes a
        // data-theme set from outside before then. Persist it the way the app does, so it survives the mount.
        await ctx.addInitScript((t) => localStorage.setItem('ax-theme', t), theme);
        const page = await ctx.newPage();
        await route.go(page, ctx);
        await page.getByText(route.expect).first().waitFor({ timeout: 20_000 });
        if (route.heading) await page.getByRole('heading', { name: route.heading, exact: typeof route.heading === 'string' }).first().waitFor({ timeout: 20_000 });
        // AsyncState renders its loading skeleton as role=status aria-busy=true: shoot only after every one is gone.
        await page.locator('[role="status"][aria-busy="true"]').first().waitFor({ state: 'detached', timeout: 20_000 });
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(SETTLE_MS);
        await page.screenshot({ path: `${outDir}/${route.name}-${vp.w}-${theme}.png`, fullPage: true });
        if (vp.w === 1440 && theme === 'light') {
          const res = await new AxeBuilder({ page }).analyze();
          const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
          const n = (imp: string) => bad.filter((v) => v.impact === imp).reduce((a, v) => a + v.nodes.length, 0);
          axe[route.name] = { serious: n('serious'), critical: n('critical'), rules: bad.map((v) => `${v.id} (${v.impact}, ${v.nodes.length})`) };
        }
        process.stdout.write(`ok   ${route.name}-${vp.w}-${theme}\n`);
      } catch (e) {
        failed.push(`${route.name}-${vp.w}-${theme}`);
        process.stdout.write(`FAIL ${route.name}-${vp.w}-${theme}: ${(e as Error).message.split("\n").slice(0, 4).join(" ")}\n`);
      } finally {
        await ctx.close();
      }
    }
  }
}
await browser.close();
writeFileSync(`${outDir}/axe.json`, JSON.stringify(axe, null, 2) + '\n');
const summary = Object.fromEntries(
  Object.entries(axe).map(([k, v]) => [
    k,
    {
      serious: v.serious,
      critical: v.critical,
      rules: v.rules.map((r) => {
        const m = /^(.+) \((\w+), (\d+)\)$/.exec(r)!;
        return { rule: m[1], impact: m[2], nodes: Number(m[3]) };
      }),
    },
  ]),
);
writeFileSync(`${outDir}/axe-summary.json`, JSON.stringify(summary, null, 2) + '\n');
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
if (failed.length > 0) {
  process.stdout.write(`failed: ${failed.join(', ')}\n`);
  process.exitCode = 1;
}
