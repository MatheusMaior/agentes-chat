import { type ApiClient, ApiError, type PackageCard, type PluginInstall, type PluginRecipe } from "@agenteschat/client";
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
/** Names as long as a role, one word or several: each stays on one line on its card, a phone's narrow fan too. */
export const longNames: PackageCard = {
  ...bundle,
  agents: [
    {
      name: "Screenwriter",
      role: "Scripts",
      handle: "screenwriter",
      appearance: { color: "amber", eyes: "round", accessory: "cap" },
      skills: ["pacing"],
    },
    {
      name: "Researcher",
      role: "Market research",
      handle: "researcher",
      appearance: { color: "violet", eyes: "happy" },
      skills: [],
    },
    {
      name: "Customer Success Lead",
      role: "Onboarding",
      handle: "success",
      appearance: { color: "teal", accessory: "headphones" },
      skills: [],
    },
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

/** A package that asks for HeyGen on Luma (ADR 0301, addendum of 2026-12-15). */
export const studioVideo: PackageCard = {
  ...bundle,
  plugins: [{ plugin: "heygen", agent: "luma", why: "Record the weekly video with Luma's avatar." }],
};
export const installedVideo: PackageCard = { ...studioVideo, state: "installed", agentIds: ["a-luma", "a-cadu"] };

/** HeyGen's recipe as `GET …/plugins/catalog` sends it (ADR 0280). */
const HEYGEN: PluginRecipe = {
  id: "heygen",
  category: "marketing",
  brand: "heygen",
  brandColor: null,
  program: {
    name: "heygen",
    version: "0.13.0",
    source: "https://github.com/heygen-com/heygen-cli",
    license: "Apache-2.0",
  },
  steps: ["program", "device", "check"],
  fields: [],
  notice: null,
  keyOnServer: false,
};

/** An install of HeyGen on an agent, as the server lists it: waiting for its code to be typed on HeyGen's page. */
export const heygenOn = (agentId: string, patch: Partial<PluginInstall> = {}): PluginInstall => ({
  id: `pi-heygen-${agentId}`,
  plugin: "heygen",
  agentId,
  status: "waiting",
  step: "device",
  account: null,
  error: null,
  version: null,
  machine: { id: "machine-mac", name: "mac-mini" },
  detail: { url: "https://app.heygen.com/oauth/device", code: "WXYZ-2345" },
  installedByUserId: "u-walter",
  readyAt: null,
  checkedAt: null,
  createdAt: "2026-12-14T12:00:00.000Z",
  updatedAt: "2026-12-14T12:00:00.000Z",
  ...patch,
});

/** The server's plugins for a package that asks for one: HeyGen, the installs given, and a new one waits for its code. */
function packagePlugins(given: PluginInstall[]): NonNullable<ApiClient["plugins"]> {
  let installs = structuredClone(given);
  const find = (id: string) => {
    const row = installs.find((p) => p.id === id);
    if (!row) throw new ApiError(404, "plugin.not_found", "Plugin not found");
    return structuredClone(row);
  };
  return {
    catalog: async () => ({
      plugins: [structuredClone(HEYGEN)],
      xCallbackUrl: "https://chat.example.com/api/app/plugins/x-api/callback",
    }),
    list: async () => structuredClone(installs),
    get: async (_orgId, id) => find(id),
    install: async (_orgId, input) => {
      const row = heygenOn(input.agentId);
      installs = [...installs.filter((p) => p.plugin !== input.plugin || p.agentId !== input.agentId), row];
      return structuredClone(row);
    },
    restart: async (_orgId, id) => find(id),
    remove: async (_orgId, id) => {
      installs = installs.filter((p) => p.id !== id);
    },
    finishXSignIn: async () => {
      throw new ApiError(409, "plugin.not_waiting", "No sign-in waits on that state here");
    },
  };
}

/** Lodi's card for `card` in Walter's DM with Lodi, its review, and the plugins it asks for with `installs` made. */
export const packageStory = (card: PackageCard, installs: PluginInstall[] = []) => ({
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
        ...(card.plugins && { plugins: card.plugins }),
        agents: card.agents.map((agent, i) => ({
          ...agent,
          instructions: i
            ? "Review scene lengths and captions."
            : "Write the opening, scenes and closing line, then hand the cut to @cadu.",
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
    if (card.plugins?.length) api.plugins = packagePlugins(installs);
  },
});
