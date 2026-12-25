import { expect, test } from "bun:test";
import { ADA_ID, ENG_ID, phone, press, show, words } from "../render";
import { message } from "./fixtures";

const { ReportRow } = await import("../../src/features/chat/RoutineReport");

const REST = "It went out at 14:02 and every page answers. Nobody noticed the restart.";
/** An earlier report of a routine, as its line shows it. */
const report = (title: string) => ({
  ...message({ id: title, channelId: ENG_ID, body: `**${title}** ${REST}` }),
  author: { type: "agent" as const, id: ADA_ID },
  editedAt: null,
  meta: { routine: { id: "rt-1", name: "Deploys" } },
});

test("an earlier report opens whole under its line, its title still there", async () => {
  await show(<ReportRow message={report("The site is up.")} lit={false} />);
  expect(words()).not.toContain(REST);
  await press(/The site is up/);
  expect(words()).toContain("The site is up");
  expect(words()).toContain(REST);
});

test("a link in an earlier report's title opens once the report does", async () => {
  await show(<ReportRow message={report("Version 2.4 of [the site](https://example.com/2.4) is up.")} lit={false} />);
  await press(/Version 2.4 of the site is up/);
  await press("the site");
  expect(phone.links).toEqual(["https://example.com/2.4"]);
});
