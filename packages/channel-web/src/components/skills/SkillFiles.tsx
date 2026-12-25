/**
 * The files of a skill, by name, each opening onto its text. Before a yes, a file says whether it is new or changed or
 * goes away, and the ones that stay as they are fold into one line: a yes keeps them, so they can still be read. One
 * that changes for everyone opens onto what they have now as well.
 *
 * The text is asked for once, when the first file is opened. `useFileTexts` has the rules for reading it again.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ShareFile } from '@ax/skills';
import { Announcer, BulletItem, BulletList, Disclosure, Notice, Stack, Text } from '@project-ax/ui';
import { takeResolutionFocus } from '@/lib/consent-focus';
import { useFileTexts, type FilesAnswer, type FileTexts } from '@/lib/file-texts';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { readNoticeTone, type ReadOutcome } from '@/lib/read-register';
import { PlainText } from './PlainText';

const COULDNT = 'We couldn’t open this just now.';
const FAILED: Record<ReadOutcome, string> = { expired: HTTP_SESSION_ENDED, gone: COULDNT, failed: COULDNT };

/** What is said of a file that isn't the same in both, and of its other text. */
export const WORDS = {
  change: { new: 'new', changed: 'changed', removed: 'removed', other: 'Before this change' },
  choice: { new: 'only in your version', changed: 'different', removed: 'not in your version', other: 'Everyone’s version' },
} as const;
export type FileWords = (typeof WORDS)[keyof typeof WORDS];

type File = Pick<ShareFile, 'path'> & Partial<ShareFile>;

interface Props {
  files: readonly File[];
  read: () => Promise<FilesAnswer>;
  /** There is no such skill, or no such offer, any more. */
  onGone: () => void;
}

/** The files of something that compares with nothing. */
export function SkillFiles({ files, read, onGone }: Props) {
  return <FileRows files={files} texts={useFileTexts({ read, onGone })} />;
}

export function FileRows({ files, texts, words = WORDS.change }: { files: readonly File[]; texts: FileTexts; words?: FileWords }) {
  const draw = (file: File) => <OneFile key={file.path} file={file} texts={texts} words={words} />;
  const same = files.filter((f) => f.change === 'same');
  const whatStays = same.length === 1 ? '1 file stays as it is' : `${same.length} files stay as they are`;
  return (
    <Stack gap="xs">
      {files.filter((f) => f.change !== 'same').map(draw)}
      {same.length > 0 && (
        <Disclosure summary={whatStays}>
          <BulletList label={whatStays}>
            {same.map((f) => (
              <BulletItem key={f.path}>{draw(f)}</BulletItem>
            ))}
          </BulletList>
        </Disclosure>
      )}
      {/* For all of them: every open file shows it. */}
      <Announcer interrupt>{texts.failed === null ? '' : FAILED[texts.failed]}</Announcer>
    </Stack>
  );
}

/**
 * What this name opens can go while the keyboard is on it or in what it opened. Then the keyboard goes to `next`, and
 * the page stays where it is. React runs this while it is all still there.
 */
function useKeepsKeyboard(name: RefObject<HTMLButtonElement | null>, next: (name: HTMLButtonElement) => HTMLElement | null) {
  const to = useRef(next);
  useLayoutEffect(
    () => () => {
      const button = name.current;
      // The name, and what it opens onto, are all there is in here.
      if (button?.parentElement?.contains(document.activeElement)) takeResolutionFocus(to.current(button));
    },
    [name],
  );
}

function OneFile({ file: { path, change }, texts, words }: { file: File; texts: FileTexts; words: FileWords }) {
  const name = useRef<HTMLButtonElement>(null);
  // The box all of this is read in.
  useKeepsKeyboard(name, (button) => button.closest<HTMLElement>('[role="group"]'));
  const shown = {
    path,
    texts,
    // The button that asks for it goes while it is read. The name stays, and what comes is next after it.
    onLoadAgain: () => name.current?.focus(),
  };
  return (
    <Disclosure
      summaryRef={name}
      summary={
        // One run of plain text: the word keeps its place after a name that wraps, and a name with nowhere to break
        // still wraps. `code` would keep it whole, and wider than a phone.
        <Text role="meta" inline>
          <bdi>{path}</bdi>
          {change !== undefined && change !== 'same' && ` · ${words[change]}`}
        </Text>
      }
    >
      <Stack gap="xs">
        <FileText {...shown} of={change === 'removed' ? 'replaces' : 'files'} />
        {change === 'changed' && texts.compares && texts.files !== null && <TextNow {...shown} called={words.other} file={name} />}
      </Stack>
    </Disclosure>
  );
}

type Shown = Omit<FileTextProps, 'of'>;

/** What everyone has now of a file that changes. `file` is the button with its name. */
function TextNow({ file, called, ...shown }: Shown & { called: string; file: RefObject<HTMLButtonElement | null> }) {
  const name = useRef<HTMLButtonElement>(null);
  useKeepsKeyboard(name, () => file.current);
  return (
    <Disclosure summary={called} summaryRef={name}>
      <FileText {...shown} of="replaces" />
    </Disclosure>
  );
}

interface FileTextProps {
  path: string;
  texts: FileTexts;
  of: 'files' | 'replaces';
  onLoadAgain: () => void;
}

function FileText({ path, texts, of, onLoadAgain }: FileTextProps) {
  const start = useRef(texts.load);
  useEffect(() => start.current(), []);
  const { failed } = texts;
  const text = texts[of]?.get(path);
  if (text !== undefined) return text === '' ? <Text role="meta">This file is empty.</Text> : <PlainText text={text} role="code" />;
  if (failed === null && texts[of] === null) return <Text role="meta">Opening it…</Text>;
  const how = failed ?? 'failed';
  return (
    <Notice
      tone={readNoticeTone(how)}
      // All of them couldn't be read: `FileRows` says that, once.
      announce={failed === null}
      {...(how === 'failed'
        ? {
            action: {
              label: 'Try again',
              onClick: () => {
                onLoadAgain();
                texts.load(true);
              },
            },
          }
        : {})}
    >
      {FAILED[how]}
    </Notice>
  );
}
