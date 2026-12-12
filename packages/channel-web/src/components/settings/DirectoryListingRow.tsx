/**
 * TASK-1101 — one listing in Admin › Connectors › Find in directory: a
 * list row (its title, who published it, its description and chips)
 * whose sheet holds the details and "Set it up".
 *
 * Registry text is untrusted: text nodes only, the URL shown only as its
 * host, never a link. The title, description, publisher, version and key
 * header are third-party text from a public directory, so each renders as a
 * React text child and nothing else. There is no `dangerouslySetInnerHTML`,
 * and no listing value goes in an `href` or `src`. The address appears only
 * as `directoryHost(url)`.
 *
 * The publisher line is the defense against lookalike listings. The shield
 * appears only for an exact `'domain'` proof, which the client normalizer
 * never upgrades. An `'account'` publisher reads "Community · X", never
 * "GitHub user X", because `'account'` doesn't promise a GitHub account. The
 * auth copy says only what the listing says. `'none'` means the listing
 * declares no key, not that nobody signs in, so it gets no chip and never
 * "No sign-in".
 *
 * One design language (invariant 6): a `ListRow` whose click opens a
 * `FormDialog` with the details. The chips are `StatusBadge`s in the row's
 * trailing slot, so they sit beside the title button, not inside it. A listing
 * that isn't added ends in "Set it up" under the trust note; it hands the
 * listing up from `onClosed`, once the dialog has closed and focus is back on
 * the row, so the editor records the row as its opener. An added one is
 * view-only, with "Done".
 */
import { useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { FormDialog, formatTimestamp, KeyValueList, ListRow, Notice, Stack, StatusBadge, Text } from '@project-ax/ui';
import { keyboardIsClaimed } from '@/lib/focus-when-ready';
import { directoryHost, type DirectoryAuth, type DirectoryEntry } from '@/lib/connector-directory';

const NO_DESCRIPTION = 'The publisher didn’t add a description.';
const DEPRECATED_NOTE = 'This listing is marked deprecated, so it may stop working.';
const TRUST_NOTE =
  'The directory checks who published a server, not what it does. An agent with this connector can send it whatever the agent is working on, so only add servers you’d trust with that.';

/** The row's chip for each way of connecting. `'none'` has no chip: it isn't "No sign-in". */
const AUTH_CHIP: Record<DirectoryAuth, string | null> = {
  key: 'API key',
  signin: 'Sign-in',
  none: null,
};

/** "How people connect": what the listing says, and nothing more. */
function howPeopleConnect(entry: DirectoryEntry): string {
  switch (entry.auth) {
    case 'signin':
      return 'Each person signs in from their agent’s Connectors tab.';
    case 'key':
      return entry.keyHeader
        ? `Needs an API key, sent in the ${entry.keyHeader} header. You choose whether each agent brings its own key or everyone shares one.`
        : 'Needs an API key. You’ll add the request header it goes in when you set it up.';
    case 'none':
      return 'The listing doesn’t mention a key. When you set it up, we’ll check whether people need to sign in.';
  }
}

/**
 * "Version 1.4.0 · updated 5 min ago" ("Nov 3" or "Nov 3, 2024" once it is older), or only the
 * version when the date can't be read.
 */
function listingLine(entry: DirectoryEntry): string {
  const updated = formatTimestamp(entry.updatedAt);
  return updated ? `Version ${entry.version} · updated ${updated}` : `Version ${entry.version}`;
}

/** The row's publisher line. The shield is only for an exact `'domain'` proof. */
function ProofLine({ entry }: { entry: DirectoryEntry }) {
  if (entry.publisherProof === 'domain') {
    return (
      <span data-testid="directory-proof-domain" className="flex items-center gap-1">
        <ShieldCheck aria-hidden="true" className="text-primary" />
        <span className="min-w-0">{`Published by ${entry.publisher}`}</span>
        <Text inline visuallyHidden>{' (verified)'}</Text>
      </span>
    );
  }
  return (
    <span data-testid="directory-proof-account" className="block">
      {`Community · ${entry.publisher}`}
    </span>
  );
}

export function DirectoryListingRow({
  entry,
  added,
  onSetUp,
}: {
  entry: DirectoryEntry;
  /** A connector already uses this listing's server address. */
  added: boolean;
  onSetUp: (entry: DirectoryEntry) => void;
}) {
  const domain = entry.publisherProof === 'domain';
  const hasDescription = entry.description.trim() !== '';
  const authChip = AUTH_CHIP[entry.auth];
  const hasChips = added || entry.deprecated === true || authChip !== null;

  const [open, setOpen] = useState(false);
  // The row's own button, kept from the click: Safari doesn't focus a clicked button, so the dialog's own "where focus
  // was" would be <body>. `setUp` is set by "Set it up" and read once, when the dialog has closed.
  const opener = useRef<HTMLElement | null>(null);
  const setUp = useRef(false);

  const details = (
    <>
      <KeyValueList
        layout="stacked"
        items={[
          {
            label: 'Published by',
            value: (
              <Stack gap="xs">
                <span className="flex items-center gap-1.5">
                  {domain && <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-primary" />}
                  <span className="min-w-0">{entry.publisher}</span>
                </span>
                <span className="text-muted-foreground">
                  {domain
                    ? `The publisher proved they control ${entry.publisher}.`
                    : 'A community listing. It isn’t checked against any company.'}
                </span>
              </Stack>
            ),
          },
          { label: 'Connects to', value: directoryHost(entry.url) },
          { label: 'How people connect', value: howPeopleConnect(entry) },
          { label: 'Listing', value: listingLine(entry) },
        ]}
      />
      {entry.deprecated && <Text role="meta">{DEPRECATED_NOTE}</Text>}
      <Notice tone="info">{TRUST_NOTE}</Notice>
      {added && <Text role="meta">Already in your connectors.</Text>}
    </>
  );
  const dialogProps = {
    open,
    onOpenChange: setOpen,
    size: 'md' as const,
    title: entry.title,
    description: hasDescription ? entry.description : NO_DESCRIPTION,
    onClosed: () => {
      if (!keyboardIsClaimed(document)) opener.current?.focus();
      if (setUp.current) {
        setUp.current = false;
        onSetUp(entry);
      }
    },
  };

  return (
    <>
      <ListRow
        title={entry.title}
        meta={<ProofLine entry={entry} />}
        {...(hasDescription ? { description: entry.description } : {})}
        {...(hasChips ? { trailing: <>
          {added && <StatusBadge tone="info" size="sm">Added</StatusBadge>}
          {entry.deprecated && <StatusBadge tone="warning" size="sm">Deprecated</StatusBadge>}
          {authChip !== null && <StatusBadge tone="neutral" size="sm">{authChip}</StatusBadge>}
        </> } : {})}
        onOpen={(event) => {
          opener.current = event.currentTarget;
          setUp.current = false;
          setOpen(true);
        }}
      />
      {added ? (
        <FormDialog {...dialogProps} closeLabel="Done">{details}</FormDialog>
      ) : (
        <FormDialog
          {...dialogProps}
          submitLabel="Set it up"
          onSubmit={() => {
            setUp.current = true;
          }}
        >
          {details}
        </FormDialog>
      )}
    </>
  );
}
