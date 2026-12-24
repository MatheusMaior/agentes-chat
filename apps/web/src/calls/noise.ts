// The phone's typecheck reaches this file through the web screens its pictures draw: it names Vite's `?url` itself.
/// <reference types="vite/client" />
import { loadRnnoise, RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import wasm from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import simd from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import worklet from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";

/**
 * Strong noise suppression (`NoiseSuppression` "strong"): the microphone through RNNoise, the open speech model most
 * call apps run in the browser, in an audio worklet. Loaded only when a person picks it.
 */

export interface NoiseFilter {
  /** What goes out to the call: the microphone, filtered. */
  track: MediaStreamTrack;
  stop(): void;
}

let binary: Promise<ArrayBuffer> | null = null;

/** `raw` filtered by RNNoise. Muting `raw` (`enabled`) mutes what goes out too. */
export async function startNoiseFilter(raw: MediaStreamTrack): Promise<NoiseFilter> {
  binary ??= loadRnnoise({ url: wasm, simdUrl: simd }).catch((error) => {
    binary = null;
    throw error;
  });
  // The model works on 48 kHz audio only.
  const ctx = new AudioContext({ sampleRate: 48_000 });
  try {
    const [wasmBinary] = await Promise.all([binary, ctx.audioWorklet.addModule(worklet)]);
    const node = new RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary });
    const out = ctx.createMediaStreamDestination();
    ctx
      .createMediaStreamSource(new MediaStream([raw]))
      .connect(node)
      .connect(out);
    // A context made outside a press may start suspended, and a suspended one sends silence: never send that.
    await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
    const track = out.stream.getAudioTracks()[0];
    if (!track || ctx.state !== "running") throw new Error("the filter can't run here");
    return {
      track,
      stop() {
        track.stop();
        node.destroy();
        void ctx.close().catch(() => {});
      },
    };
  } catch (error) {
    void ctx.close().catch(() => {});
    throw error;
  }
}
