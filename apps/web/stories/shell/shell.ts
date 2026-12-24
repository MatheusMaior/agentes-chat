import { expect, userEvent, waitFor, within } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { storyI18n } from "../app";

/** A story's `state` from a change to the seeded workspace that returns nothing. */
export const edited = (edit: (state: FakeState) => void) => (state: FakeState) => {
  edit(state);
  return state;
};

/**
 * On a narrow screen the sidebar is a drawer: opens it with the visible menu button, found by what it controls so it
 * works in every language. Does nothing where the sidebar is always shown.
 */
export async function openNav() {
  const toggle = [...document.querySelectorAll<HTMLElement>('button[aria-controls="app-nav"]')].find(
    (b) => b.getClientRects().length > 0,
  );
  if (!toggle) return;
  await userEvent.click(toggle);
  await waitFor(() => expect(document.getElementById("app-nav")?.dataset.open).toBe("true"), { timeout: 5000 });
}

const page = () => within(document.body);

/** A phone starts with a closed drawer and a tablet with only the team's tools showing. */
export const showMenuButtons = async () => {
  await openNav();
  if (!document.querySelector('.sidebar[data-layout="column"][data-rail="true"]')) return;
  const expand = [...document.querySelectorAll<HTMLElement>("[data-sidebar-toggle]")].find(
    (b) => b.getClientRects().length,
  );
  if (expand) await userEvent.click(expand);
};

/** Opens the menu of the workspace named `name`, by its button's name in the story's language (its German pictures). */
export const openWorkspaceMenu = async (context: { loaded: Record<string, unknown> }, name = "Acme") => {
  await showMenuButtons();
  const label = storyI18n(context).t("shell.workspaceMenuOf", { name });
  const [button] = await page().findAllByRole("button", { name: label }, { timeout: 5000 });
  await userEvent.click(button as HTMLElement);
  await waitFor(() => expect(page().getByRole("menu", { name: label })).toBeVisible(), { timeout: 5000 });
};

export const openAccountMenu = async (context: { loaded: Record<string, unknown> }) => {
  await showMenuButtons();
  const { t } = storyI18n(context);
  const [button] = await page().findAllByRole(
    "button",
    { name: (name) => name.startsWith(`${t("shell.account")}: `) },
    { timeout: 5000 },
  );
  await userEvent.click(button as HTMLElement);
  await waitFor(() => expect(page().getByRole("menuitem", { name: t("presence.setStatus") })).toBeVisible());
};
