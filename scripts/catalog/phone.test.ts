import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHOTS } from "../../apps/mobile/pictures/screens";
import { DM_ADA_ID, pageCards, swapped, timingDm, WORLDS } from "../../apps/mobile/pictures/worlds";
import { englishAnswers, inEnglish } from "../../apps/web/stories/english";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "../../apps/web/test/fake-api";
import {
  appStarted,
  joinShards,
  linkOf,
  modeOf,
  NOT_STARTED,
  parseLine,
  parseShard,
  revisionOf,
  samePictures,
  shardOf,
  shotId,
  shotsOf,
  walkShots,
} from "./phone";
import { suiteOf } from "./suites";

const root = join(import.meta.dir, "../..");

test("the optional timing DM can be prefetched by its latest message and leaves the channel walk alone", async () => {
  const state = WORLDS.team?.state?.(seedState());
  if (!state) throw new Error("Missing sample team");
  const channel = state.messages.filter((m) => m.channelId === ENG_ID);
  timingDm(state);
  const dm = state.messages.filter((m) => m.channelId === DM_ADA_ID);
  expect(dm.length).toBeGreaterThan(30);
  expect(dm.at(-1)?.author.type).toBe("agent");
  expect(dm.at(-2)?.author.type).toBe("person");
  expect(new Set(dm.map((m) => m.id)).size).toBe(dm.length);
  const latest = (await createFakeApi(state).dms.list(ORG_ID)).find((d) => d.channelId === DM_ADA_ID);
  expect(latest?.lastMessage?.id).toBe(dm.at(-1)?.id);
  expect(state.messages.filter((m) => m.channelId === ENG_ID)).toEqual(channel);
});

test("a shot's id, mode and link", () => {
  expect(shotId({ area: "AI accounts", screen: "Agent profile", state: "Not found (bad id)" })).toBe(
    "phone-ai-accounts-agent-profile--not-found-bad-id",
  );
  expect(modeOf(780, 320, "dark")).toBe("dark-390");
  expect(modeOf(1080, 420, "light")).toBe("light-411");
  expect(linkOf({ path: "/", world: "team" }, "phone-x--y")).toBe("agenteschat:///?pictures=team/phone-x--y");
  expect(linkOf({ path: "/channel-members?channelId=c1", world: "team" }, "i")).toBe(
    "agenteschat:///channel-members?channelId=c1&pictures=team/i",
  );
});

test("the emulator's version", () => {
  expect(revisionOf("Pkg.Desc = Android Emulator\nPkg.Revision=37.3.10\n")).toBe("37.3.10");
  expect(revisionOf("Pkg.Desc = Android Emulator\n")).toBeNull();
});

test("the app's lines", () => {
  expect(parseLine("12-06 10:00 I ReactNativeJS: '[pictures] settled team/phone-a--b errors=0'")).toEqual({
    kind: "settled",
    key: "team/phone-a--b",
    errors: 0,
  });
  expect(parseLine("[pictures] stuck team/x path /sign-in")).toEqual({
    kind: "stuck",
    key: "team/x",
    text: "path /sign-in",
  });
  expect(parseLine("[pictures] api-missing machines.list")).toEqual({
    kind: "other",
    text: "api-missing machines.list",
  });
  expect(parseLine("anything else")).toBeNull();
});

describe("the list of shots", () => {
  const shots = shotsOf(SHOTS);

  test("ids are unique and every route file exists", () => {
    expect(new Set(shots.map((s) => s.id)).size).toBe(shots.length);
    for (const s of shots) expect(existsSync(join(root, "apps/mobile/app", s.route))).toBe(true);
  });

  test("each path opens its route file", () => {
    // A route file's path: groups and `index` dropped, a `[param]` any one segment.
    const pattern = (route: string) =>
      new RegExp(
        `^/${route
          .replace(/\.tsx$/, "")
          .split("/")
          .filter((part) => !/^\(.*\)$/.test(part) && part !== "index")
          .map((part) => (/^\[.+\]$/.test(part) ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
          .join("/")}$`,
      );
    // `+not-found` answers any path that is no other route.
    const routed = shots.filter((s) => !s.route.startsWith("+"));
    const wrong = routed.filter((s) => !pattern(s.route).test(s.path.split("?")[0] as string));
    expect(wrong.map((s) => `${s.id}: ${s.path} is not ${s.route}`)).toEqual([]);
  });

  test("every world a shot names exists, and each world's shots stay together", () => {
    expect(shots.filter((s) => !WORLDS[s.world]).map((s) => s.id)).toEqual([]);
    // Each new run of a world starts the app cold.
    const runs = shots.map((s) => s.world).filter((w, i, all) => w !== all[i - 1]);
    expect(runs.filter((w, i) => runs.indexOf(w) !== i)).toEqual([]);
  });

  test("each first-run sequence starts on the page the app opens on a cold launch", () => {
    const steps = shots.filter((s) => s.area === "Onboarding" && s.screen === "First run");
    // Give every step a chance to land on a separate emulator, regardless of the rest of the catalog.
    const parts = steps.map((_, i) => shardOf(steps, i + 1, steps.length));
    const starts = parts.filter((part) => part.length).map(([first]) => first?.path);
    expect(starts).toEqual(["/onboarding", "/onboarding/area"]);
  });

  test("a glob narrows it by id or by title", () => {
    expect(shotsOf(SHOTS, "Phone/Chat/**").length).toBeGreaterThan(0);
    expect(shotsOf(SHOTS, "phone-nothing-*")).toEqual([]);
  });
});

test("a page of messages hands over its cards' approvals before it returns, as the server's include=cards", async () => {
  const api = createFakeApi(seedState());
  pageCards(api);
  const order: string[] = [];
  const page = await api.chat.messages(ORG_ID, ENG_ID, {
    onCards: (cards) => order.push(`cards ${(cards.approvals ?? []).map((a) => a.id).join(",")}`),
  });
  order.push("page");
  expect(page.some((m) => m.meta?.approvalId === "ap-merge")).toBe(true);
  expect(order).toEqual(["cards ap-merge", "page"]);
  expect(await api.chat.messages(ORG_ID, ENG_ID)).toEqual(page);
});

test("each world's fixed ids are found in its fake, as the app builds it", async () => {
  for (const [name, world] of Object.entries(WORLDS)) {
    if (!world.made) continue;
    const seeded = inEnglish(seedState());
    const api = createFakeApi(inEnglish(world.state?.(seeded) ?? seeded), { seed: world.samples ?? true });
    englishAnswers(api);
    pageCards(api);
    world.prepare?.(api);
    const made = await world.made(api);
    expect(
      Object.entries(made)
        .filter(([, id]) => !id)
        .map(([fixed]) => `${name}: ${fixed}`),
    ).toEqual([]);
  }
});

test("fixed ids swapped both ways, in a copy", () => {
  const to = new Map([["fixed", "real"]]);
  const answer = { id: "fixed", list: ["fixed", "other"], byId: { fixed: 1 }, when: new Date(0) };
  const out = swapped(answer, to);
  expect(out).toEqual({ id: "real", list: ["real", "other"], byId: { real: 1 }, when: new Date(0) });
  expect(answer.id).toBe("fixed");
  expect(out.when).toBe(answer.when);
  expect(swapped(answer, new Map())).toBe(answer);
});

describe("parts of a run", () => {
  const list = ["a", "b", "c", "d", "e", "f", "g"].map((id, i) => ({ id, world: i < 4 ? "one" : "two" }));

  test("each shot in one part, in order, the parts about as long", () => {
    const parts = [1, 2, 3].map((k) => shardOf(list, k, 3).map((s) => s.id));
    expect(parts.flat()).toEqual(list.map((s) => s.id));
    // A new world's first shot starts the app cold: it weighs two.
    expect(parts).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f", "g"],
    ]);
    expect(shardOf(list, 1, 1)).toEqual(list);
    // The shot after a sheet starts the app cold too.
    const sheet = [
      { id: "a", world: "one" },
      { id: "s", world: "one", sheet: true as const },
      { id: "b", world: "one" },
      { id: "c", world: "one" },
    ];
    expect([1, 2].map((k) => shardOf(sheet, k, 2).map((s) => s.id))).toEqual([
      ["a", "s"],
      ["b", "c"],
    ]);
    // A shot reached only from the one before it stays in that one's part.
    const step = [
      { id: "a", world: "one" },
      { id: "s", world: "one", sheet: true as const },
      { id: "b", world: "one", after: true as const },
      { id: "c", world: "one" },
    ];
    expect([1, 2].map((k) => shardOf(step, k, 2).map((s) => s.id))).toEqual([["a", "s", "b"], ["c"]]);
  });

  test("k/n", () => {
    expect(parseShard("2/4")).toEqual({ k: 2, n: 4 });
    for (const bad of ["0/4", "5/4", "2", "a/b", undefined]) expect(parseShard(bad)).toBeNull();
  });

  test("joined: the stories together, the logs one after the other", () => {
    const root = mkdtempSync(join(tmpdir(), "phone-join-"));
    const part = (name: string, story: string, log: string) => {
      const dir = join(root, name);
      mkdirSync(join(dir, "again"), { recursive: true });
      const manifest = { version: 1, commit: "c", environment: { os: "x" }, modes: [], stories: [{ id: story }] };
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
      writeFileSync(join(dir, "again", "manifest.json"), JSON.stringify({ ...manifest, stories: [] }));
      writeFileSync(join(dir, "log.txt"), log);
      writeFileSync(join(dir, "broken.txt"), "");
      writeFileSync(join(dir, "notes.md"), `${story} notes\n`);
      return dir;
    };
    const out = join(root, "out");
    joinShards([part("1", "phone-b", "one\n"), part("2", "phone-a", "two\n")], out);
    const read = (file: string) => readFileSync(join(out, file), "utf8");
    expect(JSON.parse(read("manifest.json")).stories.map((s: { id: string }) => s.id)).toEqual(["phone-a", "phone-b"]);
    expect(read("log.txt")).toBe("one\ntwo\n");
    expect(read("notes.md")).toBe("**Part 1 of 2.** phone-b notes\n\n**Part 2 of 2.** phone-a notes\n");
  });

  test("two states of one route with the same picture are said, two routes drawing the same page are not", () => {
    const story = (name: string, file: string, light: string, dark: string) => ({
      id: name,
      title: "Phone/Files/Board",
      name,
      file,
      tags: [],
      shots: { light: { hash: light, width: 1, height: 1 }, dark: { hash: dark, width: 1, height: 1 } },
    });
    expect(
      samePictures([
        story("Two widgets", "board.tsx", "a", "b"),
        story("Member", "board.tsx", "a", "b"),
        story("Empty", "board.tsx", "c", "b"),
        story("Elsewhere", "boards.tsx", "a", "b"),
      ]),
    ).toEqual([
      "Phone/Files/Board/Two widgets and Phone/Files/Board/Member (light, dark)",
      "Phone/Files/Board/Two widgets and Phone/Files/Board/Empty (dark)",
    ]);
  });
});

test("the phone suite", () => {
  expect(suiteOf("phone").manifest).toBe("phone-picture-manifest");
  expect(suiteOf().name).toBe("web");
  expect(() => suiteOf("desktop")).toThrow("--suite desktop");
});

test("no store build names the made-up workspace's flag", () => {
  const workflows = join(root, ".github/workflows");
  const naming = readdirSync(workflows).filter((f) =>
    readFileSync(join(workflows, f), "utf8").includes("EXPO_PUBLIC_PICTURES"),
  );
  // ci.yml sets it only to see it refused.
  expect(naming.filter((f) => f !== "phone.yml" && f !== "ci.yml")).toEqual([]);
});

test("the flag is refused in a store build and in any EAS build, where a preview build goes to testers", () => {
  const load = (env: Record<string, string>) =>
    Bun.spawnSync(["node", "-e", "require('./metro.config.js')"], {
      cwd: join(root, "apps/mobile"),
      env: { ...process.env, EAS_BUILD: "", EXPO_PUBLIC_PICTURES: "1", ...env },
      stderr: "pipe",
    });
  for (const env of [{ APP_VARIANT: "production" }, { APP_VARIANT: "preview", EAS_BUILD: "true" }]) {
    const refused = load(env);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr.toString()).toContain("EXPO_PUBLIC_PICTURES=1 is for picture builds");
  }
  expect(load({ APP_VARIANT: "preview" }).exitCode).toBe(0);
});

describe("a walk", () => {
  const list = ["a", "b", "c", "d", "e"].map((id) => ({ id, world: "team" }));
  const picture = { hash: "h", width: 1, height: 1 };

  test("one cold start per world, again after a broken shot and for a sheet", async () => {
    const fresh: string[] = [];
    const sheet = [...list.slice(0, 2), { id: "s", world: "team", sheet: true as const }, ...list.slice(2)];
    await walkShots(sheet, false, { dead: 0 }, async (shot, cold) => {
      if (cold) fresh.push(shot.id);
      return shot.id === "c" ? { error: "the app closed" } : picture;
    });
    expect(fresh).toEqual(["a", "s", "c", "d"]);
  });

  test("a shot marked cold starts the app again, and the next one goes on from it", async () => {
    const fresh: string[] = [];
    const marked = [list[0], { ...list[1], cold: true as const }, list[2]] as {
      id: string;
      world: string;
      cold?: true;
    }[];
    await walkShots(marked, false, { dead: 0 }, async (shot, cold) => {
      if (cold) fresh.push(shot.id);
      return picture;
    });
    expect(fresh).toEqual(["a", "b"]);
  });

  test("an app that does not start: three cold starts, then the rest is not pictured, in the next walk too", async () => {
    const life = { dead: 0 };
    let tried = 0;
    const dead = async () => {
      tried++;
      return { error: "did not settle in 70 s" };
    };
    const first = await walkShots(list, false, life, dead);
    expect(tried).toBe(3);
    expect(first.get("d")).toEqual({ error: NOT_STARTED });
    expect((await walkShots(list, true, life, dead)).get("a")).toEqual({ error: NOT_STARTED });
    expect(tried).toBe(3);
  });

  test("a screen that breaks while drawing, or goes somewhere else, still proves the app starts", async () => {
    let tried = 0;
    const errors = ["1 errors: x is undefined", "stuck: path /", "stuck: not found", "stuck: 2 calls in flight"];
    const results = await walkShots(list, true, { dead: 0 }, async () => ({ error: errors[tried++ % 4] as string }));
    expect([...results.values()].filter((r) => "error" in r && r.error === NOT_STARTED)).toEqual([]);
    expect(appStarted("stuck: splash")).toBe(false);
    expect(appStarted("did not settle in 70 s")).toBe(false);
  });

  test("a picture between broken cold starts starts the count again", async () => {
    let n = 0;
    const results = await walkShots(list, true, { dead: 0 }, async () => (n++ % 3 === 2 ? picture : { error: "x" }));
    expect([...results.values()].filter((r) => "error" in r && r.error === NOT_STARTED)).toEqual([]);
  });
});
