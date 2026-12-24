import { expect, test } from "bun:test";
import { hermesConfig } from "@agenteschat/client/lib/app-clients";
import { phone, press, show } from "../render";

const { NewAgentImportScreen } = await import("../../src/features/agents/NewAgentScreen");

test("an AI app's steps: what goes into it shows whole, can be selected, and is copied from under its step", async () => {
  let server = "";
  await show(<NewAgentImportScreen />, {
    server: (api) => {
      const { list } = api.apps;
      api.apps.list = async (...args) => {
        const apps = await list(...args);
        server = apps.serverUrl;
        return apps;
      };
    },
  });
  const copyAll = async () => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[role="button"]')];
    for (const b of buttons) if (b.textContent === "Copy") await press(b);
  };
  await press(/^Hermes/);
  await copyAll();
  expect(phone.copied).toEqual([
    hermesConfig(server),
    "hermes mcp login agentes",
    "/reload-mcp",
    expect.stringContaining(`(${server})`),
  ]);
  // Where the clipboard fails, the words themselves are what a person takes.
  const selectable = [...document.querySelectorAll("[data-selectable]")].map((e) => e.textContent ?? "");
  expect(phone.copied).toEqual(selectable);

  // An app that asks for this server's address gets it alone.
  await press(/^Another app/);
  await copyAll();
  expect(phone.copied).toContain(server);
});
