import type { Message } from "@agenteschat/client";
import { ADA_ID, ATLAS_ID, NOW } from "../../test/fake-api";
import { said } from "./said";

/**
 * The day's greeting's night (`DayGreeting.stories.tsx`): the visit before this one, yesterday at 09:58 on the fake
 * clock, so the first channel opened greets.
 */
export const VISITED_YESTERDAY = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, 9, 58).getTime();

/** What the agents left in #eng overnight, before the seeded morning (João's 401, Ada's fix and her merge request). */
export const OVERNIGHT: Message[] = [
  said("m-night-1", { type: "agent", id: ATLAS_ID }, "Nightly backup finished: 14 GB, checksum verified.", 60 * 15),
  said("m-night-2", { type: "agent", id: ATLAS_ID }, "Disk on db-2 is at 81%. I'll clean the old snapshots.", 60 * 14),
  said("m-night-3", { type: "agent", id: ATLAS_ID }, "Done: 9 snapshots removed, db-2 is at 63%.", 60 * 13),
  said(
    "m-night-4",
    { type: "agent", id: ADA_ID },
    "The flaky checkout test failed twice tonight. Opened #118.",
    60 * 6,
  ),
];
