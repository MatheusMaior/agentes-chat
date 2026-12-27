/**
 * Development only: the fake host a design address asks for (`?window=popover&scenario=here&phase=updating`, every
 * option in `host/fake.ts`), for `bun run dev` in a browser and the catalog's stories of the windows.
 */
import type { OsPermission } from "@agenteschat/adapters/machine-protocol";
import type { LocalPhase, ServeProblem, SetupStep, Tailnet } from "../control/local-server";
import { MAC_PERMISSIONS, type MacPermission } from "../control/permissions";
import { createFakeHost, type FakeHost, type HereOptions, SCENARIOS, type Scenario } from "../host/fake";
import { type LayerRoute, WINDOW_NAMES, type WindowName } from "../host/types";

const isMacPermission = (p: string): p is MacPermission => (MAC_PERMISSIONS as readonly string[]).includes(p);

export function fakeHostAt(params: URLSearchParams): FakeHost {
  const asked = params.get("window");
  const scenario = params.get("scenario");
  /** `?route=<json>`: the app layer's first route (a `LayerRoute`); anything unreadable is ignored. */
  const route = (() => {
    const raw = params.get("route");
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as LayerRoute;
      return parsed && typeof parsed.screen === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  })();
  /** `?mac=notifications,screen`, `?asked=disk`: some of the Mac's permissions. */
  const macList = (name: string) => (params.get(name) ?? "").split(",").filter(isMacPermission);
  return createFakeHost(
    (WINDOW_NAMES as readonly string[]).includes(asked ?? "") ? (asked as WindowName) : "popover",
    (SCENARIOS as readonly string[]).includes(scenario ?? "") ? (scenario as Scenario) : "selfhost",
    {
      link: params.get("link"),
      found: params.get("found") !== "0",
      someCommands: params.get("commands") === "some",
      macReady: params.get("mac") === "ready",
      macOn: macList("mac"),
      macAsked: macList("asked"),
      tools: (params.get("tools") as "claude" | "none" | null) ?? undefined,
      programs: (params.get("programs") as "missing" | "failed" | "manual" | null) ?? undefined,
      ask: (params.get("ask") as OsPermission | null) ?? undefined,
      site: params.get("site") !== "0",
      autostart: params.get("autostart") !== "0",
      route,
      here: {
        phase: (params.get("phase") as LocalPhase | null) ?? undefined,
        keepable: params.get("keepable") === "1",
        oldProcessor: params.get("old") === "1",
        reach: params.get("reach") === "1",
        back: params.get("back"),
        run: params.get("run") !== "0",
        owner: params.get("owner") !== "0",
        usage: params.get("usage") !== "0",
        tailscale: (params.get("tailscale") as Tailnet["state"] | null) ?? undefined,
        installed: params.get("installed") === "terminal" ? "terminal" : undefined,
        claim: params.get("claim") === "1",
        serving: params.get("serving") !== "0",
        fail: (params.get("fail") as SetupStep | "foreign" | "otherApp" | "oldProcessor" | null) ?? undefined,
        reason: (params.get("reason") as ServeProblem["reason"] | null) ?? undefined,
        hold: (params.get("hold") as SetupStep | null) ?? undefined,
        install: params.get("install") === "1",
        way: params.get("way") === "address" ? "address" : undefined,
        addr: params.get("addr") ?? undefined,
        health: (params.get("health") as HereOptions["health"] | null) ?? undefined,
        backup: (params.get("backup") as "failed" | "copy" | "off" | null) ?? undefined,
        awake: params.get("awake") !== "0",
        approve: params.get("approve") === "1",
      },
    },
  );
}
