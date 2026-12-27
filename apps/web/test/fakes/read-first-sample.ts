import type { Approval } from "@agenteschat/client";
import type { FakeState } from "../fake-api";

const QUESTION =
  "Hi Ada,\n\nWe are choosing a supplier this week. How long do you take to deliver 40 desk chairs to Porto, and is the price in the catalog still right for that many?\n\nBest,\nPriya";

const ANSWER =
  "Hi Priya,\n\nWe deliver 40 chairs to Porto in 6 working days from the order. Above 30 units the catalog price drops by 8%, and delivery is included.\n\nWould you like a formal quote?\n\nAda";

/** The seed's first request (Ada's card in #eng) made to read first, asked by an outsider's email. */
function readFirst(state: FakeState, over: Partial<Approval>): Approval {
  const [first] = state.approvals;
  if (!first) throw new Error("no seeded approval");
  return Object.assign(first, {
    connector: null,
    connectorAccount: null,
    scope: "",
    readFirst: true,
    learns: false,
    origin: null,
    approveAlways: null,
    approveAlwaysOff: "outside",
    ...over,
  } satisfies Partial<Approval>);
}

/** The agent's finished answer to an outsider's email, with the email it answers. `long`: at its worst. */
export function emailToReadFirst(state: FakeState, { long = false, now = Date.now() } = {}): Approval {
  const from = long
    ? "Bartholomew Fitzgerald-Montgomery <bartholomew.fitzgerald@northwind-industries-holdings.example.com>"
    : "Priya Nair <priya@example.net>";
  const people = (name: string, count: number) =>
    Array.from({ length: count }, (_, i) => `${name}.${i + 1}@northwind-industries-holdings.example.com`);
  const body = long
    ? `${Array.from({ length: 60 }, (_, i) => `${i + 1}. ${ANSWER.split("\n\n")[1]}`).join("\n\n")}\n\nhttps://shop.example.com/catalog/office/chairs/2026/december/delivery-times-and-discounts-for-orders-above-thirty-units\n\nThe last line of the email.`
    : ANSWER;
  return readFirst(state, {
    tool: "mail_own_reply",
    title: "Reply by email",
    why: `An email from ${from}, about “Delivery times for 40 desk chairs”. The delivery time and the discount come from the wiki page Sales terms.`,
    params: { email_id: "e-1", text: body },
    email: {
      verb: "reply",
      mailbox: "ada@acme.agents.example.com",
      provider: "",
      from: "ada@acme.agents.example.com",
      to: long ? people("bartholomew.fitzgerald", 6) : ["priya@example.net"],
      cc: long ? people("purchasing.department", 10) : [],
      bcc: long ? people("archive", 2) : [],
      subject: "Re: Delivery times for 40 desk chairs",
      body,
      original: null,
    },
    trigger: {
      messageId: "e-1",
      channelId: state.approvals[0]?.channelId ?? "",
      threadId: null,
      author: { type: "app", id: null },
      from,
      text: long ? Array.from({ length: 12 }, () => QUESTION).join("\n\n") : QUESTION,
      at: new Date(now - 12 * 60_000).toISOString(),
    },
  });
}

/** Ten pages the agent would open, whose addresses could carry out what it read. */
export function pagesToReadFirst(state: FakeState): Approval {
  return readFirst(state, {
    tool: "web_fetch",
    title: "Read web pages",
    why: "An email from Priya Nair <priya@example.net>, about “Delivery times for 40 desk chairs”. I want to check the carrier's times.",
    params: {
      urls: Array.from(
        { length: 10 },
        (_, i) =>
          `https://carrier.example.com/times/porto/${i + 1}?service=pallet-delivery-with-tail-lift&units=40&from=warehouse-north&reference=desk-chairs-${i + 1}`,
      ),
    },
  });
}
