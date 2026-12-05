import type { ReactElement, Ref } from 'react';
import { RemoveScroll } from 'react-remove-scroll';

// Menu and Combobox are never modal (AXWM-3: a modal layer whose trigger unmounts leaves <body> unclickable), so Radix
// gives them no scroll lock. Inside a modal Dialog (the phone drawer, a settings dialog) the Dialog's lock then swallows
// the wheel and touch over their portalled content. This lock, the newest while the layer is open, lets the content
// scroll and holds the page still, as a modal layer did. It sets no pointer-events and no inline style: forwardProps puts
// its capture handlers and ref on the child itself (the Radix content). Anything inside that content in the React tree
// (a submenu, a scrolling list) reaches these capture handlers too, so it needs no lock of its own.
// forwardProps replaces the child's own ref with the lock's, so a ref to the child goes here; the lock merges it in.
export function ScrollLock({ enabled, ref, children }: { enabled: boolean; ref?: Ref<HTMLElement>; children: ReactElement }) {
  return (
    <RemoveScroll enabled={enabled} forwardProps allowPinchZoom {...(ref ? { ref } : {})}>
      {children}
    </RemoveScroll>
  );
}
