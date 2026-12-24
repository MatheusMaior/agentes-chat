import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ENG_ID, ORG_ID, screen } from "../app";
import { out } from "./setup";

const meta = {
  title: "Web/Onboarding/Desktop app sign-in",
  parameters: {
    layout: "fullscreen",
    covers: {
      route: "/desktop/sign-in",
      files: [
        "pages/DesktopSignInPage.tsx",
        "pages/DesktopBackPage.tsx",
        "pages/DesktopConnectorPage.tsx",
        "pages/DesktopHandoverPage.tsx",
        "components/BackToApp.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const REQUEST = "rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr";
const signedOut = out();
const page = () => within(document.body);

/** The browser tab the app's window opens: it goes to the provider at once. */
export const OpeningProvider: StoryObj = screen(`/desktop/sign-in?provider=github&request=${REQUEST}`, {
  state: signedOut,
});

/** Back from the provider: the code to compare with the app's, before anything is handed over. */
export const ConfirmCode: StoryObj = screen(`/desktop/sign-in?provider=github&request=${REQUEST}&done=1`, {
  play: async () => {
    await expect(await page().findByRole("button", { name: "Yes, sign the app in" }, { timeout: 5000 })).toBeVisible();
  },
});

export const SignedIn: StoryObj = screen(`/desktop/sign-in?provider=github&request=${REQUEST}&done=1`, {
  play: async () => {
    await userEvent.click(await page().findByRole("button", { name: "Yes, sign the app in" }, { timeout: 5000 }));
    await expect(await page().findByRole("heading", { name: "All set." }, { timeout: 5000 })).toBeVisible();
  },
});

/** Cancelled at the provider: the cancel is the title, and the way back to the app under it. */
export const RefusedByProvider: StoryObj = screen(
  `/desktop/sign-in?provider=github&request=${REQUEST}&error=access_denied`,
  { state: signedOut },
);

/** Refused for a reason of the provider's: why, and the way back to the app. */
export const RefusedNoEmail: StoryObj = screen(
  `/desktop/sign-in?provider=github&request=${REQUEST}&error=email_not_found`,
  { state: signedOut },
);

export const RequestExpired: StoryObj = screen("/desktop/sign-in", { state: signedOut });

/** After a connector's round trip with no app link in the address: the request is gone, the app brought forward. */
export const BackLinkMissing: StoryObj = {
  ...screen("/desktop/back", { state: signedOut }),
  parameters: { covers: { route: "/desktop/back" } },
};

/** The browser extension opens a conversation in the app: the way there by hand, and the same page in this browser. */
export const BackFromExtension: StoryObj = {
  ...screen(
    `/desktop/back#${encodeURIComponent(
      `agenteschat://desktop/signed-in?${new URLSearchParams({ server: window.location.origin, org: "0197f0a2-5b1c-7c3e-9a10-2f4b6c8d0e12" })}`,
    )}`,
    { state: signedOut },
  ),
  parameters: { covers: { route: "/desktop/back" } },
};

/** The one-time code from another device. */
export const HandoverNoToken: StoryObj = {
  ...screen("/desktop/handover", { state: signedOut }),
  parameters: { covers: { route: "/desktop/handover" } },
};

/** Back in the workspace's connectors after a cancel at the provider, said as news in a toast. */
export const ConnectorRefused: StoryObj = {
  ...screen(`/desktop/connector?org=${ORG_ID}&error=access_denied`, {
    play: async () => {
      await page().findByText("The connection was cancelled. Nothing changed.", {}, { timeout: 5000 });
    },
  }),
  parameters: { covers: { route: "/desktop/connector" } },
};

/** The app's window once the browser handed the sign-in over: on to the page it was asked for. */
export const SignedInWindow: StoryObj = {
  ...screen(`/desktop/signed-in?to=${encodeURIComponent(`/org/${ORG_ID}/c/${ENG_ID}`)}`),
  parameters: { covers: { route: "/desktop/signed-in" } },
};
