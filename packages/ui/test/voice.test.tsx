import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { VoicePlayer, type VoicePlayerProps } from "../src/components/VoicePlayer";
import { steadyClock } from "../src/components/voice-bars";
import { peaksOf } from "../src/components/voice-recorder";
import { drawVoiceWave, waveAt } from "../src/components/voice-wave";

const realAudio = globalThis.Audio;
afterEach(() => {
  cleanup();
  globalThis.Audio = realAudio;
});

/** The media elements the player makes; `fail()` is a load that went wrong (a 503, a dropped connection). */
function fakeAudio(play: () => Promise<void> = () => Promise.resolve()) {
  const made: { src: string; fail: () => void; el: FakeAudio; rates: number[] }[] = [];
  class FakeAudio extends EventTarget {
    currentTime = 0;
    duration = 12;
    paused = true;
    #rate = 1;
    onerror: (() => void) | null = null;
    constructor(readonly src: string) {
      super();
      made.push({ src, fail: () => this.onerror?.(), el: this, rates: [] });
    }
    get playbackRate() {
      return this.#rate;
    }
    set playbackRate(rate: number) {
      this.#rate = rate;
      made.find((m) => m.el === this)?.rates.push(rate);
    }
    play() {
      this.paused = false;
      this.dispatchEvent(new Event("play"));
      return play();
    }
    pause() {
      if (this.paused) return;
      this.paused = true;
      this.dispatchEvent(new Event("pause"));
    }
  }
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  return made;
}

const labels: VoicePlayerProps["labels"] = {
  play: "Ouvir",
  pause: "Pausar",
  seek: "Posição",
  speed: (s) => `Velocidade ${s}`,
  expired: "Áudio expirado",
  cantPlay: "Não deu para tocar o áudio.",
  retry: "Tentar de novo",
  more: "Ver mais",
  less: "Mostrar menos",
};
const player = (props: Partial<VoicePlayerProps> = {}) =>
  render(<VoicePlayer src="/a" peaks={[0.2, 0.8]} durationMs={12_000} labels={labels} {...props} />);

describe("VoicePlayer", () => {
  test("words that fit their fold show whole, with nothing to open them", () => {
    player({ words: "as palavras\nem duas linhas" });
    const bar = document.querySelector(".ac-voice__bar");
    const words = document.querySelector(".ac-voice__words");
    expect(words?.textContent).toBe("as palavras\nem duas linhas");
    expect(bar?.nextElementSibling).toBe(words?.parentElement ?? null);
    expect(words?.parentElement?.className).toBe("ac-voice__said");
    // Play and speed are the player's only keys: the words aren't one.
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Ouvir", "Velocidade 1"]);
  });

  test("words longer than their fold: its first lines fading out, a chevron at their right opens the rest and folds it again", () => {
    // happy-dom lays nothing out: the fold's box is shorter than what it holds, as three lines of a long take are.
    const proto = HTMLElement.prototype;
    const was = ["scrollHeight", "clientHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const);
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 132 });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 66 });
    try {
      player({ words: "um áudio comprido" });
      const words = document.querySelector(".ac-voice__words") as HTMLElement;
      expect(words.hasAttribute("data-open")).toBe(false);
      expect(words.parentElement?.hasAttribute("data-cut")).toBe(true);
      const more = screen.getByRole("button", { name: "Ver mais" });
      expect(more.getAttribute("aria-expanded")).toBe("false");
      // One chevron, no words beside it, after the words on their line.
      expect(more.textContent).toBe("");
      expect(more.previousElementSibling).toBe(words);
      fireEvent.click(more);
      expect(words.hasAttribute("data-open")).toBe(true);
      const less = screen.getByRole("button", { name: "Mostrar menos" });
      expect(less.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(less);
      expect(words.hasAttribute("data-open")).toBe(false);
      expect(screen.getByRole("button", { name: "Ver mais" })).toBeTruthy();
    } finally {
      for (const [k, d] of was) {
        if (d) Object.defineProperty(proto, k, d);
        else Reflect.deleteProperty(proto, k);
      }
    }
  });

  test("words that grow past their fold after the first show get Ver mais", () => {
    const proto = HTMLElement.prototype;
    const was = ["scrollHeight", "clientHeight"].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)] as const);
    let scroll = 66;
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => scroll });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 66 });
    try {
      const props = { src: "/a", peaks: [0.2, 0.8], durationMs: 12_000, labels };
      const { rerender } = render(<VoicePlayer {...props} words="curto" />);
      expect(screen.queryByRole("button", { name: "Ver mais" })).toBeNull();
      scroll = 132;
      rerender(<VoicePlayer {...props} words="curto, e agora bem mais comprido" />);
      expect(screen.getByRole("button", { name: "Ver mais" })).toBeTruthy();
    } finally {
      for (const [k, d] of was) {
        if (d) Object.defineProperty(proto, k, d);
        else Reflect.deleteProperty(proto, k);
      }
    }
  });

  test("no words, no line for them", () => {
    player({ words: null });
    expect(document.querySelector(".ac-voice__words")).toBeNull();
    player({ words: "  " });
    expect(document.querySelector(".ac-voice__words")).toBeNull();
  });

  test("expired: no play, no seek, says so, and its words still read", () => {
    player({ expired: true, words: "as palavras" });
    expect(screen.queryByRole("button", { name: "Ouvir" })).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(document.body.textContent).toContain("Áudio expirado");
    expect(document.querySelector(".ac-voice__words")?.textContent).toBe("as palavras");
  });

  test("in its message's bubble the bubble is its card: no card of its own", () => {
    // Inside a bubble's padding, as in a chat: the player reaches into it (`--voice-out`) to fill the bubble.
    const { container } = render(
      <div style={{ paddingInline: 14 }}>
        <VoicePlayer src="/a" peaks={[0.2, 0.8]} durationMs={12_000} labels={labels} bubble words="as palavras" />
      </div>,
    );
    expect(container.querySelector(".ac-voice.ac-voice--bubble")).not.toBeNull();
    expect(container.querySelector(".ac-msgcard")).toBeNull();
    expect(container.querySelector(".ac-voice__words")?.textContent).toBe("as palavras");
    const { container: card } = player({ words: "as palavras" });
    expect(card.querySelector(".ac-voice__card.ac-msgcard")).not.toBeNull();
  });

  test("one that didn't load says so, and trying again loads it anew", async () => {
    const made = fakeAudio();
    player({ isGone: async () => false });
    fireEvent.click(screen.getByRole("button", { name: "Ouvir" }));
    await act(async () => made[0]?.fail());
    expect((await screen.findByRole("alert")).textContent).toContain("Não deu para tocar o áudio.");
    expect(screen.getByRole("button", { name: "Ouvir" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    // A new element: a new request, not the failed one again.
    expect(made.map((a) => a.src)).toEqual(["/a", "/a"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Pausar" })).toBeTruthy();
  });

  test("a pause before it started isn't a failure", async () => {
    fakeAudio(() => Promise.reject(Object.assign(new Error("interrupted"), { name: "AbortError" })));
    player({ isGone: async () => false });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Ouvir" })));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a speed its caller keeps: every player shows the new one, and the one playing takes it without starting over", async () => {
    const made = fakeAudio();
    function Two() {
      const [speed, setSpeed] = useState(1);
      return (
        <>
          <VoicePlayer src="/a" peaks={[0.2]} durationMs={12_000} labels={labels} speed={speed} onSpeed={setSpeed} />
          <VoicePlayer src="/b" peaks={[0.2]} durationMs={12_000} labels={labels} speed={speed} onSpeed={setSpeed} />
        </>
      );
    }
    render(<Two />);
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Ouvir" })[0] as HTMLElement));
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Velocidade 1" })[1] as HTMLElement));
    expect(screen.getAllByRole("button", { name: "Velocidade 1.5" }).map((b) => b.textContent)).toEqual([
      "1.5×",
      "1.5×",
    ]);
    expect(made.map((a) => [a.src, a.el.playbackRate])).toEqual([["/a", 1.5]]);
    // Set once for the new speed, never again for the same one, and the place stays.
    expect(made[0]?.rates).toEqual([1.5]);
    expect(screen.getByRole("button", { name: "Pausar" })).toBeTruthy();
  });

  test("every copy of one sound on screen is one player: a copy opened while it plays (its thread) shows it playing where it is", async () => {
    const made = fakeAudio();
    function Copies({ thread }: { thread: boolean }) {
      return (
        <>
          <VoicePlayer src="/same" peaks={[0.2]} durationMs={12_000} labels={labels} speed={1} />
          {thread && <VoicePlayer src="/same" peaks={[0.2]} durationMs={12_000} labels={labels} speed={1} />}
        </>
      );
    }
    const view = render(<Copies thread={false} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Ouvir" })));
    const sound = made[0]?.el as unknown as HTMLAudioElement;
    sound.currentTime = 6;
    view.rerender(<Copies thread />);
    await act(() => new Promise((r) => requestAnimationFrame(r)));
    expect(made).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Pausar" })).toHaveLength(2);
    const sliders = screen.getAllByRole("slider");
    expect(sliders.map((s) => s.getAttribute("aria-valuenow"))).toEqual(["6", "6"]);
    // Paused from the thread's copy: both stop, at the same place.
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Pausar" })[1] as HTMLElement));
    expect(sound.paused).toBe(true);
    expect(screen.getAllByRole("button", { name: "Ouvir" })).toHaveLength(2);
    // Played again from it and the thread closed: the channel's copy goes on.
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Ouvir" })[1] as HTMLElement));
    view.rerender(<Copies thread={false} />);
    expect(sound.paused).toBe(false);
    expect(screen.getByRole("button", { name: "Pausar" })).toBeTruthy();
    // The last copy gone: nothing plays with no way to stop it.
    view.unmount();
    expect(sound.paused).toBe(true);
  });

  test("a failed sound says so on every copy, and the next press asks anew", async () => {
    const made = fakeAudio();
    render(
      <>
        <VoicePlayer src="/x" peaks={[0.2]} durationMs={12_000} labels={labels} isGone={async () => false} />
        <VoicePlayer src="/x" peaks={[0.2]} durationMs={12_000} labels={labels} isGone={async () => false} />
      </>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Ouvir" })[0] as HTMLElement);
    await act(async () => made[0]?.fail());
    expect(await screen.findAllByRole("alert")).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Tentar de novo" })[1] as HTMLElement);
    expect(made.map((a) => a.src)).toEqual(["/x", "/x"]);
  });

  test("with no speed from its caller it keeps its own", () => {
    player();
    fireEvent.click(screen.getByRole("button", { name: "Velocidade 1" }));
    expect(screen.getByRole("button", { name: "Velocidade 1.5" }).textContent).toBe("1.5×");
  });
});

describe("peaksOf", () => {
  test("at most 48 bars, scaled to the loudest", () => {
    const peaks = peaksOf(Array.from({ length: 500 }, (_, i) => (i % 100) / 200));
    expect(peaks.length).toBe(48);
    expect(Math.max(...peaks)).toBe(1);
  });
  test("a short recording keeps what it has", () => {
    expect(peaksOf([0.1, 0.2]).length).toBe(2);
    expect(peaksOf([])).toEqual([]);
  });
});

describe("the wave's handle", () => {
  /** A canvas `width` wide whose context keeps what was drawn: each bar's left edge, width and fill, each dot. */
  function drawn(width: number, progress: number) {
    const bars: { x: number; w: number; fill: string }[] = [];
    const dots: { x: number; r: number }[] = [];
    const g = {
      fillStyle: "",
      setTransform() {},
      clearRect() {},
      beginPath() {},
      fill() {},
      roundRect(x: number, _y: number, w: number) {
        bars.push({ x, w, fill: g.fillStyle });
      },
      arc(x: number, _y: number, r: number) {
        dots.push({ x, r });
      },
    };
    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "clientWidth", { value: width });
    Object.defineProperty(canvas, "clientHeight", { value: 30 });
    canvas.getContext = (() => g) as unknown as HTMLCanvasElement["getContext"];
    canvas.getBoundingClientRect = () => ({ left: 100, width }) as DOMRect;
    // The played and unplayed tones come from the canvas's style, which this DOM doesn't cascade.
    const style = spyOn(globalThis, "getComputedStyle").mockImplementation(
      () => ({ color: "", getPropertyValue: (p: string) => (p === "--voice-on" ? "#111" : "#999") }) as never,
    );
    try {
      drawVoiceWave(canvas, [0.2, 0.9, 0.5, 0.7], { progress, handle: true });
    } finally {
      style.mockRestore();
    }
    return { canvas, bars, dots };
  }

  test("the handle rides on the bars: its middle on the first bar's at 0:00, the middle bar's halfway, the last bar's at the end", () => {
    // Every width the bars leave 0 to 4px over on, and the players' own.
    for (const width of [200, 201, 202, 203, 204, 263, 276, 401]) {
      const start = drawn(width, 0);
      const end = drawn(width, 1);
      const first = start.bars[0] as { x: number; w: number };
      const last = end.bars.at(-1) as { x: number; w: number };
      const [atStart] = start.dots as [{ x: number; r: number }];
      const [atEnd] = end.dots as [{ x: number; r: number }];
      expect(atStart.x).toBe(first.x + first.w / 2);
      expect(atEnd.x).toBe(last.x + last.w / 2);
      // Whole at both ends, the bars centred on whole pixels with the same room at both ends.
      expect(atStart.x - atStart.r).toBeGreaterThanOrEqual(0);
      expect(atEnd.x + atEnd.r).toBeLessThanOrEqual(width);
      expect(Number.isInteger(first.x)).toBe(true);
      expect(Math.abs(first.x - (width - last.x - last.w))).toBeLessThanOrEqual(1);
      // Nothing is played at 0:00, all of it at the end.
      expect(new Set(start.bars.map((b) => b.fill)).size).toBe(1);
      expect(new Set(end.bars.map((b) => b.fill)).size).toBe(1);
      expect(start.bars[0]?.fill).not.toBe(end.bars[0]?.fill);
      // Halfway: the middle of the first and last bars' middles.
      const [half] = drawn(width, 0.5).dots as [{ x: number; r: number }];
      expect(half.x).toBeCloseTo((atStart.x + atEnd.x) / 2, 9);
      // A press on the handle's middle keeps it there, and past the ends holds at 0 and 1.
      expect(waveAt(start.canvas, 100 + atStart.x)).toBe(0);
      expect(waveAt(start.canvas, 100 + half.x)).toBeCloseTo(0.5, 9);
      expect(waveAt(end.canvas, 100 + atEnd.x)).toBeCloseTo(1, 9);
      expect([waveAt(start.canvas, 100), waveAt(end.canvas, 100 + width)]).toEqual([0, 1]);
    }
  });

  test("on the way, the handle's middle is where played bars end, and a press there keeps it there", () => {
    for (const progress of [0.1, 0.5, 0.9]) {
      const { canvas, bars, dots } = drawn(263, progress);
      const dot = dots[0] as { x: number };
      const played = bars.filter((b) => b.fill === bars[0]?.fill);
      const rest = bars.slice(played.length);
      expect((played.at(-1)?.x ?? 0) + 1.5).toBeLessThanOrEqual(dot.x);
      expect((rest[0]?.x ?? 0) + 1.5).toBeGreaterThan(dot.x);
      expect(waveAt(canvas, 100 + dot.x)).toBeCloseTo(progress, 9);
    }
  });
});

test("the clock keeps the width of the sound's length while it counts: 0:00 of a 10:17 clip is as wide as 10:17", () => {
  fakeAudio();
  player({ durationMs: 617_000 });
  const clock = () => document.querySelector(".ac-voice__time")?.textContent;
  expect(clock()).toBe("10:17");
  fireEvent.click(screen.getByRole("button", { name: "Ouvir" }));
  // A figure space, as wide as a tabular digit, stands for the digit 0:00 lacks.
  expect(clock()).toBe(" 0:00");
  cleanup();
  player({ durationMs: 9_000 });
  expect(clock()).toBe("0:09");
});

test("an hour-long clock pads a colon with a punctuation space, a digit with a figure space", () => {
  expect(steadyClock("59:59", "1:00:00")).toBe("\u2007\u200859:59");
  expect(steadyClock("0:05", "1:00:00")).toBe("\u2007\u2008\u20070:05");
  expect(steadyClock("1:00:00", "1:00:00")).toBe("1:00:00");
});
