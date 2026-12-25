import { expect, test } from "bun:test";
import { fakeDevicesOf, fakeMachinesOf } from "../../../web/test/fake-api";
import { acmeDevices, acmeState, MAC, SAM } from "../../../web/test/fixtures/devices";
import { ORG_ID, press, pressable, show, words } from "../render";

const { ConnectScreen } = await import("../../src/features/devices/ConnectScreen");

test("connecting Orca on a computer already connected allows commands there, not the steps to connect it again", async () => {
  const state = acmeState();
  await show(<ConnectScreen kind="app" codingApp="orca" />, {
    state,
    server: (api) => {
      const list = acmeDevices();
      for (const d of list.devices) d.commandsAllowed = d.id !== MAC;
      fakeDevicesOf.get(api)?.set(list);
      fakeMachinesOf.get(api)?.pair({
        id: MAC,
        name: "Sam's MacBook Pro",
        os: "darwin",
        accessAllow: true,
        pairedBy: { id: SAM, name: "Sam Rivera" },
        access: { folders: [], tools: { claude: true, codex: true, commands: false } },
      });
    },
  });
  expect(words()).toContain("agents run commands on this computer");
  expect(words()).not.toContain("Waiting for");
  await press("Allow and connect");
  expect(state.calls.find((c) => c.method === "machines.allowTool")?.args).toEqual([ORG_ID, MAC, "commands"]);
  // Another computer is one touch away.
  await press("Connect another computer");
  expect(pressable("Connect another computer")).toBeNull();
  expect(words()).toContain("Waiting for");
});
