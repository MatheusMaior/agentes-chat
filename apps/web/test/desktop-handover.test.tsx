import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AppNotification } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { desktopNotice } from "@/lib/desktop";
import { HANDOVER_WAIT_MS } from "@/pages/DesktopHandoverPage";
import { createFakeApi, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/**
 * The desktop app's window, opened on a server by a connect link with a one-time sign-in (ADR 0066): the page
 * takes the token out of the address at once and trades it for a session of the window's own.
 */

const TOKEN = "Qm9vdHN0cmFwLXRva2VuLTEyMzQ1Njc4OTBhYmNkZWY";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function recordAssign() {
  const urls: string[] = [];
  const spy = spyOn(window.location, "assign").mockImplementation((url: string | URL) => {
    urls.push(String(url));
  });
  return { urls, restore: () => spy.mockRestore() };
}

describe("/desktop/handover", () => {
  test("the token is traded once and leaves the address; then the app opens signed in", async () => {
    const assign = recordAssign();
    const { auth, calls } = createFakeAuth();
    try {
      window.history.replaceState(null, "", `/desktop/handover#token=${TOKEN}`);
      await renderApp(`/desktop/handover#token=${TOKEN}`, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      expect(calls.filter((c) => c.method === "signInOneTime")).toEqual([{ method: "signInOneTime", args: [TOKEN] }]);
      expect(window.location.hash).toBe("");
      expect(assign.urls).toEqual(["/"]);
    } finally {
      assign.restore();
    }
  });

  test("an expired or used code says so, and leads to the sign-in", async () => {
    const assign = recordAssign();
    const { auth } = createFakeAuth({ oneTime: { ok: false, status: 401, message: "expired" } });
    try {
      window.history.replaceState(null, "", `/desktop/handover#token=${TOKEN}`);
      await renderApp(`/desktop/handover#token=${TOKEN}`, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      expect(screen().getByRole("heading").textContent).toBe("Este código não vale mais.");
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Entrar" })));
      expect(assign.urls).toEqual(["/login"]);
    } finally {
      assign.restore();
    }
  });

  test("the system browser the desktop app sent to create the GitHub app: on to that page, or the sign-in that goes there", async () => {
    const to = "/api/app/github-app/manifest/start?state=s";
    const url = `/desktop/handover?${new URLSearchParams({ to })}#token=${TOKEN}`;
    const assign = recordAssign();
    try {
      window.history.replaceState(null, "", url);
      await renderApp(url, { api: createFakeApi(seedState({ me: null })), auth: createFakeAuth().auth });
      await settle(6);
      expect(assign.urls).toEqual([to]);
      cleanup();
      assign.urls.length = 0;
      const { auth } = createFakeAuth({ oneTime: { ok: false, status: 401, message: "used" } });
      window.history.replaceState(null, "", url);
      await renderApp(url, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      expect(screen().getByRole("heading").textContent).toBe("Este código não vale mais.");
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Entrar" })));
      expect(assign.urls).toEqual([`/login?${new URLSearchParams({ redirect: to })}`]);
    } finally {
      assign.restore();
    }
  });

  test("after the app signed the window in again from a page, it goes back there once, and notes the sign-in", async () => {
    const assign = recordAssign();
    const { auth } = createFakeAuth();
    const back = (to: string, at = Date.now()) =>
      sessionStorage.setItem("agentes.thisMac.return", JSON.stringify({ to, at }));
    try {
      back("/org/acme/settings/general?delete=1");
      window.history.replaceState(null, "", `/desktop/handover#token=${TOKEN}`);
      await renderApp(`/desktop/handover#token=${TOKEN}`, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      expect(assign.urls).toEqual(["/org/acme/settings/general?delete=1"]);
      expect(sessionStorage.getItem("agentes.thisMac.return")).toBeNull();
      expect(Date.now() - Number(sessionStorage.getItem("agentes.thisMac.signedInAt"))).toBeLessThan(60_000);

      // Older than the app's sign-in lasts, or another site's: the app's first page.
      for (const stale of [
        () => back("/org/acme/settings?delete=1", Date.now() - 4 * 60_000),
        () => back("//evil.example.com"),
      ]) {
        cleanup();
        stale();
        window.history.replaceState(null, "", `/desktop/handover#token=${TOKEN}`);
        await renderApp(`/desktop/handover#token=${TOKEN}`, { api: createFakeApi(seedState({ me: null })), auth });
        await settle(6);
      }
      expect(assign.urls.slice(1)).toEqual(["/", "/"]);
    } finally {
      assign.restore();
      sessionStorage.clear();
    }
  });

  test("the server not answering: what didn't finish, and Try again trades the code again; Back goes back", async () => {
    const to = "/api/app/github-app/link/start?state=s";
    const url = `/desktop/handover?${new URLSearchParams({ to })}#token=${TOKEN}`;
    const assign = recordAssign();
    const back = spyOn(window.history, "back").mockImplementation(() => {});
    const { auth, calls } = createFakeAuth();
    const once = auth.signInOneTime;
    let down = true;
    auth.signInOneTime = (token) => (down ? Promise.reject(new TypeError("Failed to fetch")) : once(token));
    try {
      window.history.replaceState(null, "", url);
      window.history.pushState(null, "", url);
      await renderApp(url, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      expect(screen().getByRole("heading").textContent).toBe("GitHub não terminou.");
      expect(screen().getByText("O servidor não respondeu.")).toBeTruthy();
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Voltar" })));
      expect(back).toHaveBeenCalledTimes(1);
      down = false;
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Tentar de novo" })));
      await settle(6);
      expect(calls.filter((c) => c.method === "signInOneTime")).toHaveLength(1);
      expect(assign.urls).toEqual([to]);
    } finally {
      assign.restore();
      back.mockRestore();
    }
  });

  test("nothing leaves the page in 3 minutes (the window handed it to the browser): it says so; Cancel while it waits", async () => {
    const to = "/api/app/github-app/link/start?state=s";
    const url = `/desktop/handover?${new URLSearchParams({ to })}#token=${TOKEN}`;
    const assign = recordAssign();
    const back = spyOn(window.history, "back").mockImplementation(() => {});
    const waits: (() => void)[] = [];
    const real = globalThis.setTimeout;
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if (ms === HANDOVER_WAIT_MS) waits.push(fn);
      return real(fn, ms === HANDOVER_WAIT_MS ? 1e9 : ms);
    }) as typeof setTimeout);
    try {
      window.history.replaceState(null, "", url);
      window.history.pushState(null, "", url);
      await renderApp(url, { api: createFakeApi(seedState({ me: null })), auth: createFakeAuth().auth });
      await settle(6);
      expect(assign.urls).toEqual([to]);
      expect(screen().getByRole("heading").textContent).toBe("Entrando com a sua conta do outro aparelho…");
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Cancelar" })));
      expect(back).toHaveBeenCalledTimes(1);
      await act(async () => waits.at(-1)?.());
      expect(screen().getByRole("heading").textContent).toBe("GitHub não terminou.");
      expect(screen().getByText("Nada voltou em 3 minutos.")).toBeTruthy();
      // Signed in already: Try again goes on to GitHub's page once more.
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Tentar de novo" })));
      expect(assign.urls).toEqual([to, to]);
    } finally {
      timers.mockRestore();
      assign.restore();
      back.mockRestore();
    }
  });

  test("a sign-in that finishes after Cancel leaves the page where the person went", async () => {
    const to = "/api/app/github-app/link/start?state=s";
    const url = `/desktop/handover?${new URLSearchParams({ to })}#token=${TOKEN}`;
    const assign = recordAssign();
    const back = spyOn(window.history, "back").mockImplementation(() => {});
    const { auth } = createFakeAuth();
    let finish: (r: { ok: true }) => void = () => {};
    auth.signInOneTime = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    try {
      window.history.replaceState(null, "", url);
      window.history.pushState(null, "", url);
      await renderApp(url, { api: createFakeApi(seedState({ me: null })), auth });
      await settle(6);
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Cancelar" })));
      expect(back).toHaveBeenCalledTimes(1);
      await act(async () => finish({ ok: true }));
      await settle(6);
      expect(assign.urls).toEqual([]);
    } finally {
      assign.restore();
      back.mockRestore();
    }
  });

  test("no token, or not one: nothing is traded", async () => {
    const { auth, calls } = createFakeAuth();
    window.history.replaceState(null, "", "/desktop/handover#token=<script>");
    await renderApp("/desktop/handover#token=<script>", { api: createFakeApi(seedState({ me: null })), auth });
    await settle(6);
    expect(calls.some((c) => c.method === "signInOneTime")).toBe(false);
    expect(screen().getByRole("heading").textContent).toBe("Este código não vale mais.");
  });
});

describe("the desktop app's notifications", () => {
  const t = createI18n("en").t;
  const n = (over: Partial<AppNotification>): AppNotification =>
    ({
      id: "n1",
      kind: "mention",
      waiting: false,
      actors: [],
      count: 1,
      source: {},
      latest: { text: "Can you  look at\nthe report?" },
      readAt: null,
      doneAt: null,
      snoozedUntil: null,
      createdAt: "",
      updatedAt: "",
      ...over,
    }) as AppNotification;

  test("its click opens the message itself, where the inbox would open it", () => {
    const fromAgent = { actors: [{ type: "agent" as const, id: "ag_lodi" }] };
    expect(
      desktopNotice(t, "o1", n({ kind: "agent_reply", ...fromAgent, source: { dmId: "d1", messageId: "m9" } }))?.path,
    ).toBe("/org/o1/c/d1?m=m9");
    expect(desktopNotice(t, "o1", n({ source: { channelId: "c1", threadId: "t1", messageId: "m9" } }))?.path).toBe(
      "/org/o1/threads/t1?m=m9",
    );
    expect(desktopNotice(t, "o1", n({ source: { channelId: "c1", messageId: "m9" } }))?.path).toBe("/org/o1/c/c1?m=m9");
    expect(desktopNotice(t, "o1", n({ kind: "approval", source: { approvalId: "ap1" } }))?.path).toBe(
      "/org/o1/approvals?open=ap1",
    );
  });

  test("what a phone would get pushed, new and unread; with no page of its own, the inbox", () => {
    expect(desktopNotice(t, "o1", n({}))).toEqual({
      title: "You were mentioned",
      body: "Can you look at the report?",
      path: "/org/o1/notifications",
    });
    expect(
      desktopNotice(t, "o1", n({ kind: "approval", latest: { title: "Deploy to production", text: "why" } })),
    ).toMatchObject({ title: "An approval is waiting for you", body: "Deploy to production" });
    expect(desktopNotice(t, "o1", n({ kind: "issue_status", waiting: true }))).toMatchObject({
      title: "Something is waiting for you",
    });
    expect(desktopNotice(t, "o1", n({ latest: { text: "x".repeat(400) } }))?.body).toHaveLength(180);
  });

  test("someone's agent on a phone of mine: who, what for whom, the phone's page and its Stop", () => {
    const inUse = n({
      kind: "device.in_use",
      actors: [{ type: "agent", id: "ag_lia" }],
      source: { phoneId: "p-1", machineId: "m-1", userId: "u_rui", label: "Pixel 8" },
      latest: { title: "Rui Tanaka", text: "Recording a test video" },
    });
    expect(desktopNotice(t, "o1", inUse, (id) => (id === "ag_lia" ? "Lia" : undefined))).toEqual({
      title: "Lia is using Pixel 8",
      body: "Recording a test video for Rui",
      path: "/org/o1/settings/devices/phones/p-1",
      phoneId: "p-1",
    });
    // An agent this page doesn't know yet, and nothing said about what it does.
    expect(desktopNotice(t, "o1", n({ ...inUse, latest: { title: "Rui Tanaka" } }))).toMatchObject({
      title: "An agent is using Pixel 8",
      body: "For Rui",
    });
  });

  test("a call I missed: who called, a click opens its conversation, and nothing rings on", () => {
    const missed = n({
      kind: "call_missed",
      actors: [{ type: "user", id: "u_ana" }],
      source: { channelId: "c1" },
      latest: {},
    });
    expect(desktopNotice(t, "o1", missed, undefined, (id) => (id === "u_ana" ? "Ana" : undefined))).toEqual({
      title: "Missed call",
      body: "Ana",
      path: "/org/o1/c/c1",
    });
  });

  test("a call in our direct conversation opens it by the person, even the first thing there, on no list yet", () => {
    for (const kind of ["call_missed", "call_incoming"] as const) {
      const call = n({ kind, source: { channelId: "d1", dmId: "d1" }, latest: {} });
      expect(desktopNotice(t, "o1", { ...call, actors: [{ type: "user", id: "u_ana" }] })?.path).toBe(
        "/org/o1/dm/person/u_ana",
      );
      // An agent's: by the conversation, which may be another agent's.
      expect(desktopNotice(t, "o1", { ...call, actors: [{ type: "agent", id: "ag_lodi" }] })?.path).toBe(
        "/org/o1/c/d1",
      );
    }
  });

  test("a call ringing me: who calls, a click opens its conversation, and the app keeps ringing (ADR 0298)", () => {
    const ringing = n({
      kind: "call_incoming",
      waiting: true,
      actors: [{ type: "user", id: "u_ana" }],
      source: { channelId: "c1" },
      latest: {},
    });
    expect(desktopNotice(t, "o1", ringing, undefined, (id) => (id === "u_ana" ? "Ana" : undefined))).toEqual({
      title: "Ana is calling",
      body: "Voice call",
      path: "/org/o1/c/c1",
      ring: true,
    });
    expect(desktopNotice(t, "o1", ringing)?.title).toBe("Incoming call");
  });

  test("merged into one already shown, read, done, or not worth a notification: none", () => {
    expect(desktopNotice(t, "o1", n({ count: 2 }))).toBeNull();
    expect(desktopNotice(t, "o1", n({ readAt: "2026-10-25T10:00:00Z" }))).toBeNull();
    expect(desktopNotice(t, "o1", n({ doneAt: "2026-10-25T10:00:00Z" }))).toBeNull();
    expect(desktopNotice(t, "o1", n({ kind: "thread_reply" }))).toBeNull();
  });
});
