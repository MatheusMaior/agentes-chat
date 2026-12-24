import { Text } from "./Text";

/**
 * A short fact after a name, as the web's sidebar says an agent's role: quiet words in the time's tone, no plate,
 * whole. The row that holds it (`ListRow`'s `titleAside`) drops it to a hidden line when the name leaves no room, so it
 * never ends in "…".
 */
export function Tag({ label }: { label: string }) {
  return (
    <Text variant="footnote" tone="faint" numberOfLines={1} aria-hidden style={{ flexShrink: 0 }}>
      {label}
    </Text>
  );
}
