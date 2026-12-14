// A control focus can land on: DialogShell's first body control, and whether a sheet aside's content has one.
export const FOCUSABLE =
  'input:not([type="hidden"]):not(:disabled):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"]), ' +
  'textarea:not(:disabled):not([tabindex="-1"]), button:not(:disabled):not([tabindex="-1"]), ' +
  '[href]:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
