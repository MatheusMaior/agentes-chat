import { describe, expect, setSystemTime, test } from "bun:test";
import { bestLayer, type CallTrack, openSfu, type SfuDeps } from "../src/calls";
import { FakePeer, fakeSfuServer, type FakeTrack as Track } from "../src/calls/testing";

/** A moment for what must not happen; what must is waited for with `until`. */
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
  const voices = initial.filter((t) => t.name === "mic" && t.identity !== ME).length;
  await until(() => got.length >= voices && (voices === 0 || server.ops().includes("answer")));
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
    await until(() => got.at(-1)?.[2] === null);
    expect(server.requests.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1", mids: ["100"] });
    expect(got.at(-1)).toEqual(["u:bo", "mic", null]);
    await session.close();
  });

  test("a camera plays only when asked, at the layer asked, and stops when let go", async () => {
    const { server, got, session } = await setup([track("u:bo", "camera", 1, ["f", "h", "q"])]);
    expect(server.ops()).toEqual(["open"]);
    session.want("u:bo", "camera", "h");
    await until(() => got.length > 0 && server.ops().at(-1) === "answer");
    expect(server.requests.at(-2)).toEqual({
      op: "subscribe",
      sessionId: "s1",
      tracks: [{ identity: "u:bo", name: "camera", layer: "h" }],
    });
    expect(got).toEqual([["u:bo", "camera", "track-100"]]);
    session.want("u:bo", "camera", "f");
    await until(() => server.ops().at(-1) === "layer");
    expect(server.requests.at(-1)).toEqual({ op: "layer", sessionId: "s1", mid: "100", layer: "f" });
    session.want("u:bo", "camera", null);
    await until(() => got.at(-1)?.[2] === null);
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
    await until(() => server.ops().length >= before + 3);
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
    await until(() => server.ops().includes("publish"));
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
    const { server, peers, statuses, session } = await setup();
    await session.publish("camera", { kind: "video", enabled: true, id: "camera" });
    const asked = server.requests.length;
    await session.replace("camera", { kind: "video", enabled: true, id: "camera-blurred" });
    expect(server.requests.length).toBe(asked);
    expect(peers[0]?.transceivers[1]?.sent?.id).toBe("camera-blurred");
    peers[0]?.setConnection("failed");
    await until(() => statuses.at(-1) === "connected");
    expect(peers[1]?.transceivers.map((t) => t.sent?.id)).toEqual(["my-mic", "camera-blurred"]);
    await session.close();
  });

  test("a connection that fails is built again: new session, my mic again, everyone's again", async () => {
    const { server, peers, got, statuses, session } = await setup([track("u:bo", "mic")]);
    peers[0]?.setConnection("failed");
    await until(() => statuses.at(-1) === "connected" && got.length > 1);
    expect(peers[0]?.closed).toBe(true);
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(session.sessionId).toBe("s2");
    const reopen = server.requests.filter((r) => r.op === "open")[1];
    expect(reopen).toMatchObject({ op: "open", tracks: [{ name: "mic" }] });
    // Bo's voice moves to the new connection in place: never a moment with nothing to play.
    expect(got.map((g) => g[2])).toEqual(["track-100", "track-101"]);
    await session.close();
  });

  test("a rebuild whose new session doesn't list my camera publishes it again; one that lists everything doesn't", async () => {
    const { server, peers, session } = await setup();
    await session.publish("camera", { kind: "video", enabled: true, id: "camera" });
    server.dropOnOpen = ["camera"];
    peers[0]?.setConnection("failed");
    await until(
      () => server.tracks.some((t) => t.identity === ME && t.name === "camera") && session.sessionId === "s2",
    );
    const after = server.requests.slice(server.requests.findLastIndex((r) => r.op === "open"));
    expect(after[1]).toMatchObject({ op: "publish", sessionId: "s2", tracks: [{ name: "camera", mid: "1" }] });
    expect(after.filter((r) => r.op === "publish")).toHaveLength(1);
    expect(
      server.tracks
        .filter((t) => t.identity === ME)
        .map((t) => t.name)
        .sort(),
    ).toEqual(["camera", "mic"]);
    peers[1]?.setConnection("failed");
    await until(() => session.sessionId === "s3");
    await settle();
    expect(server.requests.slice(server.requests.findLastIndex((r) => r.op === "open")).map((r) => r.op)).not.toContain(
      "publish",
    );
    await session.close();
  });

  test("someone coming or going while a subscription step is refused: tried again, the session kept", async () => {
    const { server, peers, got, statuses, session } = await setup([track("u:bo", "mic")]);
    peers[0]?.setConnection("connected");
    server.failNext = { op: "subscribe", code: "call.media_refused" };
    server.tracks = [track("u:bo", "mic"), track("u:cy", "mic")];
    server.version++;
    session.apply(server.list());
    await until(() => got.some((g) => g[0] === "u:cy"));
    expect(got.at(-1)).toEqual(["u:cy", "mic", expect.stringMatching(/^track-/)]);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(1);
    expect(session.sessionId).toBe("s1");
    expect(peers).toHaveLength(1);
    expect(statuses).toEqual([]);
    await session.close();
  });

  test("an answer the media server didn't take rebuilds; the old connection plays until the new one has the voices", async () => {
    const { server, peers, got, statuses, session } = await setup([track("u:bo", "mic")]);
    peers[0]?.setConnection("connected");
    server.failNext = { op: "answer", code: "call.service_down" };
    server.tracks = [track("u:bo", "mic"), track("u:cy", "mic")];
    server.version++;
    session.apply(server.list());
    await until(() => session.sessionId === "s2" && got.filter((g) => g[0] === "u:bo").length === 2);
    expect(peers[0]?.closed).toBe(true);
    // My connection stayed up through it: no Reconnecting.
    expect(statuses).toEqual([]);
    expect(got.filter((g) => g[2] === null)).toEqual([]);
    expect(peers[1]?.transceivers[0]?.sent).toEqual(mic());
    await session.close();
  });

  test("out of the call after being away past the presence window: joined again, never ended", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return {
        iceServers: [{ urls: "stun:fresh.example.com" }],
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      };
    };
    const { server, peers, statuses, session } = await setup([], { mic: mic() }, { refresh });
    server.failNext = { op: "open", code: "call.media_gone" };
    peers[0]?.setConnection("failed");
    await until(() => statuses.at(-1) === "connected");
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(joins).toBe(1);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(3);
    await session.close();
  });

  test("taken out while connected ends the session, with no join to take the seat back", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return { iceServers: [], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    };
    const { server, peers, statuses, session } = await setup([], { mic: mic() }, { refresh });
    peers[0]?.setConnection("connected");
    server.failNext = { op: "state", code: "call.not_in" };
    session.setState({ mic: true, camera: false, screen: false });
    await until(() => statuses.length > 0);
    await settle();
    expect(statuses).toEqual(["removed"]);
    expect(joins).toBe(0);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(1);
  });

  test("let go after a pause: joined again within a reconnect's limit, muted as it was, else only if asked", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return { iceServers: [], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    };
    try {
      const { server, peers, statuses, session } = await setup([], { mic: mic() }, { refresh });
      peers[0]?.setConnection("connected");
      const beatAfter = async (pause: number) => {
        setSystemTime(Date.now() + pause);
        server.failNext = { op: "state", code: "call.media_gone" };
        session.setState({ mic: false, camera: false, screen: false });
        await settle();
      };
      await beatAfter(45_000);
      await until(() => statuses.at(-1) === "connected" && server.ops().at(-1) === "state");
      expect(statuses).toEqual(["reconnecting", "connected"]);
      expect(joins).toBe(1);
      // Told at once: the new session is listed as sending sound until then.
      expect(server.requests.at(-1)).toMatchObject({ op: "state", sessionId: "s2", mic: false });
      await beatAfter(130_000);
      expect(statuses.at(-1)).toBe("away");
      expect(joins).toBe(1);
      expect(peers.at(-1)?.closed).toBe(true);
    } finally {
      setSystemTime();
    }
  });

  test("out for its silence alone, as core says it: away, for the person to choose, never taken out", async () => {
    const { server, peers, statuses, session } = await setup([], { mic: mic() });
    server.failNext = { op: "state", code: "call.not_in", params: { dropped: true } };
    session.setState({ mic: true, camera: false, screen: false });
    await until(() => statuses.length > 0);
    expect(statuses).toEqual(["away"]);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(1);
    expect(peers[0]?.closed).toBe(true);
  });

  test("left on another device or taken out while this one was silent or reconnecting: it never comes back by itself", async () => {
    let joins = 0;
    const refresh = async () => {
      joins++;
      return { iceServers: [], expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    };
    try {
      const slept = await setup([], { mic: mic() }, { refresh });
      setSystemTime(Date.now() + 45_000);
      slept.server.failNext = { op: "state", code: "call.not_in" };
      slept.session.setState({ mic: true, camera: false, screen: false });
      await settle();
      expect(slept.statuses).toEqual(["removed"]);
      const down = await setup([], { mic: mic() }, { refresh });
      down.server.failNext = { op: "open", code: "call.not_in" };
      down.peers[0]?.setConnection("failed");
      await settle();
      expect(down.statuses).toEqual(["reconnecting", "removed"]);
      expect(joins).toBe(0);
    } finally {
      setSystemTime();
    }
  });

  test("a call that is over, or that answers there is none, ends: nobody is said to have been taken out", async () => {
    for (const code of ["call.ended", "call.not_found"]) {
      const { server, statuses, session } = await setup([], { mic: mic() });
      server.failNext = { op: "state", code };
      session.setState({ mic: true, camera: false, screen: false });
      await until(() => statuses.length > 0);
      expect(statuses).toEqual(["ended"]);
    }
  });

  test("a track asked again is unsubscribed and subscribed anew", async () => {
    const { server, got, session } = await setup([track("u:bo", "camera", 1, ["h"])]);
    session.want("u:bo", "camera", "h");
    await until(() => got.length > 0);
    session.resubscribe("u:bo", "camera");
    await until(() => got.length > 2);
    expect(server.ops().slice(-3)).toEqual(["unsubscribe", "subscribe", "answer"]);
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
    await until(() => statuses.at(-1) === "connected" && server.ops().at(-1) === "answer");
    expect(statuses).toEqual(["reconnecting", "connected"]);
    expect(session.sessionId).toBe("s2");
    expect(server.ops().slice(-3)).toEqual(["open", "subscribe", "answer"]);
    await session.close();
  });

  test("an ended call ends the session", async () => {
    const { server, peers, statuses, session } = await setup();
    server.failNext = { op: "state", code: "call.ended" };
    session.setState({ mic: false, camera: false, screen: false });
    await until(() => statuses.length > 0 && peers[0]?.closed === true);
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
    await until(() => statuses.length > 0);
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
    await until(() => statuses.at(-1) === "connected");
    expect(server.requests.at(-1)).toMatchObject({ op: "open", sessionId: "s1" });
    expect(joins).toBe(0);
    server.failNext = { op: "state", code: "call.media_gone" };
    session.setState({ mic: true, camera: false, screen: false });
    await until(() => session.sessionId === "s3" && statuses.at(-1) === "connected");
    expect(joins).toBe(1);
    expect(server.requests.at(-1)).toMatchObject({ op: "open", sessionId: "s2" });
    expect(statuses.at(-1)).toBe("connected");
    await session.close();
  });

  test("left while a rebuild waits for its new join: no connection opens after it", async () => {
    let join: (() => void) | undefined;
    const refresh = () =>
      new Promise<{ iceServers: []; expiresAt: string }>((resolve) => {
        join = () => resolve({ iceServers: [], expiresAt: new Date(Date.now() + 4 * 3600_000).toISOString() });
      });
    const { server, peers, session } = await setup([], { mic: mic() }, { refresh });
    server.failNext = { op: "state", code: "call.media_gone" };
    session.setState({ mic: true, camera: false, screen: false });
    await until(() => join !== undefined);
    const left = session.close();
    join?.();
    await left;
    await settle();
    expect(peers).toHaveLength(1);
    expect(server.ops().filter((op) => op === "open")).toHaveLength(1);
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
    await until(() => peers[0]?.configured.length === 1);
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
    await until(() => statuses.at(-1) === "ended");
    await settle();
    expect(statuses.at(-1)).toBe("ended");
    expect(server.ops().filter((op) => op === "open")).toHaveLength(2);
  });
});

describe("how long a description waits for network routes", () => {
  /** A join whose gathering never ends, as where a TURN address doesn't answer. */
  const join = (gatherMs: number) => {
    const server = fakeSfuServer([track("u:bo", "mic")]);
    const peer = new FakePeer<Track>();
    peer.iceGatheringState = "gathering";
    const opened = openSfu<Track>(
      { media: server.media, createPeer: () => peer, iceServers: [], identity: ME, gatherMs },
      { mic: mic() },
    );
    return { server, peer, opened };
  };

  for (const typ of ["srflx", "relay"] as const)
    test(`the first ${typ} route sends the offer, and the answer after it waits for nothing`, async () => {
      const { server, peer, opened } = join(60_000);
      await settle();
      peer.foundRoute("host");
      await settle();
      expect(server.ops()).toEqual([]);
      peer.foundRoute(typ);
      await until(() => server.ops().includes("answer"));
      expect(server.ops()).toEqual(["open", "subscribe", "answer"]);
      expect(server.requests[0]).toMatchObject({ offer: { sdp: expect.stringContaining(`typ ${typ}`) } });
      await (await opened).close();
    });

  test("with no route from outside, the offer still goes at the limit", async () => {
    const { server, peer, opened } = join(5);
    peer.foundRoute("host");
    await until(() => server.ops().includes("open"));
    expect(server.ops()[0]).toBe("open");
    await (await opened).close();
  });
});

test("the largest layer any view asks for wins; no view, no camera", () => {
  expect(bestLayer(["q", "h", "q"])).toBe("h");
  expect(bestLayer(["f", "q"])).toBe("f");
  expect(bestLayer([])).toBeNull();
});
