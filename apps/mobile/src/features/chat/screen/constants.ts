import { RISE_IN } from "@/ui";
import { FIELD_COLUMNS } from "@/ui/Composer";

/**
 * A row that just arrived at the bottom rises 6pt into place (`RISE_IN`: `--dur-base`, as on the web, on the strong
 * ease-out every entrance uses); only while it is fresh: history, a jump and a row scrolled back into view never do.
 */
export const ENTER = RISE_IN;
export const FRESH_MS = 800;
/** The composer's capsule from the screen's sides; what lines up with it (the "@" picker, who is working) too. */
export const DOCK_SIDE = 16;
/** The way back to the latest messages: its circle (`ToLatest`). */
export const JUMP = 40;
/** From the capsule's end to the way back's: its circle centered over the field's last button (`FIELD_COLUMNS`). */
export const JUMP_END = FIELD_COLUMNS.inset + (FIELD_COLUMNS.button - JUMP) / 2;
