import type { FormEvent, KeyboardEventHandler, ReactNode, Ref } from 'react';
import { Stack } from '../layout/Stack.js';

export interface FormProps {
  /** Called after the browser's default (navigation) has been prevented. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /** For a submit button outside the form: `FormActions form=` (a dialog footer). */
  id?: string | undefined;
  /** Default false: native required and type checks run before a submit. */
  noValidate?: boolean | undefined;
  hidden?: boolean | undefined;
  /** Sees every key from the fields inside (Escape to close a picker). Enter in a text field still submits. */
  onKeyDown?: KeyboardEventHandler<HTMLFormElement> | undefined;
  ref?: Ref<HTMLFormElement>;
  children: ReactNode;
}

/** A form that never navigates: its children sit in a Stack, and Enter in a text field submits it. */
export function Form({ onSubmit, id, noValidate, hidden, onKeyDown, ref, children }: FormProps) {
  return (
    <form
      ref={ref}
      id={id}
      noValidate={noValidate}
      hidden={hidden}
      onKeyDown={onKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(e);
      }}
    >
      <Stack>{children}</Stack>
    </form>
  );
}
