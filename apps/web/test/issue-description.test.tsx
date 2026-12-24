import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { IssuePage } from "@/pages/IssuePage";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

const DESCRIPTION = [
  "Plan for the spring newsletter.",
  "",
  "# Design",
  "",
  "- [x] Pick the palette",
  "- [ ] Draw the header",
  "  - [ ] Light version",
  "  - [ ] Dark version",
  "",
  "## Copy",
  "",
  "1. Outline",
  "   - intro",
  "   - three stories",
  "2. [ ] Final read",
].join("\n");

async function opened() {
  const api = createFakeApi(seedState());
  const issue = await api.issues.create(ORG_ID, { title: "Launch the spring newsletter", description: DESCRIPTION });
  await renderPage(<IssuePage number={issue.number} />, { api, org: true });
  await settle(5);
  return { api, issue };
}

const boxes = () => [...document.querySelectorAll<HTMLButtonElement>('.issue-description [role="checkbox"]')];

describe("a task's description, as a short page", () => {
  test("headings are headings, lists nest, and its checklists tick where they are", async () => {
    const { api, issue } = await opened();
    const text = document.querySelector(".issue-description") as HTMLElement;
    expect(text.querySelector("h2")?.textContent).toBe("Design");
    expect(text.querySelector("h3")?.textContent).toBe("Copy");
    expect(text.querySelectorAll("li.md__task > ul > li.md__task")).toHaveLength(2);
    expect(text.querySelectorAll("ol > li > ul > li")).toHaveLength(2);
    expect(boxes().map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false", "false"]);
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();

    // The dark version's box: only its own line changes, and the field doesn't open.
    await act(async () => fireEvent.click(boxes()[3] as HTMLButtonElement));
    await settle(5);
    const saved = (await api.issues.get(ORG_ID, issue.number)).description;
    expect(saved).toBe(DESCRIPTION.replace("  - [ ] Dark version", "  - [x] Dark version"));
    expect(document.querySelector(".wiki-rich")).toBeNull();
    expect(boxes()[3]?.getAttribute("aria-checked")).toBe("true");
  });

  test("a press opens the visual editor with its toolbar; Esc saves what changed", async () => {
    const { api, issue } = await opened();
    await act(async () => fireEvent.click(document.querySelector(".issue-description p") as HTMLElement));
    await settle(2);
    const editor = document.querySelector('[role="textbox"][aria-label="Descrição"]') as HTMLElement;
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(document.querySelector('.issue-description [role="toolbar"]')).not.toBeNull();
    // Nothing links a page from a task: no wiki page picker in its bar.
    expect(document.querySelector('.issue-description [aria-label="Ligar página"]')).toBeNull();
    expect(editor.querySelectorAll("li.md__task")).toHaveLength(5);
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();

    (editor.querySelector("p") as HTMLElement).append(" Due Friday.");
    await act(async () => fireEvent.keyDown(editor, { key: "Escape" }));
    await settle(5);
    expect(document.querySelector(".wiki-rich")).toBeNull();
    const saved = (await api.issues.get(ORG_ID, issue.number)).description;
    expect(saved.split("\n")[0]).toBe("Plan for the spring newsletter. Due Friday.");
    // The blocks nobody touched go back as they were written.
    expect(saved.slice(saved.indexOf("# Design"))).toBe(DESCRIPTION.slice(DESCRIPTION.indexOf("# Design")));
  });

  test("a save the server refuses opens the editor again with what was typed; the next one keeps it", async () => {
    const { api, issue } = await opened();
    const update = api.issues.update;
    api.issues.update = async () => {
      throw new Error("offline");
    };
    await act(async () => fireEvent.click(document.querySelector(".issue-description p") as HTMLElement));
    await settle(2);
    const editor = () => document.querySelector('[role="textbox"][aria-label="Descrição"]') as HTMLElement;
    (editor().querySelector("p") as HTMLElement).append(" Due Friday.");
    await act(async () => fireEvent.keyDown(editor(), { key: "Escape" }));
    await settle(5);
    expect(editor()?.querySelector("p")?.textContent).toBe("Plan for the spring newsletter. Due Friday.");

    api.issues.update = update;
    await act(async () => fireEvent.keyDown(editor(), { key: "Escape" }));
    await settle(5);
    expect(editor()).toBeNull();
    expect((await api.issues.get(ORG_ID, issue.number)).description).toContain("Due Friday.");
  });
});
