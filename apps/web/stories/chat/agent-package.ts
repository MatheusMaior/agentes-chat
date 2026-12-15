import type { ApiClient, PackageCard } from "@agenteschat/client";
import { type FakeState, LODI_ID, seedDm, withRightHand } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** The same installation offer and review data for the web catalog and native pictures. */
export const bundle: PackageCard = {
  kind: "agent_package",
  state: "pending",
  forUserId: "u-walter",
  fileId: "f-studio",
  version: 1,
  sourceMessageId: "m-studio",
  name: "Video studio",
  description: "Plan, edit and review short videos.",
  digest: "9".repeat(64),
  agents: [
    {
      name: "Luma",
      role: "Creative direction",
      handle: "luma",
      appearance: { color: "violet", eyes: "happy", accessory: "flower" },
      skills: ["pacing"],
    },
    {
      name: "Cadu",
      role: "Video editing",
      handle: "cadu",
      appearance: { color: "teal", eyes: "wide", accessory: "headphones" },
      skills: ["pacing"],
    },
  ],
  totals: { skills: 1, pages: 1, columns: 3, tasks: 2, routines: 1, scripts: 0 },
  schedules: [{ agent: "luma", name: "Weekly review", time: "09:00", timezone: "America/New_York", weekdays: ["MO"] }],
};
export const largerStudio: PackageCard = {
  ...bundle,
  agents: [
    ...bundle.agents,
    { name: "Sol", handle: "sol", role: "Sound", appearance: { color: "rose", accessory: "headphones" }, skills: [] },
    { name: "Rui", handle: "rui", role: "Production", appearance: { color: "amber", accessory: "cap" }, skills: [] },
    { name: "Bia", handle: "bia", role: "Copywriting", appearance: { color: "indigo", eyes: "happy" }, skills: [] },
  ],
};
export const studioApps: PackageCard = {
  ...bundle,
  mcps: [
    {
      connector: "notion",
      label: "Notion",
      url: "https://mcp.notion.com/mcp",
      why: "Read briefs and storyboards.",
      agents: ["luma"],
    },
    {
      label: "studio.example.com",
      url: "https://studio.example.com/mcp",
      why: "Look up licensed music.",
      agents: ["luma", "cadu"],
    },
  ],
};

export const installedStudio: PackageCard = { ...studioApps, state: "installed", agentIds: ["a-luma", "a-cadu"] };

export const packageStory = (card: PackageCard) => ({
  state: (state: FakeState) => {
    withRightHand(state);
    for (const [i, id] of (card.agentIds ?? []).entries()) {
      const agent = card.agents[i];
      if (agent)
        state.agents.push({
          ...agent,
          id,
          ownerUserId: card.forUserId,
          instructions: "Review the brief.",
          model: "auto",
          hasCredential: false,
          monthlyBudgetUsd: null,
          createdAt: "2026-01-01T00:00:00Z",
        });
    }
    const author = { type: "agent", id: LODI_ID } as const;
    const channelId = seedDm(state, author, { ago: 10, body: "Hi" });
    state.messages.push(
      lineOf("m-card", channelId, author, ".agentes", 1, {
        meta: { actionCard: structuredClone(card) },
      }),
    );
    return state;
  },
  prepare: (api: ApiClient) => {
    api.agentPackages = {
      review: async () => ({
        ...(card.mcps && { mcps: card.mcps }),
        agents: card.agents.map((agent, i) => ({
          ...agent,
          instructions: i ? "Review scene lengths and captions." : "Write the opening, scenes and closing line.",
        })),
        skills: [
          {
            name: "pacing",
            description: "Time each cut.",
            body: "Compare the duration of each scene with the guide.",
            files: [{ path: "references/duration.csv", size: 87, script: false }],
          },
        ],
        wiki: [
          {
            title: "Short videos",
            folder: "Studio/Production",
            body: "Open with a memorable scene. Check the captions on a phone.",
          },
        ],
        board: {
          name: "Studio projects",
          columns: [
            { name: "Script", stage: "todo" },
            { name: "Editing", stage: "in_progress" },
            { name: "Captions", stage: "in_progress" },
          ],
          tasks: [
            { title: "Welcome video", description: "Write the script.", agent: "luma", column: "Script" },
            { title: "Summer reel", description: "Select the shots.", agent: "cadu", column: "Editing" },
          ],
        },
        routines: card.schedules.map((s) => ({ ...s, prompt: "List this week's priorities." })),
      }),
      decide: async (_orgId, _id, decision) => ({
        channelId: `dm-${LODI_ID}`,
        card: { ...card, state: decision === "install" ? "installed" : "declined" },
      }),
    };
  },
});
