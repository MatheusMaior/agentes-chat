import { ApiError } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { screen } from "../app";
import { press } from "../plays";

const meta = {
  title: "Web/Public/Undo from an email",
  parameters: { covers: { route: "/email-undo" } },
} satisfies Meta;
export default meta;

const page = () => within(document.body);
const heading = async (name: string) =>
  expect(await page().findByRole("heading", { name }, { timeout: 5000 })).toBeVisible();

/** Signed out, as the link is opened from a mailbox; `surface`: the chat app the server bridges. */
const mailed = (more: Partial<FakeState> = {}, surface?: FakeState["surface"]) => ({
  me: null,
  ...more,
  ...(surface ? { surface } : {}),
});
const chatApp = (more: Partial<NonNullable<FakeState["surface"]>> = {}) => ({
  name: "Example Chat",
  links: [],
  ...more,
});

/** The notice to the old address after an email change: only its button acts. */
export const EmailChangeAsk: StoryObj = screen("/email-undo?token=tok-1", { state: mailed() });

export const EmailChangeUndone: StoryObj = screen("/email-undo?token=tok-1", {
  state: mailed(),
  play: async () => {
    await press("Bring it back");
    await heading("Your email is back.");
  },
});

/** The address became another account's meanwhile. */
export const EmailTakenMeanwhile: StoryObj = screen("/email-undo?token=tok-1", {
  state: mailed({
    undoError: new ApiError(409, "email.undo_taken", "Taken", { email: "walter.new@example.com" }),
  }),
  play: async () => {
    await press("Bring it back");
    await heading("Another account has this email.");
  },
});

/** A link already used, or with no token. */
export const LinkGone: StoryObj = screen("/email-undo", { state: mailed() });

/** The email that says a chat app was linked. */
export const ChatAppAsk: StoryObj = screen("/email-undo?kind=surface&token=tok-1", {
  state: mailed({}, chatApp({ undo: { unlinked: true, display: "15555550123" } })),
});

export const ChatAppUnlinked: StoryObj = screen("/email-undo?kind=surface&token=tok-1", {
  state: mailed({}, chatApp({ undo: { unlinked: true, display: "15555550123" } })),
  play: async () => {
    await press("Unlink");
    await heading("Example Chat unlinked.");
  },
});

export const ChatAppAlreadyUnlinked: StoryObj = screen("/email-undo?kind=surface&token=tok-1", {
  state: mailed({}, chatApp({ undo: { unlinked: false, display: null } })),
  play: async () => {
    await press("Unlink");
    await heading("Already unlinked.");
  },
});

/** The email that says a GitHub account was linked. */
export const GitHubAsk: StoryObj = screen("/email-undo?kind=github&token=tok-1", { state: mailed() });

export const GitHubUnlinked: StoryObj = screen("/email-undo?kind=github&token=tok-1", {
  state: mailed(),
  play: async () => {
    await press("Unlink it");
    await heading("@ana-gh unlinked.");
  },
});

/** The email that says a Google account was connected for meetings. */
export const GoogleAsk: StoryObj = screen("/email-undo?kind=google&token=tok-1", { state: mailed() });

/** A long chat app's name and a sender with nothing to break at, in German too. */
export const LongNames: StoryObj = {
  ...screen("/email-undo?kind=surface&token=tok-1", {
    state: mailed(
      {},
      chatApp({
        name: "Example Chat for Enterprise Teams Longunbrokenwordxyz",
        undo: { unlinked: false, display: "a-sender-handle-with-nothing-to-break-at-0123456789abcdef" },
      }),
    ),
    // Finds the button by its place: the story's German picture runs it too.
    play: async () => {
      const submit = () => document.querySelector<HTMLButtonElement>('form button[type="submit"]');
      await waitFor(() => expect(submit()).not.toBeNull(), { timeout: 5000 });
      await userEvent.click(submit() as HTMLButtonElement);
      await waitFor(() => expect(submit()).toBeNull(), { timeout: 5000 });
    },
  }),
  tags: ["long-text"],
};
