import { Platform } from "react-native";
import { RISE_IN } from "@/ui";
import { BAR_FADE } from "@/ui/bar-fade";
import { FIELD_COLUMNS } from "@/ui/Composer";
import { SPACE, TOUCH } from "@/ui/rhythm";

/**
 * A row that just arrived at the bottom rises 6pt into place (`RISE_IN`: `--dur-base`, as on the web, on the strong
 * ease-out every entrance uses); only while it is fresh: history, a jump and a row scrolled back into view never do.
 */
export const ENTER = RISE_IN;
export const FRESH_MS = 800;
/** Under the bar, how far the rows take to fade into it (`BarFade`): less than a line under Android's, opaque. */
export const UNDER_BAR_FADE = Platform.OS === "android" ? SPACE[4] : BAR_FADE;
/** The composer's capsule from the screen's sides; what lines up with it (the "@" picker, who is working) too. */
export const DOCK_SIDE = 16;
/**
 * At rest (no keyboard) the capsule floats this much narrower on each side, and opens to `DOCK_SIDE` with the keyboard,
 * frame by frame on its progress (so dragging the keyboard down closes it back too).
 */
export const DOCK_REST = SPACE[2];
/** The composer's box over the field: its room at the top. */
export const BOX_TOP = 6;
/** The way back to the latest messages: its circle (`ToLatest`). */
export const JUMP = 40;
/** That circle over the field, alone on its row or beside a pill (`jumpRise`). */
export const JUMP_AT = { touch: TOUCH, jump: JUMP, boxTop: BOX_TOP, gap: SPACE[2] };
/** How long the way back has to be wanted before it comes in (`FarGate`), ms: a list settling asks for it and lets go. */
export const JUMP_AFTER_MS = 160;
/** From the capsule's end to the way back's: its circle centered over the field's last button (`FIELD_COLUMNS`). */
export const JUMP_END = FIELD_COLUMNS.inset + (FIELD_COLUMNS.button - JUMP) / 2;
/** What a pill over the field leaves at its row's end: the way back's circle beside it, and the room between them. */
export const DOCK_PILL_END = JUMP + JUMP_END + SPACE[2];
