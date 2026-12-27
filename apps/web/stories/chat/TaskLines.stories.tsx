import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { ENG_ID, ORG_ID, screen } from "../app";
import { handedTasks } from "./handed-tasks";
import { openLine } from "./open-line";
import { takenTask } from "./taken-task";

const meta = {
  title: "Web/Chat/Task lines",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: ["components/BackgroundWork.tsx", "components/IssueWork.tsx"],
    },
  },
  tags: ["long-text", "phone-widths"],
} satisfies Meta;
export default meta;

const inEng = `/org/${ORG_ID}/c/${ENG_ID}`;
/** `count` lines, all closed. */
const closed = (count: number) => () =>
  waitFor(
    () => {
      const heads = [...document.querySelectorAll(".task-line__head")];
      expect(heads.map((head) => head.getAttribute("aria-expanded"))).toEqual(Array(count).fill("false"));
    },
    { timeout: 5000 },
  );

/** Ada took a request as a task: one line that says how it goes. */
export const AtWork: StoryObj = screen(inEng, { ...takenTask(), play: closed(1) });

/** Pressed: how long, what she last said, the one way in and Stop. */
export const AtWorkOpen: StoryObj = screen(inEng, { ...takenTask(), play: () => openLine(".task-lines") });

/** The same line under her own words, which already say who. */
export const UnderHerWords: StoryObj = screen(inEng, { ...takenTask({ own: true }), play: closed(1) });

/** The same line once the task is done. */
export const Finished: StoryObj = screen(inEng, { ...takenTask({ done: true }), play: closed(1) });

/** Pressed: how long it took, the answer and the way to it. */
export const FinishedOpen: StoryObj = screen(inEng, {
  ...takenTask({ done: true }),
  play: () => openLine(".task-lines"),
});

/** Three tasks Lodi handed on in one reply: at work, waiting on you and done, all closed. */
export const HandedOn: StoryObj = screen(inEng, { ...handedTasks(), play: closed(3) });

/** The one that waits, opened: the question itself. */
export const HandedOnOpen: StoryObj = screen(inEng, {
  ...handedTasks(),
  play: () => openLine(".task-line:nth-child(2)"),
});
