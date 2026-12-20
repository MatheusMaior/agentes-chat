import { describe, expect, test } from "bun:test";
import { bestLayer, type CallTrack, openSfu, type SfuDeps } from "../src/calls";
import { FakePeer, fakeSfuServer, type FakeTrack as Track } from "../src/calls/testing";

const settle = () => new Promise((r) => setTimeout(r, 30));
/** Up to 3 s for `done`: a busy runner hands tracks over later than `settle`. */
const until = async (done: () => boolean) => {
  for (let waited = 0; !done() && waited < 3000; waited += 50) await new Promise((r) => setTimeout(r, 50));
};
const mic = (): Track => ({ kind: "audio", enabled: true, id: "my-mic" });
const ME = "u:me";

async function setup(
  initial: CallTrack[] = [],
  first: { mic: Track | null } = { mic: mic() },
  extra: Partial<SfuDeps<Track>> = {},
) {
  const server = fakeSfuServer(initial);
  const peers: FakePeer<Track>[] = [];
  const got: [string, string, string | null][] = [];
  const statuses: string[] = [];
  const session = await openSfu<Track>(
    {
      media: server.media,
      createPeer: () => {
        const p = new FakePeer<Track>();
        peers.push(p);
        return p;
      },
      iceServers: [{ urls: "stun:stun.example.com" }],
      identity: ME,
      gatherMs: 5,
      ...extra,
    },
    first,
  );
  session.onTrack((identity, name, track) => got.push([identity, name, track?.id ?? null]));
  session.onStatus((s) => statuses.push(s));
  await settle();
  return { server, peers, got, statuses, session };
}

const track = (identity: string, name: CallTrack["name"], gen = 1, layers: CallTrack["layers"] = []): CallTrack => ({
  identity,
  name,
  gen,
  muted: false,
  layers,
});

describe("one device's media through the forwarding unit", () => {
  test("opens with my mic in the offer and hears everyone else's mic, never mine", async () => {
    const { server, peers, session } = await setup([track(ME, "mic"), track("u:bo", "mic"), track("a:ada", "mic")]);
    const open = server.requests[0];
    expect(open).toEqual({
      op: "open",
      offer: { type: "offer", sdp: "client-offer" },
      tracks: [{ mid: "0", name: "mic" }],
    });
    expect(session.sessionId).toBe("s1");
    expect(server.ops()).toEqual(["open", "subscribe", "answer"]);
    expect(server.requests[1]).toEqual({
      op: "subscribe",
      sessionId: "s1",
      tracks: [
        { identity: "u:bo", name: "mic" },
        { identity: "a:ada", name: "mic" },
      ],
    });
    expect(peers[0]?.transceivers.map((t) => t.mid)).toEqual(["0", "100", "101"]);
    await session.close();
  });

  test("hands each subscribed track to the screen, and a gone one as null", async () => {
    const { server, got, session } = await setup([track("u:bo", "mic")]);
    expect(got).toEqual([["u:bo", "mic", "track-100"]]);
    server.tracks = [];
    server.version++;
    session.apply(server.list());
    await settle();
    expect(server.requests.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1", mids: ["100"] });
    expect(got.at(-1)).toEqual(["u:bo", "mic", null]);
    await session.close();
  });

  test("a camera plays only when asked, at the layer asked, and stops when let go", async () => {
    const { server, got, session } = await setup([track("u:bo", "camera", 1, ["f", "h", "q"])]);
    expect(server.ops()).toEqual(["open"]);
    session.want("u:bo", "camera", "h");
    await settle();
    expect(server.requests.at(-2)).toEqual({
      op: "subscribe",
      sessionId: "s1",
      tracks: [{ identity: "u:bo", name: "camera", layer: "h" }],
    });
    await until(() => got.length > 0);
    expect(got).toEqual([["u:bo", "camera", "track-100"]]);
    session.want("u:bo", "camera", "f");
    await settle();
    expect(server.requests.at(-1)).toEqual({ op: "layer", sessionId: "s1", mid: "100", layer: "f" });
    session.want("u:bo", "camera", null);
    await settle();
    expect(server.requests.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1", mids: ["100"] });
    expect(got.at(-1)).toEqual(["u:bo", "camera", null]);
    await session.close();
  });

  test("a track published again (new gen) is subscribed again; an older list changes nothing", async () => {
    const { server, session } = await setup([track("u:bo", "mic")]);
    const before = server.requests.length;
    session.apply({ version: 0, members: [], tracks: [] });
    await settle();
    expect(server.requests.length).toBe(before);
    server.tracks = [track("u:bo", "mic", 2)];
    server.version++;
    session.apply(server.list());
    await settle();
    expect(server.ops().slice(before)).toEqual(["unsubscribe", "subscribe", "answer"]);
    await session.close();
  });

  test("never sends two requests at once, however fast things change", async () => {
    const { server, session } = await setup([track("u:bo", "camera", 1, ["h"]), track("u:cy", "camera", 1, ["h"])]);
    session.want("u:bo", "camera", "h");
    session.want("u:cy", "camera", "h");
    session.setState({ mic: true, camera: false, screen: false });
    void session.publish("camera", { kind: "video", enabled: true, id: "cam" }, [
      { rid: "h", scaleResolutionDownBy: 2 },
      { rid: "f", scaleResolutionDownBy: 1 },
    ]);
    session.want("u:bo", "camera", null);
    await settle();
    await settle();
    expect(server.overlapped).toBe(false);
    expect(server.requests.find((r) => r.op === "publish")).toEqual({
      op: "publish",
      sessionId: "s1",
      offer: { type: "offer", sdp: "client-offer" },
      tracks: [{ mid: "1", name: "camera", layers: ["h", "f"] }],
    });
    await session.close();
  });

  test("unpublishing stops the transceiver and sends its mid with a new offer", async () => {
    const { server, peers, session } = await setup();
    await session.publish("screen", { kind: "video", enabled: true, id: "screen" });
    await session.unpublish("screen");
    expect(server.requests.at(-1)).toEqual({
      op: "unpublish",
      sessionId: "s1",
      offer: { type: "offer", sdp: "client-offer" },
      mids: ["1"],
    });
    expect(peers[0]?.transceivers[1]?.stopped).toBe(true);
    await session.close();
  });

  test("a published track swapped in place sends with no new offer, and a rebuild sends the swapped one", async () => {
    const { server, peers, session } = await setup();
    await session.publish("camera", { kind: "video", enabled: true, id: "camera" });
    const asked = server.requests.length;
    await session.replace("camera", { kind: "video", enabled: true, id: "camera-blurred" });
    expect(server.requests.length).toBe(asked);
    expect(peers[0]?.transceivers[1]?.sent?.id).toBe("camera-blurred");
    peers[0]?.setConnection("failed");
    await settle();
    expect(peers[1]?.transceivers.map((t) => t.sent?.id)).toEqual(["my-mic", "camera-blurred"]);
    await session.close();
  });

  test("a connection that fails is built again: new session, my mic again, everyone's again", async () => {
    const { server, peers, got, statuses, session } = await setup([track("u:bo", "mic")]);
    peers[0]?.setConnection("failed");
    await settle();
    expect(peers[0]?.closed).toBe(true);
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(session.sessionId).toBe("s2");
    const reopen = server.requests.filter((r) => r.op === "open")[1];
    expect(reopen).toMatchObject({ op: "open", tracks: [{ name: "mic" }] });
    expect(got.map((g) => g[2])).toEqual(["track-100", null, "track-101"]);
    await session.close();
  });

  test("a dropped connection that comes back on its own only says reconnecting meanwhile", async () => {
    const { peers, statuses, session } = await setup();
    peers[0]?.setConnection("disconnected");
    peers[0]?.setConnection("connected");
    await settle();
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(session.sessionId).toBe("s1");
    await session.close();
  });

  test("a session the server lost is built again", async () => {
    const { server, session, statuses } = await setup([track("u:bo", "camera", 1, ["h"])]);
    server.failNext = { op: "subscribe", code: "call.media_gone" };
    session.want("u:bo", "camera", "h");
    await settle();
    await settle();
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(session.sessionId).toBe("s2");
    expect(server.ops().slice(-3)).toEqual(["open", "subscribe", "answer"]);
    await session.close();
  });

  test("an ended call ends the session", async () => {
    const { server, peers, statuses, session } = await setup();
    server.failNext = { op: "state", code: "call.ended" };
    session.setState({ mic: false, camera: false, screen: false });
    await settle();
    expect(statuses).toEqual(["ended"]);
    expect(peers[0]?.closed).toBe(true);
  });

  test("joins with no mic (it was blocked) and publishes it later", async () => {
    const { server, session } = await setup([], { mic: null });
    expect(server.requests[0]).toEqual({ op: "open" });
    await session.publish("mic", mic());
    expect(server.requests.at(-1)).toMatchObject({ op: "publish", tracks: [{ mid: "0", name: "mic" }] });
    await session.close();
    expect(server.requests.at(-1)).toEqual({ op: "close", sessionId: "s1" });
  });

  test("my newer device took the call: this one stops as moved, and never opens again to take it back", async () => {
    const { server, peers, statuses, session } = await setup();
    server.failNext = { op: "state", code: "call.media_replaced" };
    session.setState({ mic: true, camera: false, screen: false });
    await settle();
    expect(statuses).toEqual(["moved"]);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(1);
    expect(peers[0]?.closed).toBe(true);
  });

  test("a rebuild names the session it replaces; a lost one asks for a new join first", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return {
        iceServers: [{ urls: "stun:fresh.example.com" }],
        expiresAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
      };
    };
    const { server, peers, statuses, session } = await setup([], { mic: mic() }, { refresh });
    peers[0]?.setConnection("failed");
    await settle();
    expect(server.requests.at(-1)).toMatchObject({ op: "open", sessionId: "s1" });
    expect(joins).toBe(0);
    server.failNext = { op: "state", code: "call.media_gone" };
    session.setState({ mic: true, camera: false, screen: false });
    await settle();
    expect(joins).toBe(1);
    expect(server.requests.at(-1)).toMatchObject({ op: "open", sessionId: "s2" });
    expect(statuses.at(-1)).toBe("connected");
    await session.close();
  });

  test("ICE credentials are renewed before they expire, on the live connection too", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return {
        iceServers: [{ urls: "turn:fresh.example.com" }],
        expiresAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
      };
    };
    const expiresAt = new Date(Date.now() + 10 * 60_000 + 20).toISOString();
    const { peers, session } = await setup([], { mic: mic() }, { refresh, expiresAt });
    await settle();
    expect(joins).toBe(1);
    expect(peers[0]?.configured).toEqual([{ iceServers: [{ urls: "turn:fresh.example.com" }] }]);
    await session.close();
  });

  test("a track the media server doesn't know yet is asked again soon", async () => {
    const { server, got, session } = await setup();
    server.failTracks = true;
    server.tracks = [track("a:ada", "mic")];
    server.version++;
    session.apply(server.list());
    await settle();
    expect(got).toEqual([]);
    // Asked again within a moment.
    await until(() => got.length > 0);
    expect(got).toEqual([["a:ada", "mic", expect.stringMatching(/^track-/)]]);
    await session.close();
  });

  test("a full call ends the session instead of rebuilding it", async () => {
    const { server, peers, statuses } = await setup();
    server.failNext = { op: "open", code: "call.media_full" };
    peers[0]?.setConnection("failed");
    await settle();
    expect(statuses.at(-1)).toBe("ended");
    expect(server.ops().filter((op) => op === "open")).toHaveLength(2);
  });
});

test("the largest layer any view asks for wins; no view, no camera", () => {
  expect(bestLayer(["q", "h", "q"])).toBe("h");
  expect(bestLayer(["f", "q"])).toBe("f");
  expect(bestLayer([])).toBeNull();
});
