import { afterEach, expect, test } from "bun:test";
import { contrastOf, mixHex } from "@agenteschat/ui/agent/engine";
import { motion, styleOf } from "./native";
import { show } from "./render";

const { CallPages, RingPage } = await import("../src/features/calls/RingPage");
const { fromSurface } = await import("../src/sky/math");
const { ThemeSchemeOverride } = await import("../src/ui/theme");

afterEach(() => {
  motion.less = true;
});

/** The tone right around the caller's face: a sheet's ground, and `CallerSky` at its deepest. */
const GROUND = { light: "#f2f2f7", dark: "#18181b" };

for (const scheme of ["light", "dark"] as const) {
  test(`the rings going out from the caller's face are seen on their sky, in ${scheme}`, async () => {
    motion.less = false;
    for (const color of ["sky", "amber", "violet", "#4b0082"] as const) {
      await show(
        <ThemeSchemeOverride scheme={scheme}>
          <CallPages>
            <RingPage agent color={color} face={() => null} actions={null}>
              {null}
            </RingPage>
          </CallPages>
        </ThemeSchemeOverride>,
      );
      const rings = [...document.body.querySelectorAll("*")]
        .map(styleOf)
        .filter((style) => typeof style.borderColor === "string" && style.transform);
      expect(rings).toHaveLength(2);
      const around = fromSurface(GROUND[scheme], 0.9, color)[3] as string;
      // At the 0.7 they start with: in a test they have already gone out.
      expect(contrastOf(mixHex(around, rings[0]?.borderColor as string, 0.7), around)).toBeGreaterThan(1.8);
    }
  });
}
