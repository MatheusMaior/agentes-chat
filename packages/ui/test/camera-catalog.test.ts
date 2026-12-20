import { expect, test } from "bun:test";
import {
  CAMERA_KINDS,
  CAMERA_REACTIONS,
  CAMERA_SCENES,
  cameraRoomIndex,
  cameraRooms,
  defaultCameraScenes,
  isHomeKind,
  roleTags,
} from "../src/camera/catalog";
import { type CameraFrame, cameraPose, reactionIds, sceneIds } from "../src/camera/draw";

test("every room in the catalog is drawn, and every drawn room is in the catalog", () => {
  expect(new Set(sceneIds())).toEqual(new Set(CAMERA_SCENES.map((s) => s.id)));
  expect(CAMERA_SCENES).toHaveLength(91);
  expect(CAMERA_SCENES.filter((s) => isHomeKind(s.kind))).toHaveLength(49);
  expect(CAMERA_SCENES.every((s) => CAMERA_KINDS.includes(s.kind) && s.name && s.line)).toBe(true);
  expect(new Set(CAMERA_SCENES.map((s) => s.id)).size).toBe(91);
  expect(CAMERA_KINDS.every((k) => CAMERA_SCENES.some((s) => s.kind === k))).toBe(true);
});

test("the pickers walk every room once, kind by kind, and start at the one in use", () => {
  const rooms = cameraRooms();
  expect(rooms).toHaveLength(CAMERA_SCENES.length);
  expect(new Set(rooms.map((s) => s.id)).size).toBe(CAMERA_SCENES.length);
  const kinds = rooms.map((s) => CAMERA_KINDS.indexOf(s.kind));
  expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
  expect(rooms[cameraRoomIndex("lighthouse")]?.id).toBe("lighthouse");
  expect(cameraRoomIndex(null)).toBe(0);
  expect(cameraRoomIndex("no-such-room")).toBe(0);
});

test("every reaction named is drawn", () => {
  expect(reactionIds()).toEqual([...CAMERA_REACTIONS]);
});

const crew = (n: number, roles = ["engineering", "infra", "design", "finance", "sales", "support"]) =>
  Array.from({ length: n }, (_, i) => ({
    id: `agent-${i}-${(i * 7919) % 1000}`,
    role: roles[i % roles.length] as string,
  }));

test("forty agents get forty different rooms, many suited to their role", () => {
  const agents = crew(40);
  const picks = defaultCameraScenes(agents);
  expect(new Set(picks).size).toBe(40);
  const suited = picks.filter((id, i) => {
    const tags = roleTags((agents[i] as { role: string }).role);
    return CAMERA_SCENES.find((s) => s.id === id)?.tags.some((t) => tags.has(t));
  });
  expect(suited.length).toBeGreaterThanOrEqual(18);
});

test("a room repeats only once every room is taken", () => {
  const picks = defaultCameraScenes(crew(120));
  expect(new Set(picks.slice(0, 91)).size).toBe(91);
  expect(new Set(picks).size).toBe(91);
});

test("everyone from home: 49 agents get 49 different homes", () => {
  const homes = CAMERA_SCENES.filter((s) => isHomeKind(s.kind));
  const picks = defaultCameraScenes(crew(49), homes);
  expect(new Set(picks).size).toBe(49);
  expect(picks.every((id) => homes.some((s) => s.id === id))).toBe(true);
});

test("an agent's room is stable: the same list gives the same rooms, and agents made later never move it", () => {
  const agents = crew(12);
  const first = defaultCameraScenes(agents);
  expect(defaultCameraScenes(agents)).toEqual(first);
  expect(defaultCameraScenes(crew(30)).slice(0, 12)).toEqual(first);
});

test("roles in any of the three languages find their rooms", () => {
  expect(roleTags("Engenheira de software")).toContain("engineering");
  expect(roleTags("Analista financiero")).toContain("finance");
  expect(roleTags("DevOps / SRE")).toContain("infra");
  expect(roleTags("Suporte ao cliente")).toContain("support");
  expect(roleTags("Chef").size).toBe(0);
});

test("the nod an agent gives as it is picked to answer plays before it looks up to think", () => {
  const frame: CameraFrame = { scene: "office", color: "sky", mode: "thinking", seed: 1, gaze: [0, 0] };
  const at = (ago: number) => ({ t0: performance.now() / 1000 - ago, amp: 0.12 });
  const up = (f: CameraFrame) => cameraPose(f, 1, false, 0, undefined).pose.turn?.[1] ?? 0;
  expect(up(frame)).toBeLessThan(-0.5);
  // A fifth of a second into the nod it looks at whom it answers, nodding, not up.
  expect(up({ ...frame, nod: at(0.2) })).toBeGreaterThan(-0.5);
  expect(up({ ...frame, nod: at(2) })).toBeLessThan(-0.5);
});
