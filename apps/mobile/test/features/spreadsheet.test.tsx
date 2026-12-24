import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { closeAllLiveRooms } from "@agenteschat/client";
import type { FakeLiveServer } from "@agenteschat/client/live/testing";
import { initLiveDoc, SYSTEM } from "@agenteschat/live";
import { addSheet, getCell, sheetIds, sheetLocale, sheetName, sheetSize } from "@agenteschat/live/spreadsheet";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeLiveOf } from "../../../web/test/fake-api";
import { disk } from "../disk";
import { longPresses } from "../native";
import { phone, press, settle, show, until, words } from "../render";

const { SpreadsheetScreen } = await import("../../src/features/live-files/spreadsheet/SpreadsheetScreen");
const { commitCell } = await import("../../src/features/live-files/spreadsheet/edit");

let socketTo: (url: string) => unknown = () => null;
const { WebSocket } = globalThis;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return socketTo(url);
} as never;
afterAll(() => {
  globalThis.WebSocket = WebSocket;
});
beforeEach(() => disk.clear());
afterEach(closeAllLiveRooms);

const FILE = "sheet-1";
/** The file's sheets as the server has them, which is what everyone else gets: a line for each, then one a row. */
let theirs: () => string[];
/** Opens a file of two sheets, the first with three rows of prices. */
async function open() {
  await show(<SpreadsheetScreen id={FILE} />, {
    server: (api) => {
      const server = fakeLiveOf.get(api)?.server as FakeLiveServer;
      server.addFile(FILE, {
        kind: "spreadsheet",
        init: (doc) => {
          initLiveDoc(doc, "spreadsheet", { sheetName: "Prices" });
          const [sheet = ""] = doc.getArray<string>("sheetOrder").toArray();
          for (const [row, line] of PRICES.entries())
            for (const [col, text] of line.split(" ").entries())
              commitCell(doc, { sheet, row, col }, text, sheetLocale("en"));
          addSheet(doc, "Costs", SYSTEM);
        },
      });
      socketTo = server.socketFactory();
      theirs = () => {
        const { doc } = server.file(FILE);
        return sheetIds(doc).flatMap((id) => {
          const { rows, cols } = sheetSize(doc, id);
          const lines = Array.from({ length: 6 }, (_, row) =>
            Array.from({ length: 6 }, (_, col) => getCell(doc, id, row, col)?.v ?? "-")
              .join(" ")
              .replace(/( ?-)+$/, ""),
          );
          return [`${sheetName(doc, id)} ${rows}x${cols}`, ...lines.slice(0, lines.findLastIndex(Boolean) + 1)];
        });
      };
    },
  });
  await until(() => expect(words()).toContain("A1"));
}
/** Holds the first cell: its menu opens. */
async function holdCell() {
  const [hold] = [...document.querySelectorAll("[data-gesture]")].flatMap((el) => longPresses.get(el) ?? []);
  await act(async () => hold?.onActivate({ x: 60, y: 30 }));
  await settle();
}
const inMenu = async (name: string) => {
  await holdCell();
  await press(name);
};
const inBar = async (name: string) => {
  await press("More options");
  await press(name);
};

/** The first sheet as the file opens, and what is around it. */
const PRICES = ["Jam 2", "Tea 4", "Fig 3"];
const PLAIN = "Prices 100x26";
const COSTS = "Costs 100x26";

test.each([
  ["Paste", inMenu, [PLAIN, "Bread 2", "Tea 4", "Fig 3", COSTS]],
  ["Clear", inMenu, [PLAIN, "- 2", "Tea 4", "Fig 3", COSTS]],
  ["Insert a row above", inMenu, ["Prices 101x26", "", ...PRICES, COSTS]],
  ["Insert a row below", inMenu, ["Prices 101x26", "Jam 2", "", "Tea 4", "Fig 3", COSTS]],
  ["Insert a column to the left", inMenu, ["Prices 100x27", "- Jam 2", "- Tea 4", "- Fig 3", COSTS]],
  ["Insert a column to the right", inMenu, ["Prices 100x27", "Jam - 2", "Tea - 4", "Fig - 3", COSTS]],
  ["Sort A to Z", inMenu, [PLAIN, "Fig 3", "Jam 2", "Tea 4", COSTS]],
  ["Sort Z to A", inMenu, [PLAIN, "Tea 4", "Jam 2", "Fig 3", COSTS]],
  ["Delete the row", inMenu, ["Prices 99x26", "Tea 4", "Fig 3", COSTS]],
  ["Delete the column", inMenu, ["Prices 100x25", "2", "4", "3", COSTS]],
  ["New sheet", inBar, [PLAIN, ...PRICES, COSTS, "Sheet 3 100x26"]],
  ["Duplicate sheet", inBar, [PLAIN, ...PRICES, "Prices (copy) 100x26", ...PRICES, COSTS]],
  ["Delete sheet", inBar, [COSTS]],
])("%s in a live spreadsheet reaches everyone, and Undo takes it back", async (name, choose, after) => {
  await open();
  const before = [PLAIN, ...PRICES, COSTS];
  expect(theirs()).toEqual(before);
  phone.copied.push("Bread");
  await choose(name);
  if (name === "Delete sheet") await press("Delete sheet");
  await until(() => expect(theirs()).toEqual(after));
  await inBar("Undo");
  await until(() => expect(theirs()).toEqual(before));
});
