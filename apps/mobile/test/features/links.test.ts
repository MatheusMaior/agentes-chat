import { describe, expect, test } from "bun:test";
import { conversationAgents, waitingAway, waitingNotification, waitingOpen } from "@agenteschat/client/lib/waiting";
import {
  chatEndHref,
  chatHref,
  computerReadyHref,
  hrefForPush,
  hrefFromUrl,
  notificationHref,
  notificationWebPath,
  pushAsNotification,
  recentHref,
  routineHref,
} from "../../src/features/links/logic";
import { approval, notification } from "./fixtures";

describe("deep links", () => {
  test("a conversation, with or without its thread", () => {
    expect(chatHref("c1")).toBe("/chat/c1");
    expect(chatHref("c1", "t1")).toBe("/chat/c1?thread=t1");
    expect(chatHref("c1", null, "m1")).toBe("/chat/c1?m=m1");
    expect(chatHref("c1", "t1", "m1")).toBe("/chat/c1?thread=t1&m=m1");
    expect(chatHref("c1", "c1")).toBe("/chat/c1");
  });

  test("an agent's DM opens a waiting approval at the original channel, thread and card", () => {
    const [wait] = waitingAway([], "dm-agent", null, new Set(), {
      agents: conversationAgents(undefined, "a1", undefined),
      channels: new Map([["c1", "eng"]]),
      approvals: [approval({ id: "a", threadId: "t1", messageId: "card" })],
      now: Date.now(),
    });
    if (!wait) throw new Error("Missing approval link");
    expect(wait.fromThread).toBe("t1");
    expect(wait.review?.id).toBe("a");
    expect(notificationHref(waitingNotification(wait))).toBe("/approval/a");
    expect(notificationHref(waitingOpen(wait))).toBe("/chat/c1?thread=t1&m=card");
  });

  test("a conversation at its latest message, with or without its thread", () => {
    expect(chatEndHref("c1")).toBe("/chat/c1?end=1");
    expect(chatEndHref("c1", "t1")).toBe("/chat/c1?thread=t1&end=1");
    expect(chatEndHref("c1", "c1")).toBe("/chat/c1?end=1");
  });

  test("a place I was (GET …/recents) opens where it lives", () => {
    const base = {
      kind: "channel" as const,
      channelId: "c1",
      threadId: null,
      title: "vendas",
      channelName: null,
      with: null,
      issueNumber: null,
      artifactId: null,
      codeSessionId: null,
      at: "2026-12-01T14:05:00.000Z",
      did: "read" as const,
      lastMessage: null,
      unread: false,
    };
    expect(recentHref(base)).toBe("/chat/c1");
    expect(recentHref({ ...base, kind: "thread", threadId: "t1" })).toBe("/chat/c1?thread=t1");
    expect(recentHref({ ...base, kind: "task", issueNumber: 4 })).toBe("/issues/4");
    expect(recentHref({ ...base, kind: "file", artifactId: "f1" })).toBe("/file/f1");
    expect(recentHref({ ...base, kind: "code", codeSessionId: "s1" })).toBe("/coding/s1");
  });

  test("agenteschat:// links map to routes, and nothing else does", () => {
    expect(hrefFromUrl("agenteschat://chat/abc")).toBe("/chat/abc");
    expect(hrefFromUrl("agenteschat://chat/abc?thread=t-9")).toBe("/chat/abc?thread=t-9");
    expect(hrefFromUrl("agenteschat://approval/a1")).toBe("/approval/a1");
    expect(hrefFromUrl("agenteschat://mission/m1")).toBe("/mission/m1");
    expect(hrefFromUrl("agenteschat://activity")).toBe("/activity");
    expect(hrefFromUrl("agenteschat://threads")).toBe("/conversations/threads");
    expect(hrefFromUrl("/agent/x1")).toBe("/agent/x1");
    expect(hrefFromUrl("agenteschat://chat/../../etc")).toBeNull();
    expect(hrefFromUrl("agenteschat://chat")).toBeNull();
    expect(hrefFromUrl("agenteschat://settings/x")).toBeNull();
    expect(hrefFromUrl("agenteschat://chat/abc?thread=<script>")).toBe("/chat/abc");
    expect(hrefFromUrl("agenteschat://join-requests")).toBe("/join-requests");
    expect(hrefFromUrl("/join-requests/")).toBe("/join-requests");
    expect(hrefFromUrl("agenteschat://join")).toBeNull();
  });

  test("Rotinas and a routine", () => {
    expect(hrefFromUrl("agenteschat://routines")).toBe("/routines");
    expect(hrefFromUrl("agenteschat://routines/r-1")).toBe("/routines/r-1");
    expect(hrefFromUrl("/routines/r1/")).toBe("/routines/r1");
    expect(hrefFromUrl("agenteschat://routines/<script>")).toBeNull();
    expect(routineHref("r1")).toBe("/routines/r1");
    expect(routineHref(undefined)).toBe("/routines");
    expect(routineHref("../x")).toBe("/routines");
  });
});

describe("push payloads", () => {
  test("an approval always opens the request (never approved from the push)", () => {
    expect(hrefForPush({ kind: "approval", approvalId: "a1", channelId: "c1" })).toBe("/approval/a1");
  });
  test("a finished or stopped mission opens the mission", () => {
    expect(hrefForPush({ kind: "mission_stopped", missionId: "m1", channelId: "c1" })).toBe("/mission/m1");
  });
  test("messages open their conversation and thread at the latest message", () => {
    expect(hrefForPush({ kind: "mention", channelId: "c1", threadId: "t1" })).toBe("/chat/c1?thread=t1&end=1");
    expect(hrefForPush({ kind: "dm", channelId: "d1" })).toBe("/chat/d1?end=1");
  });
  test("someone asking to join opens the requests (never answered from the push)", () => {
    expect(hrefForPush({ kind: "join_request", orgId: "o1", notificationId: "n1" })).toBe("/join-requests");
  });
  test("both generations of improvement notices and app links open the inbox filter", () => {
    const history = "/activity?filter=proposals";
    expect(hrefFromUrl("agenteschat://proposals")).toBe(history);
    expect(hrefFromUrl("agenteschat://activity?filter=proposals")).toBe(history);
    for (const kind of ["proposal_waiting", "proposal_applied"] as const) {
      expect(hrefForPush({ kind, orgId: "o1", notificationId: "n1" })).toBe(history);
    }
  });
  test("anything else opens Atividade", () => {
    expect(hrefForPush({ kind: "nope" })).toBe("/activity");
    expect(hrefForPush({ channelId: 5 })).toBe("/activity");
  });
  test("each kind opens where its row in Atividade opens, a conversation at its latest message", () => {
    const at = { orgId: "o1", notificationId: "n1" };
    // A push goes out for a group's first message only: by the tap, the conversation has moved on past it.
    expect(hrefForPush({ ...at, kind: "mention", channelId: "c1", messageId: "m1" })).toBe("/chat/c1?end=1");
    expect(hrefForPush({ ...at, kind: "thread_reply", channelId: "c1", threadId: "t1", messageId: "m2" })).toBe(
      "/chat/c1?thread=t1&end=1",
    );
    expect(hrefForPush({ ...at, kind: "dm", channelId: "d1", dmId: "d1", messageId: "m3" })).toBe("/chat/d1?end=1");
    expect(hrefForPush({ ...at, kind: "agent_question", channelId: "c1", messageId: "q1" })).toBe("/chat/c1?end=1");
    expect(hrefForPush({ ...at, kind: "reaction", channelId: "c1", messageId: "m4" })).toBe("/chat/c1?end=1");
    // Its row in Atividade still opens at the message itself.
    expect(notificationHref(pushAsNotification({ ...at, kind: "mention", channelId: "c1", messageId: "m1" }))).toBe(
      "/chat/c1?m=m1",
    );
    expect(hrefForPush({ ...at, kind: "issue_assigned", issueNumber: "131" })).toBe("/issues/131");
    expect(hrefForPush({ ...at, kind: "routine_failed", routineId: "r1", channelId: "c1" })).toBe("/routines/r1");
    expect(hrefForPush({ ...at, kind: "agent_unreached", agentId: "a1", channelId: "c1" })).toBe("/agent/a1");
    expect(hrefForPush({ ...at, kind: "computer_disk_full", machineId: "k1" })).toBe("/settings/devices/k1");
    expect(hrefForPush({ ...at, kind: "machine_connected", machineId: "k1" })).toBe("/settings/devices/k1");
    // A device's notices open the phone, else the computer, else Devices.
    expect(hrefForPush({ ...at, kind: "device.in_use", phoneId: "p1", machineId: "k1" })).toBe(
      "/settings/devices/phone/p1",
    );
    expect(hrefForPush({ ...at, kind: "device.waiting", machineId: "k1" })).toBe("/settings/devices/k1");
    expect(hrefForPush({ ...at, kind: "device.join_request", requestId: "r1" })).toBe("/settings/devices");
    expect(hrefForPush({ ...at, kind: "browser_handoff", handoffId: "h1", channelId: "c1" })).toBe(
      "/chat/c1?handoff=h1",
    );
    expect(hrefForPush({ ...at, kind: "mission_finished", missionId: "x1", channelId: "c1" })).toBe("/mission/x1");
  });
  test("a push's ids are read checked: anything else is dropped", () => {
    expect(pushAsNotification({ kind: "mention", channelId: "../x", messageId: "m1", issueNumber: "x" })).toEqual({
      kind: "mention",
      source: { messageId: "m1" },
      actors: [],
      latest: {},
    });
  });
});

describe("inbox items", () => {
  test("approvals, missions, threads, DMs", () => {
    expect(notificationHref(notification({ id: "n", kind: "approval", source: { approvalId: "a1" } }))).toBe(
      "/approval/a1",
    );
    expect(notificationHref(notification({ id: "n", kind: "mission_finished", source: { missionId: "m1" } }))).toBe(
      "/mission/m1",
    );
    // The right hand paused what it does without asking: its own settings. Who approves for whom: Perfil › Aprovações.
    expect(notificationHref(notification({ id: "n", kind: "right_hand_paused", source: {} }))).toBe(
      "/settings/right-hand",
    );
    expect(notificationHref(notification({ id: "n", kind: "approval_cover", source: {} }))).toBe("/me/approvals");
    expect(
      notificationHref(notification({ id: "n", kind: "thread_reply", source: { channelId: "c1", threadId: "t1" } })),
    ).toBe("/chat/c1?thread=t1");
    expect(notificationHref(notification({ id: "n", kind: "dm", source: { dmId: "d1" } }))).toBe("/chat/d1");
  });
  test("a request to join opens the requests, whoever asked", () => {
    const n = notification({ id: "n", kind: "join_request", actors: [], count: 3, source: { label: "Alves Studio" } });
    expect(notificationHref({ ...n, latest: { title: "Ana Souza" } })).toBe("/join-requests");
  });
  test("a task opens its screen", () => {
    expect(
      notificationHref(notification({ id: "n", kind: "issue_comment", source: { issueId: "i1", issueNumber: 7 } })),
    ).toBe("/issues/7");
    // A reply in its conversation (ADR 0145): the task, which opens its conversation at that message.
    const messageId = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    expect(
      notificationHref(
        notification({ id: "n", kind: "issue_comment", source: { issueId: "i1", issueNumber: 7, messageId } }),
      ),
    ).toBe(`/issues/7?m=${messageId}`);
    expect(
      notificationHref(notification({ id: "n", kind: "issue_comment", source: { issueId: "i1", channelId: "c1" } })),
    ).toBe("/issues");
    // The workspace's billing hold has no screen in the app: its web page opens in the browser.
    const hold = notification({ id: "n", kind: "org_standing", latest: { billingHold: "past_due" } });
    expect(notificationHref(hold)).toBeNull();
    expect(notificationWebPath(hold, "o1")).toBe("/org/o1/settings/billing");
  });

  test("people, connectors, computers and an agent's hold open their screens", () => {
    const joined = notification({ id: "n", kind: "invitation_accepted", source: { label: "Acme" } });
    expect(notificationHref(joined)).toBe("/me/members");
    expect(notificationHref(notification({ id: "n", kind: "approval_cover", source: {} }))).toBe("/me/approvals");
    expect(notificationHref(notification({ id: "n", kind: "skill_update", source: { skillId: "s1" } }))).toBe(
      "/settings/skills/s1",
    );
    expect(notificationHref(notification({ id: "n", kind: "skill_update", source: {} }))).toBe("/settings/skills");
    expect(notificationHref(notification({ id: "n", kind: "machine_connected", source: {} }))).toBe(
      "/settings/devices",
    );
    expect(notificationHref(notification({ id: "n", kind: "org_standing", source: { agentId: "a1" } }))).toBe(
      "/agent/a1",
    );
  });

  test("a message opens at the message itself", () => {
    const n = notification({ id: "n", kind: "mention", source: { channelId: "c1", messageId: "m1" } });
    expect(notificationHref(n)).toBe("/chat/c1?m=m1");
    expect(notificationHref({ ...n, kind: "reaction" })).toBe("/chat/c1?m=m1");
  });

  test("routines: what one found opens the agent's message; its trouble opens the routine (as on the web)", () => {
    const dev = [{ type: "agent" as const, id: "dev" }];
    const finished = notification({
      id: "n",
      kind: "routine_finished",
      actors: dev,
      source: { routineId: "r1", channelId: "c1", messageId: "m1" },
    });
    expect(notificationHref(finished)).toBe("/chat/c1?m=m1");
    expect(notificationHref({ ...finished, source: { ...finished.source, threadId: "t1" } })).toBe(
      "/chat/c1?thread=t1&m=m1",
    );
    // What it found without a message to open: the routine.
    expect(notificationHref({ ...finished, source: { routineId: "r1", channelId: "c1" } })).toBe("/routines/r1");
    // A routine that now runs as a script (ADR 0317) opens too, where "Voltar ao agente" is.
    for (const kind of ["routine_failed", "routine_paused", "routine_stalled", "routine_script"] as const) {
      const n = notification({ id: "n", kind, actors: dev, source: { routineId: "r1", channelId: "c1" } });
      expect(notificationHref(n)).toBe("/routines/r1");
      // Without the routine's id, Rotinas itself.
      expect(notificationHref({ ...n, source: { channelId: "c1" } })).toBe("/routines");
    }
  });

  test("a routine that couldn't call an agent opens the agent's page (who talks to it), not the report", () => {
    const n = notification({
      id: "n",
      kind: "agent_unreached",
      actors: [{ type: "agent" as const, id: "a1" }],
      source: { routineId: "r1", agentId: "a1", userId: "u1", channelId: "c1", messageId: "m1" },
    });
    expect(notificationHref(n)).toBe("/agent/a1");
  });

  test("asking for one more browser profile opens the agent's page", () => {
    const n = notification({
      id: "n",
      kind: "browser_profile_request",
      actors: [{ type: "user" as const, id: "u1" }],
      source: { agentId: "a1", label: "Ada" },
    });
    expect(notificationHref(n)).toBe("/agent/a1");
  });

  test("a computer's disk almost full opens that computer, where the shared folder's size shows (ADR 0115)", () => {
    const n = notification({
      id: "n",
      kind: "computer_disk_full",
      actors: [],
      source: { machineId: "m1", label: "Build box" },
    });
    expect(notificationHref(n)).toBe("/settings/devices/m1");
    expect(notificationHref({ ...n, source: { label: "Build box" } })).toBeNull();
    // The workspace's own Cloud computer: Armazenamento, where its disk shows.
    expect(notificationHref({ ...n, latest: { ...n.latest, storage: true } })).toBe("/settings/storage");
    // A computer without Google Chrome (ADR 0133) opens it too.
    expect(notificationHref({ ...n, kind: "computer_no_chrome" })).toBe("/settings/devices/m1");
    // A computer that isn't answering, or is back (ADR 0241): that computer, where its agents can move elsewhere.
    expect(notificationHref({ ...n, kind: "computer_down" })).toBe("/settings/devices/m1");
    expect(notificationHref({ ...n, kind: "computer_back" })).toBe("/settings/devices/m1");
  });
});

describe("the workspace's computer is ready", () => {
  const noAi = { any: false, agents: [{ agentId: "a1", state: "no_ai" as const }] };
  const someAi = { any: true, agents: [{ agentId: "a1", state: "ready" as const }] };

  test("Connect an AI, saying it's ready, while no agent has an AI; else the computer's wait", () => {
    expect(computerReadyHref(noAi)).toBe("/connect-ai?ready=1");
    expect(computerReadyHref(someAi)).toBe("/computer-setup");
    // No agents yet, or the status not known: nothing to connect for, the computer.
    expect(computerReadyHref({ any: false, agents: [] })).toBe("/computer-setup");
    expect(computerReadyHref(undefined)).toBe("/computer-setup");
  });

  test("its push and its row in Atividade open the same place", () => {
    expect(hrefForPush({ kind: "computer_ready", orgId: "o1", notificationId: "n1" }, noAi)).toBe(
      "/connect-ai?ready=1",
    );
    expect(hrefForPush({ kind: "computer_ready", orgId: "o1" })).toBe("/computer-setup");
    const n = notification({ id: "n", kind: "computer_ready", actors: [], source: { machineId: "m1", label: "Acme" } });
    expect(notificationHref(n, noAi)).toBe("/connect-ai?ready=1");
    expect(notificationHref(n, someAi)).toBe("/computer-setup");
  });
});
