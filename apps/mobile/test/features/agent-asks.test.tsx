import { describe, expect, test } from "bun:test";
import { generateSecretKeyPair, openSecret, secretAad } from "@agenteschat/adapters/secret-box";
import { ApiError, type Approval, type SecretRequest } from "@agenteschat/client";
import { useState } from "react";
import {
  ADA_ID,
  asked,
  controls,
  ENG_ID,
  field,
  ORG_ID,
  on,
  press,
  pressable,
  seedState,
  settle,
  show,
  type,
  until,
  words,
} from "../render";
import { approval, message } from "./fixtures";

const { OfferApprovals } = await import("../../src/features/ai/OfferApprovals");
const { ReturnsSheet } = await import("../../src/features/chat/Returns");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");
const { Button } = await import("../../src/ui");
const { SecretCard } = await import("../../src/features/chat/SecretCard");

describe("the digest of what waits for me", () => {
  const merge = (id: string, over: Partial<Approval> = {}) => approval({ id, agentId: ADA_ID, routine: true, ...over });
  const digest = (digest: boolean) => (
    <OfferApprovals card={{ kind: "approvals", forUserId: null, approvalIds: ["a", "b", "c"], why: "", digest }} />
  );

  test("one tap approves the requests the server calls routine, and tells it to take no others", async () => {
    const approvals = [merge("a"), merge("b"), merge("c", { routine: false })];
    const { state } = await show(digest(true), { state: Object.assign(seedState(), { approvals }) });
    await press(/^Approve/);
    expect(asked(state, "approvals.decideMany").map((args) => args.slice(1))).toEqual([
      [["a", "b"], "approve", "routine"],
    ]);
  });

  test("a card an agent posted when asked is no digest: its requests are read one by one", async () => {
    const approvals = [merge("a"), merge("b"), merge("c")];
    await show(digest(false), { state: Object.assign(seedState(), { approvals }) });
    expect(pressable(/^Approve/)).toBeNull();
  });
});

const { publicKey, privateKey } = await generateSecretKeyPair();

describe("a secret an agent asks for", () => {
  const request: SecretRequest = {
    id: "s1",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "m-s1",
    requestedForUserId: "u-walter",
    name: "DEPLOY_KEY",
    label: "Pages",
    purpose: "to publish the site",
    target: { kind: "env" },
    machineId: null,
    publicKey,
    status: "pending",
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
    deliveredAt: null,
    removed: false,
  } as SecretRequest;

  /** The request answered with this when what was typed is sent, and how the server has it by then. */
  const sent = async (refusal: ApiError, now: Partial<SecretRequest>) => {
    const deliver = () => Promise.reject(refusal);
    await show(<SecretCard request={request} />, {
      server: (api) => {
        api.secrets = { ...api.secrets, deliver, get: async () => ({ ...request, ...now }) };
      },
    });
    await type("Pages", "correct horse");
    await press("Send");
  };

  test("its card says a secret is asked, whatever the agent called it", async () => {
    await show(<SecretCard request={request} />);
    expect(words()).toContain("Asks for a secret");
    expect(pressable("Send")).not.toBeNull();
    // It may be a key of several lines, which a one-line field would join: dots stand over words that don't show.
    await type("Pages", "fake\nkey");
    expect(field("Pages").tagName).toBe("TEXTAREA");
    expect(words()).toContain("•".repeat(8));
  });

  test("a site's password is the system's own hidden field", async () => {
    await show(<SecretCard request={{ ...request, target: { kind: "site", site: "https://www.example.com" } }} />);
    expect(
      on()
        .queryAllByLabelText(/./)
        .some((el) => (el as HTMLInputElement).type === "password"),
    ).toBe(true);
  });

  test("only the person asked can type it: anyone else reads who it waits for", async () => {
    await show(<SecretCard request={{ ...request, requestedForUserId: "u-joao" }} />);
    expect(words()).toContain("Only João can answer.");
    expect(on().queryByLabelText("Pages")).toBeNull();
    expect(controls()).toEqual([]);
  });

  /** The card in a conversation of the fake server, which answers it as the server does. */
  const answering = (over: Partial<SecretRequest>, kept: object[] = []) => {
    const state = seedState();
    const asks = { ...request, ...over };
    state.messages = [message({ id: "m-s1", channelId: ENG_ID, meta: { secretRequest: asks } })];
    return show(<SecretCard request={asks} />, {
      state,
      server: (api) => {
        api.secrets.saved = async () => kept as never;
      },
    });
  };
  const onSite: Partial<SecretRequest> = { target: { kind: "site", site: "https://www.example.com" } };

  test("sent, it opens on the computer alone, for this request and the name the agent gave, and shows nowhere", async () => {
    const { state } = await answering({});
    expect(words()).not.toContain("DEPLOY_KEY");
    await type("Pages", "correct\nhorse\n");
    await press("Send");
    await until(() => expect(asked(state, "secrets.deliver")).toHaveLength(1));
    const [, id, box] = asked(state, "secrets.deliver")[0] as [string, string, Parameters<typeof openSecret>[1]];
    expect(id).toBe("s1");
    const aad = { requestId: "s1", orgId: ORG_ID, name: "DEPLOY_KEY", target: request.target };
    expect(await openSecret(privateKey, box, secretAad(aad))).toBe("correct\nhorse\n");
    expect(JSON.stringify(state.calls.filter((call) => call.method !== "secrets.saveToVault"))).not.toContain("horse");
  });

  test("its card says what it is, where only when the person knows the place, and which account", async () => {
    await answering({ ...onSite, username: "ada@example.com" });
    expect(words()).toContain("example.com · account ada@example.com");
    await answering({ target: { kind: "file", path: "keys/pages.pem" } });
    expect(words()).toContain("keys/pages.pem");
    await answering({});
    expect(words()).not.toContain("·");
    // Nothing else to choose: who may use it is the agent that asked.
    expect(controls()).toEqual(["Save to the Vault for Ada", "Send", "Not now"]);
  });

  test("a username is asked only for a site's login the agent named no account for, and goes with it", async () => {
    const asksUser = () => on().queryAllByRole("textbox", { name: "Email or username" }).length;
    for (const over of [{}, { ...onSite, username: "ada@example.com" }, { ...onSite, codeDigits: 6 }]) {
      await answering(over);
      expect(asksUser()).toBe(0);
    }
    const { state } = await answering(onSite);
    expect(asksUser()).toBe(1);
    await type("Email or username", "ada@example.com");
    await type("Pages", "correct horse");
    await press("Send");
    await until(() => expect(asked(state, "secrets.deliver").map((args) => args[3])).toEqual(["ada@example.com"]));
  });

  test("the Vault keeps it for the agent that asked, unless the person takes the check off", async () => {
    for (const keeps of [true, false]) {
      const { state } = await answering({});
      if (!keeps) await press("Save to the Vault for Ada");
      await type("Pages", "correct horse");
      await press("Send");
      await until(() => expect(asked(state, "secrets.deliver")).toHaveLength(1));
      await settle();
      expect(asked(state, "secrets.saveToVault").map((args) => args[2])).toEqual(
        keeps ? [{ value: "correct horse", scope: "personal", allAgents: false, agentIds: [ADA_ID] }] : [],
      );
    }
  });

  test("what the Vault already keeps is shared in one press, before any field; typing another one is the last choice", async () => {
    const kept = [{ id: "v1", title: "Acme", username: "ada@example.com" }];
    const { state } = await answering(onSite, kept);
    expect(words()).toContain("Already in the Vault. Share it with Ada:");
    expect(controls()).toEqual(["ada@example.com. Acme", "Type another one", "Not now"]);
    expect(on().queryByLabelText("Pages")).toBeNull();
    expect(on().queryAllByRole("textbox")).toHaveLength(0);
    await press("Type another one");
    expect(pressable("Type another one")).toBeNull();
    expect(field("Pages").type).toBe("password");
    expect(controls().slice(-2)).toEqual(["Send", "Not now"]);
    await press("ada@example.com. Acme");
    expect(asked(state, "secrets.share")).toEqual([[ORG_ID, "s1", "v1"]]);
  });

  test("Not now tells the agent no, and sends nothing typed", async () => {
    const { state } = await answering({});
    await type("Pages", "correct horse");
    await press("Not now");
    expect(asked(state, "secrets.decline")).toEqual([[ORG_ID, "s1"]]);
    expect(asked(state, "secrets.deliver")).toEqual([]);
    expect(words()).toContain("Declined. Ada goes on without it.");
  });

  test("once the request ends, what was typed is gone from the card, not only out of sight", async () => {
    const Live = () => {
      const [status, setStatus] = useState<SecretRequest["status"]>("pending");
      return (
        <>
          <SecretCard request={{ ...request, status }} />
          <Button label="End" variant="primary" onPress={() => setStatus("expired")} />
          <Button label="Ask again" variant="primary" onPress={() => setStatus("pending")} />
        </>
      );
    };
    await show(<Live />);
    await type("Pages", "correct horse");
    await press("End");
    expect(on().queryByLabelText("Pages")).toBeNull();
    await press("Ask again");
    expect(field("Pages").value).toBe("");
  });

  test("sent after the request ended, the card says how it ended and the field goes with what was typed", async () => {
    await sent(new ApiError(409, "conflict", "Answered"), { status: "declined" });
    // Sealing it takes a moment of its own.
    await until(() => expect(words()).toContain("Declined. Ada goes on without it."));
    expect(on().queryByLabelText("Pages")).toBeNull();
  });

  test("sent while the computer is away, the card says so and keeps what was typed", async () => {
    await sent(new ApiError(409, "machine.offline", "Offline"), {});
    await until(() => expect(words()).toContain("Ada's computer isn't answering right now."));
    expect(field("Pages").value).toBe("correct horse");
  });
});

describe("a return an agent set", () => {
  test("its × asks before it drops it", async () => {
    const state = seedState();
    state.followUps = [
      {
        messageId: "f1",
        agentId: ADA_ID,
        channelId: ENG_ID,
        channelKind: "channel",
        channelName: "eng",
        threadId: null,
        at: new Date(Date.now() + 3_600_000).toISOString(),
        about: "check the deploy",
        runId: "r1",
        replyMessageId: null,
        held: false,
        canCancel: true,
      },
    ];
    const sheet = <ReturnsSheet channelId={ENG_ID} threadId={null} onPick={() => {}} />;
    await show(<SheetHostProvider>{sheet}</SheetHostProvider>, { state });
    await press(/^Cancel/);
    expect(asked(state, "chat.cancelFollowUp")).toEqual([]);
    await press("Cancel follow-up");
    expect(asked(state, "chat.cancelFollowUp")).toHaveLength(1);
  });
});
