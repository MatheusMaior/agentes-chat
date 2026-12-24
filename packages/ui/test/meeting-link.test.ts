import { expect, test } from "bun:test";
import { meetingLink, meetingLinksIn } from "../src/meeting-link";

test("a Meet, Teams or Zoom meeting is known by its host and path", () => {
  const is = (raw: string) => meetingLink(raw)?.platform ?? null;
  expect(is("https://meet.google.com/abc-defg-hij?authuser=1")).toBe("meet");
  expect(is(" meet.google.com/abc-defg-hij ")).toBe("meet");
  expect(is("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%7d")).toBe("teams");
  expect(is("https://teams.live.com/meet/9312345678901?p=abc")).toBe("teams");
  expect(is("https://teams.cloud.microsoft/meet/9312345678901?p=abc")).toBe("teams");
  expect(is("https://us02web.zoom.us/j/81234567890?pwd=abc")).toBe("zoom");
  // Written with http, it opens the same meeting over https.
  expect(meetingLink("http://meet.google.com/abc-defg-hij")).toEqual(
    meetingLink("https://meet.google.com/abc-defg-hij"),
  );
});

test("an address that only looks like one, or isn't a meeting, is none", () => {
  for (const raw of [
    "http://meet.google.com:8443/abc-defg-hij",
    "ftp://meet.google.com/abc-defg-hij",
    "https://meet.google.com/lookup/abcdefghij",
    "https://meet.google.com.example.com/abc-defg-hij",
    "https://example.com/?u=https://meet.google.com/abc-defg-hij",
    "https://meet.google.com@example.com/abc-defg-hij",
    "https://user:pass@meet.google.com/abc-defg-hij",
    "https://meet.google.com:8443/abc-defg-hij",
    "https://meet.google.com.:443/abc-defg-hij",
    "https://example.com\\@meet.google.com/abc-defg-hij",
    "https://142.250.0.100/abc-defg-hij",
    "https://[::1]/abc-defg-hij",
    "https://zoom.us/j/../launch?url=https://example.com",
    "https://meet.g\u043eogle.com/abc-defg-hij",
    "https://meet.google.com/",
    "https://meet.google.com/linkredirect?dest=https://example.com",
    "https://teams.microsoft.com/dl/launcher/launcher.html?url=x",
    "https://notzoom.us/j/81234567890",
    "https://zoom.us.example.com/j/81234567890",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "",
    `https://zoom.us/j/${"1".repeat(3000)}`,
  ])
    expect([raw, meetingLink(raw)]).toEqual([raw, null]);
});

test("two addresses of one meeting have one key, whatever passcode they carry", () => {
  const key = (raw: string) => meetingLink(raw)?.key;
  expect(key("https://us02web.zoom.us/j/81234567890?pwd=abc")).toBe(key("https://zoom.us/wc/join/81234567890"));
  expect(key("https://meet.google.com/abc-defg-hij/")).toBe(key("https://meet.google.com/ABC-defg-hij?authuser=2"));
  expect(key("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%7d")).toBe(
    key("https://teams.microsoft.com/l/meetup-join/19:meeting_x@thread.v2/0"),
  );
  expect(key("https://meet.google.com/abc-defg-hij")).not.toBe(key("https://meet.google.com/abc-defg-hik"));
});

test("the meetings a text holds, however it is written, but not the ones it quotes", () => {
  const held = (text: string) => meetingLinksIn(text).map((l) => l.key);
  const key = "meet:/abc-defg-hij";
  for (const text of [
    "https://meet.google.com/abc-defg-hij",
    "join **https://meet.google.com/abc-defg-hij**.",
    "at 3: meet.google.com/abc-defg-hij, ok?",
    "[the call](https://meet.google.com/abc-defg-hij?authuser=1)",
    "<https://meet.google.com/abc-defg-hij>",
  ])
    expect([text, held(text)]).toEqual([text, [key]]);
  expect(held("> https://meet.google.com/abc-defg-hij\nwhat is this?")).toEqual([]);
  expect(held(" \t> https://meet.google.com/abc-defg-hij")).toEqual([]);
  expect(held("no link here, https://example.com")).toEqual([]);

  // Quadratic, any of these takes seconds.
  const began = performance.now();
  for (const run of [".", "\n", " \n", " "]) expect(held(`${run.repeat(100_000)}a`)).toEqual([]);
  expect(performance.now() - began).toBeLessThan(1000);
});
