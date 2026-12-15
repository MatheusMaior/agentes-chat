import type { Meta, StoryObj } from "@storybook/react-vite";
import { I18nextProvider } from "react-i18next";
import { loadI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";

const meta = {
  title: "Web/Files/Public Drive",
  parameters: { layout: "fullscreen", covers: { files: ["public-drive/PublicDrive.tsx"] } },
  loaders: [async () => ({ i18n: await loadI18n("en") })],
} satisfies Meta;
export default meta;

const file = {
  key: "example",
  name: "Schedule.txt",
  preview: false,
  media: null,
};
function story(title: string | null, expiresAt: string | null = "2030-04-05T15:00:00.000Z"): StoryObj {
  return {
    render: (_args, { loaded }) => (
      <I18nextProvider i18n={loaded.i18n}>
        <PublicDriveListing
          api="/api/public-drive/example"
          data={title ? { single: true, files: [{ ...file, title }], expiresAt } : null}
        />
      </I18nextProvider>
    ),
  };
}

export const SharedFile = story("Production schedule");
export const UntilRevoked = {
  ...story("Production-schedule-for-the-international-summer-campaign-and-final-deliveries.txt", null),
  tags: ["narrow"],
};
export const Unavailable = story(null);
