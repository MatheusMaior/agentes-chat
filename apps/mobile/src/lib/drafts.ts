import { createDraftStore } from "./draft-store";
import { perServer, placeKey } from "./server";
import { readValueSync, STORED, writeValue, writeValueSync } from "./storage";

const nameFor = (place: string) => perServer(STORED.drafts, place);

/**
 * The words left unsent in the conversations' fields of the place the app is on (`draft-store.ts`). In the remembered
 * values' file: read in the same render the field opens in, and there after the system closes the app.
 */
export const drafts = createDraftStore({
  place: placeKey,
  read: (place) => readValueSync(nameFor(place)),
  write: (place, value) => {
    if (value === null) void writeValue(nameFor(place), null);
    else writeValueSync(nameFor(place), value);
  },
});
