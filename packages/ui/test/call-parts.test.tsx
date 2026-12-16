import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { fireEvent, render, within } from "@testing-library/react";
import { Avatar, CallControls, CallTile, CallTileSky } from "../src";
import { RIPPLE_FACE_V, ripplesField, ripplesMotes } from "../src/sky/ripples";

const words = {
  mute: "Mute",
  cameraOff: "Turn off camera",
  share: "Share your screen",
  captions: "Captions",
  invite: "Invite an agent",
  leave: "Leave",
};
const noop = () => {};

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

  test("leaving: every control waits", () => {
    const { container } = render(
      <CallControls words={words} muted={false} onMute={noop} onInvite={noop} onLeave={noop} leaving />,
    );
    for (const b of within(container).getAllByRole("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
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

  test("a long name keeps the whole of itself in its tip", () => {
    const name = "Maximiliana Wolfeschlegelsteinhausenberger";
    const { container } = render(<CallTile name={name} face={face} />);
    expect(container.querySelector(".ac-call-tile__name")?.getAttribute("title")).toBe(name);
  });

  test("thinking: the chip leads with the kit's pixel loader, other chips have none", () => {
    const thinking = render(<CallTile name="Ada" face={face} state="thinking" chip="Thinking" />);
    expect(thinking.container.querySelector(".ac-call-tile__chip > .ac-pixspin")).not.toBeNull();
    const joining = render(<CallTile name="Ada" face={face} state="joining" chip="Ada will join in a moment" />);
    expect(joining.container.querySelector(".ac-pixspin")).toBeNull();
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

  test("a camera covers the face; speaking and the agent's state show on the tile", () => {
    const { container } = render(
      <CallTile name="Ada" face={face} video={<canvas />} speaking state="joining" chip="Ada will join in a moment" />,
    );
    const tile = container.firstElementChild as HTMLElement;
    expect(tile.dataset.state).toBe("joining");
    expect(tile.hasAttribute("data-speaking")).toBe(true);
    expect(tile.querySelector(".ac-call-tile__face")).toBeNull();
    expect(tile.textContent).toContain("Ada will join in a moment");
  });
});

describe("CallTileSky", () => {
  // A ring born at t = 0 stands at half its reach (0.475 of the height) at t = 0.45 while speaking (0.9 s a ring).
  const onRing = (mode: Parameters<typeof ripplesField>[3], level = 0) =>
    ripplesField(0.5, RIPPLE_FACE_V + 0.475, 0.45, mode, level, 16 / 9);

  test("speaking sends rings out from behind the face, brighter as the voice is louder", () => {
    expect(onRing("speaking")).toBeGreaterThan(onRing("quiet") + 0.1);
    expect(onRing("speaking", 1)).toBeGreaterThan(onRing("speaking", 0.2) + 0.3);
    // Between two rings the field is the quiet one.
    expect(ripplesField(0.5, RIPPLE_FACE_V + 0.32, 0.45, "speaking", 1, 16 / 9)).toBeCloseTo(
      ripplesField(0.5, RIPPLE_FACE_V + 0.32, 0.45, "quiet", 1, 16 / 9),
      2,
    );
  });

  test("thinking and joining draw no rings; the field is lightest behind the face", () => {
    for (const t of [0, 1.3, 2.9]) {
      expect(ripplesField(0.3, 0.8, t, "thinking", 1, 1)).toBe(ripplesField(0.3, 0.8, t, "quiet", 1, 1));
    }
    expect(ripplesField(0.5, RIPPLE_FACE_V, 0, "quiet", 0, 1)).toBeGreaterThan(ripplesField(0, 0, 0, "quiet", 0, 1));
  });

  test("three motes circle the face, apart from each other and off its middle", () => {
    const motes = ripplesMotes(0, 120, 68);
    expect(motes).toHaveLength(3);
    expect(new Set(motes.map((m) => m.join())).size).toBe(3);
    for (const [x, y] of motes) expect(Math.hypot(x - 60, y - 68 * RIPPLE_FACE_V)).toBeGreaterThan(68 * 0.25);
    expect(ripplesMotes(1, 120, 68)).not.toEqual(motes);
  });

  test("one canvas behind the tile, its mode from the tile's state", () => {
    const { container } = render(
      <CallTile name="Ada" face={<Avatar name="Ada" size="fill" />} backdrop={<CallTileSky state="joining" />} />,
    );
    const sky = container.querySelector(".ac-call-tile__backdrop > .ac-call-sky");
    expect(sky?.getAttribute("data-mode")).toBe("quiet");
    expect(sky?.querySelectorAll("canvas.ac-sky")).toHaveLength(1);
  });
});
