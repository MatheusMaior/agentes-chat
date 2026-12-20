import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { ADA_ID, ENG_ID, ORG_ID, screen, storyI18n } from "../app";
import { albumConversation, coverNotes, report, tallPhotoConversation, views } from "./album";
import { workConversation } from "./background-work";
import { channelEvents } from "./events";
import { groupedMessages } from "./grouped";
import { requestConversation } from "./request-sequence";
import { said } from "./said";
import { nameApprovalThread, realMerge, threadApproval, threadApprovalsInChannel } from "./thread-approval";

const meta = {
  title: "Web/Chat/Channel",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "pages/ChannelPage.tsx",
        "components/artifacts/MessageFileCards.tsx",
        "components/BackgroundWork.tsx",
        "components/WaitingLine.tsx",
        "pages/ApprovalsPage.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

/** #eng as Walter sees it: João asks Ada, Ada answers and asks to merge the fix. Also at the tablet widths. */
export const Messages: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: realMerge,
    play: async () => {
      const [answer] = await within(document.body).findAllByText(/^Found it:/);
      await expect(answer).toBeVisible();
    },
  }),
  tags: ["mid-width"],
};

/** Ada's DM shows both the action to review and the link back to the original request in #eng. */
export const ThreadApproval: StoryObj = {
  ...screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
    state: threadApproval,
    prepare: nameApprovalThread,
    play: async () => {
      const link = await within(document.body).findByRole("link", { name: /Fix sign-in after the release/ });
      await expect(link).toBeVisible();
    },
  }),
  tags: ["mid-width", "long-text", "narrow"],
};

/** The reader can see the reason and decide the request without leaving the conversation. */
export const ReviewFromAgentDM: StoryObj = {
  ...screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
    state: threadApproval,
    prepare: nameApprovalThread,
    play: async () => {
      const page = within(document.body);
      const thread = await page.findByRole("link", { name: /Fix sign-in after the release/ });
      const review = thread.closest(".wait-review")?.querySelector<HTMLAnchorElement>('a[href$="?open=ap-merge"]');
      if (!review) throw new Error("No approval to review");
      review.click();
      const dialog = await page.findByRole("dialog", {}, { timeout: 5000 });
      await expect(within(dialog).getByText(/All 214 tests passed/)).toBeVisible();
    },
  }),
  tags: ["mid-width", "narrow"],
};

/** A request for the reader in #eng and a second open card, each in its own thread. */
export const ThreadApprovalsInChannel: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: threadApprovalsInChannel,
    prepare: nameApprovalThread,
    play: async () => {
      const link = await within(document.body).findByRole("link", { name: /Fix sign-in after the release/ });
      await expect(link).toBeVisible();
    },
  }),
  tags: ["long-text", "phone-widths"],
};

/**
 * For someone who turned on every agent's work (Settings, your account), what Ada did for her answer as a real reply
 * carries it (`meta.work`), and her run's steps, read when it opens: she searched GitHub's issues, read the pull request
 * and filed the fix.
 */
function withWork(state: FakeState) {
  for (const org of state.me?.organizations ?? []) org.showActivity = true;
  const answer = state.messages.find((m) => m.id === "m-2");
  if (!answer) return realMerge(state);
  const start = Date.parse(answer.createdAt) - 40_000;
  const at = (s: number) => new Date(start + s * 1000).toISOString();
  const calls = [
    { name: "github_search_issues", connector: "GitHub", service: "github" },
    { name: "github_get_pr", connector: "GitHub", service: "github" },
    { name: "create_issue" },
  ];
  answer.meta = { ...answer.meta, work: { steps: calls.length, durationMs: 40_000, calls } };
  state.runs.push({
    id: "r-1",
    agentId: answer.author.id ?? "",
    channelId: ENG_ID,
    threadId: "m-1",
    trigger: "mention",
    status: "done",
    error: null,
    what: "Login answers 401",
    turns: 1,
    inputTokens: 1140,
    outputTokens: 100,
    createdAt: at(0),
    finishedAt: at(40),
  });
  state.runSteps = {
    ...state.runSteps,
    "r-1": [
      ...calls.flatMap((call, i) => [
        { seq: i * 2 + 1, kind: "tool_call", data: { toolUseId: `t${i}`, ...call }, createdAt: at(2 + i * 12) },
        {
          seq: i * 2 + 2,
          kind: "tool_result",
          data: { toolUseId: `t${i}`, isError: false },
          createdAt: at(9 + i * 12),
        },
      ]),
      { seq: 7, kind: "message", data: {}, createdAt: at(40) },
    ],
  };
  return realMerge(state);
}

/** Ada's answer in #eng, the row a run of hers left: what she did says itself on her name's line or after her words. */
const answerRow = async () => {
  const [answer] = await within(document.body).findAllByText(/^Found it:/);
  const row = answer?.closest("article");
  const via = row?.querySelector<HTMLElement>(".ac-tools__via");
  const tools = row?.querySelector(".ac-tools");
  if (!answer || !row || !via || !tools) throw new Error("Missing what Ada did");
  return { answer, row, via, tools };
};

/**
 * The same, with every agent's work shown: "What she did" on Ada's name's line, quiet as the rest of that line (ADR 0273,
 * addendum of 2026-12-14, second round), never between her words and the merge she asks for.
 */
export const MessagesWithTheWork: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: withWork,
    play: async () => {
      const { answer, row, via, tools } = await answerRow();
      await expect(row.querySelector(".ac-msg__head")?.contains(via)).toBe(true);
      await expect(tools.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
  }),
};

/** Opened from the name's line: her steps are a card under it, before her words. */
export const MessagesWithTheWorkOpen: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: withWork,
    play: async () => {
      const { via, tools } = await answerRow();
      via.click();
      await expect(
        await within(tools as HTMLElement).findByText("Created a task", {}, { timeout: 5000 }),
      ).toBeVisible();
      await expect(via.getAttribute("aria-expanded")).toBe("true");
    },
  }),
};

/** Comfortable: on the name's line after the time. */
export const MessagesWithTheWorkComfortable: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (state) => {
      for (const org of state.me?.organizations ?? []) {
        org.chatPrefs = { channelStyle: "comfortable", dmStyle: "comfortable" };
      }
      return withWork(state);
    },
    play: async () => {
      const { row, via } = await answerRow();
      const time = row.querySelector(".ac-msg__head .ac-msg__time");
      if (!time) throw new Error("Missing the time");
      await expect(time.compareDocumentPosition(via) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
  }),
};

/** Compact keeps an agent's words on its name's line: what it did comes after them. */
export const MessagesWithTheWorkCompact: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (state) => {
      for (const org of state.me?.organizations ?? []) {
        org.chatPrefs = { channelStyle: "compact", dmStyle: "compact" };
      }
      return withWork(state);
    },
    play: async () => {
      const { answer, tools } = await answerRow();
      await expect(tools.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    },
  }),
};

/** A recording's wave, as the server keeps it (`meta.voice.peaks`). */
const PEAKS = [
  0.2, 0.35, 0.6, 0.45, 0.8, 0.55, 0.3, 0.7, 0.9, 0.5, 0.35, 0.6, 0.75, 0.4, 0.25, 0.5, 0.65, 0.35, 0.2, 0.3,
];

/** João and Walter answer by voice: each recording with what it says under it. */
function withVoices(state: FakeState) {
  state.messages.push(
    said(
      "v-1",
      { type: "person", id: "u-joao" },
      "The 401s stopped after the rollback, I'm checking the logs now.",
      3,
      {
        meta: { voice: { clipId: "clip-joao", durationMs: 9_000, peaks: PEAKS } },
      },
    ),
    said("v-2", { type: "person", id: "u-walter" }, "I'll review the PR after lunch and let you know.", 2, {
      meta: { voice: { clipId: "clip-walter", durationMs: 12_000, peaks: PEAKS.slice().reverse() } },
    }),
  );
  return realMerge(state);
}

/** A voice message shows its words under its wave (ADR 0100, addendum of 2026-12-14). */
export const MessagesWithVoices: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: withVoices,
    play: async () => {
      await expect(
        await within(document.body).findByText(
          "I'll review the PR after lunch and let you know.",
          {},
          { timeout: 5000 },
        ),
      ).toBeVisible();
    },
  }),
};

/** The same in Comfortable. */
export const MessagesWithVoicesComfortable: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (state) => {
      for (const org of state.me?.organizations ?? []) {
        org.chatPrefs = { channelStyle: "comfortable", dmStyle: "comfortable" };
      }
      return withVoices(state);
    },
  }),
};

/**
 * What a routine left and a reminder, each saying so on its name's line (ADR 0273, addendum of 2026-12-14, second
 * round): "Resumo das 9h" opens the routine, "Ver relatório" unfolds its report; "Lembrete" and whom it is for.
 */
function withRoutine(state: FakeState) {
  const ada = { type: "agent", id: ADA_ID } as const;
  state.messages.push(
    said("rt-report", ada, "", 6, {
      meta: {
        notice: {
          kind: "routine_handoff",
          text: "Report: 3 pull requests wait for review, the oldest from Monday. Staging deploys at 2 PM.",
          refs: { routineName: "Resumo das 9h", routineId: "rt-9" },
        },
      },
    }),
    said("rt-said", ada, "Good morning. Three pull requests wait for review and staging deploys at 2 PM.", 5, {
      meta: { routine: { id: "rt-9", name: "Resumo das 9h", runId: "rr-9", noticeId: "rt-report" } },
    }),
    said("rt-remind", ada, "@walter Reminder: call the supplier about the renewal", 4, {
      meta: { reminder: true, routine: { id: "rt-call", name: "Reminder: call", runId: "rr-c" } },
    }),
  );
  return realMerge(state);
}

export const MessagesFromARoutine: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: withRoutine,
    play: async () => {
      await expect(await within(document.body).findByRole("link", { name: /Resumo das 9h/ })).toBeVisible();
    },
  }),
};

/** The same in Comfortable, its report open. */
export const MessagesFromARoutineComfortable: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (state) => {
      for (const org of state.me?.organizations ?? []) {
        org.chatPrefs = { channelStyle: "comfortable", dmStyle: "comfortable" };
      }
      return withRoutine(state);
    },
    play: async (context) => {
      const name = storyI18n(context).t("channel.routineReport");
      const open = await within(document.body).findByRole("button", { name }, { timeout: 5000 });
      open.click();
      await expect(await within(document.body).findByText(/the oldest from Monday/)).toBeVisible();
    },
  }),
};

export const GroupedMessages: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: groupedMessages,
    play: async () => {
      const first = await within(document.body).findByText("How did the invitation turn out?");
      const head = first.closest("article")?.querySelector(".ac-msg__bubble-head");
      const name = head?.querySelector(".ac-msg__name");
      const time = head?.querySelector(".ac-msg__time");
      if (!name || !time) throw new Error("Missing the speaker or the time");
      const box = name.getBoundingClientRect();
      await expect(box.height).toBeLessThanOrEqual(Math.ceil(parseFloat(getComputedStyle(name).lineHeight)));
      await expect(box.right).toBeLessThan(time.getBoundingClientRect().left);
      // The two facing corners tighten. A change of speaker restores the full curve.
      const bubble = (id: string) => {
        const el = document.querySelector(`[data-message-id="${id}"] .ac-msg__text`);
        if (!el) throw new Error(`Missing message ${id}`);
        return el;
      };
      const ready = getComputedStyle(bubble("ready"));
      const share = getComputedStyle(bubble("share"));
      await expect(ready.borderBottomRightRadius).toBe(share.borderTopRightRadius);
      await expect(parseFloat(ready.borderBottomRightRadius)).toBeLessThan(parseFloat(share.borderBottomRightRadius));
      // Two read messages stay as close together as two without receipts.
      const gap = (a: string, b: string) =>
        bubble(b).getBoundingClientRect().top - bubble(a).getBoundingClientRect().bottom;
      await expect(gap("ready", "share")).toBeCloseTo(gap("invite", "blue"), 0);
      // One face per incoming turn, aligned to the last bubble even when reactions follow.
      for (const [start, end] of [
        ["invite", "blue"],
        ["date", "details"],
      ] as const) {
        const last = bubble(end);
        const face = last.querySelector(".ac-msg__bubble-face");
        if (!face) throw new Error("Missing the speaker on the last bubble");
        await expect(bubble(start).querySelector(".ac-msg__bubble-face")).toBeNull();
        const edge = last.getBoundingClientRect();
        await expect(bubble(start).getBoundingClientRect().left).toBeCloseTo(edge.left, 0);
        await expect(face.getBoundingClientRect().right).toBeLessThan(edge.left);
        await expect(face.getBoundingClientRect().bottom).toBeCloseTo(edge.bottom, 0);
      }
      // My receipts wait for the pointer, each left of its own bubble, so the words keep the same room on both sides.
      const overlaps = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      for (const id of ["ready", "share", "done"]) {
        const box = bubble(id);
        const check = box.querySelector(":scope > .ac-msg__bubble-check .ac-receipt__check");
        const words = box.querySelector("p");
        if (!check || !words) throw new Error(`Missing the receipt of ${id}`);
        await expect(check).not.toBeVisible();
        const edge = box.getBoundingClientRect();
        const line = words.getBoundingClientRect();
        await expect(edge.right - line.right).toBeCloseTo(line.left - edge.left, 0);
        const mark = check.getBoundingClientRect();
        await expect(mark.right).toBeLessThanOrEqual(edge.left);
        await expect(mark.top).toBeGreaterThanOrEqual(edge.top);
        await expect(mark.bottom).toBeLessThanOrEqual(edge.bottom);
        const bar = box.closest("article")?.querySelector(".ac-msg__actions")?.getBoundingClientRect();
        if (bar) await expect(overlaps(bar, mark)).toBe(false);
      }
    },
  }),
  tags: ["mid-width", "long-text"],
};

function photoAlbum(view: "small" | "mixed" | "list" | "tall") {
  return screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state(state) {
      if (view === "tall") return tallPhotoConversation(state);
      albumConversation(state);
      // Each example fits the viewport, including the pair at the start of the conversation.
      state.messages = state.messages.filter(
        (m) => m.channelId !== ENG_ID || (view === "small" ? m.id !== "album" : m.id === "album"),
      );
      return state;
    },
    prepare: async (api) => {
      const urls = new Map<string, string>();
      const ids = new Map<string, string>();
      for (const [key, svg] of Object.entries(view === "tall" ? report : views)) {
        const picture = new Image();
        picture.src = `data:image/svg+xml;base64,${btoa(svg)}`;
        await picture.decode();
        const canvas = document.createElement("canvas");
        canvas.width = picture.naturalWidth;
        canvas.height = picture.naturalHeight;
        canvas.getContext("2d")?.drawImage(picture, 0, 0);
        const url = canvas.toDataURL();
        const bytes = await (await fetch(url)).blob();
        const file = new File([bytes], `${key}.png`, { type: "image/png" });
        const uploaded = await api.artifacts.upload(ORG_ID, file, { channelId: ENG_ID });
        ids.set(key, uploaded.id);
        urls.set(key, url);
        urls.set(uploaded.id, url);
      }
      const notes = new File([coverNotes.text], coverNotes.name, { type: "text/plain" });
      const note = await api.artifacts.upload(ORG_ID, notes, { channelId: ENG_ID });
      ids.set(coverNotes.id, note.id);
      const get = api.artifacts.get;
      api.artifacts.get = async (org, key, version) => ({ ...(await get(org, ids.get(key) ?? key, version)), id: key });
      const thumb = api.artifacts.thumbUrl;
      api.artifacts.thumbUrl = (org, key, opts) => urls.get(key) ?? thumb(org, key, opts);
      const fileUrl = api.artifacts.fileUrl;
      api.artifacts.fileUrl = (org, key, opts) => urls.get(key) ?? fileUrl(org, key, opts);
      const fileBlob = api.artifacts.fileBlob;
      api.artifacts.fileBlob = (org, key, version) => fileBlob(org, ids.get(key) ?? key, version);
    },
    play: async (context) => {
      if (view === "tall") {
        await expect(await within(document.body).findByText("All twelve months")).toBeVisible();
        await waitFor(async () => {
          const photo = document.querySelector<HTMLImageElement>(".artifact-tile__picture img");
          const column = photo?.closest(".artifact-cards");
          if (!photo || !column) throw new Error("Missing the tall report");
          await photo.decode();
          const box = photo.getBoundingClientRect();
          await expect(photo.naturalHeight).toBe(8 * photo.naturalWidth);
          await expect(box.height).toBeGreaterThan(0);
          await expect(box.height).toBeLessThanOrEqual(column.getBoundingClientRect().width * 0.84 + 1);
          await expect(box.width / box.height).toBeCloseTo(0.75, 2);
          await expect(getComputedStyle(photo).objectFit).toBe("cover");
        });
        return;
      }
      if (view === "small") {
        await expect(await within(document.body).findByText("My three favorites")).toBeVisible();
        await waitFor(
          () => expect(document.querySelectorAll("[data-album] .artifact-tile__picture img")).toHaveLength(5),
          { timeout: 5000 },
        );
        return;
      }
      // Resolving files can replace the placeholder row. Measure the current album, including its last tile.
      const album = () => {
        const count = within(document.body).getByText("+3");
        const message = count.closest("article");
        if (!message) throw new Error("Missing the photo album");
        return { count, message };
      };
      await waitFor(
        async () => {
          const { count, message } = album();
          const photos = message.querySelectorAll<HTMLImageElement>(".artifact-tile__picture img");
          await expect(photos).toHaveLength(4);
          await Promise.all([...photos].map((photo) => photo.decode()));
          await expect(count).toBeVisible();
        },
        { timeout: 5000 },
      );
      if (view === "list") {
        const { message } = album();
        const { t } = storyI18n(context);
        const title = t("artifacts.files", { count: 8 });
        within(message)
          .getByRole("button", { name: t("artifacts.open", { title }) })
          .click();
        const dialog = await within(document.body).findByRole("dialog", { name: title });
        await expect(within(dialog).getByText(coverNotes.name)).toBeVisible();
        await expect(await within(dialog).findByText("evening.png")).toBeVisible();
      }
    },
  });
}

export const PhotoAlbums: StoryObj = photoAlbum("small");
export const MixedAlbum: StoryObj = photoAlbum("mixed");
export const AlbumContents: StoryObj = photoAlbum("list");
export const TallPhoto: StoryObj = photoAlbum("tall");

/** The radii at each join, the gap and the common left edge, measured on the actual bubbles. */
function checkTurn(ids: string[], count: number) {
  const rows = ids.map((id) => document.querySelector(`article[data-message-id="${id}"]`));
  const parts = rows.flatMap((row) =>
    Array.from(row?.querySelectorAll(".ac-msg__body > :is(.ac-msg__text, .ac-msgcard--bubble)") ?? []),
  );
  if (parts.length !== count) throw new Error(`Expected ${count} bubbles in ${ids}, got ${parts.length}`);
  const first = parts[0];
  if (!first) throw new Error("Missing the first bubble");
  const left = first.getBoundingClientRect().left;
  let bottom: number | undefined;
  for (const [index, part] of parts.entries()) {
    const rect = part.getBoundingClientRect();
    const css = getComputedStyle(part);
    const big = css.getPropertyValue("--bubble-r").trim();
    const small = css.getPropertyValue("--bubble-r-joined").trim();
    const top = index === 0 ? big : small;
    const foot = index === count - 1 ? big : small;
    const corners = [
      css.borderTopLeftRadius,
      css.borderBottomLeftRadius,
      css.borderTopRightRadius,
      css.borderBottomRightRadius,
    ];
    if (corners.join() !== [top, foot, big, big].join())
      throw new Error(`Bubble ${index + 1} of ${ids}: corners ${corners} instead of ${[top, foot, big, big]}`);
    if (Math.abs(rect.left - left) > 1) throw new Error(`Uneven left edge in ${ids}`);
    const gap = Number.parseFloat(css.getPropertyValue("--msg-part-gap"));
    if (bottom !== undefined && Math.abs(rect.top - bottom - gap) > 1)
      throw new Error(`Gap of ${rect.top - bottom} instead of ${gap} before bubble ${index + 1} of ${ids}`);
    bottom = rect.bottom;
  }
  const names = rows.flatMap((row) => Array.from(row?.querySelectorAll(".ac-msg__bubble-head") ?? []));
  const faces = rows.flatMap((row) => Array.from(row?.querySelectorAll(".ac-msg__bubble-face") ?? []));
  const face = faces[0]?.getBoundingClientRect();
  if (
    names.length !== 1 ||
    !rows[0]?.contains(names[0] ?? null) ||
    faces.length !== 1 ||
    !face ||
    !bottom ||
    Math.abs(face.bottom - bottom) > 1
  )
    throw new Error(
      `Expected one name and one face at the end of ${ids}, got ${names.length} names and ${faces.length} faces, bottom ${face?.bottom} vs ${bottom}`,
    );
}

/** Standalone notices share the date divider's centre. Only a reply request needs a row of buttons. */
function checkEvents() {
  checkTurn(["merge"], 2);
  const list = document.querySelector(".channel__messages");
  const events = list?.querySelectorAll<HTMLElement>(":scope > .cn-pill > .cn-github");
  if (!list || events?.length !== 3) throw new Error("Missing the GitHub comments or merge");
  const centre = list.getBoundingClientRect().left + list.clientLeft + list.clientWidth / 2;
  let bottom: number | undefined;
  for (const event of events) {
    const frame = event.getBoundingClientRect();
    const main = event.querySelector(".cn-github__main")?.getBoundingClientRect();
    const buttons = event.querySelectorAll("button");
    if (!main) throw new Error("Missing the event summary");
    if (bottom !== undefined && frame.top - bottom < 8) throw new Error("The GitHub cards are too close");
    bottom = frame.bottom;
    if (Math.abs(frame.left + frame.width / 2 - centre) > 1) throw new Error("Off-centre event");
    if (event.parentElement?.dataset.messageId === "pr-merged") {
      const show = buttons[0]?.getBoundingClientRect();
      if (!show || buttons.length !== 1 || show.width >= frame.width / 2)
        throw new Error("The merge needs one small disclosure");
      if (show.top < main.top || show.bottom > main.bottom) throw new Error("The disclosure left the merge summary");
      if (main.height <= show.height + 1 && main.right - show.right > 1)
        throw new Error("The single-line merge card extends past its disclosure");
    } else {
      const actions = event.querySelector(".cn-github__actions")?.getBoundingClientRect();
      if (!actions || buttons.length !== 2) throw new Error("Missing the comment's actions");
      if (actions.top < main.bottom || Math.abs(actions.left + actions.width / 2 - centre) > 1)
        throw new Error("Off-centre or overlapping actions");
    }
    for (const button of buttons) {
      const box = button.getBoundingClientRect();
      if (box.left < frame.left || box.right > frame.right || box.bottom > frame.bottom)
        throw new Error("A button is outside its event");
    }
  }
  return events.item(0);
}

export const ChannelEvents: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state: channelEvents,
    play: async () => {
      const first = await waitFor(checkEvents, { timeout: 5000 });
      within(first).getByRole("button", { expanded: false }).click();
      await within(first).findByRole("button", { expanded: true });
      await waitFor(checkEvents);
    },
  }),
  tags: ["narrow", "long-text"],
};

export const ConsecutiveRequests: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: requestConversation,
  play: async () => {
    await waitFor(() => checkTurn(["card-12", "card-8", "card-4", "card-1"], 4), { timeout: 5000 });
  },
});

export const BackgroundWork: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
  state: workConversation,
  play: async () => {
    await waitFor(
      () => {
        checkTurn(["import"], 2);
        checkTurn(["covers", "covers-ready"], 3);
        checkTurn(["export"], 2);
      },
      { timeout: 5000 },
    );
    for (const card of document.querySelectorAll<HTMLElement>(".work-card")) {
      const reply = card.closest("article")?.querySelector(".ac-msg__text");
      if (!reply) throw new Error("Missing the message that started the job");
      const words = document.createRange();
      words.selectNodeContents(reply.querySelector("p") ?? reply);
      const textLeft = words.getBoundingClientRect().left;
      const stop = card.querySelector(".work-card__stop button")?.getBoundingClientRect();
      if (card.dataset.tone === "working") {
        const title = card.querySelector(".work-card__title");
        if (!title || !stop) throw new Error("A running job needs a title and Stop");
        const firstLine = title.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(title).lineHeight) / 2;
        await expect(Math.abs(stop.top + stop.height / 2 - firstLine)).toBeLessThanOrEqual(1);
        const edge = Number.parseFloat(getComputedStyle(card).getPropertyValue("--space-2"));
        await expect(Math.abs(card.getBoundingClientRect().right - stop.right - edge)).toBeLessThanOrEqual(1);
      }
      for (const part of card.querySelectorAll<HTMLElement>(
        ".work-card__title, .work-card__state, .work-card__update",
      )) {
        await expect(Math.abs(part.getBoundingClientRect().left - textLeft)).toBeLessThanOrEqual(1);
        await expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
      }
    }
  },
});
