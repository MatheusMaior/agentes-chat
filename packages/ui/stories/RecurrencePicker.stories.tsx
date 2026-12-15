import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { type RecurrenceLabels, RecurrencePicker } from "../src/components/RecurrencePicker";
import { TimezoneSelect, type TimezoneSelectLabels } from "../src/components/TimezoneSelect";
import type { RecurrenceRule } from "../src/recurrence";

// "1st", "2nd", "3rd", "4th": the app takes these from its translations.
const ordinal = new Intl.PluralRules("en", { type: "ordinal" });
const suffix: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };

const zoneLabels: TimezoneSelectLabels = {
  search: "Search time zones",
  searchPlaceholder: "City, country or offset",
  groups: {
    suggested: "Suggested",
    America: "America",
    Europe: "Europe",
    Asia: "Asia",
    Africa: "Africa",
    Oceania: "Oceania",
    Antarctica: "Antarctica",
    Other: "Other",
  },
  noResults: "No time zone found",
  list: "Time zones",
};

const labels: RecurrenceLabels = {
  frequency: "Repeats",
  modes: { once: "Once", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly", custom: "Custom" },
  every: "Every",
  units: { hourly: "hours", daily: "days", weekly: "weeks", monthly: "months", yearly: "years" },
  interval: "Interval",
  unit: "Unit",
  businessDays: "Business days",
  weekdaysLabel: "Days of the week",
  weekdays: {
    MO: { short: "Mon", long: "Monday" },
    TU: { short: "Tue", long: "Tuesday" },
    WE: { short: "Wed", long: "Wednesday" },
    TH: { short: "Thu", long: "Thursday" },
    FR: { short: "Fri", long: "Friday" },
    SA: { short: "Sat", long: "Saturday" },
    SU: { short: "Sun", long: "Sunday" },
  },
  onDay: "On day",
  onThe: "On the",
  nth: (n) => (n === -1 ? "last" : `${n}${suffix[ordinal.select(n)] ?? "th"}`),
  lastBusinessDay: "Last business day",
  yearlyOn: "Every year on October 14",
  times: "Times",
  addTime: "Add a time",
  removeTime: "Remove time",
  from: "Starting at",
  period: "Period",
  starts: "Starts",
  ends: "Ends",
  endsNever: "Never",
  endsOn: "On a date",
  endsAfter: "After",
  occurrences: "times",
  timezone: "Time zone",
  upcoming: "Next",
  date: { previousMonth: "Previous month", nextMonth: "Next month", choose: "Choose a date", clear: "Clear" },
};

// 2026-10-14 is a Wednesday.
const base: RecurrenceRule = {
  freq: "weekly",
  interval: 1,
  byWeekday: ["WE"],
  times: ["09:00"],
  timezone: "UTC",
  start: "2026-10-14",
};

const meta = {
  title: "Kit/Forms/RecurrencePicker",
  component: RecurrencePicker,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 520 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    value: base,
    onChange: fn(),
    labels,
    locale: "en",
    summary: "Every week on Wednesday at 09:00",
    upcoming: ["Wed, Oct 14, 09:00", "Wed, Oct 21, 09:00", "Wed, Oct 28, 09:00"],
    renderTimezone: (value, onChange) => (
      <TimezoneSelect aria-label="Time zone" value={value} onChange={onChange} labels={zoneLabels} />
    ),
  },
} satisfies Meta<typeof RecurrencePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Weekly: Story = {};
export const Once: Story = {
  args: {
    value: { ...base, freq: "once", byWeekday: undefined },
    summary: "Once on Oct 14 at 09:00",
    upcoming: ["Wed, Oct 14, 09:00"],
  },
};
export const Daily: Story = {
  args: { value: { ...base, freq: "daily", byWeekday: undefined }, summary: "Every day at 09:00" },
};
export const BusinessDays: Story = {
  name: "Daily, business days only",
  args: {
    value: { ...base, freq: "daily", byWeekday: ["MO", "TU", "WE", "TH", "FR"] },
    summary: "Every business day at 09:00",
  },
};
export const WeeklyEveryTwo: Story = {
  name: "Every two weeks, two days",
  args: { value: { ...base, interval: 2, byWeekday: ["MO", "WE"] }, summary: "Every 2 weeks on Mon and Wed at 09:00" },
};
export const MonthlyDay: Story = {
  name: "Monthly, on a day",
  args: {
    value: { ...base, freq: "monthly", byWeekday: undefined, byMonthDay: [14] },
    summary: "Every month on day 14 at 09:00",
  },
};
export const MonthlyNth: Story = {
  name: "Monthly, nth weekday",
  args: {
    value: { ...base, freq: "monthly", byWeekday: ["WE"], bySetPos: 2 },
    summary: "Every month on the 2nd Wednesday",
  },
};
export const MonthlyLastBusiness: Story = {
  name: "Monthly, last business day",
  args: {
    value: { ...base, freq: "monthly", byWeekday: ["MO", "TU", "WE", "TH", "FR"], bySetPos: -1 },
    summary: "Every month on the last business day",
  },
};
export const Yearly: Story = {
  args: { value: { ...base, freq: "yearly", byWeekday: undefined }, summary: "Every year on October 14" },
};
export const CustomHourly: Story = {
  name: "Custom, hourly",
  args: { value: { ...base, freq: "hourly", interval: 3, byWeekday: undefined }, summary: "Every 3 hours from 09:00" },
};
export const CustomYearlyEveryTwo: Story = {
  name: "Custom, every two years",
  args: {
    value: { ...base, freq: "yearly", interval: 2, byWeekday: undefined },
    summary: "Every 2 years on October 14",
  },
};
export const EndsOnDate: Story = {
  name: "Ends on a date",
  args: { value: { ...base, until: "2026-12-31" } },
};
export const EndsAfterCount: Story = {
  name: "Ends after a number of times",
  args: { value: { ...base, count: 10 } },
};
export const SeveralTimes: Story = {
  name: "Several times",
  args: { value: { ...base, times: ["09:00", "13:30", "18:00"] } },
};
export const HideOnce: Story = { name: "Without Once", args: { hideOnce: true } };
export const HideTimes: Story = { name: "Without times", args: { hideTimes: true } };
export const HideTimezone: Story = { name: "Without time zone", args: { hideTimezone: true } };
export const Minimal: Story = {
  name: "No summary, no upcoming",
  args: { summary: undefined, upcoming: undefined },
};
export const LongSummary: Story = {
  name: "Long summary",
  args: {
    summary:
      "Every 2 weeks on Monday, Wednesday and Friday at 09:00, 13:30 and 18:00, from October 14, 2026 until December 31, 2027, in the America/Argentina/ComodRivadavia time zone",
    upcoming: [
      "Wednesday, October 14, 2026 at 09:00 in the America/Argentina/ComodRivadavia time zone",
      "Friday, October 16",
      "Monday, October 19",
    ],
  },
};

export const Event: Story = {
  name: "Custom event repetition",
  args: {
    event: true,
    value: { ...base, freq: "weekly", interval: 2, byWeekday: ["MO", "WE"], count: 8 },
    summary: "Every 2 weeks on Monday and Wednesday, 8 times",
  },
};
