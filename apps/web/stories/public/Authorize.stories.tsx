import type { ApiClient, AppConsent } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { fakeAppsOf, NOW, ORG_ID } from "../../test/fake-api";
import { screen } from "../app";
import { out } from "../onboarding/setup";

const meta = {
  title: "Web/Public/Authorize an AI app",
  parameters: { covers: { route: "/autorizar" } },
} satisfies Meta;
export default meta;

const REQ = "0192f0a0-0000-7000-8000-000000000001";
const path = `/autorizar?req=${REQ}`;
const page = () => within(document.body);
type Client = Partial<AppConsent["request"]["client"]>;

const ACME = { id: ORG_ID, name: "Acme", logo: null, paused: false, current: true };

/** An AI app's request waiting on the fake server, asked as Walter of Acme. */
const asking =
  (client: Client = {}, more: Partial<AppConsent> = {}, fail?: ApiError) =>
  (api: ApiClient) => {
    const apps = fakeAppsOf.get(api);
    apps?.addConsent(REQ, client, {
      account: { name: "Walter", email: "walter@example.com" },
      workspaces: [ACME],
      ...more,
    });
    if (apps && fail) apps.nextError = fail;
  };

const access = (requested: AppConsent["request"]["access"]["requested"]): Partial<AppConsent> => ({
  request: {
    id: REQ,
    expiresAt: new Date(NOW.getTime() + 30 * 60_000).toISOString(),
    access: { requested },
    client: {
      displayKind: "verified",
      name: "Claude",
      host: "claude.ai",
      brand: "claude",
      returnsTo: "claude.ai",
      reservedNameWarning: false,
    },
  },
});

/** Claude, verified at claude.ai, asks to read and send as Walter in his one workspace. */
export const VerifiedApp: StoryObj = screen(path, { prepare: asking() });

/** A site that is not verified borrows a known name: its address in bold and a warning. */
export const UnverifiedSite: StoryObj = screen(path, {
  prepare: asking({
    displayKind: "https",
    name: "Claude",
    host: "claude-mcp.example.com",
    brand: null,
    returnsTo: "claude-mcp.example.com",
    reservedNameWarning: true,
  }),
});

/** A program on this computer, such as a coding CLI: its name, where it runs, and one quiet note. No alarm. */
export const ProgramOnThisComputer: StoryObj = {
  ...screen(path, {
    prepare: asking({
      displayKind: "loopback",
      name: "Claude Code",
      host: null,
      brand: null,
      returnsTo: "localhost:33418",
    }),
  }),
  tags: ["long-text"],
};

/** A program on this computer that gives no name: the computer is the title. */
export const NamelessProgram: StoryObj = screen(path, {
  prepare: asking({ displayKind: "loopback", name: "", host: null, brand: null, returnsTo: "127.0.0.1:4100" }),
});

/** Cursor, back through its own scheme on this computer. */
export const CursorApp: StoryObj = screen(path, {
  prepare: asking({
    displayKind: "app_scheme",
    name: "Cursor",
    host: null,
    brand: "cursor",
    returnsTo: "cursor://anysphere.cursor-mcp",
  }),
});

/** An app that asks only to read: no sending to choose. */
export const ReadOnly: StoryObj = screen(path, { prepare: asking({}, access(["read"])) });

/** An app that may also manage: picked by hand, the list of what it can do grows. */
export const ManagePicked: StoryObj = screen(path, {
  prepare: asking({}, access(["read", "write", "manage"])),
  play: async () => {
    await userEvent.click(await page().findByRole("radio", { name: /Everything you can do/ }, { timeout: 5000 }));
    await expect(page().getByRole("radio", { name: /Everything you can do/ })).toHaveAttribute("aria-checked", "true");
  },
});

const SEVERAL: Partial<AppConsent> = {
  workspaces: [
    ACME,
    { id: "00000000-0000-4000-8000-0000000000f2", name: "Acme Labs", logo: null, paused: false, current: false },
    { id: "00000000-0000-4000-8000-0000000000f3", name: "Old Acme", logo: null, paused: true, current: false },
  ],
};

/** Several workspaces: the picker open, the paused one shown and not choosable. */
export const WorkspacePicker: StoryObj = screen(path, {
  prepare: asking({}, SEVERAL),
  play: async () => {
    await userEvent.click(await page().findByRole("combobox", { name: "Workspace" }, { timeout: 5000 }));
    await expect(await page().findByRole("option", { name: /Old Acme/ }, { timeout: 5000 })).toBeVisible();
  },
});

/** The chosen workspace was paused while the page was open: Allow says so under the picker. */
export const WorkspacePausedMeanwhile: StoryObj = screen(path, {
  prepare: (api) => {
    asking({}, SEVERAL)(api);
    const consent = fakeAppsOf.get(api)?.consents.get(REQ);
    const decide = api.apps.decide;
    api.apps.decide = (id, input) => {
      if (consent?.workspaces[0]) consent.workspaces[0] = { ...consent.workspaces[0], paused: true };
      return decide(id, input);
    };
  },
  play: async () => {
    await userEvent.click(await page().findByRole("button", { name: "Allow" }, { timeout: 5000 }));
    await expect(await page().findByRole("alert", {}, { timeout: 5000 })).toBeVisible();
    await waitFor(() => expect(page().getByRole("combobox", { name: "Workspace" })).toHaveTextContent("(paused)"), {
      timeout: 5000,
    });
  },
});

/** The only workspace is paused: Allow stays off, and a link opens the workspace. */
export const OnlyWorkspacePaused: StoryObj = screen(path, {
  prepare: asking({}, { workspaces: [{ ...ACME, paused: true }] }),
});

/** No workspace yet: Create workspace. */
export const NoWorkspace: StoryObj = screen(path, { prepare: asking({}, { workspaces: [] }) });

/** A request the server no longer knows: back to the app to connect again. */
export const RequestExpired: StoryObj = screen(path);

/** The server out of reach: Try again. */
export const ServerUnavailable: StoryObj = screen(path, {
  prepare: asking({}, {}, new ApiError(503, "unavailable", "Down")),
});

/** The server refused an app it does not know before there was a request: shown signed out. */
export const UnknownApp: StoryObj = screen("/autorizar?erro=app_desconhecido", { state: out() });

/** How to clear the old registration in Claude Code and Cursor, behind the line's ⓘ. */
export const UnknownAppHow: StoryObj = screen("/autorizar?erro=app_desconhecido", {
  state: out(),
  play: async () => {
    await userEvent.click(await page().findByRole("button", { name: "About We don't recognize this app." }));
    await expect(await page().findByRole("tooltip")).toBeVisible();
  },
});
UnknownAppHow.name = "Unknown app, how to clear it";

/** Too many tries from this browser, shown signed out. */
export const TooManyTries: StoryObj = screen("/autorizar?erro=muitas_tentativas", { state: out() });

/** A site with a very long name it gives itself, and a long address. */
export const LongNames: StoryObj = {
  ...screen(path, {
    prepare: asking({
      displayKind: "https",
      name: "The Extraordinarily Long Named Research Assistant For Quarterly Planning",
      host: "a-very-long-subdomain.of-a-very-long-company-name.example.com",
      brand: null,
      returnsTo: "a-very-long-subdomain.of-a-very-long-company-name.example.com",
    }),
  }),
  tags: ["long-text"],
};
