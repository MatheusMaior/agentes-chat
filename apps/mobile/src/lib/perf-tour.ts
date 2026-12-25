import type { BarTab } from "../features/tabs/bar";

/**
 * The measuring walk's steps (`perf-watch`, with `-perfTour <conversation id>`), apart from React Native so they can be
 * tested: the conversation opened and left twice, the places at the tabs' foot in turn, then the conversation once more.
 */
export type TourStep =
  /** The conversation pushed. */
  | { name: string; go: "chat" }
  /** Back, off the conversation. */
  | { name: string; go: "back" }
  /** A place, as a tap on the bar at the tabs' foot goes to it. */
  | { name: string; go: "tab"; place: BarTab };

/** The conversation opened and left (its `n`th time). */
const conversation = (n: number): TourStep[] => [
  { name: `openChat${n}`, go: "chat" },
  { name: `back${n}`, go: "back" },
];

const tab = (name: string, place: BarTab): TourStep => ({ name: `tab.${name}`, go: "tab", place });

/** Agents, Inbox and Drive, Conversas between them, then Agents again once drawn. */
export const TOUR: readonly TourStep[] = [
  ...conversation(1),
  ...conversation(2),
  tab("agents", "agents"),
  tab("activity", "activity"),
  tab("drive", "drive"),
  tab("chats", "chats"),
  tab("agents2", "agents"),
  tab("chats2", "chats"),
  ...conversation(3),
];
