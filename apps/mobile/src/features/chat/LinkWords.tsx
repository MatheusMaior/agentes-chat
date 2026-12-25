import type { ComponentProps } from "react";
import { TapText } from "@/ui/TapText";

/**
 * The words of a message that open something (a link, the name of a file, a task or a channel), inside its paragraph: a
 * tap opens it, and a flick that begins on them only moves the conversation (`TapText`).
 */
export function LinkWords(props: ComponentProps<typeof TapText> & { onPress: () => void }) {
  return <TapText accessibilityRole="link" {...props} />;
}
