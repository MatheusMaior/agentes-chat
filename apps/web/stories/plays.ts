import { expect, userEvent, waitFor, within } from "storybook/test";

/** Clicks the first button (or link) named `name` on the page, portals included. */
export async function press(
  name: string | RegExp,
  role: "button" | "link" | "menuitem" | "tab" | "radio" | "switch" = "button",
) {
  const [target] = await within(document.body).findAllByRole(role, { name }, { timeout: 5000 });
  await userEvent.click(target as HTMLElement);
}

/** Opens a menu from its trigger: Radix opens it from the keyboard, which a story's click reaches too. */
export async function openMenu(name: string | RegExp) {
  await press(name);
  return within.call(null, await within(document.body).findByRole("menu", {}, { timeout: 5000 }));
}

/** Opens the ⋯ of a job's open line, the first in `place` that has one, and returns its choice named `name`. */
export async function cardMenuItem(name: string, place = "body") {
  await userEvent.click(await onPage(`${place} .task-line[data-open] [aria-haspopup="menu"]`));
  return within(document.body).findByRole("menuitem", { name }, { timeout: 5000 });
}

/**
 * Waits for the soft plate on the message a link opened at (`highlightMessage` in ChannelPage.tsx) to go. It goes on a
 * timer of its own, which the catalog's frozen clock does not hold: a picture taken before it ends showed the plate,
 * one taken on a slower machine did not.
 */
export async function plateGone() {
  await waitFor(() => expect(document.querySelector("[data-message-focus]")).toBeNull(), { timeout: 5000 });
}

/**
 * The first element that matches `selector`, once it is on the page. A screen that has settled can still draw a part
 * a moment later on a slower machine, and a single look for that part then finds nothing.
 */
export function onPage(selector: string) {
  return waitFor(
    () => {
      const found = document.querySelector<HTMLElement>(selector);
      if (!found) throw new Error(`nothing matches ${selector} yet`);
      return found;
    },
    { timeout: 5000 },
  );
}

/**
 * Presses `item` in a conversation header's ⋯, where a phone keeps what a wide header shows as buttons. The menu lists
 * only what has loaded, and a page that is still loading draws its header anew: each try starts from the header there is.
 */
export async function pressInHead(item: string | RegExp) {
  for (let tries = 0; tries < 20; tries++) {
    const head = document.querySelector<HTMLElement>("header.channel__header");
    const more = head && within(head).queryByRole("button", { name: "More options" });
    if (more) {
      await userEvent.click(more);
      const found = within(document.body).queryByRole("menuitem", { name: item });
      if (found) return userEvent.click(found);
      await userEvent.keyboard("{Escape}");
    }
    await new Promise((done) => setTimeout(done, 300));
  }
  throw new Error(`nothing in the header's menu is named ${item}`);
}

/** Waits for a dialog (named `name` when given) and checks it shows. */
export async function dialogOpen(name?: string | RegExp) {
  const dialog = await within(document.body).findByRole("dialog", name ? { name } : {}, { timeout: 5000 });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Focuses `element` as Tab does: with the key down, so the app takes the move for the keys' (`trackInput` drops
 * `data-pointer`) and its keyboard ring shows, which a click's focus never draws.
 */
export async function keyFocus(element: HTMLElement) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  element.focus();
  document.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  await expect(element).toHaveFocus();
}

/** A right click in the middle of `element`, as the page's own menu (`DesktopMenus.tsx`) listens for it. */
export async function rightClick(element: Element) {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }),
  );
}

/**
 * `openMenu` for a trigger a phone's window may not reach: brought to the window's middle first, so the menu shows.
 * `block: "nearest"` for one in a bar that slides sideways (a toolbar): only the bar moves, the page stays.
 */
export async function openMenuInView(name: string | RegExp, block: ScrollLogicalPosition = "center") {
  const [trigger] = await within(document.body).findAllByRole("button", { name }, { timeout: 5000 });
  (trigger as HTMLElement).scrollIntoView({ block, inline: "nearest" });
  return openMenu(name);
}

/**
 * `openMenuInView` for a ⋯ that a mouse finds only on its row's hover (`row`, the row's selector), as a task's in the
 * task manager: the row hovered first, as the pointer on its way to the ⋯ does. A script's hover reaches no `:hover`
 * rule, so the press skips user-event's check that the ⋯ takes pointer events. Tab reaches it too: its row's
 * `:focus-within` shows it.
 */
export async function openMenuOnHover(name: string | RegExp, row: string) {
  const [trigger] = await within(document.body).findAllByRole("button", { name }, { timeout: 5000 });
  const button = trigger as HTMLElement;
  button.scrollIntoView({ block: "center" });
  await userEvent.hover(button.closest(row) ?? button);
  await userEvent.click(button, { pointerEventsCheck: 0 });
  return within(await within(document.body).findByRole("menu", {}, { timeout: 5000 }));
}

/**
 * Clicks the setting row titled `title` that opens something (the kit's SettingRow with `onOpen`, a button named by all
 * its words): the first of `titles` the page has.
 */
export async function pressRow(...titles: string[]) {
  const row = await waitFor(
    () => {
      const rows = [...document.querySelectorAll<HTMLElement>("button.ac-setrow")];
      const found = titles
        .map((title) => rows.find((r) => r.querySelector(".ac-setrow__title")?.textContent === title))
        .find(Boolean);
      if (!found) throw new Error(`No row ${titles.join(" or ")}`);
      return found;
    },
    { timeout: 5000 },
  );
  row.scrollIntoView({ block: "center" });
  await userEvent.click(row);
}

/** Clicks the button named `name` in the row titled `title`: the nearest such button up from the title. */
export async function pressInRow(title: string, name: string | RegExp) {
  const [heading] = await within(document.body).findAllByText(title, { selector: "b" }, { timeout: 5000 });
  for (let box = heading?.parentElement; box; box = box.parentElement) {
    const [button] = within(box).queryAllByRole("button", { name });
    if (!button) continue;
    await waitFor(() => expect(button).toBeEnabled(), { timeout: 5000 });
    await userEvent.click(button);
    return;
  }
  throw new Error(`No button ${name} in the row ${title}`);
}
