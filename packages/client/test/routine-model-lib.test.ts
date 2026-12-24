import { expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next from "i18next";
import type { Model, Routine, RoutineModelView } from "../src/api/types";
import { pickedRoutineModel, routineModelRows, routineModelSeen } from "../src/lib/routine-model";

const words = i18next.createInstance();
void words.init({ lng: "pt-BR", resources, initAsync: false, interpolation: { escapeValue: false } });
const t = words.t;

const own = (value: string, label: string | null = null) => ({ model: { value, label } });
const none = { model: null };
const claude: RoutineModelView = {
  brain: "claude_code",
  agentModel: null,
  options: [
    {
      kind: "claude_code",
      available: true,
      models: [
        { value: "opus", label: "Opus" },
        { value: "haiku", label: "Haiku" },
      ],
      defaultModel: "opus",
    },
  ],
  provider: null,
  endpointKey: null,
};
const catalog = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "anthropic" },
  { id: "gpt-6-luna", label: "GPT-6 Luna", provider: "openai" },
] as Model[];
const list = (r: Pick<Routine, "model">, view: RoutineModelView | undefined) =>
  routineModelRows(t, r, "Clara", view, catalog).map((m) => `${m.checked ? "> " : ""}${m.label}`);

test("the agent's model comes first with its name, and only one row is checked", () => {
  expect(list(none, claude)).toEqual(["> O mesmo de Clara", "Automático", "Opus", "Haiku"]);
  expect(routineModelRows(t, none, "Clara", claude, catalog)[0]?.sub).toBe("Opus");
  expect(list(own("haiku", "Haiku"), claude)).toEqual(["O mesmo de Clara", "Automático", "Opus", "> Haiku"]);
  expect(list(own("auto"), claude)).toEqual(["O mesmo de Clara", "> Automático", "Opus", "Haiku"]);
});

test("a model its AI dropped, or whose list is still on its way, stays the one in use", () => {
  expect(list(own("fable", "Fable 5.2"), undefined)).toEqual(["> Fable 5.2"]);
  expect(list(own("fable", "Fable 5.2"), claude).filter((l) => l.startsWith("> "))).toHaveLength(1);
});

test("an agent on an API key offers only what that key calls", () => {
  const key = { ...claude, brain: "model" as const, options: [], agentModel: "auto", provider: "anthropic" };
  expect(list(none, key)).toEqual(["> O mesmo de Clara", "Automático", "Claude Haiku 5.5"]);
});

test("picking the agent's row clears the routine's own", () => {
  const [agents, , , haiku] = routineModelRows(t, none, "Clara", claude, catalog);
  expect(pickedRoutineModel(agents?.value ?? "")).toBeNull();
  expect(pickedRoutineModel(haiku?.value ?? "")).toBe("haiku");
});

test("a reader sees it only while the routine has one of its own, and a plain reminder never", () => {
  const target = { type: "conversation" } as Routine["target"];
  expect(routineModelSeen({ model: null, canManage: true, target })).toBe(true);
  expect(routineModelSeen({ model: null, canManage: false, target })).toBe(false);
  expect(routineModelSeen({ ...own("haiku", "Haiku"), canManage: false, target })).toBe(true);
  const reminder = { type: "conversation", reminder: true } as Routine["target"];
  expect(routineModelSeen({ model: null, canManage: true, target: reminder })).toBe(false);
});
