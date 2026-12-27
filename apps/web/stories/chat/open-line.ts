import { expect, userEvent, waitFor } from "storybook/test";

/** Opens the task line `selector` finds, as a press does. */
export async function openLine(selector: string) {
  const head = await waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(`${selector} .task-line__head`);
      if (!found) throw new Error(`No task line at ${selector}`);
      return found;
    },
    { timeout: 5000 },
  );
  await userEvent.click(head);
  await expect(head).toHaveAttribute("aria-expanded", "true");
}
