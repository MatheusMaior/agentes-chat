import { type ApiClient, ApiError } from "@agenteschat/client";
import font from "@fontsource-variable/onest/files/onest-latin-wght-normal.woff2?url";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { ATLAS_ID, ENG_ID, type FakeState, NOW, ORG_ID } from "../../test/fake-api";
import heic from "../../test/fixtures/pictures/four-colors.heic?url";
import { dialogOpen, openMenu, press } from "../plays";
import { filesScreen as screen } from "./page";

const meta = {
  title: "Web/Files/Drive",
  parameters: {
    covers: {
      route: "/org/$orgId/drive",
      files: [
        "pages/DrivePage.tsx",
        "components/drive/DriveTrash.tsx",
        "components/drive/DriveUploads.tsx",
        "components/live/NewFile.tsx",
        "components/artifacts/ArtifactViewer.tsx",
        "components/artifacts/ArtifactActions.tsx",
        "components/artifacts/ArtifactCard.tsx",
        "components/artifacts/FileView.tsx",
        "components/drive/DriveFolders.tsx",
        "components/drive/DriveItems.tsx",
        "components/artifacts/PublicLink.tsx",
        "components/artifacts/ShareDialog.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const drive = `/org/${ORG_ID}/drive`;
const page = () => within(document.body);
/** The Drive header keeps the trash in its more menu. */
const openHeadMenu = async () => {
  const head = document.querySelector(".ac-pagehead") as HTMLElement;
  await userEvent.click(await within(head).findByRole("button", { name: "More options" }, { timeout: 5000 }));
  await page().findByRole("menuitem", { name: "Trash" }, { timeout: 5000 });
};

/** Everything the agents and people made, as cards. */
export const Grid: StoryObj = screen(drive, {});

export const DriveMenu: StoryObj = screen(drive, { play: openHeadMenu });

/** The same files in the list, grouped. */
export const List: StoryObj = screen(drive, {
  play: async () => {
    await press(/^Display/);
    const options = await dialogOpen();
    await userEvent.click(await within(options).findByText("List"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page().queryByRole("dialog")).toBeNull(), { timeout: 5000 });
  },
});

/** Display: view, grouping and sort. */
export const DisplayOptions: StoryObj = screen(drive, {
  play: async () => {
    await press(/^Display/);
    await dialogOpen();
  },
});

/** The Filter menu. */
export const FilterMenu: StoryObj = screen(drive, {
  play: async () => {
    await press(/^Filter/);
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** New: a folder or a live file of each kind. */
export const NewMenu: StoryObj = screen(drive, {
  play: async () => {
    await press("New");
    await expect(await page().findByRole("menu", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** New folder, asked for its name. */
export const NewFolderDialog: StoryObj = screen(drive, {
  play: async () => {
    await press("New");
    const menu = await page().findByRole("menu", {}, { timeout: 5000 });
    await userEvent.click(await within(menu).findByRole("menuitem", { name: /New folder/ }));
    await dialogOpen();
  },
});

/** One file from a DM with an agent, one from a private channel with a long name. */
const privateFiles = {
  state: (s: FakeState) => {
    s.dms.push({ channelId: "dm-atlas", with: { type: "agent", id: ATLAS_ID, name: "Atlas", handle: "atlas" } });
    s.channels.push({
      id: "c-planning",
      name: "quarterly-financial-planning-for-the-leadership-team",
      topic: "",
      visibility: "private",
      isMember: true,
      createdAt: NOW.toISOString(),
    });
    return s;
  },
  prepare: async (api: ApiClient) => {
    const content = { kind: "table" as const, columns: ["Idea", "Colour"], rows: [["Wave", "Blue"]] };
    await api.artifacts.create(ORG_ID, { title: "Campaign logo ideas", channelId: "dm-atlas", content });
    await api.artifacts.create(ORG_ID, { title: "Quarter budget", channelId: "c-planning", content });
  },
  // Any language: the long-text stories take German pictures too.
  play: async () => {
    await waitFor(() => expect(document.querySelectorAll(".drive-group").length).toBeGreaterThan(1), { timeout: 5000 });
    [...document.querySelectorAll(".drive-group")].at(-1)?.scrollIntoView({ block: "start" });
  },
};

/** Files only some people see, in Private: what it means behind its ⓘ, and a lock on each whose hint says who sees it. */
export const PrivateFiles: StoryObj = { ...screen(drive, privateFiles), tags: ["long-text"] };

/** The same in the list: the lock in Where, and on the line under its name where Where folds away. */
export const PrivateFilesList: StoryObj = {
  ...screen(drive, {
    ...privateFiles,
    prepare: async (api) => {
      storage.set(STORAGE_KEYS.driveView, "list");
      await privateFiles.prepare(api);
    },
  }),
  tags: ["long-text"],
};

/** A private file in the viewer: where it was sent, a long channel's name, wraps in its head; who sees it is its lock. */
export const PrivateFileViewer: StoryObj = {
  ...screen(drive, {
    ...privateFiles,
    play: async () => {
      await privateFiles.play();
      await press("Quarter budget");
      const viewer = await dialogOpen();
      await waitFor(
        () => expect(viewer.querySelector(".artifact-sheet__byline .artifact-sheet__lock")).not.toBeNull(),
        {
          timeout: 5000,
        },
      );
    },
  }),
  tags: ["long-text"],
};

/** A search that finds nothing. */
export const NoResults: StoryObj = screen(drive, {
  play: async () => {
    const [search] = await page().findAllByRole("searchbox", { name: "Search files" }, { timeout: 5000 });
    await userEvent.type(search as HTMLElement, "zzzz-nothing");
    await page().findByText("No files match these filters.", {}, { timeout: 5000 });
  },
});

/** Folders on top of the files, one with a very long name, and the path inside one. */
export const Folders: StoryObj = {
  ...screen(drive, {
    prepare: async (api) => {
      await api.artifacts.createFolder(ORG_ID, { name: "Reports", parentId: null });
      await api.artifacts.createFolder(ORG_ID, {
        name: "Customer interviews and the research notes that came out of every one of them in the autumn",
        parentId: null,
      });
      await api.artifacts.createFolder(ORG_ID, {
        name: "Supercalifragilisticexpialidocious-unbreakable-folder-name",
        parentId: null,
      });
    },
  }),
  tags: ["long-text"],
};

/** A folder with nothing in it. */
export const FolderEmpty: StoryObj = screen(drive, {
  prepare: async (api) => {
    await api.artifacts.createFolder(ORG_ID, { name: "Reports", parentId: null });
  },
  play: async () => {
    const [folder] = await page().findAllByRole("button", { name: /Reports/ }, { timeout: 5000 });
    await userEvent.click(folder as HTMLElement);
    await page().findByText("This folder is empty", {}, { timeout: 5000 });
  },
});

/** Select, from the header's menu: every file and folder shows its box, and only then. */
export const Selecting: StoryObj = screen(drive, {
  prepare: async (api) => {
    await api.artifacts.createFolder(ORG_ID, { name: "Reports", parentId: null });
  },
  play: async () => {
    await openHeadMenu();
    await press("Select", "menuitem");
    await page().findAllByRole("checkbox", {}, { timeout: 5000 });
  },
});

/** Two files selected: the selection bar. */
export const Selection: StoryObj = screen(drive, {
  play: async () => {
    await openHeadMenu();
    await press("Select", "menuitem");
    const boxes = await page().findAllByRole("checkbox", {}, { timeout: 5000 });
    await userEvent.click(boxes[0] as HTMLElement);
    await userEvent.click(boxes[1] as HTMLElement);
    await page().findByText(/2 selected/, {}, { timeout: 5000 });
  },
});

/** A folder and a file selected, their zip being prepared. */
export const SelectionZip: StoryObj = screen(drive, {
  prepare: async (api) => {
    await api.artifacts.createFolder(ORG_ID, { name: "Reports", parentId: null });
    api.artifacts.zip = () => new Promise(() => {});
  },
  play: async () => {
    await openHeadMenu();
    await press("Select", "menuitem");
    const boxes = await page().findAllByRole("checkbox", {}, { timeout: 5000 });
    await userEvent.click(boxes[0] as HTMLElement);
    await userEvent.click(boxes[1] as HTMLElement);
    await press("Download .zip");
  },
});

/** The trash, with a file deleted earlier. */
export const Trash: StoryObj = screen(drive, {
  prepare: async (api) => {
    const [file] = (await api.artifacts.list(ORG_ID)).filter((a) => a.kind === "html");
    if (file) await api.artifacts.remove(ORG_ID, file.id);
  },
  play: async () => {
    await openHeadMenu();
    await press("Trash", "menuitem");
    await page().findByRole("button", { name: "Back to Drive" }, { timeout: 5000 });
  },
});

/** The trash with everything in it picked: restored or deleted together, as the wiki's. */
export const TrashSelected: StoryObj = screen(drive, {
  prepare: async (api) => {
    for (const a of (await api.artifacts.list(ORG_ID)).slice(0, 3)) await api.artifacts.remove(ORG_ID, a.id);
  },
  play: async () => {
    await openHeadMenu();
    await press("Trash", "menuitem");
    await page().findByRole("button", { name: "Back to Drive" }, { timeout: 5000 });
    for (const box of await page().findAllByRole("checkbox", {}, { timeout: 5000 })) await userEvent.click(box);
  },
});

/** A table opened in the viewer, from its card. */
export const Viewer: StoryObj = screen(drive, {
  play: async () => {
    await press("Most asked for in reviews");
    await dialogOpen();
  },
});

/** A diagram opened in the viewer: its code with "Show diagram" where the drawing waits to be asked for. */
export const DiagramViewer: StoryObj = screen(drive, {
  play: async () => {
    await press("Team chart");
    const viewer = await dialogOpen();
    await within(viewer).findByRole("button", { name: "Show diagram" }, { timeout: 15000 });
  },
});

/** A folder's ⋯: open, download, rename, move and delete. */
export const FolderMenu: StoryObj = screen(drive, {
  prepare: async (api) => {
    await api.artifacts.createFolder(ORG_ID, { name: "Reports", parentId: null });
  },
  play: async () => {
    await openMenu("More actions for Reports");
  },
});

/** The viewer's ⋯ on a table: what else can be done with the file. */
export const ViewerMenu: StoryObj = screen(drive, {
  play: async () => {
    await press("Most asked for in reviews");
    const viewer = await dialogOpen();
    await userEvent.click(await within(viewer).findByRole("button", { name: /^More actions: / }, { timeout: 5000 }));
    await page().findByRole("menu", {}, { timeout: 5000 });
  },
});

/** A file Walter attached in #eng, its card's ⋯ open. */
export const FileCardMenu: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  prepare: async (api) => {
    // A file of its own: the message keeps the first version, and the Drive's seeded files are English from their second.
    const table = await api.artifacts.create(ORG_ID, {
      title: "Review requests",
      channelId: ENG_ID,
      content: {
        kind: "table",
        columns: ["Request", "Mentions"],
        rows: [
          ["Offline mode", "31"],
          ["Export to PDF", "18"],
          ["Dark theme", "12"],
        ],
      },
    });
    await api.chat.post(ORG_ID, ENG_ID, { body: "The review requests, as a table.", attachments: [table.id] });
  },
  play: async () => {
    await openMenu(/^More actions: /);
  },
});

const showSharing = async () => {
  const name = "Most asked for in reviews";
  await press(name);
  const viewer = await dialogOpen(name);
  // On a phone Share is in the ⋯, beside a narrow title.
  const share = within(viewer).queryByRole("button", { name: "Share" });
  if (share) await userEvent.click(share);
  else {
    await userEvent.click(await within(viewer).findByRole("button", { name: /^More actions: / }, { timeout: 5000 }));
    await press("Share", "menuitem");
  }
  return within(await dialogOpen(`Share “${name}”`));
};

export const ShareFile: StoryObj = screen(drive, {
  play: async () => {
    const sheet = await showSharing();
    await sheet.findByRole("button", { name: "Create link for 24 hours" });
  },
});

export const PublicLinkUnavailable: StoryObj = screen(drive, {
  prepare: (api) => {
    api.artifacts.inspectLink = async () => {
      throw new ApiError(500, "internal", "Server fallback");
    };
  },
  play: async () => {
    const sheet = await showSharing();
    await sheet.findByRole("alert");
  },
});

const published = (expiresAt: string | null) => (api: ApiClient) => {
  api.artifacts.inspectLink = async () => ({
    title: "Most asked for in reviews",
    count: 1,
    snapshot: "reviewed",
    link: {
      id: "review",
      url: "https://example.com/s/JDPd72S0FEKc24oiE9Rf4w",
      viewUrl: "https://example.com/api/public-drive/JDPd72S0FEKc24oiE9Rf4w/view",
      expiresAt,
    },
  });
};

export const ActivePublicLink: StoryObj = screen(drive, {
  prepare: published("2027-04-05T15:00:00.000Z"),
  play: async () => {
    const sheet = await showSharing();
    await sheet.findByRole("button", { name: "Renew for 24 hours" });
  },
});

export const PublicFileUntilRevoked: StoryObj = screen(drive, {
  prepare: published(null),
  play: async () => {
    const sheet = await showSharing();
    await sheet.findByRole("switch", { name: "No expiration", checked: true });
    await sheet.findByRole("button", { name: "Revoke link" });
  },
});

/** Revoking asks first: the link never comes back. */
export const RevokePublicLink: StoryObj = screen(drive, {
  prepare: published(null),
  play: async () => {
    const sheet = await showSharing();
    await userEvent.click(await sheet.findByRole("button", { name: "Revoke link" }));
    await dialogOpen("Revoke the public link?");
  },
});

/** Whoever runs the server ended it: why, and nothing to press. */
export const EndedPublicLink: StoryObj = screen(drive, {
  prepare: (api) => {
    api.artifacts.inspectLink = async () => ({
      title: "Most asked for in reviews",
      count: 1,
      snapshot: "reviewed",
      link: null,
      ended: { reason: "Terms 5: pretends to be another company", cloud: true },
    });
  },
  play: async () => {
    const sheet = await showSharing();
    await sheet.findByText(/public link was ended/);
  },
});

/** Two files picked, the first with a long name; `upload` is what becomes of each. */
const picked = (upload: ApiClient["artifacts"]["upload"], writes = 0) => ({
  writes,
  prepare: (api: ApiClient) => {
    api.artifacts.upload = upload;
  },
  play: async () => {
    await waitFor(() => expect(document.querySelector("input[data-upload-input]")).not.toBeNull(), { timeout: 5000 });
    const input = document.querySelector("input[data-upload-input]") as HTMLInputElement;
    const names = ["quarterly-all-hands-recording-with-the-leadership-team_final-cut.mp4", "site-photos.zip"];
    await userEvent.upload(
      input,
      names.map((name) => new File(["x"], name)),
    );
    await waitFor(() => expect(document.querySelector(".drive-uploads__row")).not.toBeNull(), { timeout: 5000 });
  },
});

/** Files on their way: how much of the one going up went, the next waiting, each with an × that stops it. */
export const Uploading: StoryObj = {
  ...screen(
    drive,
    picked((_org, _file, _options, upload) => {
      upload?.onProgress?.(0.42);
      return new Promise(() => {});
    }, 1),
  ),
  tags: ["long-text"],
};

/** Files that didn't go: each says so and goes again. */
export const UploadsFailed: StoryObj = {
  ...screen(
    drive,
    picked(async () => {
      throw new ApiError(500, "internal", "Server fallback");
    }),
  ),
  tags: ["long-text"],
};

/** A file sent to the Drive and opened from its card. */
const openedFile = (name: string, body: () => BlobPart | Promise<BlobPart>, shown: string): StoryObj =>
  screen(drive, {
    prepare: async (api) => {
      await api.artifacts.upload(ORG_ID, new File([await body()], name));
    },
    play: async () => {
      await press(name);
      const viewer = await dialogOpen();
      await waitFor(() => expect(viewer.querySelector(shown)).not.toBeNull(), { timeout: 10_000 });
    },
  });

/** An iPhone's photo, drawn once converted where the browser can't draw it. */
export const ConvertedPhoto: StoryObj = openedFile(
  "IMG_2041.HEIC",
  async () => (await fetch(heic)).arrayBuffer(),
  ".file-view--image img",
);

/** A notebook's cells, what they printed, an error and a plot whose bytes are damaged. */
export const Notebook: StoryObj = openedFile(
  "sales-by-month.ipynb",
  () =>
    JSON.stringify({
      metadata: { language_info: { name: "python" } },
      cells: [
        { cell_type: "markdown", source: "## Sales by month\n\nOnly orders that were **paid**." },
        {
          cell_type: "code",
          source: "total = sum(orders)\nprint(total)",
          outputs: [{ output_type: "stream", text: "48210\n" }],
        },
        { cell_type: "code", source: "total / 0", outputs: [{ output_type: "error", evalue: "division by zero" }] },
        { cell_type: "code", source: "plot(orders)", outputs: [{ data: { "image/png": "aGk=" } }] },
      ],
    }),
  ".file-view__cells .code-card",
);

/** A text file with no text in it. */
export const EmptyText: StoryObj = openedFile("notes.txt", () => "\n", ".file-view > p");

/** A calendar file's event, in its own words. */
export const CalendarFile: StoryObj = openedFile(
  "planning.ics",
  () =>
    [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Quarter planning",
      "DTSTART;TZID=Europe/Lisbon:20260310T140000",
      "DTEND;TZID=Europe/Lisbon:20260310T153000",
      "LOCATION:Room 4",
      "ATTENDEE;CN=Ana Lima:mailto:ana@example.com",
      "DESCRIPTION:Bring the numbers of each team.",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  ".file-view__card",
);

/** A font set in itself at three sizes. */
export const FontFile: StoryObj = openedFile(
  "Onest.woff2",
  async () => (await fetch(font)).arrayBuffer(),
  ".file-view__font",
);
