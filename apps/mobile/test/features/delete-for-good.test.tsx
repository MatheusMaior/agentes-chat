import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { field, seedState, show } from "../render";

const { DeleteAccountScreen } = await import("../../src/features/me/DeleteAccountScreen");
const { DeleteWorkspaceScreen } = await import("../../src/features/settings/DeleteWorkspaceScreen");

test.each([
  ["the account", <DeleteAccountScreen key="" />],
  ["the workspace", <DeleteWorkspaceScreen key="" />],
] as [string, ReactNode][])(
  "deleting %s: the keyboard stays down over what goes, until the password is tapped",
  async (_, ui) => {
    const state = seedState();
    // A server that sends no email asks for the password, not a code.
    state.authConfig = { passwordReset: false };
    await show(ui, { state });
    expect(field("Your password")).not.toBe(document.activeElement as HTMLInputElement);
  },
);
