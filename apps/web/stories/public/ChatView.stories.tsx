import { type SurfaceViewKind, viewSlug } from "@agenteschat/client/lib/surface-view";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import {
  CONNECT_AI,
  CONNECT_DATABASE,
  SECRET_FOR_REQUEST,
  screenOf,
  TASK,
  VIEW_TOKEN,
  viewOf,
  viewState,
} from "../../test/view-fixtures";
import { screen } from "../app";
import { press } from "../plays";

const meta = {
  title: "Web/Public/Page from a chat app",
  parameters: { covers: { route: "/v/$kind" } },
} satisfies Meta;
export default meta;

/** The link's secret is in the fragment, which stays in the address while the page is open. */
const withToken = () => window.history.replaceState(window.history.state, "", `#t=${VIEW_TOKEN}`);

/** Opened signed out from the chat app, in the story's language: the page follows the person's. */
const opened =
  (kind: SurfaceViewKind, over: Partial<NonNullable<FakeState["view"]>> = {}) =>
  (state: FakeState) => {
    state.me = null;
    state.view = viewState(kind, { view: viewOf(kind, { locale: document.documentElement.lang }), ...over });
    return state;
  };

/** A view at its own path (`/v/board`), `query` after it. */
const page = (kind: SurfaceViewKind, over?: Partial<NonNullable<FakeState["view"]>>, query = "") =>
  screen(`/v/${viewSlug(kind)}${query}`, { state: opened(kind, over), prepare: withToken });

/** The canvas has the agent's desktop, and nothing covers it. */
const screenShown = () =>
  waitFor(
    () => {
      expect(document.querySelector(".sv-stage canvas")).toBeTruthy();
      expect(document.querySelector(".sv-stage .brw-dim")).toBeNull();
    },
    { timeout: 5000 },
  );

/** An agent's screen, watched: Take control is the one button. */
export const AgentScreen: StoryObj = {
  ...screen("/v/screen", { state: opened("screen"), prepare: withToken, agentScreen: true, play: screenShown }),
  tags: ["long-text"],
};

/** In control: the cursor over the screen, the keys, the field and the trackpad. */
export const InControl: StoryObj = {
  ...screen("/v/screen", {
    state: opened("screen"),
    prepare: withToken,
    agentScreen: true,
    play: async () => {
      await screenShown();
      await press(/^(Take control|Steuerung)/);
      await waitFor(() => expect(document.querySelector(".sv-pad")).toBeTruthy(), { timeout: 5000 });
      await screenShown();
    },
  }),
  tags: ["long-text"],
};

/** Someone else is in control: their screen stays private. */
export const ScreenHidden: StoryObj = page("screen", { screen: screenOf({ controllerUserId: "u-joao" }) });

/** The board: each column a group, a tap opens a task. */
export const Board: StoryObj = page("board");

export const BoardEmpty: StoryObj = page("board", { board: { columns: [], tasks: [] } });

/** A task opened from the board, with the way back. */
export const TaskFromBoard: StoryObj = page("board", {}, `?task=${TASK.id}`);

/** A task's own page. */
export const Task: StoryObj = { ...page("task"), tags: ["long-text"] };

/** A workspace that waits for its plan: one button to the billing service's page. */
export const Plan: StoryObj = page("plan");

/** Back from paying: the plan is starting. */
export const PlanPaid: StoryObj = page("plan", {}, "?paid=1");

/** Back from paying, the plan started: the way back to the chat. */
export const PlanReady: StoryObj = page(
  "plan",
  { plan: { orgName: "Acme", held: false, surface: "Example Chat", backUrl: "https://chat.example.com/open?text=" } },
  "?paid=1",
);

/** A password or key typed for the Vault, never through the chat: the field, who may use it, theirs or the team's. */
export const SecretForVault: StoryObj = page("secret");

/** An agent asked for a site's password: sealed here to its computer, and kept in the Vault unless unticked. */
export const SecretForRequest: StoryObj = page("secret", { secret: SECRET_FOR_REQUEST });

/** Connecting an AI from the chat: the app's own choices, as onboarding lists them. */
export const ConnectAi: StoryObj = page("connect_ai");

/** What the person already has, used in one tap, over those choices. */
export const ConnectAiWithSome: StoryObj = page("connect_ai", {
  connectAi: {
    ...CONNECT_AI,
    have: {
      accounts: [],
      account: null,
      canUseOthersPlans: false,
      keys: [
        {
          id: "key-1",
          provider: "openai",
          label: "Team OpenAI",
          keyHint: "9f2c",
          createdAt: "2026-11-01T10:00:00.000Z",
          revokedAt: null,
        },
      ],
      ownerId: null,
    },
  },
});

/** A plan picked: its sign-in on the workspace's computer, with the way back to the choices. */
export const ConnectAiPlan: StoryObj = page("connect_ai", { connectAi: { ...CONNECT_AI, what: "claude" } });

/** Offered as a key: the key's steps. */
export const ConnectAiKey: StoryObj = page("connect_ai", {
  connectAi: { ...CONNECT_AI, what: "api_key", provider: "openai" },
});

/** Connecting an app from the chat: one button to its own sign-in, which comes back here. */
export const ConnectApp: StoryObj = page("connect");

/** Connecting a database from the chat: its connection string, typed here and never in the chat. */
export const ConnectDatabase: StoryObj = page("connect", { connect: CONNECT_DATABASE });

/** An agent's request the chat has no buttons for, as the app's card shows it, decided here. */
export const Approval: StoryObj = page("approval");

/** The link is past its time. */
export const LinkRanOut: StoryObj = screen("/v/board", {
  state: (state) => {
    state.me = null;
    return state;
  },
  prepare: withToken,
});

/** Done already, on another phone or tab: the key saved, the account connected, the request decided. */
export const AlreadyDone: StoryObj = { ...page("connect_ai", { done: true }), tags: ["long-text"] };
