import { describe, expect, test } from "bun:test";
import { createRequester } from "@agenteschat/client";
import { callsOver } from "../../src/features/calls/routes";

describe("the phone's calls", () => {
  test("Invite and an agent's screen stopped ask the server's own routes; a voice sample's address", async () => {
    const sent: [string, string, unknown][] = [];
    const base = "https://app.example.com";
    const request = createRequester({
      baseUrl: base,
      fetch: async (url, init = {}) => {
        sent.push([init.method ?? "GET", String(url), init.body ? JSON.parse(String(init.body)) : null]);
        return Response.json({ id: "call-1", participants: [] });
      },
    });
    const calls = callsOver(request, base);
    await calls.addAgent("o1", "call-1", "agent-1");
    await calls.invitePerson("o1", "call-1", "u-ana");
    await calls.stopAgentScreen("o1", "call-1", "agent-1");
    expect(sent).toEqual([
      ["POST", `${base}/api/app/organizations/o1/calls/call-1/agents`, { agentId: "agent-1" }],
      ["POST", `${base}/api/app/organizations/o1/calls/call-1/people`, { userId: "u-ana" }],
      ["DELETE", `${base}/api/app/organizations/o1/calls/call-1/agents/agent-1/screen`, null],
    ]);
    sent.length = 0;
    await calls.ringing();
    await calls.ringing("ring-1");
    expect(sent).toEqual([
      ["GET", `${base}/api/app/calls/ringing`, null],
      ["GET", `${base}/api/app/calls/ringing?ring=ring-1`, null],
    ]);
    expect(calls.previewUrl("o1", "v1", "en", "slower")).toBe(
      `${base}/api/app/organizations/o1/voices/v1/preview?lang=en&pace=slower`,
    );
  });
});
