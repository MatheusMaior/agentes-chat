import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { terminalEndParams } from "@agenteschat/client";
import {
  phoneTerminalKeep,
  TERMINAL_END_WORDS,
  terminalCall,
  terminalEvent,
  terminalOpensAgain,
  terminalPageStays,
  terminalPageUrl,
} from "../../src/features/coding/terminal-page";
import { translator } from "./fixtures";

const SERVER = "https://app.example.test";
const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("a code session's terminal on the phone (ADR 0215)", () => {
  test("the page's address names the session and a terminal of the phone's own", () => {
    const url = new URL(terminalPageUrl(SERVER, { orgId: "org_1", agentId: "ag_1", sessionId: "cs_1" }));
    expect(url.origin + url.pathname).toBe(`${SERVER}/terminal.html`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ o: "org_1", a: "ag_1", s: "cs_1", k: "phone-cs_1" });
    // Within what the server takes for a name, and never the web drawer's.
    expect(phoneTerminalKeep("cs_1")).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(phoneTerminalKeep("cs_1")).not.toBe("drawer-cs_1");
  });

  test("only the server's own page loads in the WebView", () => {
    expect(terminalPageStays(SERVER, `${SERVER}/terminal.html?o=1`)).toBe(true);
    expect(terminalPageStays(SERVER, `${SERVER}/screen.html`)).toBe(false);
    expect(terminalPageStays(SERVER, "https://elsewhere.test/terminal.html")).toBe(false);
    expect(terminalPageStays(SERVER, "not a url")).toBe(false);
  });

  test("it hears only the page's own messages, of the kinds it says", () => {
    const from = (data: string, url = `${SERVER}/terminal.html`) => terminalEvent(SERVER, { url, data });
    expect(from('{"type":"ready"}')).toEqual({ type: "ready" });
    expect(from('{"type":"folder"}')).toEqual({ type: "folder" });
    expect(from('{"type":"state","state":"live"}')).toEqual({ type: "state", state: "live" });
    expect(from('{"type":"state","state":"whatever"}')).toBeNull();
    expect(from('{"type":"ready"}', "https://elsewhere.test/terminal.html")).toBeNull();
    expect(from("not json")).toBeNull();
    expect(from("null")).toBeNull();
  });

  test("opening again is offered only where it can change something", () => {
    for (const s of ["screening", "forbidden", "outdated"] as const) expect(terminalOpensAgain(s)).toBe(false);
    for (const s of ["ended", "dropped", "moved", "offline", "busy", "failed"] as const)
      expect(terminalOpensAgain(s)).toBe(true);
  });

  test("a terminal refused at one of the computer's caps: its own words with the cap, and it opens again", async () => {
    const en = await translator("en");
    const pt = await translator("pt-BR");
    const caps = ["sessionFull", "ownFull", "machineFull"] as const;
    for (const s of caps) {
      // The page's word for it is heard, and opening again is offered: a terminal closed elsewhere frees a place.
      expect(
        terminalEvent(SERVER, { url: `${SERVER}/terminal.html`, data: JSON.stringify({ type: "state", state: s }) }),
      ).toEqual({ type: "state", state: s });
      expect(terminalOpensAgain(s)).toBe(true);
      expect(TERMINAL_END_WORDS[s]).toBe(`codeTerminal.${s}`);
      // Every word has its cap filled in, in both languages.
      for (const t of [en, pt])
        expect(t(TERMINAL_END_WORDS[s], terminalEndParams(s))).not.toMatch(/\{\{|codeTerminal\./);
    }
    const words = (s: (typeof caps)[number]) => en(TERMINAL_END_WORDS[s], terminalEndParams(s));
    expect(words("sessionFull")).toBe("This session already has 3 terminals open. Close one to open another.");
    expect(words("ownFull")).toBe(
      "This agent already has 3 terminals open in its own folder. Close one to open another.",
    );
    expect(words("machineFull")).toBe(
      "This computer already has 10 terminals open across all its agents and sessions. Close one to open another.",
    );
    // The screen says them with their values.
    expect(src("features/coding/TerminalScreen.tsx")).toContain(
      "t(TERMINAL_END_WORDS[state], terminalEndParams(state))",
    );
  });

  test("a call carries its values as JSON, and opening sets the session's cookie first", () => {
    const session = { cookie: "a=b", server: SERVER };
    const typed = terminalCall(session, "type", '"); alert(1); ("');
    expect(typed).toBe(`window.agentTerminal?.type(${JSON.stringify('"); alert(1); ("')});true;`);
    expect(terminalCall(session, "key", "CtrlC")).toBe('window.agentTerminal?.key("CtrlC");true;');
    const open = terminalCall(session, "open");
    expect(open.endsWith("window.agentTerminal?.open();true;")).toBe(true);
    expect(open.length).toBeGreaterThan("window.agentTerminal?.open();true;".length);
  });
});
