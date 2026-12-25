import { expect, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import { ADA_ID, field, on, phone, press, pressable, show } from "../render";

const { TextInput } = await import("react-native");
const { ChoicesCard } = await import("../../src/features/blocks/ChoicesCard");

test("answering a choice leaves the conversation's keyboard up, and answers once", async () => {
  const sent: unknown[] = [];
  await show(
    <>
      <ChoicesCard id="card-1" />
      <TextInput accessibilityLabel="Message" autoFocus />
    </>,
    {
      server: (api) => {
        Object.assign(api.artifacts, {
          get: async () => ({
            id: "card-1",
            title: "Release",
            createdBy: { type: "agent", id: ADA_ID },
            content: {
              kind: "choices",
              questions: [{ question: "When?", options: [{ label: "Today" }, { label: "Friday" }] }],
            },
          }),
          answerChoices: async (_org: string, _id: string, picks: number[]) => {
            sent.push(picks);
            return new Promise(() => {});
          },
        } as unknown as ApiClient["artifacts"]);
      },
    },
  );
  await press(/Friday/);
  expect(sent).toEqual([[1]]);
  expect(field("Message")).toBe(document.activeElement as HTMLInputElement);
  expect(pressable(/Today/)).toBeNull();
});

test("a link in an option's line opens it and picks nothing", async () => {
  const sent: unknown[] = [];
  const options = [
    { label: "Light", description: "See [the preview](https://example.com/light) first" },
    { label: "Dark" },
  ];
  await show(<ChoicesCard id="card-2" />, {
    server: (api) => {
      Object.assign(api.artifacts, {
        get: async () => ({
          id: "card-2",
          title: "Cover",
          createdBy: { type: "agent", id: ADA_ID },
          content: { kind: "choices", questions: [{ question: "Which cover?", options }] },
        }),
        answerChoices: async (_org: string, _id: string, picks: number[]) => {
          sent.push(picks);
          return new Promise(() => {});
        },
      } as unknown as ApiClient["artifacts"]);
    },
  });
  await press(on().getByRole("link", { name: "the preview" }));
  expect([phone.links, sent]).toEqual([["https://example.com/light"], []]);
  await press("1. Light. See the preview first");
  expect(sent).toEqual([[0]]);
});
