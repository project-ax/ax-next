// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Info } from 'lucide-react';
import { createRef, useRef, useState, type ReactElement, type RefObject } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Button, Composer, IconButton, Popover, StatusBadge, Text, TextField, type PopoverCloseReason } from '../index.js';

afterEach(cleanup);

// Radix's popper measures with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

// A popover's summary and content carry a third party's words (a connector's name, a tool's description), so they must
// stay text nodes: never markup, never an attribute.
const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;';

const classesOf = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

const NAME = 'What Linear says it does';

function renderLinear() {
  return render(
    <Popover summary={<Text inline>{NAME}</Text>}>
      <Text>Finds issues.</Text>
    </Popover>,
  );
}

const trigger = (): HTMLElement => screen.getByRole('button', { name: NAME });

describe('Popover', () => {
  // A message box cuts off a button that is too long for it. That is about its own row, not a popover opened from there.
  it('opened from a message box, its buttons keep their whole words', () => {
    render(
      <Composer
        label="Message Quill"
        value=""
        onChange={() => {}}
        onSend={() => {}}
        tools={
          <Popover summary={<Text inline>{NAME}</Text>}>
            <Button>Look again</Button>
          </Popover>
        }
      />,
    );
    fireEvent.click(trigger());
    const button = screen.getByRole('button', { name: 'Look again' });
    expect(classesOf(button)).toContain('ax-shrink-0');
    expect(button.children).toHaveLength(0);
  });

  it('closed: one button named by its summary, and nothing else rendered', () => {
    renderLinear();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const button = trigger();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
  });

  it('opens on click into a dialog named by its trigger, and focus moves into it', async () => {
    const { container } = renderLinear();
    const button = trigger();
    // jsdom doesn't move focus on click: put it on the trigger first, where a keyboard or pointer user's focus is.
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: NAME });
    expect(button.id).not.toBe('');
    expect(dialog.getAttribute('aria-labelledby')).toBe(button.id);
    expect(button.getAttribute('aria-controls')).toBe(dialog.id);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(dialog.contains(screen.getByText('Finds issues.'))).toBe(true);
    // In a portal, not beside the trigger.
    expect(container.contains(dialog)).toBe(false);
    // Focus leaves the trigger for the dialog.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  it('Escape closes it and puts focus back on the trigger', async () => {
    renderLinear();
    const button = trigger();
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: NAME });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // Radix gives focus back from a setTimeout(0).
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('the trigger closes it again', () => {
    renderLinear();
    const button = trigger();
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: NAME })).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Finds issues.')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('aria-label names the trigger, and so the dialog', () => {
    const label = 'Costs money — every use makes a paid request. Details.';
    render(
      <Popover
        summary={
          <StatusBadge tone="neutral" size="sm">
            Costs money
          </StatusBadge>
        }
        aria-label={label}
      >
        <Text role="meta">Every use makes a paid request.</Text>
      </Popover>,
    );
    const button = screen.getByRole('button', { name: label });
    expect(button.textContent).toBe('Costs money');
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: label })).toBeTruthy();
  });

  // A summary is a ReactNode: an element (as the callers pass it) or a bare string. Neither, nor the content, may become
  // markup or reach an attribute.
  it.each([
    ['an element', <Text inline>{`What ${HOSTILE} says it does`}</Text>],
    ['a bare string', `What ${HOSTILE} says it does`],
  ] as const)('third-party words stay text: no element, and no attribute holds them (summary: %s)', (_kind, summary) => {
    render(
      <Popover summary={summary}>
        <Text>{HOSTILE}</Text>
      </Popover>,
    );
    const button = screen.getByRole('button');
    expect(button.textContent).toBe(`What ${HOSTILE} says it does`);
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    // Drawn, word for word: without this, a dialog that drew nothing would pass every check below.
    expect(dialog.textContent).toBe(HOSTILE);
    expect(document.body.querySelector('img, a, b, strong, script')).toBeNull();
    const holding = [button, dialog, ...button.querySelectorAll('*'), ...dialog.querySelectorAll('*')].flatMap((el) =>
      el
        .getAttributeNames()
        .filter((name) => /onerror|javascript:/.test(el.getAttribute(name) ?? ''))
        .map((name) => `${el.tagName} ${name}`),
    );
    expect(holding).toEqual([]);
  });

  it('the trigger wraps instead of cutting, is a touch target below md, and shows the outline ring', () => {
    renderLinear();
    const classes = classesOf(trigger());
    expect(classes).toEqual(
      expect.arrayContaining([
        'ax-break-anywhere',
        'ax-min-h-touch',
        'md:ax-min-h-none',
        'ax-min-w-touch',
        'md:ax-min-w-none',
        'focus-visible:ax-outline',
        'focus-visible:ax-outline-line-ring',
      ]),
    );
    expect(classes.filter((c) => /^ax-(truncate|line-clamp|overflow-hidden|whitespace-nowrap)/.test(c))).toEqual([]);
  });

  // Measured in Chromium: on the button, a flex row, the underline also reaches into a badge's words, because a flex item
  // is a block box and a text decoration carries into it. Inside one span of inline content, a badge is an atomic inline
  // box, which a text decoration doesn't enter.
  it('the dotted underline sits on the summary’s one box of inline content, not on the button, so it never reaches a badge’s words', () => {
    render(
      <Popover
        summary={
          <StatusBadge tone="neutral" size="sm">
            Costs money
          </StatusBadge>
        }
        aria-label="Costs money. Details."
      >
        <Text>Every use makes a paid request.</Text>
      </Popover>,
    );
    const button = screen.getByRole('button', { name: 'Costs money. Details.' });
    expect(classesOf(button)).not.toContain('ax-underline');
    expect(button.children).toHaveLength(1);
    const box = button.firstElementChild!;
    expect(box.tagName).toBe('SPAN');
    expect(box.textContent).toBe('Costs money');
    expect(classesOf(box)).toEqual(expect.arrayContaining(['ax-underline', 'ax-decoration-dotted', 'ax-min-w-none']));
    expect(classesOf(box).filter((c) => /^ax-(flex|inline-flex|grid|inline-grid|contents)$/.test(c))).toEqual([]);
  });

  it('the dialog is capped to the screen and wraps what it holds', () => {
    renderLinear();
    fireEvent.click(trigger());
    const classes = classesOf(screen.getByRole('dialog', { name: NAME }));
    expect(classes).toEqual(expect.arrayContaining(['ax-max-w-popover', 'ax-max-h-popover', 'ax-overflow-y-auto', 'ax-break-anywhere']));
  });
});

// The anchored form: the caller owns `open` and draws the trigger. Its harness keeps `open` in state, as a caller does,
// and reports every onOpenChange to a spy before applying it.
function Anchored({
  trigger,
  onOpenChange,
  initialFocus,
  returnFocus,
  locked,
  focusOnClose,
  content = <Text>Pick one.</Text>,
}: {
  trigger: ReactElement;
  onOpenChange?: (open: boolean, reason?: PopoverCloseReason) => void;
  initialFocus?: boolean;
  returnFocus?: boolean;
  locked?: boolean;
  /** The caller moves focus here itself when it closes. */
  focusOnClose?: RefObject<HTMLButtonElement | null>;
  content?: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <Button {...(focusOnClose ? { ref: focusOnClose } : {})}>Elsewhere</Button>
      <Popover
        trigger={trigger}
        open={open}
        onOpenChange={(next, reason) => {
          // Each call as it came: one argument on open, two on close.
          if (next) onOpenChange?.(next);
          else onOpenChange?.(next, reason);
          setOpen(next);
          if (!next) focusOnClose?.current?.focus();
        }}
        label="Agent"
        {...(initialFocus ? { initialFocus: field } : {})}
        {...(returnFocus !== undefined ? { returnFocus } : {})}
        {...(locked !== undefined ? { locked } : {})}
      >
        {initialFocus ? (
          <>
            <Button>First</Button>
            <TextField label="Finish by" ref={field} value="" onChange={() => {}} />
          </>
        ) : (
          content
        )}
      </Popover>
    </>
  );
}

// Radix's dismissable layer starts listening for an outside pointerdown from a setTimeout(0) queued on mount.
const afterTimers = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

describe('Popover, anchored', () => {
  it('anchored: opens from its trigger and is named by label', () => {
    const ref = createRef<HTMLButtonElement>();
    const { container } = render(<Anchored trigger={<Button ref={ref}>Choose an agent</Button>} />);
    const button = screen.getByRole('button', { name: 'Choose an agent' });
    expect(ref.current).toBe(button);
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(dialog.id);
    expect(dialog.contains(screen.getByText('Pick one.'))).toBe(true);
    expect(container.contains(dialog)).toBe(false);
    // The summary form's content, at the narrow width, capped so it fits 320px.
    expect(classesOf(dialog)).toEqual(
      expect.arrayContaining(['ax-w-narrow', 'ax-max-w-popover', 'ax-max-h-popover', 'ax-overflow-y-auto', 'ax-break-anywhere']),
    );
  });

  it('anchored: Escape closes it through onOpenChange, and focus goes back to the trigger', async () => {
    const onOpenChange = vi.fn();
    render(<Anchored trigger={<Button>Choose an agent</Button>} onOpenChange={onOpenChange} />);
    const button = screen.getByRole('button', { name: 'Choose an agent' });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange.mock.calls).toEqual([[true], [false, 'escape']]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('anchored: initialFocus is focused on open', async () => {
    render(<Anchored trigger={<Button>Change finish date</Button>} initialFocus />);
    const button = screen.getByRole('button', { name: 'Change finish date' });
    button.focus();
    fireEvent.click(button);
    // Not the first focusable inside (First): the one the caller named.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Finish by')));
  });

  it('anchored: returnFocus={false} leaves focus where the caller puts it', async () => {
    const elsewhere = createRef<HTMLButtonElement>();
    render(<Anchored trigger={<Button>Choose an agent</Button>} returnFocus={false} focusOnClose={elsewhere} />);
    const button = screen.getByRole('button', { name: 'Choose an agent' });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(elsewhere.current);
    // Radix gives focus back from a setTimeout(0): past it, focus is still where the caller put it.
    await afterTimers();
    expect(document.activeElement).toBe(elsewhere.current);
  });

  it.each([
    [true, 'ignores'],
    [false, 'closes on'],
  ] as const)('anchored: locked=%s %s Escape and an outside pointerdown', async (locked, _does) => {
    const onOpenChange = vi.fn();
    render(<Anchored trigger={<Button>Change finish date</Button>} onOpenChange={onOpenChange} locked={locked} />);
    const button = screen.getByRole('button', { name: 'Change finish date' });
    button.focus();
    fireEvent.click(button);
    onOpenChange.mockClear();
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    await afterTimers();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    if (locked) {
      const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
      fireEvent.pointerDown(elsewhere);
      elsewhere.focus();
      fireEvent.focusIn(elsewhere);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Agent' })).toBe(dialog);
    } else {
      expect(onOpenChange.mock.calls).toEqual([[false, 'escape']]);
      expect(screen.queryByRole('dialog')).toBeNull();
      // Reopened, an outside pointerdown closes it too.
      fireEvent.click(button);
      onOpenChange.mockClear();
      await afterTimers();
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
      expect(onOpenChange.mock.calls).toEqual([[false, 'outside']]);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  // S6b-4 C1: a caller that moves focus itself (returnFocus={false}) learns why it closed from onOpenChange alone. In a
  // browser Escape closes the popover before any handler inside it runs, so the reason is the only signal it gets.
  it('anchored: onOpenChange says why it closed: Escape from the dialog surface, focus or a click outside, or the trigger', async () => {
    const onOpenChange = vi.fn();
    render(<Anchored trigger={<Button>Change finish date</Button>} onOpenChange={onOpenChange} returnFocus={false} />);
    const button = screen.getByRole('button', { name: 'Change finish date' });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });

    // Escape on the dialog's own surface (focus there after a click on its text), not inside a control.
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Agent' });
    dialog.focus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange.mock.calls).toEqual([[true], [false, 'escape']]);

    // Focus moving outside.
    onOpenChange.mockClear();
    fireEvent.click(button);
    // jsdom's focus() fires focusin, as a browser does.
    act(() => elsewhere.focus());
    expect(onOpenChange.mock.calls).toEqual([[true], [false, 'outside']]);

    // The trigger closes it with no reason, even after an outside pointerdown on it that Radix refused.
    onOpenChange.mockClear();
    fireEvent.click(button);
    await afterTimers();
    fireEvent.pointerDown(button);
    await afterTimers();
    fireEvent.click(button);
    expect(onOpenChange.mock.calls).toEqual([[true], [false, undefined]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Moved from channel-web's icon-button-triggers.test.tsx, where it ran under the shadcn PopoverTrigger.
  it('anchored: an IconButton trigger opens on click', async () => {
    render(<Anchored trigger={<IconButton icon={Info} label="About this" />} content={<Text>Some help.</Text>} />);
    const trigger = screen.getByRole('button', { name: 'About this' });
    fireEvent.click(trigger);
    expect(await screen.findByText('Some help.')).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  });

  // Moved from channel-web's icon-button-triggers.test.tsx: a trigger off with a reason stays focusable and says why,
  // but neither a click nor a key opens it.
  it('anchored: an IconButton with disabledReason is a focusable, described trigger that does not open', () => {
    const onOpenChange = vi.fn();
    render(
      <Anchored
        trigger={<IconButton icon={Info} label="About this" disabled disabledReason="Not yet." />}
        onOpenChange={onOpenChange}
        content={<Text>Some help.</Text>}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'About this' });
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(screen.queryByText('Some help.')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    const description = (trigger.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(description).toBe('Not yet.');
  });
});
