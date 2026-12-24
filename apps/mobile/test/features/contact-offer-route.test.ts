import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SUPPORT_CHAT_ROUTE } from "../../src/features/me/support-chat";

const APP = join(import.meta.dir, "..", "..", "app", "(app)");

// An agent's Contact us button pushes this path: a screen must answer it, wherever its file sits.
test("the support chat's route has its screen", () => {
  const file = `${SUPPORT_CHAT_ROUTE.slice(1)}.tsx`;
  expect(existsSync(join(APP, file)) || existsSync(join(APP, "(main,sheet)", file))).toBe(true);
});
