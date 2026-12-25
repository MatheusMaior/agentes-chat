import { expect, test } from "bun:test";
import { ORG_ID, on, phone, press, seedState, show } from "../render";

const { MessageText } = await import("../../src/features/chat/MessageText");
const { DeleteAccountScreen } = await import("../../src/features/me/DeleteAccountScreen");
const { ownLinkHref } = await import("../../src/features/links/app-links");
const { serverUrl } = await import("../../src/lib/server");

test("a link in a message to a page the app has opens it here, in its words or in a table; any other site on the web", async () => {
  const page = (path: string) => `${serverUrl()}/org/${ORG_ID}/${path}`;
  const here = (path: string) => ownLinkHref(page(path), serverUrl());
  await show(
    <MessageText
      body={`See [the roles](${page("settings/roles")}) or [the news](https://example.com/news).

| Page |
|---|
| [Routines](${page("routines")}) |`}
    />,
  );
  await press("the roles");
  await press("the news");
  await press("Routines");
  expect(here("routines")).toContain("routines");
  expect(phone.opened).toEqual([here("settings/roles"), here("routines")]);
  expect(phone.links).toEqual(["https://example.com/news"]);
});

test("a chart block that can't be drawn shows its data as a table, never its JSON", async () => {
  const odd = {
    type: "radar",
    title: "Orders",
    labels: ["Mon", "Tue"],
    series: [{ name: "Online", values: [3, "about 5"] }],
  };
  await show(<MessageText body={`\`\`\`chart\n${JSON.stringify(odd)}\n\`\`\``} />);
  for (const said of ["Orders", "Online", "Tue", "about 5"]) expect(on().queryByText(said)).toBeTruthy();
  expect(on().queryByText(/"series"/)).toBeNull();
});

test("deleting my account, the workspace only I own opens its people here, never on the web", async () => {
  const state = seedState();
  state.deletionPlan = {
    closes: [],
    leaves: [],
    soleOwner: [{ id: ORG_ID, name: "Acme" }],
    computers: [],
    staysBehind: [],
    serverOwner: false,
  };
  await show(<DeleteAccountScreen />, { state });
  await press("Open People");
  expect(phone.opened).toEqual([ownLinkHref(`${serverUrl()}/org/${ORG_ID}/settings/members`, serverUrl())]);
  expect(phone.links).toEqual([]);
});
