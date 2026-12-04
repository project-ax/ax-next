import { useEffect, useRef, useState } from 'react';
import { EllipsisVertical, Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { AsyncState, ConfirmAction, NavItem, NavSection, Notice } from '@project-ax/ui';
import { focusAfterRemoval } from '@/lib/focus-after-removal';
import { conversationControls } from '@/lib/conversation-controls';
import { filterChatsByTitle, type SidebarChatList } from '@/lib/sidebar-chats';

interface Props {
  agentId: string;
  chats: SidebarChatList | null;
  /** The read behind `chats` failed (only the shell's own read can). */
  error: boolean;
  /** Draw the open chat as selected — only true on the agent's own route. */
  showSelection: boolean;
  /** Show a chat; `null` is the agent's most recent one. */
  onOpen: (conversationId: string | null) => void;
  /** Start an empty chat (created on its first message). */
  onNew: () => void;
  onChanged: () => void;
  onNavigate?: (() => void) | undefined;
  /** Mount with the search box already open (the collapsed rail's Search). */
  startSearching?: boolean;
}

/** New chat, Search, and the selected agent's chats — the expanded sidebar. */
export function SidebarChats({
  agentId,
  chats,
  error,
  showSelection,
  onOpen,
  onNew,
  onChanged,
  onNavigate,
  startSearching = false,
}: Props) {
  const [searching, setSearching] = useState(startSearching);
  const [query, setQuery] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    id: string;
    title: string;
    kind: 'rename' | 'delete';
  } | null>(null);
  const [title, setTitle] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const newChatRef = useRef<HTMLButtonElement>(null);

  // A search typed for one agent is not a search of the next one's chats.
  const searchedAgent = useRef(agentId);
  useEffect(() => {
    if (searchedAgent.current === agentId) return;
    searchedAgent.current = agentId;
    setQuery('');
    setSearching(false);
  }, [agentId]);
  useEffect(() => {
    if (searching) searchRef.current?.focus();
  }, [searching]);

  async function act(action: () => Promise<void>) {
    setActionBusy(true);
    setActionError(null);
    try {
      await action();
    } catch {
      setActionError('We couldn’t finish that just now. Please try again.');
    } finally {
      setActionBusy(false);
    }
  }
  function closeSearch() {
    setQuery('');
    setSearching(false);
    // The input is about to unmount; put the keyboard back where it came from.
    requestAnimationFrame(() => searchButtonRef.current?.focus());
  }

  const filtering = query.trim() !== '';
  const shown = chats ? filterChatsByTitle(chats.chats, query) : [];
  const openId = showSelection ? (chats?.openId ?? null) : null;

  function menu(id: string, name: string) {
    return (
      // Not modal: Delete opens a dialog whose action removes this row, and the
      // menu with it; a modal menu would leave <body> unclickable.
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Options for ${name}`}
            className="size-8 rounded-sm text-muted-foreground max-md:size-11"
            disabled={actionBusy}
          >
            <EllipsisVertical aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4} className="shadow-popover">
          <DropdownMenuGroup>
            <DropdownMenuItem
              onSelect={() => {
                setEditing({ id, title: name, kind: 'rename' });
                setTitle(name);
                setActionError(null);
              }}
            >
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => void act(() => conversationControls.export(agentId, id))}
            >
              Export as text
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onSelect={() => {
                setEditing({ id, title: name, kind: 'delete' });
                setActionError(null);
              }}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <>
      <NavSection label="Chat actions" hideLabel>
        <NavItem
          ref={newChatRef}
          label="New chat"
          icon={Plus}
          disabled={actionBusy}
          onSelect={() => {
            onNew();
            onNavigate?.();
          }}
        />
        {!searching && (
          <NavItem ref={searchButtonRef} label="Search" icon={Search} onSelect={() => setSearching(true)} />
        )}
      </NavSection>
      {searching && (
        <InputGroup className="h-10 max-md:h-11">
          <InputGroupAddon>
            <Search aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchRef}
            // `text`, not `search`: the browser's own clear glyph would sit
            // beside ours, two X's for one action.
            type="text"
            role="searchbox"
            aria-label="Search chats by title"
            placeholder="Search chats"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeSearch();
              }
            }}
            className="text-[13.5px]"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label="Close search"
              onClick={closeSearch}
            >
              <X aria-hidden="true" />
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      )}

      {actionError && !editing && <Notice tone="danger">{actionError}</Notice>}
      {error && chats === null && (
        // `onChanged` is the shell's re-read: it bumps the read this list is waiting on.
        <AsyncState
          status="error"
          skeleton="rows"
          loadingLabel="Loading chats"
          error={{ message: 'We couldn’t load these chats just now.', onRetry: onChanged }}
        />
      )}
      {chats !== null &&
        (filtering && shown.length === 0 ? (
          // In the list's place: an empty `fill` section would push this line to the bottom.
          <p role="status" className="px-2 py-1.5 text-[12.5px] text-muted-foreground">
            No chat titles match “{query.trim()}”.
          </p>
        ) : (
          <NavSection label="Chats" density="compact" fill>
            {shown.map((c) => (
              <NavItem
                key={c.id}
                label={c.title}
                current={openId === c.id}
                trailing={menu(c.id, c.title)}
                onSelect={() => {
                  onOpen(c.id);
                  onNavigate?.();
                }}
              />
            ))}
          </NavSection>
        ))}

      <Dialog
        open={editing?.kind === 'rename'}
        onOpenChange={(open) => {
          if (!open && !actionBusy) setEditing(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
            <DialogDescription>Give it a name that’s easy to find later.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="conversation-title">Name</FieldLabel>
              <Input
                id="conversation-title"
                value={title}
                maxLength={256}
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
          </FieldGroup>
          {actionError && <Notice tone="danger">{actionError}</Notice>}
          <DialogFooter>
            <Button variant="outline" disabled={actionBusy} onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              disabled={actionBusy || !title.trim()}
              onClick={() => {
                if (!editing) return;
                const target = editing;
                void act(async () => {
                  await conversationControls.rename(target.id, title.trim());
                  setEditing(null);
                  onChanged();
                });
              }}
            >
              {actionBusy ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmAction
        open={editing?.kind === 'delete'}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title="Delete conversation?"
        description="This removes the conversation from your workspace."
        confirmLabel="Delete"
        errorMessage={() => 'We couldn’t finish that just now. Please try again.'}
        onConfirm={async () => {
          if (editing === null) return;
          const target = editing;
          await conversationControls.delete(target.id);
          // Deleting the chat on screen shows the most recent one left.
          if (chats?.openId === target.id) onOpen(null);
          onChanged();
          // The row's menu is gone with it; park focus on the list's primary action.
          focusAfterRemoval(() => newChatRef.current);
        }}
      />
    </>
  );
}
