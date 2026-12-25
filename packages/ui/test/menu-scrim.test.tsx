import { expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupDom } from "../testing/dom";

setupDom();

import { act, fireEvent, render, within } from "@testing-library/react";
import { Button, Menu, MenuItem, Select } from "../src";

const body = () => within(document.body);
const press = async (el: Element, key: string) => {
  await act(async () => fireEvent.keyDown(el, { key }));
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const scrim = () => document.querySelector(".ac-menu__scrim");

test("an open menu or select has a sheet over the page and under it, gone once closed", async () => {
  render(
    <>
      <Menu trigger={<Button>More</Button>}>
        <MenuItem>Rename</MenuItem>
      </Menu>
      <Select aria-label="Role" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Admin" }]} />
    </>,
  );
  for (const [opener, list] of [
    [body().getByRole("button", { name: "More" }), "menu"],
    [body().getByRole("combobox", { name: "Role" }), "listbox"],
  ] as const) {
    expect(scrim()).toBeNull();
    await press(opener, "Enter");
    const open = body().getByRole(list);
    // Before it in the body: on one layer, what comes later is on top.
    expect(scrim()?.compareDocumentPosition(open)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press(open, "Escape");
    expect(body().queryByRole(list)).toBeNull();
  }
  expect(scrim()).toBeNull();
});

test("a press on the sheet closes the menu inside a bar that stops presses, and never presses the row that holds it", async () => {
  const pressed = mock();
  render(
    // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a row pressed as a whole
    <div onPointerDown={(e) => e.stopPropagation()} onClick={pressed}>
      <Menu trigger={<Button>Shapes</Button>}>
        <MenuItem>Circle</MenuItem>
      </Menu>
    </div>,
  );
  await press(body().getByRole("button", { name: "Shapes" }), "Enter");
  const sheet = scrim() as Element;
  await act(async () => {
    fireEvent.click(sheet);
    fireEvent.pointerDown(sheet, { button: 0, pointerType: "mouse" });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
  expect(body().queryByRole("menu")).toBeNull();
  expect(pressed).not.toHaveBeenCalled();
});

test("a finger's press that closes a list keeps the sheet until its click, or until the finger is gone without one", async () => {
  render(<Select aria-label="Team" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Core" }]} />);
  for (const [end, wait] of [
    [(sheet: Element) => fireEvent.click(sheet), 0],
    [(sheet: Element) => fireEvent.pointerCancel(sheet), 0],
    [(sheet: Element) => fireEvent.pointerUp(sheet, { pointerType: "touch" }), 400],
  ] as const) {
    await press(body().getByRole("combobox", { name: "Team" }), "Enter");
    const sheet = scrim() as Element;
    await act(async () => fireEvent.pointerDown(sheet, { button: 0, pointerType: "touch" }));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(body().queryByRole("listbox")).toBeNull();
    expect(scrim()).toBe(sheet);
    await act(async () => {
      end(sheet);
      await new Promise((r) => setTimeout(r, wait));
    });
    expect(scrim()).toBeNull();
  }
});

test("the body ignores Radix's pointer-events lock, which restyles every element of the page", () => {
  const css = readFileSync(new URL("../src/styles/components.css", import.meta.url), "utf8");
  expect(css).toMatch(/\nbody \{[^}]*pointer-events: auto !important;/);
  // What takes the presses in its place covers the window.
  expect(css).toMatch(/\.ac-menu__scrim \{\s*position: fixed;\s*inset: 0;/);
});
