import { CodeBlock, codeRowCount, codeRows, InsetBlock, Inline, Stack, StatusBadge, Text, type CodeLine, type StatusTone } from '@project-ax/ui';
import { diffLines, type BundleFileEntry } from '@/lib/bundle-diff';

const STATUS_TONE: Record<BundleFileEntry['status'], StatusTone> = {
  added: 'neutral',
  modified: 'neutral',
  unchanged: 'neutral',
  removed: 'danger',
};

/**
 * Cap on the number of diff rows RENDERED as DOM nodes. Bundle contents are
 * UNTRUSTED and a single file may be up to 256 KiB — a file that is mostly
 * newlines yields hundreds of thousands of diff lines. diffLines already bounds
 * the *computation*, but rendering one line element per line would still freeze
 * the admin review dialog when an admin opens such a share. Above this cap we
 * render the first MAX_RENDERED_DIFF_ROWS rows and a truncation notice — the
 * reviewer sees the file is oversized and is told the remainder is not shown
 * inline (honest, never silent, and bounded DOM).
 *
 * It counts ROWS, not diff lines. diffLines splits on LF only, but `CodeBlock`
 * starts a row (one element) after every mandatory line break — CR, VT, FF,
 * NEL, U+2028 and U+2029 too — so a classic Mac file (CR only) or a share of
 * vertical tabs is ONE diff line drawn as many rows. `codeRows` is the split
 * CodeBlock itself uses, so this count and the drawing can't disagree.
 *
 * Only the rows that will be drawn are split. The rest are counted
 * (`codeRowCount`), never built: one 256 KiB line of vertical tabs is a quarter
 * of a million rows, and the note still says exactly how many were left out.
 */
const MAX_RENDERED_DIFF_ROWS = 500;

function toCodeLine(line: ReturnType<typeof diffLines>[number]): CodeLine {
  if (line.type === 'add') return { text: line.text, change: 'added' };
  if (line.type === 'remove') return { text: line.text, change: 'removed' };
  return { text: line.text };
}

/**
 * Renders one bundle file's body. Contents are UNTRUSTED — they render as
 * escaped text in `CodeBlock` (React text nodes), never as HTML.
 */
function FileBody({ entry }: { entry: BundleFileEntry }) {
  if (entry.status === 'unchanged') {
    return <Text role="meta">Unchanged.</Text>;
  }
  // added → all-add diff; removed → all-remove diff; modified → real diff.
  // Each line becomes the rows CodeBlock draws for it, marked like the line,
  // until the cap; past it, rows are only counted.
  const shown: CodeLine[] = [];
  let hidden = 0;
  for (const diffLine of diffLines(entry.before ?? '', entry.after ?? '')) {
    const line = toCodeLine(diffLine);
    const room = MAX_RENDERED_DIFF_ROWS - shown.length;
    const rows = room > 0 ? codeRows(line.text, room) : [];
    for (const text of rows) shown.push({ ...line, text });
    hidden += codeRowCount(line.text) - rows.length;
  }
  return (
    <>
      <CodeBlock lines={shown} bounded />
      {hidden > 0 && (
        <Text role="meta">
          … {hidden.toLocaleString()} more line{hidden === 1 ? '' : 's'} not shown inline (file too
          large to diff in full).
        </Text>
      )}
    </>
  );
}

export function BundleDiffView({ entries }: { entries: BundleFileEntry[] }) {
  return (
    <Stack gap="md">
      {entries.map((entry) => (
        <InsetBlock key={entry.path}>
          <Stack gap="sm">
            {/* `wrap`: a path too long to share its row pushes the badge under it, whole, instead of squeezing it. */}
            <Inline justify="between" align="start" gap="sm" wrap>
              <Text role="code">{entry.path}</Text>
              <StatusBadge tone={STATUS_TONE[entry.status]}>{entry.status}</StatusBadge>
            </Inline>
            <FileBody entry={entry} />
          </Stack>
        </InsetBlock>
      ))}
    </Stack>
  );
}
