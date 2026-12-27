import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceAudience, DeviceStatus, PhoneDevice } from "@agenteschat/client";
import { waitDecider } from "@agenteschat/client/lib/devices";
import { placeOf, subtitleOf } from "../../src/features/activity/logic";
import {
  androidStage,
  audienceText,
  computerPortrait,
  connectKindOf,
  deviceHref,
  deviceNoticeOf,
  deviceNoticeTitle,
  deviceWaitOf,
  iphoneStep,
  joinFacts,
  narrowsAudience,
  phoneFacts,
  phonePortrait,
  reasonText,
  statusView,
  thisPhoneOn,
} from "../../src/features/devices/logic";
import { translator } from "./fixtures";

const when = { time: () => "14:10", short: () => "14:02" };
const AT = "2026-11-09T14:10:00.000Z";

function phone(over: Partial<PhoneDevice> & { id: string }): PhoneDevice {
  return {
    platform: "android",
    phoneKind: "device",
    name: "Pixel 8",
    description: "",
    model: "Pixel 8",
    osVersion: "16",
    hostMachineId: "mac",
    ownerUserId: "sam",
    audience: { mode: "owner", userIds: [], roleIds: [] },
    status: { kind: "ready" },
    transport: "usb",
    lastSeenAt: AT,
    mayUse: true,
    mayManage: true,
    ...over,
  };
}

const needs = (reason: string): DeviceStatus => ({ kind: "needs_you", reason });

describe("a device's state, as its chip and the words after it", async () => {
  const t = await translator("en");
  test("in use names the agent on the chip and whom it works for after it", () => {
    const v = statusView(
      t,
      { kind: "in_use", agentId: "lia", agentName: "Lia", userId: "rui", userName: "Rui Tanaka", since: AT },
      when,
    );
    expect([v.label, v.icon, v.agentId, v.line]).toEqual(["In use by Lia", "face", "lia", "for Rui since 14:10"]);
  });
  test("needs you is the amber chip, with the reason in words; an unknown reason still says something", () => {
    const v = statusView(t, needs("developer_mode_off"), when);
    expect([v.label, v.wait, v.line]).toEqual(["Needs you", true, "Developer Mode is off"]);
    expect(statusView(t, needs("something_new"), when).line).toBe("Not ready yet");
  });
  test("offline says when it was last seen, or that it is away with its computer", () => {
    expect(statusView(t, { kind: "offline", lastSeenAt: AT }, when).line).toBe("last seen 14:02");
    expect(statusView(t, { kind: "offline", lastSeenAt: AT, withHost: true }, when, "Ana's iMac").line).toBe(
      "with Ana's iMac",
    );
    expect(statusView(t, { kind: "busy", running: 1, max: 1 }, when).label).toBe("Busy 1/1");
    const move = { kind: "moving", since: AT, eta: null, detail: null, away: true };
    const moving = statusView(t, { kind: "moving", since: AT, maintenance: move }, when);
    expect([moving.label, moving.line]).toEqual(["Moving servers", "Moving to a new server… back in a few minutes"]);
    const dropped = statusView(t, { kind: "offline", lastSeenAt: AT, cause: "dropped" }, when);
    expect(dropped.label).toBe("Offline");
    expect(dropped.line).toStartWith("connection dropped at ");
  });
  test("a computer just gone reads Reconnecting, back by itself, with the spinner, never offline", () => {
    const maintenance = { kind: "reconnecting", since: AT, eta: null, detail: null, away: true };
    const v = statusView(t, { kind: "moving", since: AT, maintenance }, when);
    expect([v.label, v.icon, v.line]).toEqual(["Reconnecting", "spin", "Reconnecting… back in a few minutes"]);
    expect(computerPortrait({ os: "darwin", status: { kind: "moving", since: AT, maintenance } }).state).toBe("online");
  });
});

describe("who can use a device", async () => {
  const t = await translator("en");
  const names: Record<string, string> = { sam: "Sam Rivera", rui: "Rui Tanaka", ana: "Ana Costa" };
  const o = (meId: string) => ({
    ownerId: "sam",
    meId,
    nameOf: (id: string) => names[id] ?? "",
    roleName: (id: string) => (id === "mobile" ? "Mobile team" : ""),
    hostName: "Sam's MacBook Pro",
  });
  const owner: DeviceAudience = { mode: "owner", userIds: [], roleIds: [] };
  const everyone: DeviceAudience = { mode: "everyone", userIds: [], roleIds: [] };
  const some: DeviceAudience = { mode: "people", userIds: ["rui"], roleIds: ["mobile"] };
  test("in short words, for its owner and for others; an iPhone follows its Mac", () => {
    expect(audienceText(t, owner, o("sam"))).toBe("Only me");
    expect(audienceText(t, owner, o("rui"))).toBe("Only Sam");
    expect(audienceText(t, everyone, o("rui"))).toBe("Everyone");
    expect(audienceText(t, some, o("sam"))).toBe("Rui Tanaka and Mobile team");
    expect(audienceText(t, null, o("sam"))).toBe("Same as Sam's MacBook Pro");
  });
  test("an admin only narrows someone's device", () => {
    expect(narrowsAudience(everyone, some)).toBe(true);
    expect(narrowsAudience(some, owner)).toBe(true);
    expect(narrowsAudience(some, { mode: "people", userIds: ["rui"], roleIds: [] })).toBe(true);
    expect(narrowsAudience(some, { mode: "people", userIds: ["rui", "ana"], roleIds: [] })).toBe(false);
    expect(narrowsAudience(owner, some)).toBe(false);
    expect(narrowsAudience(some, everyone)).toBe(false);
  });
});

describe("the phone in hand", () => {
  test("found on its computer by its model, else the only real phone of its kind there", () => {
    const pixel = phone({ id: "p1" });
    const emulator = phone({ id: "e1", phoneKind: "emulator", model: "sdk_gphone64" });
    const galaxy = phone({ id: "g1", model: "SM-S921B" });
    expect(thisPhoneOn([emulator, galaxy, pixel], "android", "Pixel 8")?.id).toBe("p1");
    expect(thisPhoneOn([emulator, galaxy], "android", "Pixel 8")?.id).toBe("g1");
    expect(thisPhoneOn([galaxy, pixel], "android", "Pixel 9")).toBeNull();
    expect(thisPhoneOn([pixel], "ios", "iPhone 16")).toBeNull();
  });
  test("Android's setup moves on with what the computer reports", () => {
    expect(androidStage(null)).toBe("looking");
    expect(androidStage(phone({ id: "p", status: { kind: "offline", lastSeenAt: null } }))).toBe("looking");
    expect(androidStage(phone({ id: "p", status: needs("unauthorized") }))).toBe("allow");
    expect(androidStage(phone({ id: "p" }))).toBe("done");
  });
  test("a phone with no driver: its maker's USB driver on Windows, udev rules on Linux", async () => {
    const t = await translator("en");
    expect(reasonText(t, "no_driver", "windows")).toBe("Windows needs the phone maker's USB driver");
    expect(reasonText(t, "no_driver", "linux")).toBe("Linux needs udev rules for this phone");
    expect(reasonText(t, "no_driver")).toBe("Windows needs the phone maker's USB driver");
  });
  test("a computer where agents can't run anything says so, not that it isn't ready", async () => {
    const t = await translator("en");
    expect(reasonText(t, "work_failed")).toBe("Agents can't run anything there");
  });
  test("the iPhone's steps follow the Mac's reason", () => {
    expect(iphoneStep(null)).toBe(0);
    expect(iphoneStep(phone({ id: "i", status: needs("untrusted") }))).toBe(1);
    expect(iphoneStep(phone({ id: "i", status: needs("developer_mode_off") }))).toBe(2);
    expect(iphoneStep(phone({ id: "i", status: needs("ui_automation_off") }))).toBe(3);
    expect(iphoneStep(phone({ id: "i", status: needs("helper_expired") }))).toBe(4);
    // The Mac builds the test helper; trusting it, or an Apple Account or app limit, holds that last step.
    for (const reason of ["helper_untrusted", "team_limit", "apple_account_missing", "apple_team_missing"])
      expect(iphoneStep(phone({ id: "i", status: needs(reason) }))).toBe(4);
    expect(iphoneStep(phone({ id: "i" }))).toBe(5);
    // The iPhone refused the helper's taps: UI Automation's step says what to do.
    expect(iphoneStep(phone({ id: "i", status: needs("ui_not_authorized") }))).toBe(3);
    // Below iOS 17 it never gets past being plugged in, and never reads as ready.
    expect(iphoneStep(phone({ id: "i", status: { kind: "unsupported", reason: "os_too_old" } }))).toBe(0);
  });
  test("the new iPhone reasons have their own words", async () => {
    const t = await translator("en");
    expect(reasonText(t, "apple_team_missing")).toBe("Xcode on the Mac shows no team yet");
    expect(reasonText(t, "ui_not_authorized")).toBe("This iPhone refused the test helper's taps");
  });
  test("an iPhone over Wi-Fi: not reached is the first step, not trusted the second, each in its own words", async () => {
    for (const reason of ["wifi_away", "wifi_asleep", "tunnel_down"])
      expect(iphoneStep(phone({ id: "i", status: needs(reason) }))).toBe(0);
    expect(iphoneStep(phone({ id: "i", status: needs("wifi_untrusted") }))).toBe(1);
    const t = await translator("en");
    expect(reasonText(t, "wifi_away")).toBe("Join the Mac's Wi-Fi on this iPhone, or plug it in");
    expect(reasonText(t, "tunnel_down")).toBe("The Wi-Fi link dropped. Keep this iPhone near the Mac, or plug it in");
    const pt = await translator("pt-BR");
    expect(reasonText(pt, "wifi_untrusted")).toBe("Conecte uma vez e toque em Confiar");
  });
  test("a phone waiting on someone is drawn dimmed, an offline one dark", () => {
    expect(phonePortrait(phone({ id: "i", platform: "ios", status: needs("locked") }))).toEqual({
      kind: "iphone",
      state: "paused",
    });
    expect(phonePortrait(phone({ id: "p", status: { kind: "offline", lastSeenAt: null } })).state).toBe("offline");
  });
});

describe("notices, waits and facts", async () => {
  const en = await translator("en");
  const pt = await translator("pt-BR");
  test("a device's notice reads its ids and opens the phone, else the computer, else Devices", () => {
    const d = deviceNoticeOf({
      kind: "device.in_use" as never,
      source: { phoneId: "p1", machineId: "k1", label: "Pixel 8", userId: "rui" } as never,
      latest: { text: "Recording a test video" },
    });
    expect(d).toEqual({
      kind: "device.in_use",
      requestId: null,
      phoneId: "p1",
      machineId: "k1",
      device: "Pixel 8",
      forUserId: "rui",
      doing: "Recording a test video",
      tool: null,
      path: null,
    });
    expect(d ? deviceHref(d) : null).toBe("/settings/devices/phone/p1");
    expect(deviceHref({ phoneId: "../x", machineId: null })).toBe("/settings/devices");
    expect(deviceNoticeOf({ kind: "mention", source: {} })).toBeNull();
    if (!d) return;
    expect(deviceNoticeTitle(en, d, "Lia", "Rui", "Acme")).toBe("Lia is using Pixel 8 for Rui");
    expect(deviceNoticeTitle(en, { ...d, device: "Sam's iPhone 16" }, "Lia", "", "Acme")).toBe(
      "Lia is using Sam's iPhone 16",
    );
    expect(deviceNoticeTitle(en, { ...d, kind: "device.join_request", device: "build-box" }, "", "", "Acme")).toBe(
      "build-box wants to join Acme",
    );
    // Someone asks the viewer to turn a tool on: the tool in words, from `latest.reason`.
    const ask = deviceNoticeOf({
      kind: "device.tool_request" as never,
      source: { machineId: "k1", label: "Sam's MacBook" } as never,
      latest: { reason: "browser" },
    });
    expect(ask).toMatchObject({ kind: "device.tool_request", machineId: "k1", tool: "browser" });
    if (ask)
      expect(deviceNoticeTitle(en, ask, "Rui", "", "")).toBe(
        "Rui asks you to turn on the browser on your Sam's MacBook",
      );
    // Or to install a coding CLI there.
    const install = deviceNoticeOf({
      kind: "device.cli_request" as never,
      source: { machineId: "k1", label: "Sam's PC" } as never,
      latest: { reason: "claude" },
    });
    expect(install).toMatchObject({ kind: "device.cli_request", machineId: "k1", tool: "claude" });
    if (install)
      expect(deviceNoticeTitle(en, install, "Rui", "", "")).toBe(
        "Rui asks you to install Claude Code on your Sam's PC",
      );
    // Or an agent waits for a folder there: the folder in the line, and the row opens the computer.
    const folder = deviceNoticeOf({
      kind: "device.folder_request" as never,
      source: { machineId: "k1", label: "Sam's MacBook" } as never,
      latest: { title: "/Users/sam/Music", text: "the playlist" },
    });
    expect(folder).toMatchObject({ kind: "device.folder_request", machineId: "k1", path: "/Users/sam/Music" });
    if (folder) {
      expect(deviceNoticeTitle(en, folder, "Rui", "", "")).toBe(
        "Rui asks for the folder /Users/sam/Music on your Sam's MacBook",
      );
      expect(deviceHref(folder)).toBe("/settings/devices/k1");
    }
    // A computer paired before lends its internet now (ADR 0237): said plainly, in the person's language, opening it.
    const lent = deviceNoticeOf({
      kind: "device.internet_shared" as never,
      source: { machineId: "k1", label: "Sam's MacBook" } as never,
      latest: { title: "Sam's MacBook" },
    });
    expect(lent).toMatchObject({ kind: "device.internet_shared", machineId: "k1", device: "Sam's MacBook" });
    if (lent) {
      expect(deviceNoticeTitle(en, lent, "", "", "")).toBe(
        "Agents now open websites through the internet of Sam's MacBook",
      );
      expect(deviceNoticeTitle(pt, lent, "", "", "")).toBe(
        "Agora os agentes abrem sites pela internet de Sam's MacBook",
      );
      expect(deviceHref(lent)).toBe("/settings/devices/k1");
    }
  });
  test("an inbox row of a device's notice says only what the agent is doing under its title", () => {
    const n = {
      kind: "device.in_use",
      source: { phoneId: "p1", label: "Pixel 8", userId: "rui" },
      latest: { title: "Rui", text: "Recording a test video" },
    } as never;
    expect(subtitleOf(n, () => "")).toBe("Recording a test video");
    expect(placeOf(n)).toBe("");
    const waiting = { ...(n as object), kind: "device.waiting", latest: { title: "Rui" } } as never;
    expect(subtitleOf(waiting, () => "")).toBe("");
    // A lent internet's row says what lending keeps out, in the person's language.
    const lent = { kind: "device.internet_shared", source: { machineId: "k1" }, latest: { title: "Sam's MacBook" } };
    expect(subtitleOf(lent as never, (w) => w.key)).toBe("devices.notice.internetSharedLine");
  });
  test("a wait for a device, from either place the run says it", () => {
    expect(
      deviceWaitOf({ deviceWait: { deviceName: "Pixel 8", hostName: "Sam's MacBook Pro", reason: "offline" } }),
    ).toMatchObject({ device: "Pixel 8", host: "Sam's MacBook Pro", reason: "offline", over: false });
    expect(deviceWaitOf({ brainUnavailable: { kind: "device", device: "Pixel 8", state: "back" } })?.over).toBe(true);
    expect(deviceWaitOf({ brainUnavailable: { brain: "claude_code", machineId: "k1" } })).toBeNull();
    // A wait on its owner's yes names them and the request they answer on the card itself.
    const asked = deviceWaitOf({
      deviceWait: {
        deviceName: "Sam's MacBook Pro",
        reason: "asked",
        requestId: "ar-1",
        requesterUserId: "u-rui",
        device: { ownerUserId: "u-sam" },
      },
    });
    expect(asked).toMatchObject({ requestId: "ar-1", ownerUserId: "u-sam", requesterUserId: "u-rui" });
    expect(waitDecider({ reason: asked?.reason ?? "", ownerUserId: asked?.ownerUserId ?? null })).toBe("u-sam");
    expect(waitDecider({ reason: "offline", ownerUserId: "u-sam" })).toBeNull();
  });
  test("facts read in the app's language, Android's own prompt included", () => {
    expect(phoneFacts(en, phone({ id: "p" }), "Sam's MacBook Pro")).toBe("Android 16 · on Sam's MacBook Pro");
    expect(phoneFacts(en, phone({ id: "p", osVersion: "" }), "Sam's Mac")).toBe("Android · on Sam's Mac");
    expect(joinFacts(en, { os: "linux", ip: "203.0.113.7", location: "Lisbon" })).toBe("Linux · 203.0.113.7 · Lisbon");
    expect(pt("mobile.devices.android.prompt.title")).toBe("Permitir a depuração USB?");
    expect(pt("mobile.devices.android.prompt.always")).toBe("Sempre permitir neste computador");
    expect([pt("mobile.devices.android.prompt.cancel"), pt("mobile.devices.android.prompt.allow")]).toEqual([
      "Cancelar",
      "Permitir",
    ]);
    expect(en("mobile.devices.android.prompt.title")).toBe("Allow USB debugging?");
  });

  test("connecting another computer: through its app, or one line; the app's Allow named as the app names it", () => {
    expect(["app", "server", "computer", "browser", "phone", undefined].map(connectKindOf)).toEqual([
      "app",
      "server",
      "computer",
      "browser",
      null,
      null,
    ]);
    expect(en("mobile.devices.connect.appStep3", { org: "Acme" })).toBe(
      "Click Allow when it asks to let Acme's agents use it",
    );
    expect(pt("mobile.devices.connect.appConnected", { name: "Mac mini da Ana" })).toBe("Conectado: Mac mini da Ana");
  });
});

test("a folder an agent waits for on my computer: its card says No from here, never a yes", () => {
  const source = readFileSync(join(import.meta.dir, "../../src/features/devices/notices.tsx"), "utf8");
  const card = source.slice(source.indexOf("function FolderNotice"), source.indexOf("function ToolNotice"));
  expect(card).toContain("useRefuseFolderRequest(");
  expect(card).toContain('label={t("devices.notice.no")}');
  expect(card).toContain("refuse.mutate(");
  expect(card).not.toMatch(/allow/i);
});

test("an agent asks for my phone in a code session: the phone reads the shared words (ADR 0215 §18)", async () => {
  const en = await translator("en");
  const pt = await translator("pt-BR");
  expect(en("devices.notice.onceSession")).toBe("Allow for this session");
  expect(en("devices.notice.sessionLine")).toBe(
    "It's for a code session: everyone in it, now or later, sees its screen while the session is open.",
  );
  for (const key of ["devices.notice.onceSession", "devices.notice.sessionLine"]) {
    expect(pt(key)).not.toBe(key);
    expect(pt(key)).not.toBe(en(key));
  }
});
