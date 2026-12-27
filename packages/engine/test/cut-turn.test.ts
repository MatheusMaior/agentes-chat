import { expect, test } from "bun:test";
import { unansweredCalls } from "../src/cut-turn";

test("a call the crash left open is past once the turn was sent on: nothing waits for its result", () => {
  const at = new Date();
  const call = { kind: "tool_call", data: { toolUseId: "c-1", name: "send_mail" }, at };
  const sentOn = { kind: "error", data: { reason: "brain_interrupted", resumed: true }, at };

  expect(unansweredCalls([call], true)).toMatchObject([{ name: "send_mail", passed: false }]);
  expect(unansweredCalls([sentOn, call], true)).toMatchObject([{ name: "send_mail", passed: true }]);
});
