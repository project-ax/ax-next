/**
 * What is in the files of a skill, read once when the first one is opened.
 *
 * Where a page compares them with what everyone has now, it names the `version` of that. A text of another version is
 * never given out as the current one: when the page moves on, the old texts go and are read again, and when the server
 * is ahead, what the page shows is read again first. The files themselves are a snapshot and never change.
 */
import { useEffect, useRef, useState } from 'react';
import type { BundleFile } from '@ax/skills';
import { logRequestFailure } from './http';
import { toReadOutcome, type ReadOutcome } from './read-register';

/** What is in them, by path. */
export type ByPath = ReadonlyMap<string, string>;

export interface FilesAnswer {
  files: BundleFile[];
  /** What the changed and removed ones say for everyone now, and the version those are from. */
  replaces?: BundleFile[];
  replacesVersion?: string | null;
}

interface Options {
  read: () => Promise<FilesAnswer>;
  /** There is no such skill, or no such question, any more. */
  onGone: () => void;
  /** What the page compares with. Leave both out where it compares nothing. */
  compared?: { version: string | null; /** Read again what the page shows. */ refresh: () => Promise<void> };
}

export interface FileTexts {
  /** Null until they are read. */
  files: ByPath | null;
  /** Null until they are read, and again from the moment the page compares with another version. */
  replaces: ByPath | null;
  compares: boolean;
  /** Why the last read has no texts for us. */
  failed: ReadOutcome | null;
  /** Texts that were here are out of date, and the ones that take their place are on their way. */
  outdated: boolean;
  /** Read them, unless they are here or on their way. `again`: whatever there is. */
  load: (again?: boolean) => void;
}

/** The list and the files are two answers. This often they may be of two versions before we say that it doesn't work. */
const TRIES = 3;
const byPath = (files: BundleFile[]): ByPath => new Map(files.map((f) => [f.path, f.contents]));

export function useFileTexts({ read, onGone, compared }: Options): FileTexts {
  const version = compared?.version;
  const [texts, setTexts] = useState<{ files: ByPath; replaces: ByPath; version: string | null | undefined } | null>(null);
  const [failed, setFailed] = useState<ReadOutcome | null>(null);
  const isCurrent = texts !== null && texts.version === version;
  /** The newest read, and the one under way, if any. */
  const newest = useRef(0);
  const underWay = useRef<number | null>(null);
  const page = useRef({ read, onGone, compared });
  page.current = { read, onGone, compared };

  async function load(again = false): Promise<void> {
    if (!again && (underWay.current !== null || isCurrent)) return;
    const mine = ++newest.current;
    const isOver = () => mine !== newest.current;
    underWay.current = mine;
    setFailed(null);
    let outcome: ReadOutcome | null = 'failed';
    try {
      for (let tries = 1; tries <= TRIES; tries++) {
        const answer = await page.current.read();
        if (isOver()) return;
        const asked = page.current.compared;
        if (asked === undefined || answer.replacesVersion === asked.version) {
          setTexts({ files: byPath(answer.files), replaces: byPath(answer.replaces ?? []), version: asked?.version });
          outcome = null;
          break;
        }
        // The page may move on with this, and then the read that starts for that is the one that counts.
        await asked.refresh();
        if (isOver()) return;
      }
    } catch (e) {
      if (isOver()) return;
      logRequestFailure(e, 'skill-files');
      outcome = toReadOutcome(e);
    }
    underWay.current = null;
    setFailed(outcome);
    if (outcome === 'gone') page.current.onGone();
  }

  const start = useRef(load);
  start.current = load;
  useEffect(() => {
    // Another version, after somebody opened a file.
    if (newest.current > 0) void start.current(true);
  }, [version]);

  return {
    files: texts?.files ?? null,
    replaces: isCurrent ? texts.replaces : null,
    compares: compared !== undefined,
    failed,
    outdated: texts !== null && !isCurrent && failed === null,
    load: (again) => void load(again),
  };
}
