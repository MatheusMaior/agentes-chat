import { expect, test } from "bun:test";
import type { ApiClient, VaultKeysImportInput } from "@agenteschat/client";
import { field, phone, press, pressable, Stacked, show, swipeBack, type, words } from "../render";

const { VaultEnvScreen } = await import("../../src/features/vault/VaultEnvScreen");
const { default: ReviewRoute } = await import("../../app/(app)/(main,sheet)/settings/vault-env-review");

const REVIEW = "/settings/vault-env-review";

/** A key pasted for the team's Vault, and its review over the paste. */
async function pasted() {
  const sent: VaultKeysImportInput[] = [];
  await show(<Stacked first={<VaultEnvScreen scope="team" />} screens={{ [REVIEW]: ReviewRoute }} />, {
    server: (api) => {
      api.vault = {
        overview: async () => ({ items: [], connections: [], sources: [], canManageTeam: true }),
        importKeys: async (_org: string, input: VaultKeysImportInput) => {
          sent.push(input);
          return { added: 1, replaced: 0, skipped: 0 };
        },
      } as unknown as NonNullable<ApiClient["vault"]>;
    },
  });
  await type(/paste/, "API_KEY=made-up-value");
  await press("Review");
  return sent;
}

test("pasted keys reach their review, are saved where they were asked for, and the flow closes without asking", async () => {
  const sent = await pasted();
  expect(phone.opened).toEqual([REVIEW]);
  expect(words()).toContain("API_KEY");
  expect(words()).not.toContain("made-up-value");
  await press(/^API_KEY/);
  expect(words()).toContain("made-up-value");
  await press(/^Import|^Save/);
  expect(sent).toMatchObject([{ scope: "team", keys: [{ keyName: "API_KEY", secret: "made-up-value" }] }]);
  expect(phone.opened.at(-1)).toBe("/settings/vault");
  await swipeBack();
  expect(phone.back).toBe(1);
});

test("pasted keys are kept nowhere once their review closes: opened again without them, it starts over", async () => {
  await pasted();
  expect(pressable(/^API_KEY/)).not.toBeNull();
  await swipeBack();
  expect(field(/paste/).value).toBe("API_KEY=made-up-value");
  await show(<ReviewRoute />);
  expect(phone.opened).toEqual(["/settings/vault-env?scope=personal"]);
});
