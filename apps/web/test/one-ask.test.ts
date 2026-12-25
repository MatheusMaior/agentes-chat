import { expect, test } from "bun:test";
import { oneAsk } from "@/lib/one-ask";

test("calls made while an ask runs start one more when it ends, also after a failure", async () => {
  const running: PromiseWithResolvers<void>[] = [];
  const ask = oneAsk(() => {
    const next = Promise.withResolvers<void>();
    running.push(next);
    return next.promise;
  });
  ask();
  ask();
  ask();
  expect(running).toHaveLength(1);
  running[0]?.resolve();
  await Bun.sleep(0);
  expect(running).toHaveLength(2);
  ask();
  running[1]?.reject(new Error("503"));
  await Bun.sleep(0);
  expect(running).toHaveLength(3);
  running[2]?.resolve();
  await Bun.sleep(0);
  expect(running).toHaveLength(3);
  ask();
  expect(running).toHaveLength(4);
});
