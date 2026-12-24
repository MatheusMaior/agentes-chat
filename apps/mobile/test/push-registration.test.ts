import { describe, expect, test } from "bun:test";
import { keptRegistration, REREGISTER_MS, registrationDue, registrationKey } from "../src/lib/push-registration";

const device = { token: "tok", platform: "ios", locale: "pt-BR", appId: "app", sandbox: false };
const places = [
  ["https://a.example", []],
  ["https://b.example", ["u2", "u1"]],
] as const;

describe("the push registration goes to the servers again only when it says something new, or once a day", () => {
  test("the same registration reads the same, whatever order its servers and accounts come in", () => {
    const key = registrationKey(device, places);
    expect(registrationKey(device, [places[1], places[0]])).toBe(key);
    expect(registrationKey(device, [["https://b.example", ["u1", "u2"]], places[0]])).toBe(key);
    // Anything it says changing makes it another.
    expect(registrationKey({ ...device, token: "new" }, places)).not.toBe(key);
    expect(registrationKey({ ...device, locale: "en" }, places)).not.toBe(key);
    expect(registrationKey({ ...device, sandbox: true }, places)).not.toBe(key);
    expect(registrationKey(device, [places[0]])).not.toBe(key);
    expect(registrationKey(device, [places[0], ["https://b.example", ["u1"]]])).not.toBe(key);
  });

  test("taken by every server less than a day ago, it waits; changed, a day old or never kept, it goes", () => {
    const key = registrationKey(device, places);
    const at = 1_000_000;
    const kept = keptRegistration(key, at);
    expect(registrationDue(kept, key, at + 60_000)).toBe(false);
    expect(registrationDue(kept, key, at + REREGISTER_MS - 1)).toBe(false);
    expect(registrationDue(kept, key, at + REREGISTER_MS)).toBe(true);
    expect(registrationDue(kept, registrationKey({ ...device, locale: "en" }, places), at + 1)).toBe(true);
    expect(registrationDue(null, key, at)).toBe(true);
    expect(registrationDue("not json", key, at)).toBe(true);
    // A clock set back past it: sent again.
    expect(registrationDue(kept, key, at - 1)).toBe(true);
  });
});
