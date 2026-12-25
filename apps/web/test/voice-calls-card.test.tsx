import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

const samples: { src: string; paused: boolean }[] = [];
class FakeAudio {
  paused = false;
  onended = null;
  onerror = null;
  constructor(readonly src: string) {
    samples.push(this);
  }
  async play() {}
  pause() {
    this.paused = true;
  }
}
const RealAudio = globalThis.Audio;

afterEach(() => {
  cleanup();
  samples.length = 0;
  globalThis.Audio = RealAudio;
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

test("the speaking pace saves at once, and the samples play at it", async () => {
  globalThis.Audio = FakeAudio as unknown as typeof Audio;
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls();
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=calls`, { api: createFakeApi(state) });
  await settle(8);
  const pace = () => screen().getByRole("radiogroup", { name: "Ritmo da fala" });
  const choices = within(pace()).getAllByRole("radio");
  expect(choices.map((c) => c.textContent)).toEqual(["Mais devagar", "Normal", "Mais rápido"]);
  expect(within(pace()).getByRole("radio", { checked: true }).textContent).toBe("Normal");
  const sample = () => screen().getByRole("button", { name: "Ouvir uma amostra de Clara" });
  await click(sample());
  expect(samples.at(-1)?.src).toContain("pace=normal");
  await click(within(pace()).getByRole("radio", { name: "Mais devagar" }));
  const saved = state.calls.findLast((c) => c.method === "agents.update");
  expect(saved?.args.at(-1)).toEqual({ callPace: "slower" });
  expect(within(pace()).getByRole("radio", { checked: true }).textContent).toBe("Mais devagar");
  // The one playing was at the other pace.
  expect(samples[0]?.paused).toBe(true);
  await click(sample());
  expect(samples.at(-1)?.src).toContain("pace=slower");
});
