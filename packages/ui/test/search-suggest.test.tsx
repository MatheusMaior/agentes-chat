import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { SearchSuggest, type SearchSuggestOption } from "../src";

afterEach(cleanup);

const labels = { search: "Buscar apps", list: "Sugestões", clear: "Limpar busca" };
const APPS: SearchSuggestOption[] = [
  { value: "notion", label: "Notion", side: "Docs", group: "apps" },
  { value: "asana", label: "Asana", side: "Em breve", group: "apps", disabled: true },
  { value: "docs", label: "Docs", group: "categories" },
];

function Harness({
  options = APPS,
  picked = [],
  submitted = [],
  submitLabel = "Ver os 3 resultados",
  emptyText,
}: {
  options?: SearchSuggestOption[];
  picked?: string[];
  submitted?: string[];
  submitLabel?: string;
  emptyText?: string;
}) {
  const [value, setValue] = useState("");
  return (
    <SearchSuggest
      value={value}
      onValueChange={setValue}
      options={value ? options : []}
      onPick={(o) => picked.push(o.value)}
      onSubmit={(q) => submitted.push(q)}
      submitLabel={submitLabel}
      emptyText={emptyText}
      groupLabel={(g) => (g === "apps" ? "Apps" : "Categorias")}
      labels={labels}
    />
  );
}

const body = () => within(document.body);
const field = () => body().getByRole("combobox", { name: "Buscar apps" }) as HTMLInputElement;
const type = (value: string) => act(async () => fireEvent.change(field(), { target: { value } }));
const key = (k: string) => act(async () => fireEvent.keyDown(field(), { key: k }));
const rows = () => body().queryAllByRole("option");

describe("SearchSuggest", () => {
  test("a combobox that shows nothing before a word, then its suggestions in their groups and a last row", async () => {
    render(<Harness />);
    expect([field().getAttribute("aria-expanded"), body().queryByRole("listbox")]).toEqual(["false", null]);
    await type("no");
    const list = body().getByRole("listbox", { name: "Sugestões" });
    expect(field().getAttribute("aria-expanded")).toBe("true");
    expect(field().getAttribute("aria-controls")).toBe(list.id);
    // Not a dialog: the list is the popup the field controls.
    expect(body().queryByRole("dialog")).toBeNull();
    expect(
      within(list)
        .getAllByRole("group")
        .map((g) => g.getAttribute("aria-label")),
    ).toEqual(["Apps", "Categorias"]);
    expect(rows().map((r) => r.textContent)).toEqual(["NotionDocs", "AsanaEm breve", "Docs", "Ver os 3 resultados"]);
    expect(rows()[1]?.getAttribute("aria-disabled")).toBe("true");
  });

  test("Down and Up move through the rows from the field; Enter takes the row in focus, or submits with none", async () => {
    const picked: string[] = [];
    const submitted: string[] = [];
    render(<Harness picked={picked} submitted={submitted} />);
    await type("no");
    await key("ArrowDown");
    const first = rows()[0] as HTMLElement;
    expect([field().getAttribute("aria-activedescendant"), first.getAttribute("aria-selected")]).toEqual([
      first.id,
      "true",
    ]);
    // Up from the first row goes back to the field.
    await key("ArrowUp");
    expect(field().getAttribute("aria-activedescendant")).toBeNull();
    await key("ArrowDown");
    await key("Enter");
    expect([picked, body().queryByRole("listbox")]).toEqual([["notion"], null]);
    // The list closed, Enter submits what is typed.
    await key("Enter");
    expect(submitted).toEqual(["no"]);
  });

  test("a row coming soon is never taken; the last row submits; a click takes a row", async () => {
    const picked: string[] = [];
    const submitted: string[] = [];
    render(<Harness picked={picked} submitted={submitted} />);
    await type("as");
    await key("ArrowDown");
    await key("ArrowDown");
    await key("Enter");
    expect(picked).toEqual([]);
    expect(body().queryByRole("listbox")).not.toBeNull();
    await act(async () => fireEvent.click(rows().at(-1) as HTMLElement));
    expect(submitted).toEqual(["as"]);
    await type("asa");
    await act(async () => fireEvent.click(rows()[2] as HTMLElement));
    expect(picked).toEqual(["docs"]);
  });

  test("Esc closes the list and keeps what is typed; Down opens it again; the × empties the field", async () => {
    render(<Harness />);
    await type("no");
    await key("Escape");
    expect([body().queryByRole("listbox"), field().value]).toEqual([null, "no"]);
    await key("ArrowDown");
    expect(body().queryByRole("listbox")).not.toBeNull();
    expect(field().getAttribute("aria-activedescendant")).toBe(rows()[0]?.id ?? "");
    await act(async () => fireEvent.click(body().getByRole("button", { name: "Limpar busca" })));
    expect([field().value, body().queryByRole("listbox")]).toEqual(["", null]);
  });

  test("nothing matched: said on top, over what is offered instead; no last row without its words", async () => {
    render(
      <Harness
        options={[{ value: "other", label: "Conectar pelo endereço" }]}
        emptyText="Nenhum app com “zzz”"
        submitLabel=""
      />,
    );
    await type("zzz");
    const list = body().getByRole("listbox", { name: "Sugestões" });
    expect(list.querySelector(".ac-tz__empty")?.textContent).toBe("Nenhum app com “zzz”");
    expect(rows().map((r) => r.textContent)).toEqual(["Conectar pelo endereço"]);
  });
});
