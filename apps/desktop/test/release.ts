import { afterAll, beforeAll } from "bun:test";

/**
 * The windows ask agentes.chat for a newer version of the app: the tests of a file that calls this stay off the network,
 * with no release yet.
 */
export function noRelease() {
  const real = globalThis.fetch;
  beforeAll(() => {
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = real;
  });
}
