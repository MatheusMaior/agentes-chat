import type { ApiClient, CalendarEventInput } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ADA_ID, ATLAS_ID, ORG_ID, screen, storyI18n } from "../app";

const meta = {
  title: "Web/Work/Calendar",
  parameters: {
    covers: {
      route: "/org/$orgId/calendar",
      files: [
        "pages/CalendarPage.tsx",
        "components/calendar/CalendarHeader.tsx",
        "components/calendar/AgendaView.tsx",
        "components/calendar/DayRoutines.tsx",
        "components/calendar/MiniMonth.tsx",
        "components/calendar/EventDialog.tsx",
        "components/calendar/EventDetails.tsx",
        "components/calendar/EventRepeat.tsx",
        "components/calendar/EventChip.tsx",
        "components/calendar/TimeGrid.tsx",
        "components/calendar/MonthView.tsx",
        "components/calendar/SeriesPrompt.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/calendar`;
const page = () => within(document.body);

/** The week: events, and the due dates of tasks. */
export const Week: StoryObj = screen(`${path}?view=week`);

/** A week's deadlines stay beside their dates, with the full titles one click away. */
export const DayDeadlines: StoryObj = screen(`${path}?view=week`, {
  play: async () => {
    const [due] = await page().findAllByRole("button", { name: /^Task due dates ·/ }, { timeout: 5000 });
    await userEvent.click(due as HTMLElement);
    await expect(await page().findByRole("link", { name: /Login answers 401/ })).toBeVisible();
  },
});

/** A day with nothing on it. */
export const QuietDay: StoryObj = screen(`${path}?day=2027-03-03`);

/** The side panel opened: an agent's event proposal above the month, on its day (a phone shows one day). */
export const PanelWithProposal: StoryObj = screen(`${path}?day=2026-10-15&view=week`, {
  play: async () => {
    const [toggle] = await page().findAllByRole("button", { name: "Show panel" }, { timeout: 5000 });
    await userEvent.click(toggle as HTMLElement);
    await expect(await page().findByLabelText("Event proposal", {}, { timeout: 5000 })).toBeVisible();
  },
});

async function openCreate(context: { loaded: Record<string, unknown> }) {
  const { t } = storyI18n(context);
  await userEvent.click(await page().findByRole("button", { name: t("calendar.create") }, { timeout: 5000 }));
  await expect(await page().findByRole("menuitem", { name: t("routines.new") })).toBeVisible();
}

export const Create: StoryObj = screen(path, { play: openCreate });

export const NewEventDialog: StoryObj = screen(path, {
  play: async (context) => {
    await openCreate(context);
    const { t } = storyI18n(context);
    await userEvent.click(await page().findByRole("menuitem", { name: (name) => name.startsWith(t("calendar.new")) }));
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

export const Day: StoryObj = screen(`${path}?view=day`);

/** Monday's standup opened (`?day=` puts a phone's day view on Monday). */
export const EventDialog: StoryObj = screen(`${path}?day=2026-10-12`, {
  play: async () => {
    const [event] = await page().findAllByText("Product standup", {}, { timeout: 5000 });
    await userEvent.click(event as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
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

/** The selected day, with two meetings, a personal block, and forecasts from different agents. */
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
  for (const [name, agentId, time] of [
    ["Morning briefing", ADA_ID, "08:00"],
    ["Triage support requests", ATLAS_ID, "15:00"],
  ] as const) {
    await api.routines.create(ORG_ID, {
      name,
      agentId,
      prompt: name,
      target: { type: "dm" },
      trigger: { type: "schedule", rule: { freq: "daily", times: [time], timezone: "UTC" } },
    });
  }
}

export const Agenda: StoryObj = screen(path, { prepare: workday });

/** A large workspace. All eighty fit behind the same three rows on desktop and one fold on a phone. */
const busyDay = async (api: ApiClient) => {
  await workday(api);
  for (let i = 1; i <= 77; i++) {
    const name = `Check inventory for store ${i}`;
    await api.routines.create(ORG_ID, {
      name,
      agentId: i % 2 ? ADA_ID : ATLAS_ID,
      prompt: name,
      target: { type: "dm" },
      trigger: { type: "schedule", rule: { freq: "daily", times: ["17:30"], timezone: "UTC" } },
    });
  }
};

export const ManyRoutines: StoryObj = screen(path, {
  prepare: busyDay,
  play: async () => {
    const next = await page().findByText("Triage support requests", {}, { timeout: 5000 });
    const summary = next.closest("details")?.querySelector("summary");
    if (summary) await userEvent.click(summary);
    await expect(next).toBeVisible();
  },
});

export const RoutinesForDay: StoryObj = screen(`/org/${ORG_ID}/routines?day=2026-10-14&scheduled=true&zone=UTC`, {
  prepare: busyDay,
});

/** The month, and a busy Tuesday's "+N more" opened: every event of that day in one list. */
export const MonthDayOverflow: StoryObj = screen(`${path}?day=2026-10-20`, {
  prepare: (api) =>
    add(api, [
      event("Hiring sync", "2026-10-20T12:00:00Z", "2026-10-20T12:30:00Z"),
      event("Customer call with a very long name that wraps", "2026-10-20T14:00:00Z", "2026-10-20T15:00:00Z"),
      event("Budget review", "2026-10-20T16:00:00Z", "2026-10-20T17:00:00Z"),
      event("Release planning", "2026-10-20T18:00:00Z", "2026-10-20T19:00:00Z"),
      event("Team dinner", "2026-10-20T21:00:00Z", "2026-10-20T23:00:00Z"),
    ]),
  play: async () => {
    const [month] = await page().findAllByRole("radio", { name: "Month" }, { timeout: 5000 });
    await userEvent.click(month as HTMLElement);
    const [more] = await page().findAllByRole("button", { name: /^\+\d+ more$/ }, { timeout: 5000 });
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
  play: async () => {
    const [chip] = await page().findAllByText("Weekly sync", {}, { timeout: 5000 });
    await userEvent.click(chip as HTMLElement);
    await userEvent.click(await page().findByRole("button", { name: "Delete" }, { timeout: 5000 }));
    await expect(
      await page().findByRole("dialog", { name: "Delete recurring event" }, { timeout: 5000 }),
    ).toBeVisible();
  },
});

const onWednesday = `${path}?day=2026-10-14&zone=America%2FSao_Paulo`;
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
async function openStandup() {
  const [chip] = await page().findAllByText("Daily", {}, { timeout: 5000 });
  await userEvent.click(chip as HTMLElement);
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
}

export const EventResponse: StoryObj = {
  ...screen(onWednesday, { prepare: standup, play: openStandup }),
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
      const [chip] = await page().findAllByText("Quarterly planning and product review", {}, { timeout: 5000 });
      await userEvent.click(chip as HTMLElement);
      await expect(await page().findByRole("link", { name: "meet.example.com" })).toBeVisible();
    },
  }),
  tags: ["narrow"],
};

async function editStandup(context: { loaded: Record<string, unknown> }) {
  const { t } = storyI18n(context);
  await openStandup();
  await userEvent.click(await page().findByRole("button", { name: t("calendar.edit") }));
  await expect(await page().findByRole("dialog", { name: t("calendar.form.editTitle") })).toBeVisible();
}

export const EditEvent: StoryObj = {
  ...screen(onWednesday, { prepare: standup, play: editStandup }),
  tags: ["narrow", "long-text"],
};

async function openRepeats(context: { loaded: Record<string, unknown> }) {
  await editStandup(context);
  const { t } = storyI18n(context);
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
    const [chip] = await page().findAllByText("Launch review", {}, { timeout: 5000 });
    await userEvent.click(chip as HTMLElement);
    await userEvent.click(await page().findByRole("button", { name: t("calendar.delete") }));
    await expect(await page().findByRole("dialog", { name: t("calendar.deleteAsk") })).toBeVisible();
  },
});
