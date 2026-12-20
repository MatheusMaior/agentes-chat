import { expect, test } from "bun:test";
import { callOffices, officeWalks } from "../src/camera/office";

const agent = (id: string, office: string | null, scene: string) => ({
  identity: `a:${id}`,
  office,
  scene,
  color: "sky" as const,
});

test("agents on office rooms who share a channel or team sit in one office; the rest keep their rooms", () => {
  const seats = callOffices([
    agent("ada", "c1", "open"),
    agent("bruno", "c1", "tidy"),
    agent("clara", "c1", "cafe"), // not an office room
    agent("dante", null, "cowork"), // turned sharing off
    agent("elsa", "t2", "meeting"), // alone in its group
    agent("felix", "t3", "corner"),
    agent("gaia", "t3", "support"),
  ]);
  expect([...seats.keys()].sort()).toEqual(["a:ada", "a:bruno", "a:felix", "a:gaia"]);
  expect(seats.get("a:ada")?.office).toBe(seats.get("a:bruno")?.office as never);
  expect(seats.get("a:ada")?.office).not.toBe(seats.get("a:felix")?.office as never);
  expect(new Set([seats.get("a:ada")?.desk, seats.get("a:bruno")?.desk])).toEqual(new Set([0, 1]));
});

test("every device seats everyone the same, whatever order the call lists them in", () => {
  const list = [agent("z", "c", "open"), agent("m", "c", "tidy"), agent("b", "c", "servers")];
  const a = callOffices(list);
  const b = callOffices([...list].reverse());
  for (const id of ["a:z", "a:m", "a:b"]) expect(b.get(id)?.desk).toBe(a.get(id)?.desk as number);
});

test("the walks the agents' faces say are on", () => {
  const walk = { to: "a:bruno", at: 5, back: 9 };
  expect(officeWalks({ "a:ada": { walk }, "a:bruno": { walk: null }, "a:clara": undefined })).toEqual([
    { from: "a:ada", ...walk },
  ]);
});
