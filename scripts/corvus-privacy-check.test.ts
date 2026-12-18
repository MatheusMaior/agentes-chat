import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { scanPrivacyViolations, scanUnifiedDiff } from "./corvus-privacy-check";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("catches forbidden hashed words across camelCase, snake_case, paths, domains, IPs, and #taskN tags", () => {
  const hashes = new Set([sha("secretbrand"), sha("198.51.100.42")]);

  expect(scanPrivacyViolations("export function slotsSecretbrand() {}", "src/a.ts", hashes)).toEqual([
    "src/a.ts:1: contains a forbidden private identifier",
  ]);
  expect(scanPrivacyViolations("const url = 'https://api.secretbrand.com.br/hooks';", "src/b.ts", hashes)).toEqual([
    "src/b.ts:1: contains a forbidden private identifier",
  ]);
  expect(scanPrivacyViolations("const host = '198.51.100.42';", "src/c.ts", hashes)).toEqual([
    "src/c.ts:1: contains a forbidden private identifier",
  ]);
  const sampleTaskRef = ["#task", "9999"].join("");
  expect(scanPrivacyViolations(`fix(engine): calibrated limits (${sampleTaskRef})`, "commit:abc123", hashes)).toEqual([
    "commit:abc123:1: references internal #taskN identifier",
  ]);
  expect(scanPrivacyViolations("export const brand = 'Corvus ERP';", "src/corvus.ts", hashes)).toEqual([]);
});

test("scanUnifiedDiff checks added lines and target paths while ignoring removed upstream lines", () => {
  const hashes = new Set([sha("secretbrand")]);
  const cleanRemovalDiff = [
    "diff --git a/SELF_HOSTING.md b/SELF_HOSTING.md",
    "--- a/SELF_HOSTING.md",
    "+++ b/SELF_HOSTING.md",
    "@@ -10,1 +10,1 @@",
    "-Old sample mentioning Secretbrand surname",
    "+Updated sample mentioning Corvus ERP",
  ].join("\n");
  expect(scanUnifiedDiff(cleanRemovalDiff, hashes)).toEqual([]);

  const leakedAdditionDiff = [
    "diff --git a/packages/engine/src/corvus.ts b/packages/engine/src/corvus.ts",
    "--- a/packages/engine/src/corvus.ts",
    "+++ b/packages/engine/src/corvus.ts",
    "@@ -4,0 +5,2 @@",
    "+// clean comment",
    "+const dir = '/opt/secretbrand/state.json';",
  ].join("\n");
  expect(scanUnifiedDiff(leakedAdditionDiff, hashes)).toEqual([
    "packages/engine/src/corvus.ts:6: contains a forbidden private identifier",
  ]);
});
