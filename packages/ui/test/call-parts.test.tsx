import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { Avatar, CallControls, CallTile, CallTileSky, PictureTile, VoiceConnection, VoiceLevel } from "../src";
import { workAuraColors } from "../src/agent/aura";
import { callTileSkyOptions } from "../src/components/CallTileSky";
import { RIPPLE_FACE_V, type RippleMode, ringsShown, ripplesField, ripplesMotes } from "../src/sky/ripples";

const words = {
  mute: "Mute",
  cameraOff: "Turn off camera",
  share: "Share your screen",
  captions: "Captions",
  invite: "Invite an agent",
  leave: "Leave",
};
const noop = () => {};
afterEach(cleanup);

describe("CallControls", () => {
  test("each toggle keeps its words and says its state with aria-pressed", () => {
    let mutes = 0;
    const { container } = render(
      <CallControls
        words={words}
        muted
        onMute={() => mutes++}
        cameraOff={false}
        onCamera={noop}
        captions
        onCaptions={noop}
        onLeave={noop}
      />,
    );
    const bar = within(container);
    const mute = bar.getByRole("button", { name: "Mute" });
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(bar.getByRole("button", { name: "Turn off camera" }).getAttribute("aria-pressed")).toBe("false");
    expect(bar.getByRole("button", { name: "Captions" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(mute);
    expect(mutes).toBe(1);
  });

  test("every icon-only control names itself in the kit's tip (its title)", () => {
    const { container } = render(
      <CallControls
        words={words}
        muted={false}
        onMute={noop}
        cameraOff
        onCamera={noop}
        sharing={false}
        onShare={noop}
        captions={false}
        onCaptions={noop}
        onInvite={noop}
        onLeave={noop}
      />,
    );
    for (const name of [words.mute, words.cameraOff, words.share, words.captions])
      expect(within(container).getByRole("button", { name }).getAttribute("title")).toBe(name);
  });

  test("what the call can't do has no button", () => {
    const { container } = render(<CallControls words={words} muted={false} onMute={noop} onLeave={noop} />);
    const names = within(container)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["Mute", "Leave"]);
  });

  test("connecting: every control waits but leave, the way out", () => {
    const { container } = render(
      <CallControls words={words} muted={false} onMute={noop} onInvite={noop} onLeave={noop} connecting />,
    );
    for (const b of within(container).getAllByRole("button"))
      expect((b as HTMLButtonElement).disabled).toBe(b.getAttribute("aria-label") !== words.leave);
  });

  test("starting to record: the ⋯ that holds Record on a narrow bar is busy too", () => {
    const { container } = render(
      <CallControls
        words={{ ...words, record: "Record" }}
        muted={false}
        onMute={noop}
        recording="starting"
        onRecord={noop}
        onLeave={noop}
      />,
    );
    const more = within(container).getByRole("button", { name: /More options/ });
    expect(more.classList.contains("ac-btn--loading")).toBe(true);
  });

  test("toasts rise over the full bar at the screen's foot, never for a small one", () => {
    const bar = (size: "md" | "sm") => (
      <CallControls words={words} muted={false} onMute={noop} onLeave={noop} size={size} />
    );
    const marked = () => document.documentElement.hasAttribute("data-bulkbar");
    render(bar("sm"));
    expect(marked()).toBe(false);
    const { unmount } = render(bar("md"));
    expect(marked()).toBe(true);
    unmount();
    expect(marked()).toBe(false);
  });

  test("a narrow bar's ⋯ holds everything but the microphone, the camera and leave, each saying whether it is on", async () => {
    const ran: string[] = [];
    const { container } = render(
      <CallControls
        words={{ ...words, hand: "Raise your hand", deafen: "Mute what you hear", record: "Record" }}
        muted={false}
        onMute={noop}
        cameraOff
        onCamera={noop}
        sharing={false}
        onShare={() => ran.push("share")}
        captions
        onCaptions={noop}
        hand={false}
        onHand={noop}
        deafened
        onDeafen={noop}
        recording="off"
        onRecord={() => ran.push("record")}
        onInvite={() => ran.push("invite")}
        onLeave={noop}
      />,
    );
    const row = container.querySelector(".ac-call-controls__row");
    const more = within(container).getByRole("button", { name: "More options" });
    expect(more.closest(".ac-call-controls__more")?.hasAttribute("data-off")).toBe(true);
    // What a narrow bar keeps in sight, in this order: leave always last.
    const kept = [...(row?.querySelectorAll("button") ?? [])]
      .filter((b) => !b.classList.contains("ac-call-controls__rest"))
      .map((b) => b.getAttribute("aria-label"));
    expect(kept).toEqual(["Mute", "Turn off camera", "More options", "Leave"]);
    const open = async () => {
      await act(async () => void fireEvent.keyDown(more, { key: "Enter" }));
      return within(document.body).getByRole("menu");
    };
    let menu = await open();
    expect(
      [...menu.querySelectorAll("[role^=menuitem]")].map((i) => [i.textContent, i.getAttribute("aria-checked")]),
    ).toEqual([
      ["Share your screen", "false"],
      ["Raise your hand", "false"],
      ["Captions", "true"],
      ["Mute what you hear", "true"],
      ["Record", null],
      ["Invite an agent", null],
    ]);
    await act(
      async () => void fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Share your screen" })),
    );
    menu = await open();
    await act(async () => void fireEvent.click(within(menu).getByRole("menuitem", { name: "Record" })));
    menu = await open();
    await act(async () => void fireEvent.click(within(menu).getByRole("menuitem", { name: "Invite an agent" })));
    expect(ran).toEqual(["share", "record", "invite"]);
  });

  test("a bar's controls (sm): icons only, each named in its tip, what comes after leave in the same row", () => {
    const { container } = render(
      <CallControls
        words={words}
        muted={false}
        onMute={noop}
        onInvite={noop}
        onLeave={noop}
        size="sm"
        end={<button type="button">Open</button>}
      />,
    );
    const row = container.querySelector(".ac-call-controls--sm > .ac-call-controls__row");
    for (const name of ["Mute", "Invite an agent", "Leave", "Open"])
      expect(row?.contains(within(container).getByRole("button", { name }))).toBe(true);
    expect(container.querySelector(".ac-btn__label")).toBeNull();
    expect(within(container).getByRole("button", { name: "Leave" }).getAttribute("title")).toBe("Leave");
    expect(within(container).queryByRole("button", { name: "More options" })).toBeNull();
  });
});

describe("VoiceConnection's bars", () => {
  test("green, amber or red by how good the connection is: no plainer rule wins over the quality's own", async () => {
    const css = (await Bun.file(new URL("../src/styles/components.css", import.meta.url)).text()).replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const sheet = document.createElement("style");
    sheet.textContent = [...css.matchAll(/([^{}]*\.ac-voice-conn__signal[^{}]*)\{([^{}]*)\}/g)]
      .map(([, selector, body]) => `${selector?.trim()} { ${body?.match(/(?<![\w-])color: [^;]+;/)?.[0] ?? ""} }`)
      .join("\n")
      .replace(
        /var\(--(\w+)\)/g,
        (_, name) => ({ ok: "green", warn: "orange", danger: "red" })[name as string] ?? "gray",
      );
    document.head.append(sheet);
    const color = (quality: "good" | "fair" | "poor", state: "connected" | "reconnecting" = "connected") => {
      const { container } = render(
        <VoiceConnection
          card
          label="In the call"
          state={state}
          stateText="Connected"
          quality={quality}
          qualityText={quality}
          place="eng"
          placeLabel="Open the call"
          onPlace={noop}
          leaveLabel="Leave"
          onLeave={noop}
        />,
      );
      return getComputedStyle(container.querySelector(".ac-voice-conn__signal") as Element).color;
    };
    try {
      expect([color("good"), color("fair"), color("poor")]).toEqual(["green", "orange", "red"]);
    } finally {
      sheet.remove();
    }
  });
});

describe("Avatar in a call", () => {
  test("speaking marks the face itself, and only while it speaks", () => {
    const { container } = render(
      <>
        <Avatar name="Walter" speaking />
        <Avatar kind="agent" name="Ada" speaking={false} />
      </>,
    );
    const [walter, ada] = [...container.querySelectorAll<HTMLElement>(".ac-avatar")];
    expect(walter?.dataset.speaking).toBe("");
    expect(ada?.dataset.speaking).toBeUndefined();
  });
});

describe("CallTile", () => {
  const face = <Avatar name="Maya Demo" size="fill" />;

  test("the muted mark carries its why as its name and tip", () => {
    const why = "Voice time for this month is used up.";
    const { container } = render(<CallTile name="Ada" face={face} muted={why} />);
    const mark = within(container).getByRole("img", { name: why });
    expect(mark.getAttribute("title")).toBe(why);
  });

  test("the weak connection mark carries its words as its name and tip, for the keyboard too", () => {
    const { container } = render(<CallTile name="Maya" face={face} weak="Maya's connection is weak" />);
    const mark = within(container).getByRole("img", { name: "Maya's connection is weak" });
    expect([mark.getAttribute("title"), mark.tabIndex]).toEqual(["Maya's connection is weak", 0]);
    expect(mark.querySelector(".ac-signal__1")).not.toBeNull();
  });

  test("a long name keeps the whole of itself in its tip", () => {
    const name = "Maximiliana Wolfeschlegelsteinhausenberger";
    const { container } = render(<CallTile name={name} face={face} />);
    expect(container.querySelector(".ac-call-tile__name")?.getAttribute("title")).toBe(name);
  });

  test("thinking: the chip leads with the kit's pixel loader, other chips have none", () => {
    const thinking = render(<CallTile name="Ada" face={face} state="thinking" chip="Thinking" />);
    expect(thinking.container.querySelector(".ac-call-tile__chip > .ac-pixspin")).not.toBeNull();
    const ringing = render(<CallTile name="Ada" face={face} state="ringing" chip="Ringing" />);
    expect(ringing.container.querySelector(".ac-pixspin")).toBeNull();
  });

  test("a dropped connection dims the tile under one mark: the loader while it tries, the alert once it gave up", () => {
    const trying = render(
      <CallTile name="Ada" face={face} video={<canvas />} dropped={{ words: "Reconnecting", trying: true }} />,
    );
    const tile = trying.container.firstElementChild as HTMLElement;
    expect(tile.hasAttribute("data-dropped")).toBe(true);
    const mark = within(trying.container).getByRole("img", { name: "Reconnecting" });
    expect(mark.querySelector(".ac-pixspin")).not.toBeNull();
    const lost = render(<CallTile name="Ada" face={face} dropped={{ words: "Couldn't reconnect", trying: false }} />);
    const gaveUp = within(lost.container).getByRole("img", { name: "Couldn't reconnect" });
    expect(gaveUp.querySelector(".ac-pixspin")).toBeNull();
    expect(render(<CallTile name="Ada" face={face} />).container.querySelector(".ac-call-tile__dropped")).toBeNull();
  });

  test("a video still opening stays mounted out of sight, with the face shown until it can show", () => {
    const opening = render(<CallTile name="Ada" face={face} video={<canvas id="screen" />} videoHidden />);
    const tile = opening.container.querySelector(".ac-call-tile");
    expect(tile?.querySelector(".ac-call-tile__video[data-hidden] #screen")).not.toBeNull();
    expect(tile?.querySelector(".ac-call-tile__face")).not.toBeNull();
    expect(tile?.hasAttribute("data-video")).toBe(false);
    const shown = render(<CallTile name="Ada" face={face} video={<canvas id="screen" />} />);
    expect(shown.container.querySelector(".ac-call-tile__face")).toBeNull();
  });

  test("a camera covers the face; speaking and the agent's state show on the tile", () => {
    const { container } = render(
      <CallTile name="Ada" face={face} video={<canvas />} speaking state="thinking" chip="Thinking" />,
    );
    const tile = container.firstElementChild as HTMLElement;
    expect(tile.dataset.state).toBe("thinking");
    expect(tile.hasAttribute("data-speaking")).toBe(true);
    expect(tile.querySelector(".ac-call-tile__face")).toBeNull();
    expect(tile.textContent).toContain("Thinking");
  });

  test("ringing: rings go out from the face; picked up, the face and its sky stay under the camera until it has faded in", async () => {
    const tile = (props: Partial<Parameters<typeof CallTile>[0]>) => <CallTile name="Ada" face={face} {...props} />;
    const { container, rerender } = render(tile({ state: "ringing", backdrop: <i id="sky" /> }));
    const root = container.firstElementChild as HTMLElement;
    const rang = root.querySelector(".ac-call-tile__face");
    expect(rang?.classList.contains("ac-ring-out")).toBe(true);
    rerender(tile({ state: "listening", video: <canvas /> }));
    expect(root.querySelector(".ac-call-tile__face")).toBe(rang);
    expect(rang?.classList.contains("ac-ring-out")).toBe(false);
    expect(root.querySelector("#sky")).not.toBeNull();
    await act(async () => new Promise((done) => setTimeout(done, 350)));
    expect(root.querySelector(".ac-call-tile__face")).toBeNull();
    expect(root.querySelector("#sky")).toBeNull();
    expect(root.querySelector(".ac-call-tile__video canvas")).not.toBeNull();
  });

  test("a raised hand rings the tile in the hand's tones besides its mark: a person's amber, an agent's own", () => {
    const person = render(<CallTile name="Walter" face={face} hand="Walter raised a hand" />).container
      .firstElementChild as HTMLElement;
    expect(person.hasAttribute("data-hand")).toBe(true);
    expect(person.querySelector(".ac-hand-chip")).not.toBeNull();
    expect(person.style.getPropertyValue("--call-hand-l")).toBe(workAuraColors("amber").glow);
    const agent = render(<CallTile name="Ada" face={face} hand="Ada raised a hand" handColor="violet" />).container
      .firstElementChild as HTMLElement;
    expect(agent.style.getPropertyValue("--call-hand-d")).toBe(workAuraColors("violet", true).mid);
    const down = render(<CallTile name="Ada" face={face} />).container.firstElementChild as HTMLElement;
    expect(down.hasAttribute("data-hand")).toBe(false);
  });
});

describe("CallTileSky", () => {
  // A ring born at t = 0 stands at half its reach (0.475 of the height) at t = 0.45 while speaking (0.9 s a ring).
  const onRing = (rings: number, level = 0) => ripplesField(0.5, RIPPLE_FACE_V + 0.475, 0.45, rings, level, 16 / 9);

  test("speaking sends rings out from behind the face, brighter as the voice is louder", () => {
    expect(onRing(1)).toBeGreaterThan(onRing(0) + 0.1);
    expect(onRing(1, 1)).toBeGreaterThan(onRing(1, 0.2) + 0.3);
    // Between two rings the field is the quiet one.
    expect(ripplesField(0.5, RIPPLE_FACE_V + 0.32, 0.45, 1, 1, 16 / 9)).toBeCloseTo(
      ripplesField(0.5, RIPPLE_FACE_V + 0.32, 0.45, 0, 1, 16 / 9),
      2,
    );
  });

  test("only a speaking agent has rings: a silent one's sky is the field alone, lightest behind the face", () => {
    const at = (mode: RippleMode, since?: number) =>
      callTileSkyOptions("sky", mode, { current: 1 }, () => 1, since).base(0.5, RIPPLE_FACE_V + 0.475, 0.45);
    const field = ripplesField(0.5, RIPPLE_FACE_V + 0.475, 0.45, 0, 1, 1);
    for (const mode of ["listening", "thinking", "quiet"] as const) expect(at(mode)).toBe(field);
    expect(at("speaking")).toBeGreaterThan(field + 0.3);
    expect(ripplesField(0.5, RIPPLE_FACE_V, 0, 0, 0, 1)).toBeGreaterThan(ripplesField(0, 0, 0, 0, 0, 1));
  });

  test("the rings come and go over a moment, and the sky moves until the last of them has gone", () => {
    const sky = (mode: RippleMode, since: number) => callTileSkyOptions("sky", mode, { current: 0 }, () => 1, since);
    expect(ringsShown("speaking", 0)).toBe(0);
    expect(ringsShown("speaking", 100)).toBe(0.5);
    expect(ringsShown("listening", 100)).toBe(0.5);
    expect(ringsShown("listening", 200)).toBe(0);
    expect(sky("listening", 100).still).toBe(false);
    expect(sky("listening", 1000).still).toBe(true);
  });

  test("three motes circle the face, apart from each other and off its middle", () => {
    const motes = ripplesMotes(0, 120, 68);
    expect(motes).toHaveLength(3);
    expect(new Set(motes.map((m) => m.join())).size).toBe(3);
    for (const [x, y] of motes) expect(Math.hypot(x - 60, y - 68 * RIPPLE_FACE_V)).toBeGreaterThan(68 * 0.25);
    expect(ripplesMotes(1, 120, 68)).not.toEqual(motes);
  });

  test("only a speaking or thinking agent's sky moves; a listening or ringing one is drawn once", () => {
    const still = (mode: RippleMode) => callTileSkyOptions("sky", mode, { current: 0 }, () => 1).still;
    expect(still("speaking")).toBe(false);
    expect(still("thinking")).toBe(false);
    expect(still("listening")).toBe(true);
    expect(still("quiet")).toBe(true);
  });

  test("one canvas behind the tile, its mode from the tile's state", () => {
    const { container } = render(
      <CallTile name="Ada" face={<Avatar name="Ada" size="fill" />} backdrop={<CallTileSky state="ringing" />} />,
    );
    const sky = container.querySelector(".ac-call-tile__backdrop > .ac-call-sky");
    expect(sky?.getAttribute("data-mode")).toBe("quiet");
    expect(sky?.querySelectorAll("canvas.ac-sky")).toHaveLength(1);
  });
});

describe("CallTile's control", () => {
  test("who is in control takes the chip's place, said in full to a screen reader, with its one button beside it", () => {
    const { container } = render(
      <CallTile
        name="Ada"
        face={null}
        chip="Sharing their screen"
        control="Ana is in control"
        footAction={<button type="button">Hand back</button>}
      />,
    );
    const mark = within(container).getByRole("status");
    expect(mark.textContent).toBe("Ana is in control");
    expect(mark.getAttribute("title")).toBe("Ana is in control");
    expect(container.textContent).not.toContain("Sharing their screen");
    expect(container.querySelector("[data-foot-action] .ac-call-tile__act button")).not.toBeNull();
  });
});

describe("VoiceLevel", () => {
  test("shows the level at the meter's pace, never on every display frame", async () => {
    const asked = globalThis.requestAnimationFrame;
    let frames = 0;
    globalThis.requestAnimationFrame = (cb) => {
      frames++;
      return asked(cb);
    };
    try {
      const level = { current: 0.5 };
      const { container } = render(<VoiceLevel level={level} label="Level" />);
      await new Promise((r) => setTimeout(r, 120));
      const fill = container.querySelector<HTMLElement>(".ac-voice-level__fill");
      expect(fill?.style.getPropertyValue("--level")).toBe("0.50");
      expect(frames).toBe(0);
    } finally {
      globalThis.requestAnimationFrame = asked;
    }
  });
});

describe("PictureTile", () => {
  test("its name is its label and tip, it says whether it is chosen, and a busy one shows the kit's loader", () => {
    const { container } = render(
      <PictureTile label="Night sky" pressed busy disabled onClick={noop}>
        <canvas />
      </PictureTile>,
    );
    const tile = within(container).getByRole("button", { name: "Night sky" });
    expect(tile.getAttribute("title")).toBe("Night sky");
    expect(tile.getAttribute("aria-pressed")).toBe("true");
    expect(tile.hasAttribute("disabled")).toBe(true);
    expect(tile.querySelector(".ac-picture-tile__busy .ac-pixspin")).not.toBeNull();
  });
});
