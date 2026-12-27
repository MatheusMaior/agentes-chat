import { expect, test } from "bun:test";
import { fakeMachinesOf } from "../../../web/test/fake-api";
import { ADA_ID, ENG_ID, seedState, show, words } from "../render";

const { QueueWaitRow } = await import("../../src/features/queue/parts");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");

const where = { channelId: ENG_ID, threadId: null };

test("my request in line says its place, and that I go first only at the head of the line", async () => {
  for (const [position, line, first] of [
    [1, "In line · starts soon", true],
    [3, "In line · 3rd", false],
  ] as const) {
    const state = seedState();
    const purpose = { kind: "person" as const, userId: state.me?.user.id ?? "" };
    const turn = { where, people: true, estimatedStartAt: null, after: [] };
    await show(
      <SheetHostProvider>
        <QueueWaitRow channelId={ENG_ID} wait={{ agentId: ADA_ID, runId: "mine" }} />
      </SheetHostProvider>,
      {
        state,
        server: (api) => {
          const machines = fakeMachinesOf.get(api);
          machines?.pair({ id: "m1", name: "Studio", agents: [{ id: ADA_ID, name: "Ada", handle: "ada" }] });
          machines?.setQueue({
            machineId: "m1",
            name: "Studio",
            working: [],
            waiting: [{ ...turn, runId: "mine", agentId: ADA_ID, purpose, position }],
          });
        },
      },
    );
    expect(words()).toContain(line);
    expect({ position, first: words().includes("You go first") }).toEqual({ position, first });
  }
});
