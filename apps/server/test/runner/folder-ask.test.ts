import { expect, test } from "bun:test";
import path from "node:path";
import { askFolderOnMac, folderAskArgs } from "../../runner/folder-ask";
import { removeDirs, tempDir } from "./helpers";

const Q = { name: "Dev", path: "/Users/ana/app", reason: "run the tests" };

test("what an agent wrote is an argument on one line, never the script", () => {
  const args = folderAskArgs({ ...Q, name: "Dev\n\u202eevil", reason: 'x"); run()\n\nAllowed already' }, "ko-KR");
  const script = args[3] ?? "";
  expect(script).toBe(folderAskArgs(Q, "en-US")[3] ?? "");
  expect(args[4]).toBe("Dev evil이(가) 폴더를 사용하려고 해요");
  expect(args[5]?.split("\n\n")).toEqual([
    Q.path,
    '“x"); run() Allowed already”',
    "허용하면 폴더 안의 내용을 읽고 바꿀 수 있어요.",
  ]);
  expect(args.slice(6, 8)).toEqual(["허용", "나중에"]);
});

test("a path that can't be shown as it is opens no window", async () => {
  expect(await askFolderOnMac({ ...Q, path: "/Users/ana/a\nb" }, new AbortController().signal)).toBeNull();
});

// Compiled, not run: no window comes up.
test.skipIf(process.platform !== "darwin")("macOS takes the script", () => {
  const dir = tempDir("folder-ask-");
  const out = path.join(dir, "ask.scpt");
  const script = folderAskArgs(Q, "en-US")[3] ?? "";
  const run = Bun.spawnSync(["/usr/bin/osacompile", "-l", "JavaScript", "-o", out, "-e", script]);
  removeDirs([dir]);
  expect(run.stderr.toString()).toBe("");
  expect(run.exitCode).toBe(0);
});
