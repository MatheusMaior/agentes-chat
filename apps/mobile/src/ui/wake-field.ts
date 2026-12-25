/** What `wakeField` asks of a field. */
export interface KeysField {
  isFocused: () => boolean;
  focus: () => void;
}

/**
 * The keys to a field, whether it has the focus or not. `again` brings the keyboard back to the field that has it, where
 * `focus()` does nothing; null where a field with the focus always has its keyboard (iOS).
 */
export function wakeField(field: KeysField | null, again: (() => void) | null) {
  if (field && again && field.isFocused()) again();
  else field?.focus();
}
