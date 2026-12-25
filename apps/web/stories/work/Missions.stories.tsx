import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { fakeMachinesOf } from "../../test/fake-api";
import { ATLAS_ID, ENG_ID, ORG_ID, screen } from "../app";
import { MISSION_THREAD, missionMessages, startMission } from "./mission";

const meta = {
  title: "Web/Work/Missions",
  parameters: {
    covers: {
      route: "/org/$orgId/threads/$threadId",
      files: [
        "components/missions/MissionList.tsx",
        "components/missions/MissionDialogs.tsx",
        "components/missions/MissionHeader.tsx",
        "components/missions/MissionSettings.tsx",
        "components/missions/MissionSessions.tsx",
        "components/missions/MissionFiles.tsx",
        "components/missions/MissionCommandCard.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const list = `/org/${ORG_ID}/threads?tab=missions`;
const thread = `/org/${ORG_ID}/threads/${MISSION_THREAD}`;
const page = () => within(document.body);
const click = async (role: "button" | "menuitem", name: string | RegExp) => {
  const [found] = await page().findAllByRole(role, { name }, { timeout: 5000 });
  await userEvent.click(found as HTMLElement);
};
const shows = async (role: "dialog" | "menu", name?: string) =>
  expect(await page().findByRole(role, name ? { name } : {}, { timeout: 5000 })).toBeVisible();

/** Ada's mission at work, and Atlas's ended one, the first card's ⋯ open. */
export const ListCardMenu: StoryObj = screen(list, {
  state: missionMessages,
  prepare: async (api) => {
    const ended = await api.missions.create(ORG_ID, {
      agentId: ATLAS_ID,
      goal: "Move the backups to the new storage",
      title: "Backups on the new storage",
      channelId: ENG_ID,
    });
    await api.missions.close(ORG_ID, ended.id, { outcome: "done", saveToWiki: false });
    await startMission(api);
  },
  play: async () => {
    await click("button", "More actions for Mobile app");
    await shows("menu");
  },
});

export const NewMissionDialog: StoryObj = screen(list, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "New mission");
    await shows("dialog", "New mission");
  },
});

/** The mission's thread: its header, the title over one line that says how it goes, and the thread under it. */
export const MissionThread: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
});

/** The project couldn't be prepared: the line says so, and its ⓘ, open here, why. */
export const SetupFailed: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) =>
    startMission(api, { worktreeState: "failed", worktreeError: "bun install\nerror: lockfile had changes" }),
  play: async () => {
    await click("button", "About Mobile app");
    expect(await page().findByRole("tooltip")).toBeVisible();
  },
});

export const HeaderMenu: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await shows("menu");
  },
});

export const ShareDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await click("menuitem", /^Share/);
    await shows("dialog", "Share mission");
  },
});

/** Share, then João's ⋯ and "Hand the mission over": lend the computer, or not. */
export const HandOverDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await click("menuitem", /^Share/);
    await click("button", "More actions for João");
    await click("menuitem", "Hand the mission over");
    await shows("dialog");
  },
});

/** Not lending the computer: the line under the switch says the mission waits for the next owner's. */
export const HandOverWithoutTheComputer: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async (context) => {
    await HandOverDialog.play?.(context);
    await userEvent.click(await page().findByRole("switch", { name: /^Keep using/ }));
  },
});

export const CloseDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await click("menuitem", /^Close mission/);
    await shows("dialog", "Close the mission");
  },
});

export const SettingsDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await click("menuitem", /^Mission settings/);
    await shows("dialog");
  },
});

/** Sessions, in the header's ⋯: one running, one done, one failed. */
export const SessionsDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "More mission actions");
    await click("menuitem", /^Sessions/);
    await shows("dialog");
  },
});

/** Files: mission.md, as the agent keeps it in the project's `.agentes/`. */
export const FilesDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "Files");
    await shows("dialog");
  },
});

/** A failed task's commands that nobody could approve, grouped by their first word, to release and go on. */
export const BlockedCommandsDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: (api) => startMission(api),
  play: async () => {
    await click("button", "See");
    await shows("dialog");
  },
});

const withoutComputer = async (api: Parameters<typeof startMission>[0]) => {
  await startMission(api, { machine: null, needsComputer: true, runningTasks: 0 });
  // Nothing runs without a computer: only the sessions that ended before.
  const ended = (await api.missions.threadTasks(ORG_ID, MISSION_THREAD)).filter((x) => x.status !== "running");
  api.missions.threadTasks = async () => structuredClone(ended);
};

/** Handed over with no computer: its new owner picks one of theirs from a menu. */
export const PickComputerMenu: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: async (api) => {
    fakeMachinesOf.get(api)?.pair({ name: "iMac" });
    await withoutComputer(api);
  },
  play: async () => {
    await click("button", "Pick a computer");
    await shows("menu");
  },
});

/** Handed over with no computer, and its new owner has none: the button connects one. */
export const NoComputerToPick: StoryObj = screen(thread, { state: missionMessages, prepare: withoutComputer });

/** The same, connecting one right there. */
export const ConnectComputerDialog: StoryObj = screen(thread, {
  state: missionMessages,
  prepare: withoutComputer,
  play: async () => {
    await click("button", "Connect a computer");
    await shows("dialog");
  },
});

/** No mission yet: the empty page, and its button to start one. */
export const ListEmpty: StoryObj = screen(list);
