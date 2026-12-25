import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { englishAnswers, inEnglish } from "../stories/english";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeAgentEmailOf,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { EMAIL_HEALTH, type FakeAgentEmail } from "./fakes/agent-email";
import { sampleAgentEmail } from "./fakes/agent-email-sample";
import { emailDomainRefusals } from "./fakes/email-domain";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type Mail = {
  on?: boolean;
  own?: boolean;
  change?: (fake: FakeAgentEmail, state: FakeState) => void;
  readsIt?: boolean;
};
async function open(path: string, { on = true, own = false, change, readsIt = true }: Mail = {}) {
  const state = inEnglish(withRightHand(seedState()) ?? seedState());
  if (state.me) state.me.user = { ...state.me.user, locale: "en", localeAuto: false };
  if (!readsIt) for (const agent of state.agents) agent.canEdit = false;
  const api = createFakeApi(state);
  const fake = fakeAgentEmailOf.get(api);
  if (!fake) throw new Error("no fake");
  if (on) fake.on(undefined, own);
  sampleAgentEmail(fake, ADA_ID);
  change?.(fake, state);
  englishAnswers(api);
  const app = await renderApp(`/org/${ORG_ID}${path}`, { api });
  await settle(6);
  await showIn(app.services, "en");
  await settle(6);
  return { ...app, api, state, fake };
}
const click = async (el: Element | undefined) => {
  if (!el) throw new Error("nothing to click");
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const button = (name: string | RegExp) => screen().getAllByRole("button", { name })[0];
const type = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(6);
};
const shown = () => document.body.textContent ?? "";
const TAB = `/agents/${ADA_ID}?tab=email`;

test("a server where agents have no email shows no trace of it, and a member no agent's email", async () => {
  await open(TAB, { on: false });
  expect(screen().queryByRole("tab", { name: "Email" })).toBeNull();
  expect(shown()).not.toContain("agents.example.com");
  cleanup();
  await open("/settings/email", { on: false });
  expect(screen().queryByRole("switch", { name: "New agents get an address" })).toBeNull();
  cleanup();
  await open(TAB, { readsIt: false });
  expect(screen().queryByRole("tab", { name: "Email" })).toBeNull();
  expect(shown()).not.toContain("Quote for 40 desk chairs");
});

test("each conversation says its state in words, and one held back opens without its text", async () => {
  await open(TAB);
  for (const words of ["Waiting for you", "Looks like phishing", "Not answered", "Automatic email", "Not delivered"])
    expect(shown()).toContain(words);
  // Whoever writes picks the name a row shows: its address stands beside it.
  expect(button(/Priya Nair/)?.textContent).toContain("priya@example.net");
  await click(screen().getByRole("radio", { name: /Held back/ }));
  expect(shown()).not.toContain("Quote for 40 desk chairs");
  await click(button(/Urgent: new bank details/));
  expect(shown()).toContain("Held back. Looks like phishing. Ada never reads it.");
  // Nothing in it the agent ever read, so nothing to ask it about.
  expect(screen().queryByRole("button", { name: /^Ask Ada/ })).toBeNull();
});

test("what waits asks only the person who may decide it", async () => {
  await open(`${TAB}&mail=demo`);
  expect(shown()).toContain("Ada needs your answer to go on.");
  expect(button("See the request")).toBeDefined();
  cleanup();
  await open(TAB, {
    change: (mail) => {
      for (const row of mail.threads.get(ADA_ID) ?? []) if (row.state === "waiting") row.mine = false;
    },
  });
  expect(shown()).not.toContain("Waiting for you");
  await click(button(/Can we move the demo/));
  expect(shown()).toContain("Ada is waiting for an approval to go on.");
  expect(screen().queryByRole("button", { name: "See the request" })).toBeNull();
});

test("a conversation opened by its link says what waits in it, though its line isn't in the list's first page", async () => {
  await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      mail.threads.set(ADA_ID, []);
      Object.assign(mail.conversations.get("quote") ?? {}, { state: "waiting", mine: true });
    },
  });
  expect(button("See the request")).toBeDefined();
});

test("a search that finds nothing says so and clears in one press", async () => {
  await open(TAB);
  await type(screen().getByRole("searchbox", { name: "Search email" }), "zebra");
  expect(shown()).toContain("Nothing found for “zebra”");
  await click(button("Clear search"));
  expect(shown()).toContain("Quote for 40 desk chairs");
});

test("back from a search with nothing in it, the list is on its way, never empty", async () => {
  const { api, services } = await open(TAB, {
    change: (mail) => void mail.threads.set(ADA_ID, mail.threads.get(ADA_ID)?.filter((r) => !r.state) ?? []),
  });
  await type(screen().getByRole("searchbox", { name: "Search email" }), "zebra");
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.list = () => new Promise(() => {});
  await act(async () => services.queryClient.removeQueries({ predicate: (q) => q.getObserversCount() === 0 }));
  await click(button("Clear search"));
  expect(shown()).not.toContain("No email yet");
  expect(screen().getByRole("searchbox", { name: "Search email" })).toBeDefined();
});

test("back from a filter with nothing in it, the same", async () => {
  const { api, services } = await open(TAB, {
    change: (mail) => void mail.threads.set(ADA_ID, mail.threads.get(ADA_ID)?.filter((r) => !r.state) ?? []),
  });
  await click(screen().getByRole("radio", { name: /^Waiting/ }));
  expect(shown()).toContain("Nothing is waiting for approval");
  if (!api.agentEmail) throw new Error("no email");
  api.agentEmail.list = () => new Promise(() => {});
  await act(async () => services.queryClient.removeQueries({ predicate: (q) => q.getObserversCount() === 0 }));
  await click(screen().getByRole("radio", { name: /^All/ }));
  expect(shown()).not.toContain("No email yet");
  expect(screen().getByRole("searchbox", { name: "Search email" })).toBeDefined();
});

test("what became of an answer is said in its conversation, and what kept an email from leaving under it", async () => {
  await open(`${TAB}&mail=parking`, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "parking");
      const troubles = mail.conversations.get("long")?.items.find((i) => i.state === "complained");
      if (!row || !troubles) throw new Error("no sample");
      row.reason = "expired";
      Object.assign(troubles, { state: "failed", reason: "private_code" });
    },
  });
  expect(shown()).toContain("Not answered. Nobody approved the answer in time.");
  await click(button("All email"));
  await click(button(/Aleksandra/));
  expect(shown()).toContain("Not sent. It had a password or a sign-in code in it.");
});

test("an answer that hasn't arrived says it is on its way after five minutes, until it is read as delivered", async () => {
  const start = Date.now();
  const { fake, services } = await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      const answer = mail.conversations.get("quote")?.items.at(-1);
      Object.assign(answer ?? {}, { state: "sent", at: new Date(start - 4 * 60_000).toISOString() });
    },
  });
  const answered = () => [...document.querySelectorAll(".agp-mail__thread > li")].at(-1)?.textContent ?? "";
  const readAgain = async () => {
    await act(async () =>
      services.queryClient.invalidateQueries({ queryKey: keys.agentEmailThread(ORG_ID, ADA_ID, "quote") }),
    );
    await settle(6);
  };
  expect(answered()).toContain("Answered by itself");
  expect(answered()).not.toContain("Still on its way.");
  setSystemTime(start + 2 * 60_000);
  try {
    // The same answer as before from the server, only later.
    await readAgain();
    expect(answered()).toContain("Answered by itself");
    expect(answered()).toContain("Still on its way.");
    const answer = fake.conversations.get("quote")?.items.at(-1);
    Object.assign(answer ?? {}, { state: "delivered" });
    await readAgain();
    expect(answered()).not.toContain("Still on its way.");
  } finally {
    setSystemTime();
  }
});

test("a conversation opens in place, and closed it gives the keyboard back to its row", async () => {
  await open(TAB);
  await click(button(/Quote for 40 desk chairs/));
  expect(shown()).toContain("Approved by Walter");
  expect(shown()).toContain("quote-1042.pdf");
  expect(document.activeElement).toBe(button("All email") ?? null);
  await click(button("All email"));
  await waitFor(() => expect(document.activeElement).toBe(button(/Quote for 40 desk chairs/) ?? null));
});

test("what a stranger wrote is text: no markup, no picture and no link of theirs", async () => {
  await open(`${TAB}&mail=long`);
  const thread = document.querySelector(".agp-mail__thread");
  expect(thread?.textContent).toContain('<img src="https://example.com/p.png"> <b>Look</b>');
  expect(thread?.querySelector('[src^="https://example.com"], .agp-mail__text b, a')).toBeNull();
  expect(thread?.textContent).toContain("Held back. Tries to give the agent orders. Ada never reads it.");
  expect(thread?.textContent).toContain("Approved by someone who left");
  // Not sent yet: nobody says it was.
  const last = [...(thread?.querySelectorAll("li") ?? [])].find((e) => e.textContent?.includes("Sending now"));
  expect(last?.textContent).not.toContain("by itself");
});

test("a stranger's characters that turn the words around are written out, in every place they reach", async () => {
  const turned = "invoice\u202Efdp.exe";
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "quote");
      const talk = mail.conversations.get("quote");
      const item = talk?.items.find((i) => i.direction === "in");
      if (!row || !talk || !item) throw new Error("no sample");
      Object.assign(row, { name: turned, subject: turned, snippet: turned });
      talk.subject = turned;
      Object.assign(item, { fromName: turned, text: turned, attachments: [{ name: turned, size: 1 }] });
    },
  });
  expect(shown()).toContain("invoice");
  expect(shown()).not.toContain("\u202E");
  await click(button(/invoice/));
  expect(shown()).toContain("fdp.exe");
  expect(shown()).not.toContain("\u202E");
});

test("a name or a subject nobody can see counts as none, and an address hides no character", async () => {
  await open(TAB, {
    change: (mail) => {
      const row = mail.threads.get(ADA_ID)?.find((r) => r.id === "quote");
      const talk = mail.conversations.get("quote");
      const item = talk?.items.find((i) => i.direction === "in");
      if (!row || !talk || !item) throw new Error("no sample");
      const address = "ceo\u200b@northwind.example.com";
      Object.assign(row, { name: "\u2060", address, subject: "\u200b" });
      talk.subject = "\u200b";
      Object.assign(item, { fromName: "\u3164", fromAddress: address, attachments: [{ name: "\u200b", size: 1 }] });
      for (const sent of talk.items) if (sent.direction === "out") sent.to = [address];
    },
  });
  const shownAs = "ceo\\u{200b}@northwind.example.com";
  const line = [...document.querySelectorAll("[data-mail]")].find((r) => r.textContent?.includes("ceo"));
  expect(line?.querySelector("b")?.textContent).toBe(shownAs);
  expect(line?.textContent).toContain("(no subject)");
  await click(line);
  expect(screen().getByRole("heading", { name: "(no subject)" })).toBeDefined();
  expect(shown()).toContain(`to ${shownAs}`);
  expect(shown()).toContain("Untitled file");
  expect(shown()).not.toContain("\u200b");
});

test("a row says whose words its last line is, to who can't see the arrow", async () => {
  await open(TAB);
  const row = button(/Quote for 40 desk chairs/);
  expect(within(row as HTMLElement).getByRole("img", { name: "Ada:" })).toBeDefined();
});

test("a conversation longer than what is read says so, and its first answer is still an answer", async () => {
  await open(`${TAB}&mail=quote`, {
    change: (mail) => {
      const talk = mail.conversations.get("quote");
      const first = talk?.items[0];
      if (!talk || !first) throw new Error("no sample");
      Object.assign(talk, { more: true, items: [{ ...first, sentBy: "itself" }] });
    },
  });
  expect(shown()).toContain("Earlier emails aren't shown.");
  expect(shown()).toContain("Answered by itself");
  cleanup();
  await open(`${TAB}&mail=quote`);
  expect(shown()).not.toContain("Earlier emails");
});

test("an address that isn't ready can be tried again where its settings say so", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => void Object.assign(mail.settings.get(ADA_ID) ?? {}, { state: "failed" }),
  });
  await click(button("Email settings"));
  await click(within(screen().getByRole("dialog", { name: "Ada's email" })).getByRole("button", { name: "Try again" }));
  expect(fake.settings.get(ADA_ID)?.state).toBe("on");
});

test("asking about a conversation puts none of the stranger's words in the person's message", async () => {
  await open(`${TAB}&mail=quote`);
  await click(button("Ask Ada about this"));
  await settle(8);
  const draft = document.querySelector<HTMLElement>('[contenteditable="true"], textarea');
  const words = draft?.textContent || (draft as HTMLTextAreaElement | null)?.value;
  expect(words).toContain("About the emails with orders@northwind.example.com (");
  expect(words).not.toContain("Quote for 40");
});

test("an agent whose list is empty says nobody can write to it, and a paused one why nothing is ready", async () => {
  await open(TAB, {
    change: (mail) => {
      mail.threads.clear();
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { writers: "list" });
    },
  });
  expect(shown()).toContain("Nobody can write to Ada until you list someone.");
  await click(button("Email settings"));
  expect(screen().getByRole("dialog").textContent).toContain("Nobody can write to Ada until you list someone.");
  cleanup();
  await open(TAB, {
    change: (mail) => {
      mail.notice = "workspace_paused";
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { state: "creating" });
    },
  });
  expect(shown()).toContain("Ada's work is paused, so it can't answer email.");
});

test("switched off, one button turns it on", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => {
      mail.threads.clear();
      Object.assign(mail.settings.get(ADA_ID) ?? {}, { enabled: false, state: "off" });
    },
  });
  expect(shown()).toContain("Ada's email is off");
  await click(button("Turn on email"));
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(true);
  expect(shown()).toContain("Anyone can write to Ada at ada@acme.agents.example.com.");
});

test("who may write saves as it is chosen: a list takes addresses and whole domains", async () => {
  const { fake } = await open(TAB, {
    change: (mail) => void Object.assign(mail.settings.get(ADA_ID) ?? {}, { writers: "list" }),
  });
  await click(button("Email settings"));
  const dialog = within(screen().getByRole("dialog", { name: "Ada's email" }));
  const field = dialog.getByRole("textbox", { name: "Who is on the list" });
  await type(field, "@northwind.example.com");
  await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
  await settle(6);
  expect(fake.settings.get(ADA_ID)?.writerRules).toEqual(["@northwind.example.com"]);
});

test("the workspace's sending on hold is said over the list and in Settings, from the same numbers", async () => {
  const change = (mail: FakeAgentEmail) => {
    mail.health = EMAIL_HEALTH.bouncePaused;
  };
  await open(TAB, { change });
  expect(screen().getByRole("alert").textContent).toContain("Agents can't send email until");
  cleanup();
  await open("/settings/email", { change });
  expect(screen().getByRole("alert").textContent).toContain("6.2% of Acme's emails bounced");
});

test("Settings turns one agent off at once, and all of them after one question", async () => {
  const { fake } = await open("/settings/email");
  const toggle = screen().getByRole("switch", { name: /^Ada/ });
  await click(toggle);
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(false);
  // The same switch: turned off by keyboard, it keeps the focus.
  expect(screen().getByRole("switch", { name: /^Ada/ })).toBe(toggle);
  await click(screen().getByRole("switch", { name: /^Ada/ }));
  await click(screen().getByRole("switch", { name: "All agents" }));
  expect(fake.settings.get(ADA_ID)?.enabled).toBe(true);
  await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Turn off" }));
  expect([...fake.settings.values()].some((s) => s.enabled)).toBe(false);
});

test("a workspace that may have no domain of its own is offered none", async () => {
  await open("/settings/email");
  expect(shown()).toContain("agents.example.com");
  expect(screen().queryByRole("button", { name: "Use your own domain" })).toBeNull();
});

test("a domain whose email goes elsewhere says so once, in its field, and the name offered goes on", async () => {
  const { fake } = await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.refuse = emailDomainRefusals.hasEmail("example.org");
    },
  });
  await click(button("Use your own domain"));
  const dialog = within(screen().getByRole("dialog"));
  await type(dialog.getByRole("textbox"), "example.org");
  await click(dialog.getByRole("button", { name: "Continue" }));
  expect(screen().getAllByText(/already goes somewhere else/)).toHaveLength(1);
  fake.domain.refuse = null;
  await click(dialog.getByRole("button", { name: "Use agents.example.org" }));
  expect(screen().getByRole("dialog").textContent).toContain("agents.example.org");
});

test("a domain says what really happened to it: broken, lost, never finished or let go", async () => {
  const said = {
    conflict: "gets this domain's email first",
    broken: "new email to this domain doesn't arrive",
    lost: "No record brings it back",
    expired: "weren't all found in 3 days",
    letGo: "were gone for 30 days",
  } as const;
  for (const [state, words] of Object.entries(said)) {
    await open("/settings/email", {
      own: true,
      change: (mail) => void mail.domain.show(state as keyof typeof said, "agents.example.org"),
    });
    await click(button(/^agents\.example\.org/));
    expect({ state, text: screen().getByRole("dialog").textContent }).toEqual({
      state,
      text: expect.stringContaining(words),
    });
    cleanup();
  }
});

test("a lost domain that can't be added again says why once, its name still in the field", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.show("lost", "agents.example.org");
      mail.domain.client.add = async () => {
        throw emailDomainRefusals.limit();
      };
    },
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Remove and add again"));
  expect(screen().getByRole<HTMLInputElement>("textbox", { name: "Domain" }).value).toBe("agents.example.org");
  expect(document.body.textContent?.split("That's enough new domains for today").length).toBe(2);
});

test("a record to remove is what the dialog asks for, and it stands before the ones that were found", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => void mail.domain.show("conflict", "agents.example.org"),
  });
  await click(button(/^agents\.example\.org/));
  const dialog = screen().getByRole("dialog", { name: "Remove the other MX record of agents.example.org" });
  expect(dialog.textContent).not.toContain("Add these records");
  const states = [...dialog.querySelectorAll(".email-record")].map((r) => r.textContent ?? "");
  expect(states[0]).toContain("Remove its MX record.");
  expect(states.slice(1).every((r) => r.includes("Found"))).toBe(true);
});

test("a domain no longer used says its agents are going back, not that they are there", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => {
      mail.domain.show("used", "agents.example.org");
      mail.domain.moving = 3;
    },
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Stop using it"));
  expect(shown()).toContain("Your agents are going back to agents.example.com");
  expect(button(/^agents\.example\.org/)?.textContent).toContain("Moving 3 agents");
});

test("removing a domain asks first and says what goes with it", async () => {
  await open("/settings/email", {
    own: true,
    change: (mail) => void mail.domain.show("used", "agents.example.org"),
  });
  await click(button(/^agents\.example\.org/));
  await click(button("Remove domain"));
  const ask = screen().getByRole("dialog", { name: "Remove agents.example.org?" });
  expect(ask.textContent).toContain("are deleted with the email in them");
  await click(within(ask).getByRole("button", { name: "Remove domain" }));
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(button("Use your own domain")).toBeDefined();
});

test("an agent's card shows its address with a button that copies it", async () => {
  await open(`/c/${ENG_ID}`);
  await click(button("Profile of Ada"));
  const card = within(screen().getByRole("dialog"));
  expect(card.getByText("ada@acme.agents.example.com")).toBeDefined();
  expect(card.getByRole("button", { name: "Copy address" })).toBeDefined();
});

test("Create agent follows the name with its address, and left off the agent gets none", async () => {
  const { fake, state } = await open("/team");
  await click(button("Create agent"));
  const dialog = screen().getByRole("dialog", { name: "Create agent" });
  await click(within(dialog).getByRole("option", { name: /^Iris/ }));
  await click(within(dialog).getByRole("button", { name: /^Continue/ }));
  expect(dialog.textContent).toContain("iris@acme.agents.example.com");
  await click(within(dialog).getByRole("switch", { name: "Email address" }));
  expect(dialog.textContent).not.toContain("iris@acme.agents.example.com");
  await click(within(dialog).getByRole("button", { name: /^Create Iris/ }));
  await settle(8);
  const iris = state.agents.find((a) => a.name === "Iris");
  expect(fake.settings.get(iris?.id ?? "")?.enabled).toBe(false);
});

test("Create agent shows the address the server gives for a name it keeps for itself", async () => {
  const { fake, state } = await open("/team");
  await click(button("Create agent"));
  const dialog = screen().getByRole("dialog", { name: "Create agent" });
  await click(within(dialog).getByRole("option", { name: /^Iris/ }));
  await click(within(dialog).getByRole("button", { name: /^Continue/ }));
  await type(within(dialog).getByRole("textbox", { name: /^Name/ }), "Admin");
  expect(dialog.textContent).toContain("admin-agent@acme.agents.example.com");
  await click(within(dialog).getByRole("button", { name: /^Create Admin/ }));
  await settle(8);
  const admin = state.agents.find((a) => a.name === "Admin");
  expect(fake.settings.get(admin?.id ?? "")?.address).toBe("admin-agent@acme.agents.example.com");
});

test("sending on hold and a domain that broke are in the inbox by name, and open the workspace's email settings", async () => {
  const { router } = await open("/notifications", {
    change: (_, state) => {
      state.notifications = [
        notification({ id: "n1", kind: "mail_paused", latest: { reason: "bounce", percent: 6.2 } }),
        notification({ id: "n2", kind: "mail_domain", latest: { reason: "broken", title: "agents.example.org" } }),
      ];
    },
  });
  expect(shown()).toContain("too many of their emails came back");
  await click(button(/^agents\.example\.org stopped working/));
  await click(button("Open"));
  expect(router.state.location.pathname).toContain("/settings/email");
});
