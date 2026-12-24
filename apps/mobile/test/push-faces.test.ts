import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import config from "../app.config";
import type { PushFacesInput } from "../src/features/push-faces/faces";
import { saveOtherFaces } from "../src/features/push-faces/others";
import { agentFaceKey, facesPlan, PUSH_FACE_ID, personFaceKey } from "../src/features/push-faces/plan";

// The config plugin is plain CommonJS (expo prebuild loads it); only its pure parts are tested here.
const plugin = require("../plugins/with-notification-service") as {
  extensionInfo: (bundle: string) => Record<string, unknown>;
  extensionEntitlements: (bundle: string) => Record<string, unknown>;
  withCommunication: (entitlements: Record<string, unknown>, bundle: string) => Record<string, unknown>;
  withAppGroupKey: (plist: Record<string, unknown>, bundle: string) => Record<string, unknown>;
  targetSettings: (input: {
    bundle: string;
    version: string;
    build: string;
    team: string | null;
    deploymentTarget: string;
  }) => Record<string, unknown>;
};

const BUNDLE = "chat.agentes.app";
const GROUP = "group.chat.agentes.app";

describe("which faces the app saves for its pushes", () => {
  test("draws what is new or drawn from something else; deletes a person's photo that is gone", () => {
    const drawn = {
      agent1: agentFaceKey("look-a"),
      agent2: agentFaceKey("look-b"),
      user1: personFaceKey("https://example.com/u1.png"),
      user2: personFaceKey("https://example.com/u2.png"),
      other: agentFaceKey("look-z"),
    };
    const plan = facesPlan(drawn, [
      { id: "agent1", key: agentFaceKey("look-a") },
      { id: "agent2", key: agentFaceKey("look-c") },
      { id: "agent3", key: agentFaceKey("look-d") },
      { id: "user1", key: personFaceKey("https://example.com/u1.png") },
      { id: "user2", key: null },
      { id: "user3", key: null },
    ]);
    expect(plan.draw).toEqual([
      { id: "agent2", key: agentFaceKey("look-c") },
      { id: "agent3", key: agentFaceKey("look-d") },
    ]);
    // Another workspace's face stays: a push from it still finds it.
    expect(plan.remove).toEqual(["user2"]);
  });

  test("an id that can't be a file's name is skipped, and one listed twice drawn once", () => {
    const plan = facesPlan({}, [
      { id: "../escape", key: agentFaceKey("a") },
      { id: "a/b", key: agentFaceKey("a") },
      { id: "", key: agentFaceKey("a") },
      { id: "ok_1-A", key: agentFaceKey("a") },
      { id: "ok_1-A", key: agentFaceKey("b") },
    ]);
    expect(plan).toEqual({ draw: [{ id: "ok_1-A", key: agentFaceKey("a") }], remove: [] });
    expect(PUSH_FACE_ID.test("x".repeat(64))).toBe(true);
    expect(PUSH_FACE_ID.test("x".repeat(65))).toBe(false);
    // A saved index never lends its prototype's names.
    expect(facesPlan({}, [{ id: "constructor", key: null }])).toEqual({ draw: [], remove: [] });
  });
});

describe("the faces of the workspaces that aren't open", () => {
  const CLOUD = "https://cloud.example.com";
  const HOME = "https://home.example.com";
  /** Each place's account: who is signed in, and each workspace's agents and people (null: it doesn't answer). */
  const servers: Record<string, { me: string; orgs: Record<string, { agents: string[]; people: string[] } | null> }> = {
    [CLOUD]: {
      me: "bia",
      orgs: {
        open: { agents: ["luma"], people: ["bia", "ana"] },
        bakery: { agents: ["cadu"], people: ["bia", "ana", "rui"] },
        paused: { agents: ["old"], people: ["bia"] },
      },
    },
    [HOME]: { me: "bia-home", orgs: { family: { agents: ["nina"], people: ["bia-home", "leo"] } } },
  };
  const apiOf = (place: string) =>
    ({
      account: {
        me: async () => {
          const server = servers[place];
          if (!server) throw new Error("out of reach");
          return {
            user: { id: server.me },
            organizations: Object.keys(server.orgs).map((id) => ({
              id,
              standing: { state: id === "paused" ? "suspended" : "active" },
            })),
          };
        },
      },
      agents: { list: async (org: string) => (servers[place]?.orgs[org]?.agents ?? []).map((id) => ({ id })) },
      orgs: {
        members: async (org: string) =>
          (servers[place]?.orgs[org]?.people ?? []).map((userId) => ({ userId, avatarUrl: `/${org}/${userId}.png` })),
      },
    }) as unknown as ApiClient;
  const open = { place: CLOUD, orgId: "open", ids: new Set(["luma", "ana"]) };
  const run = async (places: string[], live = () => true) => {
    const saved: PushFacesInput[] = [];
    const save = async (input: PushFacesInput) => void saved.push(input);
    const all = await saveOtherFaces(open, places, { api: apiOf, save, live });
    return {
      all,
      saved: saved.map((s) => [s.place, s.agents.map((a) => a.id), s.people.map((p) => [p.id, p.photo])]),
    };
  };

  test("every other workspace's, on each server, never the person's own nor one already saved", async () => {
    expect(await run([CLOUD, HOME])).toEqual({
      all: true,
      saved: [
        [CLOUD, ["cadu"], [["rui", "/bakery/rui.png"]]],
        [HOME, ["nina"], [["leo", "/family/leo.png"]]],
      ],
    });
  });

  test("a server that doesn't answer leaves the rest saved, and is asked again next time", async () => {
    const { all, saved } = await run(["https://down.example.com", HOME]);
    expect(all).toBe(false);
    expect(saved.map(([place]) => place)).toEqual([HOME]);
  });

  test("another workspace opened meanwhile: it stops there", async () => {
    let asked = 0;
    const { all, saved } = await run([CLOUD, HOME], () => ++asked <= 2);
    expect(all).toBe(false);
    expect(saved.map(([place]) => place)).toEqual([CLOUD]);
  });
});

describe("the iPhone's notification service extension", () => {
  test("is a notification service, its class in its module, reading faces from the shared app group", () => {
    const info = plugin.extensionInfo(BUNDLE);
    expect(info.NSExtension).toEqual({
      NSExtensionPointIdentifier: "com.apple.usernotifications.service",
      NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).NotificationService",
    });
    expect(info.AgentesAppGroup).toBe(GROUP);
    expect(info.CFBundleShortVersionString).toBe("$(MARKETING_VERSION)");
    expect(plugin.extensionEntitlements(BUNDLE)).toEqual({ "com.apple.security.application-groups": [GROUP] });
  });

  test("the app gets communication notifications and the group, keeping what it had, once", () => {
    const had = { "aps-environment": "production", "com.apple.security.application-groups": ["group.other"] };
    const out = plugin.withCommunication(had, BUNDLE);
    expect(out).toEqual({
      "aps-environment": "production",
      "com.apple.developer.usernotifications.communication": true,
      "com.apple.security.application-groups": ["group.other", GROUP],
    });
    expect(plugin.withCommunication(out, BUNDLE)).toEqual(out);
  });

  test("the app names its group and declares the message intent once, beside the activities it had", () => {
    const out = plugin.withAppGroupKey({ NSUserActivityTypes: ["chat.agentes.open"], CFBundleName: "agentes" }, BUNDLE);
    expect(out).toEqual({
      CFBundleName: "agentes",
      AgentesAppGroup: GROUP,
      NSUserActivityTypes: ["chat.agentes.open", "INSendMessageIntent"],
    });
    expect(plugin.withAppGroupKey(out, BUNDLE)).toEqual(out);
  });

  test("builds as an app extension with the app's version, build, team and bundle id", () => {
    const settings = plugin.targetSettings({
      bundle: BUNDLE,
      version: "1.2.3",
      build: "45",
      team: "TEAM123456",
      deploymentTarget: "16.4",
    });
    expect(settings).toMatchObject({
      APPLICATION_EXTENSION_API_ONLY: "YES",
      CODE_SIGN_ENTITLEMENTS: '"NotificationService/NotificationService.entitlements"',
      CODE_SIGN_STYLE: "Automatic",
      CURRENT_PROJECT_VERSION: '"45"',
      DEVELOPMENT_TEAM: "TEAM123456",
      INFOPLIST_FILE: '"NotificationService/Info.plist"',
      IPHONEOS_DEPLOYMENT_TARGET: "16.4",
      MARKETING_VERSION: '"1.2.3"',
      PRODUCT_BUNDLE_IDENTIFIER: '"chat.agentes.app.NotificationService"',
      SDKROOT: "iphoneos",
    });
    const noTeam = plugin.targetSettings({
      bundle: BUNDLE,
      version: "1",
      build: "1",
      team: null,
      deploymentTarget: "16.4",
    });
    expect(noTeam).not.toHaveProperty("DEVELOPMENT_TEAM");
  });

  test("is registered in the app's config", () => {
    const plugins = (config({ config: {} } as never).plugins ?? []) as (string | [string, unknown])[];
    expect(plugins.map((p) => (Array.isArray(p) ? p[0] : p))).toContain("./plugins/with-notification-service");
  });
});
