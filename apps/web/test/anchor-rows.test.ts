import { describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { centerChatItem } from "../src/chat/anchor";

setupDom();

const cssFile = Bun.file(new URL("../src/layout.css", import.meta.url).pathname).text();

describe("what the list may anchor on (layout.css)", () => {
  test("a conversation's own row (a call's recap) always holds the place; only a message not drawn yet gives it up", async () => {
    const css = await cssFile;
    const selector = css
      .match(/\n(:where\(\.channel__messages\[data-anchor-drawn\]\)[^{]+)\{\s*overflow-anchor: none;/)?.[1]
      ?.trim();
    expect(selector).toBeTruthy();
    const doc = document;
    doc.body.innerHTML =
      '<div class="channel__messages" data-anchor-drawn><div class="cn-system" data-message-id="recap"></div>' +
      '<div class="ac-msg" data-message-id="skipped"></div><div class="ac-msg" data-message-id="drawn" data-sized></div></div>';
    const gives = (id: string) => doc.querySelector(`[data-message-id="${id}"]`)?.matches(selector ?? "");
    expect(gives("recap")).toBe(false);
    expect(gives("skipped")).toBe(true);
    expect(gives("drawn")).toBe(false);
  });

  test("a never-skipped row (one of the newest) keeps the place though not marked drawn", async () => {
    const css = await cssFile;
    const giveUp = css.match(/\n:where\(\.channel__messages\[data-anchor-drawn\]\)[^{]+\{[^}]*\}/)?.[0];
    const keep = css.match(/\n\.channel__messages \.ac-msg:is\(:hover[^{]+\{[^}]*overflow-anchor: auto;[^}]*\}/)?.[0];
    expect(giveUp).toBeTruthy();
    expect(keep).toBeTruthy();
    document.head.innerHTML = `<style>${giveUp}${keep}</style>`;
    document.body.innerHTML =
      '<div class="channel__messages" data-anchor-drawn><div class="ac-msg" data-message-id="old"></div>' +
      '<div class="ac-msg" data-message-id="new" data-newest></div></div>';
    const anchor = (id: string) =>
      getComputedStyle(document.querySelector(`[data-message-id="${id}"]`) as Element).getPropertyValue(
        "overflow-anchor",
      );
    expect(anchor("old")).toBe("none");
    expect(anchor("new")).toBe("auto");
    document.head.innerHTML = "";
  });
});

describe("landing on a card or a message", () => {
  const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
  const box = (top: number, bottom: number) =>
    Object.assign(document.createElement("div"), { getBoundingClientRect: () => ({ top, bottom }) });
  const card = (list: HTMLElement, top: number) => {
    const item = box(top, top + 300);
    const calls: ScrollIntoViewOptions[] = [];
    item.scrollIntoView = (opts) => {
      if (typeof opts === "object") calls.push(opts);
    };
    list.append(item);
    return { item, calls };
  };

  test("an offscreen question centers immediately and again when the surrounding rows have their real heights", async () => {
    const list = box(100, 700);
    const far = card(list, -2100);
    centerChatItem(list, far.item, true);
    expect(far.calls).toEqual([{ block: "center" }]);
    await painted();
    expect(far.calls).toEqual([{ block: "center" }, { block: "center" }]);
  });

  const growing = () => {
    const list = box(100, 700);
    const far = card(list, -2100);
    let height = 4000;
    Object.defineProperty(list, "scrollHeight", { get: () => height });
    centerChatItem(list, far.item, true);
    const grow = async () => {
      height += 600;
      await painted();
      return far.calls.length;
    };
    return { list, grow };
  };

  test("rows that take their heights frames later bring it back, for a while", async () => {
    const { grow } = growing();
    for (let i = 0; i < 4; i++) await painted();
    expect(await grow()).toBe(3);
    for (let i = 0; i < 20; i++) await painted();
    expect(await grow()).toBe(3);
  });

  test("a person who moves the list keeps it where they take it, whatever grows after", async () => {
    for (const gesture of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      const { list, grow } = growing();
      await painted();
      list.dispatchEvent(new Event(gesture));
      expect(await grow()).toBe(2);
    }
  });

  test("a later tap in this pane wins, while the other pane and reduced motion keep their destinations", async () => {
    const list = box(100, 700);
    const other = box(100, 700);
    const old = card(list, -1200);
    const current = card(list, 660);
    const quiet = card(other, 660);
    centerChatItem(list, old.item, true);
    centerChatItem(other, quiet.item, false);
    centerChatItem(list, current.item, true);
    await painted();
    expect(old.calls).toHaveLength(1);
    expect(current.calls).toEqual([{ block: "center", behavior: "smooth" }]);
    expect(quiet.calls).toEqual([{ block: "center" }, { block: "center" }]);
  });

  test("a card removed or moved to another pane before the frame cannot pull the screen away", async () => {
    const list = box(100, 700);
    const moved = card(list, 1200);
    centerChatItem(list, moved.item, true);
    box(200, 800).append(moved.item);
    await painted();
    expect(moved.calls).toHaveLength(1);
  });
});
