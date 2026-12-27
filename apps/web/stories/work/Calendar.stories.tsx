import type { ApiClient, CalendarEventInput, CallView } from "@agenteschat/client";
import { PHONE_QUERY } from "@agenteschat/ui";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { type FakeState, withRightHand } from "../../test/fake-api";
import { fakeVoiceCalls } from "../../test/fakes/calls";
import { ADA_ID, ATLAS_ID, ENG_ID, NOW, ORG_ID, screen, storyI18n } from "../app";

const meta = {
  title: "Web/Work/Calendar",
  parameters: {
    covers: {
      route: "/org/$orgId/calendar",
      files: [
        "pages/CalendarPage.tsx",
        "components/calendar/CalendarHeader.tsx",
        "components/calendar/Schedule.tsx",
        "components/calendar/SmallMonth.tsx",
        "components/calendar/MonthView.tsx",
        "components/calendar/WeekView.tsx",
        "components/calendar/EventBlock.tsx",
        "components/calendar/EventCard.tsx",
        "components/calendar/EventForm.tsx",
        "components/calendar/EventRepeat.tsx",
        "components/calendar/JoinButton.tsx",
        "components/calendar/Mark.tsx",
        "components/calendar/ProposalCard.tsx",
        "components/calendar/SeriesPrompt.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/calendar`;
const page = () => within(document.body);

/** What opens from the calendar: a row of the schedule, a block of the week, a line of the month. */
async function openItem(title: string) {
  const [item] = await page().findAllByText(title, {}, { timeout: 5000 });
  await userEvent.click(item as HTMLElement);
  return within(await page().findByRole("region", { name: title }, { timeout: 5000 }));
}
/** Edit or Delete, in the opened card's menu. */
async function choose(context: { loaded: Record<string, unknown> }, title: string, what: "edit" | "delete") {
  const { t } = storyI18n(context);
  const card = await openItem(title);
  await userEvent.click(card.getByRole("button", { name: t("common.more") }));
  await userEvent.click(await page().findByRole("menuitem", { name: t(`calendar.${what}`) }));
}

/** The week: events by the hour, and the tasks due on top. */
export const Week: StoryObj = screen(`${path}?view=week`);

/** A new workspace: one short line and Create. */
export const Empty: StoryObj = screen(path, {
  prepare: (api) => {
    api.calendar.range = async () => ({ events: [], reminders: [], routines: [], deadlines: [], proposals: [] });
  },
});

/** The viewer's own Google Calendar among the workspace's events, one of its events opened. */
export const GoogleCalendar: StoryObj = screen(path, {
  prepare: async (api) => {
    await workday(api);
    api.calendar.external = async () => ({
      events: [
        {
          id: "g1",
          title: "Call with a supplier",
          start: "2026-10-14T17:30:00.000Z",
          end: "2026-10-14T18:00:00.000Z",
          allDay: false,
          startDate: null,
          endDate: null,
          location: "Room 2",
          meetUrl: "https://meet.google.com/abc-defg-hij",
          url: "https://calendar.google.com/calendar",
        },
      ],
      reconnectId: null,
    });
  },
  play: async () => {
    await openItem("Call with a supplier");
  },
});

/** Its sign-in stopped working: one link in the header. */
export const GoogleCalendarReconnect: StoryObj = screen(path, {
  prepare: (api) => {
    api.calendar.external = async () => ({ events: [], reconnectId: "conn-1" });
  },
});

/** An agent's proposed time stands in its day, and is confirmed there. */
export const Proposal: StoryObj = screen(`${path}?day=2026-10-15`, {
  play: async (context) => {
    const { t } = storyI18n(context);
    const words = t("calendar.proposedBy", { name: "Fox" }).split("Fox")[0] as string;
    const [who] = await page().findAllByText((text) => text.startsWith(words), {}, { timeout: 5000 });
    await userEvent.click(who as HTMLElement);
    await expect(await page().findByRole("dialog", { name: t("calendar.proposal") })).toBeVisible();
  },
});

export const NewEvent: StoryObj = screen(path, {
  play: async (context) => {
    const { t } = storyI18n(context);
    // On a phone the button is a plus alone, named by what it makes.
    const create = (name: string) => [t("calendar.create"), t("calendar.new")].includes(name);
    await userEvent.click(await page().findByRole("button", { name: create }, { timeout: 5000 }));
    await expect(await page().findByRole("dialog", { name: t("calendar.new") })).toBeVisible();
  },
});

/** A reminder an agent wrote as a page of notes: two lines in the schedule, whole in its card. */
export const LongReminder: StoryObj = {
  ...screen(path, {
    prepare: (api) => {
      api.calendar.range = async () => ({
        events: [],
        reminders: [
          {
            id: "rem-notes",
            message: [
              "Compare this month's report with the last one and write what changed.",
              "The template is at https://example.com/reports/monthly",
              "",
              "1. Note the total of each category.",
              "2. Mark whatever rose more than ten percent, with the likely cause.",
              "3. Write five lines for the team, no table.",
              "",
              "If the report isn't ready yet, ask in the channel who has it and set another reminder for the next morning.",
            ].join("\n"),
            at: "2026-10-15T12:00:00.000Z",
            forUserId: "u-walter",
            channelId: ENG_ID,
            threadId: null,
            agentId: ADA_ID,
            createdBy: "u-walter",
            canCancel: true,
          },
        ],
        routines: [],
        deadlines: [],
        proposals: [],
      });
    },
    play: async () => {
      const [entry] = await page().findAllByText(/^Compare this month's report/, {}, { timeout: 5000 });
      await userEvent.click(entry as HTMLElement);
      await expect(await page().findByRole("link", { name: /example\.com/ }, { timeout: 5000 })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};

/** Monday's standup opened. */
export const EventCard: StoryObj = screen(`${path}?day=2026-10-12`, {
  play: async () => {
    await openItem("Product standup");
  },
});

const event = (
  title: string,
  start: string,
  end: string,
  over: Partial<CalendarEventInput> = {},
): CalendarEventInput => ({
  title,
  start,
  end,
  recurrence: "none",
  participants: [],
  ...over,
});
const add = (api: ApiClient, events: CalendarEventInput[]) =>
  Promise.all(events.map((e) => api.calendar.create(ORG_ID, e)));

/** The selected day, with two meetings and a block of one's own. */
async function workday(api: ApiClient) {
  await add(api, [
    event("Customer onboarding", "2026-10-14T09:00:00Z", "2026-10-14T09:30:00Z", {
      location: "Studio 2",
      participants: [
        { type: "agent", id: ADA_ID },
        { type: "agent", id: ATLAS_ID },
      ],
    }),
    event("Launch review", "2026-10-14T14:00:00Z", "2026-10-14T14:45:00Z", {
      location: "Google Meet",
      participants: [{ type: "agent", id: ADA_ID }],
    }),
    event("Write the release notes", "2026-10-14T16:30:00Z", "2026-10-14T17:30:00Z"),
  ]);
}

export const Schedule: StoryObj = screen(path, { prepare: workday });

/** A call going on in a voice channel, with who is in it, beside a meeting held elsewhere that Lodi joins. */
const onNow = (s: FakeState) => {
  withRightHand(s);
  const eng = s.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  const live: CallView = {
    id: "call-eng",
    channelId: ENG_ID,
    kind: "channel",
    state: "live",
    startedAt: NOW.toISOString(),
    endedAt: null,
    endReason: null,
    participants: [
      { kind: "person", id: "u-maya", state: "in", voice: null },
      { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
    ],
  };
  s.voiceCalls = fakeVoiceCalls({ live: [live], meetings: {} });
  return s;
};
const meet = "https://meet.google.com/abc-defg-hij";
const meetings = (api: ApiClient) =>
  add(api, [
    event("Launch review", "2026-10-14T13:30:00Z", "2026-10-14T14:15:00Z", {
      call: true,
      channelId: ENG_ID,
      participants: [{ type: "agent", id: ADA_ID }],
    }),
    event("Customer kickoff", "2026-10-14T15:00:00Z", "2026-10-14T15:45:00Z", { location: meet }),
  ]);

export const CallOnNow: StoryObj = screen(path, { state: onNow, prepare: meetings });

/** A meeting held elsewhere: the way in, and the switch that sends Lodi. */
export const OutsideMeeting: StoryObj = screen(path, {
  state: onNow,
  prepare: meetings,
  play: async () => {
    const card = await openItem("Customer kickoff");
    await expect(await card.findByRole("switch")).toBeVisible();
  },
});

/** The month, and a busy Tuesday's "More" opened: every event of that day in one list. */
export const MonthDayOverflow: StoryObj = screen(`${path}?day=2026-10-20&view=month`, {
  prepare: (api) =>
    add(api, [
      event("Hiring sync", "2026-10-20T12:00:00Z", "2026-10-20T12:30:00Z"),
      event("Customer call with a very long name that wraps", "2026-10-20T14:00:00Z", "2026-10-20T15:00:00Z"),
      event("Budget review", "2026-10-20T16:00:00Z", "2026-10-20T17:00:00Z"),
      event("Release planning", "2026-10-20T18:00:00Z", "2026-10-20T19:00:00Z"),
      event("Team dinner", "2026-10-20T21:00:00Z", "2026-10-20T23:00:00Z"),
    ]),
  play: async (context) => {
    const { t } = storyI18n(context);
    // The phone's month is the small one, each day's icons with no "More".
    if (matchMedia(PHONE_QUERY).matches) return;
    // Its count is the words' own number.
    const words = new RegExp(`^${t("calendar.more", { count: 2 }).replace(/\d+/, "\\d+")}`);
    const [more] = await page().findAllByRole("button", { name: words }, { timeout: 5000 });
    await userEvent.click(more as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A weekly event's Delete asks which of its days go: this one, this and the following, or all. */
export const DeleteRecurringEvent: StoryObj = screen(`${path}?day=2026-10-13`, {
  prepare: (api) =>
    add(api, [
      event("Weekly sync", "2026-10-06T13:00:00Z", "2026-10-06T13:30:00Z", {
        recurrence: "weekly",
        rule: { freq: "weekly", byWeekday: ["TU"], times: ["10:00"], timezone: "America/Sao_Paulo" },
      }),
    ]),
  play: async (context) => {
    await choose(context, "Weekly sync", "delete");
    await expect(
      await page().findByRole("dialog", { name: storyI18n(context).t("calendar.series.deleteTitle") }),
    ).toBeVisible();
  },
});

const onWednesday = `${path}?day=2026-10-14&view=week`;
async function standup(api: ApiClient) {
  const saved = await api.calendar.create(
    ORG_ID,
    event("Daily", "2026-10-14T12:30:00Z", "2026-10-14T13:00:00Z", {
      timezone: "America/Sao_Paulo",
      rule: { freq: "daily", times: ["09:30"], timezone: "America/Sao_Paulo" },
      participants: [
        { type: "person", id: "u-walter" },
        { type: "agent", id: ADA_ID },
        { type: "agent", id: ATLAS_ID },
        { type: "person", id: "u-joao" },
      ],
    }),
  );
  await api.calendar.respond(ORG_ID, saved.id, "declined");
}
export const EventResponse: StoryObj = {
  ...screen(onWednesday, { prepare: standup, play: async () => void (await openItem("Daily")) }),
  tags: ["narrow", "long-text"],
};

/** Long notes and a meeting link still leave room to answer the invitation. */
export const EventWithAgenda: StoryObj = {
  ...screen(onWednesday, {
    prepare: (api) =>
      add(api, [
        event("Quarterly planning and product review", "2026-10-14T12:30:00Z", "2026-10-14T13:15:00Z", {
          location: "https://meet.example.com/planning/quarterly-review?room=product",
          description:
            "Welcome\nReview the previous quarter\nChoose priorities\nPlan the next customer interviews\nAssign follow-ups",
          participants: [
            { type: "person", id: "u-walter" },
            { type: "person", id: "u-joao" },
          ],
        }),
      ]),
    play: async () => {
      const card = await openItem("Quarterly planning and product review");
      await expect(card.getByRole("link", { name: "meet.example.com" })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};

async function editStandup(context: { loaded: Record<string, unknown> }) {
  const { t } = storyI18n(context);
  await choose(context, "Daily", "edit");
  await expect(await page().findByRole("dialog", { name: t("calendar.form.editTitle") })).toBeVisible();
}

export const EditEvent: StoryObj = {
  ...screen(onWednesday, { prepare: standup, play: editStandup }),
  tags: ["narrow", "long-text"],
};

async function openRepeats(context: { loaded: Record<string, unknown> }) {
  await editStandup(context);
  const { t } = storyI18n(context);
  await userEvent.click(await page().findByRole("button", { name: /9:30/, expanded: false }));
  await userEvent.click(
    await page().findByRole("button", { name: (name) => name.startsWith(t("calendar.form.repeat")) }),
  );
  await expect(await page().findByRole("menuitem", { name: t("calendar.form.customRepeat") })).toBeVisible();
}

export const RepeatOptions: StoryObj = screen(onWednesday, { prepare: standup, play: openRepeats });

export const CustomRepeat: StoryObj = {
  ...screen(onWednesday, {
    prepare: standup,
    play: async (context) => {
      await openRepeats(context);
      const { t } = storyI18n(context);
      await userEvent.click(await page().findByRole("menuitem", { name: t("calendar.form.customRepeat") }));
      await userEvent.click(await page().findByRole("radio", { name: t("recurrence.mode.weekly") }));
      await expect(await page().findByRole("dialog", { name: t("calendar.form.customRepeat") })).toBeVisible();
    },
  }),
  tags: ["narrow", "long-text"],
};

export const EventGuests: StoryObj = screen(onWednesday, {
  prepare: standup,
  play: async (context) => {
    await editStandup(context);
    const { t } = storyI18n(context);
    await userEvent.click(await page().findByRole("combobox", { name: t("calendar.form.participants") }));
    await expect(await page().findByRole("listbox", { name: t("calendar.form.participantsSearch") })).toBeVisible();
  },
});

export const DeleteSingleEvent: StoryObj = screen(onWednesday, {
  prepare: workday,
  play: async (context) => {
    const { t } = storyI18n(context);
    await choose(context, "Launch review", "delete");
    await expect(await page().findByRole("dialog", { name: t("calendar.deleteAsk") })).toBeVisible();
  },
});
