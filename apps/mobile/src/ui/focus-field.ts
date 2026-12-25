import { Platform, type TextInputInstance } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { wakeField } from "./wake-field";

const again = Platform.OS === "android" ? () => KeyboardController.setFocusTo("current") : null;

/**
 * Puts the caret in a field with the keyboard up. Android's Back hides the keyboard and leaves the field its focus, and
 * `focus()` does nothing there: an answer, a message to correct or a tap on a code's boxes left the keyboard down.
 */
export const focusField = (field: TextInputInstance | null) => wakeField(field, again);
