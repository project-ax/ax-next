/// <reference types="vite/client" />
import type { StoryObj } from '@storybook/react-vite';
import { configure } from 'storybook/test';
import { App } from '@/App';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { BrandingProvider } from '@/lib/branding-context';
import { setTheme } from '@/lib/theme';
import { baseAnswers, meAnswer, type SampleUser } from '../data/base';
import { answering, type Answers } from './answers';

/** What the browser tests read about the screen being shown. */
export interface ScreenReport {
  heading: string;
  /** Requests the sample data had no answer for. */
  unanswered: string[];
  /** Requests still waiting. */
  waiting: number;
  /** When a request last started or finished (`performance.now()`). */
  lastRequestAt: number;
  /** The story still has clicking to do. */
  playing: boolean;
  /** Why the story's clicking stopped early, if it did. */
  playFailure: string | null;
  /** The story shows a failure on purpose, so the app may log one. */
  showsFailure: boolean;
}

declare global {
  interface Window {
    __axScreen?: ScreenReport;
  }
}

export interface ScreenOptions {
  /** The app address, like `/workspace/tasks`. */
  path: string;
  /** The text of a heading that is on screen once the page is ready. */
  heading: string;
  /** Who is signed in. Default `admin`; `null` is signed out. */
  user?: SampleUser | null;
  /** Answers on top of the defaults in `data/base.ts`. Later tables win. */
  answers?: Answers | Answers[];
  /** The page is meant to show that something failed. */
  showsFailure?: boolean;
  /** Runs once the page is ready, to open a dialog or a menu. */
  play?: StoryObj['play'];
}

// The default gives up looking for a button after a second, which a busy CI machine can need just to draw the page.
configure({ asyncUtilTimeout: 15_000 });

// The address Storybook opened, before a story put the app's own address in the bar.
const previewUrl = window.location.href;
const realFetch = window.fetch.bind(window);

function backToPreview(id?: string, theme?: string): void {
  const url = new URL(previewUrl);
  if (id !== undefined) url.searchParams.set('id', id);
  if (theme !== undefined) url.searchParams.set('globals', `theme:${theme}`);
  window.history.replaceState(null, '', url);
}

// A dev-server reload would otherwise ask Storybook for the app's address and get a 404.
import.meta.hot?.on('vite:beforeFullReload', () => backToPreview());

/** A whole app screen: the real app, at an address, with sample answers. */
export function screen({ path, heading, user = 'admin', answers = [], showsFailure = false, play }: ScreenOptions): StoryObj {
  return {
    loaders: [
      async ({ id, globals }) => {
        const theme = globals['theme'] === 'dark' ? 'dark' : 'light';
        if (window.__axScreen !== undefined) {
          // The app keeps state in its modules, so a second screen in this page would show the first one's data.
          backToPreview(id, theme);
          window.location.reload();
          return new Promise(() => {});
        }
        const report: ScreenReport = { heading, unanswered: [], waiting: 0, lastRequestAt: performance.now(), playing: play !== undefined, playFailure: null, showsFailure };
        window.__axScreen = report;
        const answer = answering([baseAnswers, meAnswer(user), ...[answers].flat()], (request) => {
          report.unanswered.push(request);
          console.error(`[story] no sample answer for ${request}`);
        });
        window.fetch = async (input, init) => {
          // Storybook's own index is the one thing that is really fetched.
          if (typeof input === 'string' && input.endsWith('index.json')) return realFetch('/index.json', init);
          report.waiting += 1;
          report.lastRequestAt = performance.now();
          try {
            return await answer(input, init);
          } finally {
            report.waiting -= 1;
            report.lastRequestAt = performance.now();
          }
        };
        // What the app remembers in this browser (an open side panel, say) belongs to the last story, not this one.
        for (const key of Object.keys(localStorage)) if (key.startsWith('ax-')) localStorage.removeItem(key);
        setTheme(theme);
        window.history.replaceState(null, '', path);
        return {};
      },
    ],
    render: () => (
      <ErrorBoundary surface="app">
        <BrandingProvider>
          <App />
        </BrandingProvider>
      </ErrorBoundary>
    ),
    ...(play === undefined
      ? {}
      : {
          play: async (context) => {
            try {
              await play(context);
            } catch (e) {
              window.__axScreen!.playFailure = String(e);
              throw e;
            } finally {
              window.__axScreen!.playing = false;
            }
          },
        }),
  };
}
