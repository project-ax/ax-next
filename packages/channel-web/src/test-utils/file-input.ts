// The package FilePicker keeps its real `input[type=file]` hidden (aria-hidden, out of the tab order) in the same
// wrapper as its button, so a test finds the button by its accessible name and asks for the input beside it.
export function fileInputFor(button: HTMLElement): HTMLInputElement {
  const input = button.parentElement?.querySelector('input[type=file]');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('fileInputFor: no input[type=file] beside the button; is it a FilePicker?');
  }
  return input;
}
