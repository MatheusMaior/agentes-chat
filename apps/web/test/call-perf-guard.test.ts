import { expect, test } from "bun:test";
import { cssText, files, read } from "./ratchet";

// The call's state changes many times a second (who speaks, faces, captions): a component that takes all of it draws
// again on every change, whatever it shows. Each takes what it shows, by value.
test("no component subscribes to the whole call state", () => {
  const whole = /useCallState\(\(\s*(\w+)\s*\)\s*=>\s*\1\s*\)/;
  const offenders = files("apps/web/src/**/*.{ts,tsx}").filter((path) => whole.test(read(path)));
  expect(offenders).toEqual([]);
});

// A blurred plate over a moving canvas is blurred again on every frame, and a call has a few on every tile.
test("the plates over call tiles blur nothing behind them", () => {
  const css = cssText("packages/ui/src/styles/components.css");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, sel]) =>
    /\.ac-call-(tile__(name|chip|actions)|plate)\b/.test(sel ?? ""),
  );
  expect(rules.length).toBeGreaterThan(0);
  expect(rules.filter(([, , body]) => /backdrop-filter/.test(body ?? "")).map(([, sel]) => sel?.trim())).toEqual([]);
});
