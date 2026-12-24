import { expect, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import { ADA_ID, field, press, pressable, show } from "../render";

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
