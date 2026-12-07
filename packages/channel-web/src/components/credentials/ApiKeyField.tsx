/**
 * ApiKeyField — one password field for one API key: label, optional hint,
 * and the input. Nothing else: no form, no save, no presence read.
 *
 * Extracted from `CredentialSlotForm` (slice 3) so the rail's Add key form can
 * collect EVERY key a connector needs and send them in one request (the save
 * is the Add — all or nothing), while the per-slot forms keep saving one key
 * at a time. Both draw the same field.
 *
 * It renders no access notice: like `CredentialSlotForm` it is a primitive,
 * and the connector call site that renders it owns `<ConnectorAccessNotice>`
 * (`connector-access-coverage.test.ts` scans for `<ApiKeyField`).
 *
 * SECURITY: a password input with autocomplete off (so `TextField` also marks it
 * for password managers to leave alone); the value is never echoed.
 */
import { TextField } from '@project-ax/ui';

export interface ApiKeyFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** A short hint under the field (the connector's slot description). */
  description?: string;
  placeholder?: string;
  disabled?: boolean;
}

export function ApiKeyField({
  label,
  value,
  onChange,
  description,
  placeholder,
  disabled,
}: ApiKeyFieldProps) {
  // A multi-slot connector renders one field per slot: TextField gives each its
  // own generated id, so each label's association stays unique (TASK-124).
  return (
    <TextField
      label={label}
      type="password"
      autoComplete="off"
      description={description}
      {...(placeholder !== undefined ? { placeholder } : {})}
      value={value}
      onChange={onChange}
      {...(disabled !== undefined ? { disabled } : {})}
      required
    />
  );
}
