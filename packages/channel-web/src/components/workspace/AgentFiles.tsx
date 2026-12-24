/**
 * The files the agent has: its cwd and HOME.
 *
 * "Files" is where a deliverable lands when nobody said where. It is a real
 * filesystem, so it is a TREE and you walk it.
 *
 * Read-only on purpose: these are the agent's outputs, and the useful question
 * here is "what did it produce", not "let me edit it". Editing belongs to
 * Memory, where the human genuinely is an author.
 *
 * WHAT THIS TAB WILL NOT DO IS GUESS. There are several different things an
 * empty middle can mean, and each one gets its own sentence:
 *
 *   - the listing failed        → an error, with a way to retry.
 *   - no file area              → "we cannot reach it", and retrying is
 *                                 pointless, so we do not offer a button that
 *                                 pretends otherwise.
 *   - the listing is loading    → "Loading", not "nothing yet".
 *   - the agent has written none → the empty state, which is the ONLY one that
 *                                 makes a claim about the agent.
 *
 * Collapsing any of the others into the last would tell someone their agent has
 * produced nothing when we simply did not look. That is design rule H7, and it
 * is why the list takes an error object rather than an
 * `entries.length === 0` shortcut.
 *
 * At the root the hook answers "the agent wrote nothing" and "this deployment
 * stores nothing" separately (TASK-403 — see the header of `lib/user-files.ts`),
 * so each half gets the plain sentence it deserves.
 *
 * Everything on screen here is AGENT-AUTHORED. Filenames arrive already fenced
 * by the server (`name`), the raw `path` is a key we never render, and bodies
 * are rendered either as markdown through the package's shared renderer — with
 * images off and no artifact widening — or as plain preformatted text.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Folder,
} from 'lucide-react';
import { AsyncState, Button, Card, CodeBlock, CustomSection, EmptyState, Inline, Markdown, NavItem, NavSection, Notice, Stack, Text, StatusBadge } from '@project-ax/ui';
import { FolderCrumb } from '@/composites/FolderCrumb';
import { DOWNLOAD_STARTED_NOTE, useFileDownload } from '@/lib/file-download';
import { useIsCompact } from '@/lib/use-compact';
import { parentDirOf, useAgentUserFiles, type UserFileBody } from '@/lib/user-files';

/**
 * Which bodies get rendered as a document rather than as source.
 *
 * Deliberately just markdown. A `.py` or a `.json` rendered through a markdown
 * parser is not "nicely formatted", it is quietly mangled — lines silently
 * joined into paragraphs, `#` comments promoted to headings. Source is shown
 * as source.
 */
function isMarkdown(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

/** The last path segment, for the viewer's heading. */
function basename(name: string): string {
  const cut = name.lastIndexOf('/');
  return cut === -1 ? name : name.slice(cut + 1);
}

/**
 * One file's body. The server decodes it through `decodeFileBody`, so "this is
 * not text" (`clipped: 'binary'`) and "this was cut short" (`'too-large'`) are
 * its words, not ours.
 */
function FileBodyView({ file }: { file: UserFileBody }) {
  if (file.clipped === 'binary') {
    return (
      <Text role="meta">
        This one isn&rsquo;t text — it might be an image, a PDF, or something
        else we can&rsquo;t show as words. It is still there; we just have
        nothing readable to put on the screen.
      </Text>
    );
  }
  const body = file.body ?? '';
  return (
    <Stack gap="md">
      {file.clipped === 'too-large' && (
        <Notice tone="info">
          This file is long, so we&rsquo;re showing the beginning of it. The
          rest is still there — we just stopped reading at a sensible place.
        </Notice>
      )}
      {body.trim().length === 0 ? (
        <Text role="meta">
          This file is empty.
        </Text>
      ) : isMarkdown(file.path) ? (
        <Markdown text={body} />
      ) : (
        <CodeBlock text={body} />
      )}
    </Stack>
  );
}

export function AgentFiles({
  agentId,
  agentName,
  onCount,
}: {
  agentId: string;
  agentName: string;
  onCount?: (count: number | null) => void;
}) {
  const durable = useAgentUserFiles(agentId);
  const count = durable.loading || durable.error
    ? null : durable.entries.filter(entry => entry.kind === 'file').length;
  useEffect(() => { onCount?.(count); }, [count, onCount]);

  /**
   * Below `md` this tab shows ONE pane at a time (TASK-455).
   *
   * THE ARITHMETIC, as it was when this was written. The list was a fixed
   * 260px column beside the viewer; on a 390px phone that left the viewer
   * 130px, and a 130px column cannot hold a file. It was the fourth fixed-width
   * column in this shell and the one TASK-404 deliberately skipped, because the
   * other three collapse by hiding and this one cannot: both halves are content
   * somebody came here for. The panes are stacked now, but one at a time is
   * still the right answer on a phone: the list is the whole screen there.
   *
   * WHY DRILL-IN AND NOT A SHEET, which is what TASK-404 did for the rail. The
   * rail is *supplementary* — the conversation is the thing, the rail is beside
   * it, so putting the rail behind a trigger leaves the screen showing the
   * point of the page. Here the list IS the point until a file is open: with
   * the list behind a trigger, opening the Files tab would land on a blank pane
   * reading "Pick a file to read it." and a button, which is a dead end
   * dressed as a screen. List first, viewer on tap, a way back — the pattern
   * every phone file browser already taught the reader.
   *
   * A FOLDER IS NOT A DRILL-IN. Stepping into `reports/` re-lists in place and
   * stays on the list; only opening a FILE crosses to the viewer. Two different
   * motions that happen to be one tap each, and conflating them would put the
   * reader in the viewer every time they tried to navigate.
   */
  const compact = useIsCompact();
  /**
   * Whether the phone is on the viewer side. It is a PREFERENCE, not the
   * truth: `showViewer` below also requires something to actually be selected,
   * so any path that drops the selection — an agent switch — returns to the
   * list on its own rather than stranding the reader on a pane with nothing in
   * it and a back button.
   */
  const [drilledIn, setDrilledIn] = useState(false);

  const selectDurable = (path: string) => {
    durable.openFile(path);
    setDrilledIn(true);
  };

  const durableSelected = durable.filePath;

  const hasSelection = durableSelected !== null;
  /*
    Above `md` BOTH are true and this whole branch is inert — both panes show,
    the list above the viewer. Below it they are complements, which
    is what makes "one pane at a time" a property of the expression rather than
    of two `useState`s that have to be kept agreeing.
  */
  const showViewer = !compact || (drilledIn && hasSelection);
  const showList = !compact || !showViewer;

  /*
    THE SELECTION SURVIVES THE TRIP BACK, deliberately. Going back clears the
    pane, not the file: the row you were reading is still the highlighted one
    when the list comes back, so "where was I" is answered by the screen. It is
    also what gives the focus effect below something to aim at.
  */
  const backToList = () => setDrilledIn(false);

  /*
    FOCUS FOLLOWS THE PANE. Each of these two taps UNMOUNTS the control that
    was clicked, so without this `document.activeElement` falls back to
    `<body>` and a keyboard or screen-reader user is dropped at the top of the
    document on every drill-in and every drill-out. Going in lands on the way
    out; coming back lands on the row you came from.

    `useLayoutEffect`, not `useEffect` (TASK-451): a passive effect runs as a
    task AFTER commit, leaving a real window in which the target is mounted and
    focusable while focus is still on `<body>`.

    Gated on a CHANGE in `showViewer` rather than on its value, so an unrelated
    re-render — a listing settling, a body arriving — cannot yank focus out of
    whatever the reader is doing. And gated on `compact`, so crossing `md` on a
    resize updates the latch without stealing focus: above `md` both panes are
    on screen and nothing was unmounted to need rescuing.
  */
  const backRef = useRef<HTMLButtonElement>(null);
  /*
    ONE REF, HANDED TO THE ROW THAT IS SELECTED. Only that row is ever given
    it, so at most one row claims it.

    `.current` can also be legitimately null: the selected row is only rendered
    when the listing is showing rows, so the optional call below is the only
    thing keeping a drill-out into an errored listing from throwing.
  */
  const selectedRowRef = useRef<HTMLButtonElement>(null);
  const wasShowingViewer = useRef(showViewer);
  useLayoutEffect(() => {
    if (wasShowingViewer.current === showViewer) return;
    wasShowingViewer.current = showViewer;
    if (!compact) return;
    (showViewer ? backRef.current : selectedRowRef.current)?.focus();
  }, [compact, showViewer]);

  /*
    A `missing` on the ROOT is not an error any more, it is the empty
    state. The hook only reports `missing` once the file area itself resolved
    (`unavailable` is the answer when it did not), so at the root it means one
    thing: this agent has not written anything yet. Drawing that in a red alert
    next to a separate, identically-meant "hasn't put any files here yet" would
    be two spellings of one fact for the reader to reconcile.

    It is keyed off `error.path`, NOT off `dirPath`. `dirPath` only moves on a
    SUCCESSFUL listing, so after a failed step into `reports/` it still reads
    `''` — and this would then call that failure the root's and tell somebody
    their agent has written nothing while the root listing they are looking at
    lists files.
  */
  const durableRootEmpty =
    durable.error !== null &&
    durable.error.kind === 'missing' &&
    durable.error.path === '';
  const durableError = durableRootEmpty ? null : durable.error;

  /* The breadcrumb trail for wherever we are in the files. */
  const crumbs: Array<{ label: string; path: string }> = [
    { label: 'Files', path: '' },
  ];
  if (durable.dirPath !== '') {
    let acc = '';
    for (const seg of durable.dirPath.split('/')) {
      acc = acc === '' ? seg : `${acc}/${seg}`;
      crumbs.push({ label: seg, path: acc });
    }
  }

  return (
    <Stack gap="xl">
      {/*
        No width of its own: the panel this tab sits in decides it, and pads and
        scrolls it too.
      */}
      {showList && (
        /*
          ---- the agent's own working files ----
          No title here: the panel around this tab (the aside, or the sheet on a phone) is already titled "Files",
          with the count beside it.
        */
        <Stack gap="md">
          {/*
            Hidden when the root read came back missing. `dirPath` is the last
            SUCCESSFUL listing, so a root read that 404s from inside a folder
            would leave a trail reading "Files / reports" over a note saying
            this agent has put nothing anywhere — two true sentences that
            cannot both be describing the same screen.
          */}
          {durable.dirPath !== '' && !durableRootEmpty && (
            <Inline gap="xs" wrap>
              {crumbs.map((c, i) =>
                i === crumbs.length - 1 ? (
                  <Text key={c.path} role="meta" wrap="words">
                    {c.label}
                  </Text>
                ) : (
                  <Inline key={c.path} gap="xs">
                    <CustomSection reason="An ancestor folder name is agent-written and unbounded; the package Button never wraps or shrinks, so a long one ran off the panel.">
                      <FolderCrumb label={c.label} onOpen={() => durable.openDir(c.path)} />
                    </CustomSection>
                    <ChevronRight size={13} aria-hidden="true" />
                  </Inline>
                ),
              )}
            </Inline>
          )}

          {durableError !== null ? (
            /*
              The two actions do DIFFERENT things, which is why they are not one
              handler with two labels.

              "Try again" re-reads where we are, because the read is what failed.
              "Go back" leaves — and it has to leave to the missing path's PARENT,
              not to `dirPath`. `dirPath` is the last successful listing, so when a
              folder we were already standing in vanishes and we re-request it, they
              are the same path: a reload would re-fetch the folder that just 404'd
              and land on its own error, a button that loops on the thing it offers
              to escape.

              `unavailable` gets no button: the file area did not resolve at all in
              this deployment, so there is nothing to come back for, and an offer to
              retry would send somebody hunting for something that was never there.
            */
            <Notice
              tone="danger"
              {...(durableError.kind === 'unavailable'
                ? {}
                : durableError.kind === 'missing'
                  ? {
                      action: {
                        label: 'Go back',
                        onClick: () => durable.openDir(parentDirOf(durableError.path) ?? ''),
                        busy: durable.loading,
                      },
                    }
                  : { action: { label: 'Try again', onClick: durable.reload, busy: durable.loading } })}
            >
              {durableError.kind === 'unavailable'
                ? `This server isn’t set up to keep ${agentName}’s files, so there’s nothing for us to open.`
                : durableError.kind === 'missing'
                  ? // A `missing` that got this far is about a folder we walked into, not about the
                    // file area. The root's version is the empty state and never reaches here.
                    `That folder isn’t here any more. It may have been renamed or deleted since we drew this list.`
                  : `We could not read ${agentName}’s files. Nothing was lost; we just could not look right now.`}
            </Notice>
          ) : durableRootEmpty ? (
            /*
              A 404 on the root. Same sentence as a root listing that came
              back empty, because it is the same fact — and `entries` is NOT
              consulted here, since a failed listing leaves the previous
              folder's rows in it.
            */
            <EmptyState title={`${agentName} hasn’t put any files here yet.`} />
          ) : durable.loading && durable.entries.length === 0 ? (
            <AsyncState status="loading" skeleton="rows" loadingLabel="Loading files" />
          ) : durable.entries.length === 0 ? (
            /*
              Reachable only after a listing that actually succeeded, which is
              what makes it safe to say something about the agent here.
            */
            <EmptyState
              title={durable.dirPath === ''
                ? `${agentName} hasn’t put any files here yet.`
                : 'This folder is empty.'}
            />
          ) : (
            <Stack gap="xs">
              <NavSection label="Files and folders" hideLabel>
                {durable.entries.map((e) => (
                  <NavItem
                    key={e.path}
                    icon={e.kind === 'dir' ? Folder : FileText}
                    label={e.name}
                    current={e.path === durableSelected}
                    {...(e.path === durableSelected ? { ref: selectedRowRef } : {})}
                    onSelect={() =>
                      e.kind === 'dir' ? durable.openDir(e.path) : selectDurable(e.path)
                    }
                  />
                ))}
              </NavSection>
              {durable.truncated && (
                <Text role="meta">
                  Showing the first {durable.entries.length}. There are more
                  files in this folder than we list here.
                </Text>
              )}
            </Stack>
          )}
        </Stack>
      )}

      {showViewer && (
        <Stack gap="md">
          {/*
            THE ONLY WAY OUT, so it is not inside `FileViewer`'s branches.

            On a phone the list is unmounted while this pane is up, which makes
            this control the entire exit. Put it below with the body and a
            failed open — or one stuck on "Opening…" — would be a screen with an
            error on it and nothing to press. It sits ABOVE the filename, on a
            row of its own: the filename wraps on its own line now and Download
            sits under it, so nothing up here needs this button's width, and the
            way out is the first thing on the pane.

            "Back", not "All files". Back can legitimately land you inside
            `reports/` — you can open a file from any folder, and the list
            returns to the folder you left it on — so a label naming the root
            would be wrong exactly when the reader is deepest and least sure
            where they are. "Back" is true at every depth, and it does not
            collide with the other things on this surface already called Files
            (the tab, the panel, the breadcrumb root).
          */}
          {compact && (
            <Inline>
              <Button ref={backRef} intent="quiet" size="sm" icon={ChevronLeft} onClick={backToList}>
                Back
              </Button>
            </Inline>
          )}
          {/*
            THE KEY IS ON THE COMPONENT, and it has to be. `FileViewer` owns the
            download's state — the in-flight ref and the failure sentence — and
            both belong to ONE file. Without a key React reuses the same instance
            across a file switch (it renders at the same position), and that
            state comes with it: the sentence "we could not
            download that" ends up over a file whose download was never
            attempted, which is the same lie this tab spends its whole existence
            avoiding, just pointed at a smaller thing. Worse, the in-flight ref
            survives too, so the next file's first Download click is swallowed
            while its button says "Getting it…".

            `agentId` is part of it for completeness rather than for a bug you
            can reproduce today: the file hook drops its selection when the
            agent changes, so this pane unmounts before an identical path under a
            different agent could ever reach it. That reset lives in another
            file, this key does not depend on it, and no test can tell the
            difference — which is exactly why it is written down instead of
            claimed.
          */}
          {durableSelected !== null ? (
            <FileViewer
              key={`${agentId}:${durableSelected}`}
              rawPath={durableSelected}
              label={durable.file?.name ?? basename(durableSelected)}
              agentId={agentId}
              agentName={agentName}
              loading={durable.fileLoading}
              failed={durable.fileError !== null}
              file={durable.file}
              onRetry={durable.reloadFile}
            />
          ) : (
            /*
              Desktop only, in practice. Below `md` this pane is not mounted
              until something IS selected, so nothing-selected shows the list —
              which is the answer this sentence was asking the reader to go find.
            */
            <Text role="meta">
              Pick a file to read it.
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}

/**
 * The right-hand pane for whichever file is open.
 *
 * Takes the raw key ONLY to address the download with, and never renders it —
 * `label` is the fenced string, and that is what goes on the screen. Same
 * split, same reason, as everywhere else on this surface.
 *
 * THE DOWNLOAD IS OFFERED FOR EVERY FILE, including one whose body we could
 * not show. Those are the files that need it most: "this one isn't text" is
 * exactly what a PDF looks like here, and until now that sentence was the end
 * of the road. The two reads are independent — a body we could not render says
 * nothing about bytes we can fetch — so the affordance does not hide behind
 * the preview succeeding.
 */
function FileViewer({
  rawPath,
  label,
  agentId,
  agentName,
  loading,
  failed,
  file,
  onRetry,
}: {
  rawPath: string;
  label: string;
  agentId: string;
  agentName: string;
  loading: boolean;
  failed: boolean;
  file: UserFileBody | null;
  /** Reads the file again after it failed to open. */
  onRetry: () => void;
}) {
  const download = useFileDownload({ agentId, agentName, path: rawPath });
  return (
    /*
      No key here any more. There used to be one on this div, and it was not
      enough once this component held state: a key on the OUTPUT remounts the
      DOM, while the hook above it keeps running with the previous file's
      download in it. The key that matters is on `<FileViewer>` at its call
      site — one mechanism, at the level that actually resets.

      No `title` attribute anywhere on this pane: nothing here is truncated, so
      there is nothing for one to reveal, and the filename and path are
      agent-written — they stay text nodes, never attribute values.
    */
    <Stack gap="md">
      {/* Block code wraps anywhere: a long filename is often one unbroken run. */}
      <Text role="code">{basename(label)}</Text>
      <Inline justify="between" gap="sm" wrap>
        <StatusBadge tone="neutral">
          written by {agentName}
        </StatusBadge>
        <Button
          intent="secondary"
          size="sm"
          icon={Download}
          busy={download.busy}
          disabled={download.started}
          onClick={download.start}
        >
          Download
        </Button>
      </Inline>
      <Text role="meta" wrap="words">{label}</Text>

      {/*
        The good news, kept apart from the Notice below: `role="alert"` is for
        problems. Always in the tree, so a screen reader announces the text
        arriving rather than a node appearing; empty the rest of the time, and
        an empty live line takes no room.
      */}
      <Text role="meta" live="polite">
        {download.started ? DOWNLOAD_STARTED_NOTE : ''}
      </Text>
      {/*
        A FIFTH THING, kept apart from the other four. This tab already tells
        "the listing failed", "no file area", "loading" and "the
        agent wrote nothing" apart, because collapsing any of them into another
        would make a claim about the agent that we cannot support. A download
        that did not happen is none of those — the file is listed, the body is
        on screen, and what failed is the handing-over. So it says so here, next
        to the button that did not work, and leaves the rest of the pane alone.
      */}
      {download.error !== null && <Notice tone="danger">{download.error}</Notice>}

      {failed ? (
        <AsyncState
          status="error"
          skeleton="lines"
          loadingLabel="Opening file"
          error={{
            message: 'We could not open that file. It may have been rewritten or deleted since this list was drawn.',
            onRetry,
          }}
        />
      ) : loading || file === null ? (
        <AsyncState status="loading" skeleton="lines" loadingLabel="Opening file" />
      ) : (
        <Card>
          <FileBodyView file={file} />
        </Card>
      )}
    </Stack>
  );
}
