import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { cover } from "./cover";
import { desktopWindow, press, routeAt, words } from "./window";

// "Send a report" from the app itself (`src/report`), where the server can't send it.
const meta = {
  title: "Desktop/Report panel",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/report"] },
} satisfies Meta;
export default meta;

/** Over the cover, for the server here that won't start. */
export const FromTheCover: StoryObj = {
  ...cover("server=here&phase=failing", {
    play: async () => {
      await press(words().report.button);
      await within(document.body).findByRole("dialog", { name: words().report.title });
    },
  }),
  // The cover's panel follows the system's dark mode, which the capture sets for its dark pictures.
  tags: ["long-text"],
};

/** From Settings › Activity, for a computer that can't reach its server. */
export const FromSettings: StoryObj = desktopWindow(
  `window=app&scenario=here&mac=ready&requests=0&${routeAt({ screen: "settings", section: "activity" })}`,
  {
    play: async () => {
      // Send a report waits in Activity's ⋯, on the dialog's head.
      const more = await waitFor(() => {
        const button = document.querySelector<HTMLElement>(".dk-sx .ac-dialog__head .ac-acts .ac-more");
        if (!button) throw new Error("Activity's ⋯ isn't there yet");
        return button;
      });
      await userEvent.click(more);
      await userEvent.click(await within(document.body).findByRole("menuitem", { name: words().report.button }));
      await within(document.body).findByRole("dialog", { name: words().report.title });
    },
  },
);
