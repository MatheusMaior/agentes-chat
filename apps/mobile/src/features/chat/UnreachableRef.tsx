import { Text as RNText } from "react-native";
import { Icon } from "@/ui";
import { useColors } from "../shared/hooks";

/**
 * A link in a message the reader can't open (a message or a file out of reach, deleted, or in a place they don't
 * see): its words in the quiet tone, regular, after a lock, with no plate, so it reads as a line of the message, never
 * as a highlighted word or a pill one could tap. `ink`: over a solid bubble of mine, the bubble's words' color, where
 * the quiet tone faded into the bubble.
 */
export function UnreachableRef({ label, ink }: { label: string; ink?: string | undefined }) {
  const c = useColors();
  const color = ink ?? c.muted;
  return (
    <RNText accessibilityLabel={label} style={{ color }}>
      <Icon name="lock" size={14} color={color} /> {label}
    </RNText>
  );
}
