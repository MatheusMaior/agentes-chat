import { describe, expect, test } from "bun:test";
import { useSkills } from "@agenteschat/client";
import {
  asked,
  controls,
  field,
  meWithRole,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  submit,
  swipeBack,
  type,
  words,
} from "../render";

const { InstallSkillScreen, SkillScreen } = await import("../../src/features/settings/SkillsScreen");

const WAS = "# Relatório semanal\n\nDecisões, entregas e pendências.";

/** The page of a skill written by hand; `elsewhere` saves its text from another place meanwhile. */
async function page(state = seedState()) {
  let id = "";
  const Report = () => {
    id = useSkills(ORG_ID).data?.find((skill) => skill.source === "manual")?.id ?? "";
    return id ? <SkillScreen id={id} /> : null;
  };
  const { api } = await show(<Report />, { state });
  const now = () => api.skills.get(ORG_ID, id);
  const elsewhere = async (body: string) => {
    const { description, version } = await now();
    await api.skills.saveText?.(ORG_ID, id, { description, body, version });
  };
  const lastSave = () => asked(state, "skills.saveText").at(-1)?.[2];
  return { api, elsewhere, lastSave, saved: async () => (await now()).body };
}

describe("a skill's text changed by someone else while it was edited here", () => {
  test("what was typed stays, over what changed since editing began, and saves on the new version", async () => {
    const { elsewhere, saved } = await page();
    await press("Edit");
    await type("Text", "Mine.");
    await elsewhere("Theirs.");
    await press("Save as v2");
    expect(field("Text").value).toBe("Mine.");
    expect(words()).toMatch(/Changes− # Relatório semanal.*\+ Theirs\./s);
    expect(await saved()).toBe("Theirs.");
    await elsewhere("Theirs again.");
    await press("Save as v3");
    expect(field("Text").value).toBe("Mine.");
    expect(words()).toMatch(/Changes− # Relatório semanal.*\+ Theirs again\./s);
    await press("Save as v4");
    expect(await saved()).toBe("Mine.");
  });

  test("what Lodi suggested stays until it is saved, on the new version", async () => {
    const { elsewhere, saved } = await page();
    await type("Ask Lodi", "Add the sales");
    await press("Ask");
    await elsewhere("Theirs.");
    await press("Apply as v2");
    expect(await saved()).toBe("Theirs.");
    await press("Apply as v3");
    expect(await saved()).toBe(`${WAS}\n\nAdd the sales`);
    expect(pressable(/^Apply/)).toBeNull();
  });
});

test("a text saved, then edited again: going back asks again before it drops the new words", async () => {
  await page();
  await press("Edit");
  await type("Text", "Mine.");
  await press("Save as v2");
  await press("Edit");
  await type("Text", "Mine, longer.");
  await swipeBack();
  expect(phone.back).toBe(0);
  await press("Keep editing");
  expect(field("Text").value).toBe("Mine, longer.");
});

test("Lodi's suggestion edited first is the person's own text: saved without the words asked", async () => {
  const { lastSave } = await page();
  await type("Ask Lodi", "Add the sales");
  await press("Ask");
  await press("Edit first");
  expect(field("Text").value).toBe(`${WAS}\n\nAdd the sales`);
  await type("Text", "Mine.");
  await press("Save as v2");
  expect(lastSave()).toEqual({ description: "Monta o resumo da semana.", body: "Mine.", version: 1 });
});

test("Lodi isn't asked over text not saved: Edit first would replace it", async () => {
  await page();
  await press("Edit");
  expect(words()).not.toContain("Ask Lodi");
  await type("Text", "Mine.");
  await press("Read");
  expect(words()).not.toContain("Ask Lodi");
  await press("Edit");
  expect(field("Text").value).toBe("Mine.");
  await press("Discard");
  expect(field("Ask Lodi").value).toBe("");
});

test("who may not change a skill reads it, and is offered nothing that would", async () => {
  const state = seedState();
  meWithRole(state, ["post"]);
  await page(state);
  expect(words()).toContain("Decisões, entregas e pendências.");
  expect(words()).not.toContain("Ask Lodi");
  expect(controls().filter((name) => !name.endsWith("(off)"))).toEqual([]);
});

test("while a text is being saved it takes no typing, which the save would drop", async () => {
  const { api } = await page();
  api.skills.saveText = () => new Promise(() => {});
  await press("Edit");
  await type("Text", "Mine.");
  await press("Save as v2");
  await expect(type("Text", "More.")).rejects.toThrow("is off");
});

test("the keyboard walks a skill's fields: its bar is there, and Next goes on to the one after", async () => {
  await page();
  expect(on().queryByRole("toolbar")).toBeNull();
  await press("Edit");
  expect(on().getByRole("toolbar")).toBeTruthy();
  await submit("When to use");
  expect(document.activeElement).toBe(field("Text"));
  await show(<InstallSkillScreen />);
  expect(on().queryByRole("toolbar")).toBeNull();
  await press("Write");
  expect(on().getByRole("toolbar")).toBeTruthy();
  await submit("Name");
  expect(document.activeElement).toBe(field(/When to use/));
});
