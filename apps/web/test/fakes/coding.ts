import type { ApiClient, CodingActivity, CodingFile, CodingStep, CodingTask, CodingWord } from "@agenteschat/client";
import { NOW } from "../fake-api";

const MINUTE = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE).toISOString();

type Row = [kind: CodingStep["kind"], label: string, additions?: number, deletions?: number];
const FIX: Row[] = [
  ["read", "AGENTS.md"],
  ["search", "applyCoupon"],
  ["read", "src/cart/totals.ts"],
  ["read", "src/cart/coupon.ts"],
  ["read", "test/cart-totals.test.ts"],
  ["run", "bun test cart-totals"],
  ["edit", "src/cart/totals.ts", 12, 5],
  ["edit", "src/cart/coupon.ts", 4, 0],
  ["run", "bun test cart-totals"],
  ["edit", "test/cart-totals.test.ts", 31, 0],
  ["run", "bun test cart-totals"],
  ["run", "bun run typecheck"],
];

const step = (position: number, [kind, label, additions = 0, deletions = 0]: Row, minutes: number): CodingStep => ({
  position,
  kind,
  status: "done",
  label,
  change: kind === "edit" ? "edit" : null,
  additions,
  deletions,
  body: null,
  at: at(minutes),
});
const said = (position: number, body: string, minutes: number): CodingStep => ({
  ...step(position, ["say", ""], minutes),
  body,
});

/** One sitting of 12 minutes: what it read, ran and changed, then its words. */
export function fixSteps(words?: string): CodingStep[] {
  const steps = FIX.map((row, i) => step(i + 1, row, 12 - i));
  return words ? [...steps, said(steps.length + 1, words, 0.5)] : steps;
}

/** Work that took days: three of them, with hundreds of steps and someone asking for more in between. */
export function daysOfSteps(): { steps: CodingStep[]; words: CodingWord[] } {
  const steps: CodingStep[] = [];
  const days: [ago: number, turns: number, words: string][] = [
    [3, 9, "The old checkout is split in three parts. Prices and stock have their own tests now."],
    [1, 14, "Every page reads from the new cart. The old one stays behind a switch until the numbers match."],
    [0, 4, "The totals match on all 1,204 orders from last month, so I removed the old cart."],
  ];
  for (const [ago, turns, words] of days)
    for (let turn = 0; turn < turns; turn++) {
      const from = ago * 1440 + (turns - turn) * 14;
      FIX.forEach((row, i) => {
        steps.push(step(steps.length + 1, row, from - i));
      });
      if (turn === turns - 1) steps.push(said(steps.length + 1, words, from - 13));
    }
  return {
    steps,
    words: [
      {
        id: "w1",
        userId: "me",
        text: "Move the pages to the new cart next, one at a time.",
        at: at(1440 + 14 * 14 + 2),
      },
      {
        id: "w2",
        userId: "me",
        text: "Compare the totals with last month's orders before removing the old one.",
        at: at(60),
      },
    ],
  };
}

export const FIXED_FILES: CodingFile[] = [
  { path: "test/cart-totals.test.ts", change: "edit", additions: 31, deletions: 0 },
  { path: "src/cart/totals.ts", change: "edit", additions: 12, deletions: 5 },
  { path: "src/cart/coupon.ts", change: "edit", additions: 4, deletions: 0 },
];
export const MANY_FILES: CodingFile[] = [
  { path: "src/checkout/cart/totals.ts", change: "create", additions: 412, deletions: 0 },
  { path: "src/checkout/legacy-cart.ts", change: "delete", additions: 0, deletions: 386 },
  {
    path: "src/checkout/cart/discounts-with-multiple-coupons-and-free-shipping.ts",
    change: "create",
    additions: 208,
    deletions: 0,
  },
  { path: "test/checkout/orders-from-last-month.test.ts", change: "create", additions: 164, deletions: 0 },
  { path: "src/pages/cart.tsx", change: "edit", additions: 58, deletions: 91 },
  { path: "src/pages/checkout.tsx", change: "edit", additions: 47, deletions: 62 },
  ...Array.from({ length: 18 }, (_, i) => ({
    path: `src/pages/account/order-${i + 1}.tsx`,
    change: "edit" as const,
    additions: 9,
    deletions: 4,
  })),
];

const PATCH = `@@ -14,12 +14,16 @@ export function totals(cart: Cart) {
   const items = cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
-  const discount = cart.coupon ? couponValue(cart.coupon, items) : cart.discount;
-  const shipping = cart.shipping;
+  // Without a coupon there is no discount left to keep.
+  const discount = cart.coupon ? couponValue(cart.coupon, items) : 0;
+  const shipping = items - discount >= FREE_SHIPPING_FROM ? 0 : shippingFor(cart.address);
   return {
     items,
     discount,
     shipping,
-    total: cart.total,
+    total: Math.max(0, items - discount) + shipping,
   };
 }
@@ -48,3 +52,6 @@ export function removeCoupon(cart: Cart): Cart {
-  return { ...cart, coupon: null };
+  const next = { ...cart, coupon: null };
+  return { ...next, ...totals(next) };
 }`;

export interface FakeSession {
  task: CodingTask;
  steps?: CodingStep[];
  words?: CodingWord[];
  files?: CodingFile[];
}

/** Gives the fake server these sessions, with their steps, files and code. */
export function withSessions(api: ApiClient, sessions: FakeSession[]) {
  const read = (id: string) => {
    const row = sessions.find((s) => s.task.id === id);
    if (!row) throw new Error(`No coding session ${id}`);
    return row;
  };
  api.code.task = async (_, id) => read(id).task;
  api.code.activity = async (_, id, after) => {
    const { task, steps = [], words = [] } = read(id);
    const next: CodingActivity = {
      steps: steps.filter((s) => s.position > (after ?? 0)),
      words,
      after: steps.at(-1)?.position ?? 0,
      behind: false,
      state: task.state,
    };
    return next;
  };
  api.code.sessionFiles = async (_, id) => {
    const { task, files = [] } = read(id);
    return { files, total: files.length, from: task.prUrl ? "pull" : "edits" };
  };
  api.code.sessionDiff = async (_, _id, path) => ({ path, patch: PATCH, partial: false });
}
