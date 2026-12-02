import { isValidElement, useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import { COMPOSITE, isComposite } from '../internal/composite.js';

// Composite props can never carry styling; this is the type-level half of "no className/style anywhere".
export type CompositeProps = { className?: never; style?: never };

export interface CompositeDefinition<P> {
  name: string;
  purpose: string;
  render: (props: P) => ReactNode;
}

export interface CompositeComponent<P> {
  (props: P): ReactNode;
  displayName: string;
  readonly composite: { readonly name: string; readonly purpose: string };
}

// Declares a composite: product-specific UI built only from design-system parts. `render` is the component body, so hooks are fine.
// A weak-type check stops `{ label: string }` satisfying `extends CompositeProps`, so the ban is enforced on the keys instead.
// An index signature (`Record<string, string>`) names no key yet accepts className and style, so it is refused too.
type NoStyling<P> = string extends keyof P
  ? { error: 'composite props cannot have an index signature: it would accept className and style' }
  : [Extract<keyof P, keyof CompositeProps>] extends [never]
    ? unknown
    : { error: 'composite props cannot declare className or style' };

export function defineComposite<P extends object>(definition: CompositeDefinition<P> & NoStyling<P>): CompositeComponent<P> {
  const { name, purpose, render } = definition;
  const component = ((props: P) => render(props)) as CompositeComponent<P>;
  component.displayName = name;
  Object.defineProperty(component, 'composite', { value: Object.freeze({ name, purpose }), enumerable: true });
  Object.defineProperty(component, COMPOSITE, { value: true, enumerable: false });
  return component;
}

export interface CustomSectionProps {
  reason: string;
  children: ReactElement;
}

const NOT_COMPOSITE = 'CustomSection: wrap exactly one composite (defineComposite in src/composites/), not inline markup.';
const NO_REASON = 'CustomSection: reason is required — one sentence saying what the design system is missing here.';

// The design system's one escape hatch. Renders its child as is (no wrapper, no visual); it exists so every use is
// greppable and carries a reason. Dev-only guard, SSR-safe (effects never run on the server); the ref keeps StrictMode to one report.
export function CustomSection({ reason, children }: CustomSectionProps): ReactElement {
  const reported = useRef(false);
  const badChild = !isValidElement(children) || !isComposite(children.type);
  // `?? ''`: a plain-JS caller can omit reason; the guard reports that, it must not crash the page.
  const badReason = (reason ?? '').trim() === '';
  useEffect(() => {
    if (reported.current || process.env.NODE_ENV === 'production') return;
    if (!badChild && !badReason) return;
    reported.current = true;
    if (badChild) console.error(NOT_COMPOSITE);
    else console.error(NO_REASON);
  }, [badChild, badReason]);
  return children;
}
