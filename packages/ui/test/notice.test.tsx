import { afterEach, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { Button, CloseButton, Notice } from "../src";

afterEach(cleanup);

const line = (container: HTMLElement) => container.querySelector(".ac-notice") as HTMLElement;

test("a notice is an action line: its words first, the icon in them before the bold title, the action after them", () => {
  const { container } = render(
    <Notice tone="danger" icon="alert" title="Ada couldn't open the project." action={<Button size="sm">Retry</Button>}>
      This workspace has no access to acme/shop.
    </Notice>,
  );
  const notice = line(container);
  expect(notice.classList.contains("ac-actline")).toBe(true);
  expect(notice.getAttribute("role")).toBe("alert");
  const [words, action, ...rest] = [...notice.children];
  expect(rest).toEqual([]);
  // The icon leads the words' own line (an `.ac-iconline`), so it stays beside the title when the action goes under.
  expect(words?.matches("p.ac-notice__text.ac-iconline")).toBe(true);
  expect(words?.firstElementChild?.matches("svg.ac-icon")).toBe(true);
  expect(words?.querySelector("b")?.textContent).toBe("Ada couldn't open the project.");
  expect(words?.textContent).toBe("Ada couldn't open the project. This workspace has no access to acme/shop.");
  // The action is the line's own child, the box a phone puts under the words at the notice's width.
  expect(action?.matches("button.ac-btn")).toBe(true);
});

test("a quiet notice is a status; with no way out for this person it holds the words alone", () => {
  const { container } = render(<Notice icon="plug" title="Ada has no AI yet." />);
  const notice = line(container);
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.classList.contains("ac-notice--danger")).toBe(false);
  expect(notice.children.length).toBe(1);
  expect(notice.textContent).toBe("Ada has no AI yet.");
});

test("two ways out stay one group after the words", () => {
  const { container } = render(
    <Notice
      icon="alert"
      title="Walter's AI account is on hold."
      action={
        <span className="ac-acts">
          <Button size="sm">Appeal</Button>
          <Button size="sm">Use another account</Button>
        </span>
      }
    />,
  );
  const [, group] = [...line(container).children];
  expect(group?.matches("span.ac-acts")).toBe(true);
  expect([...(group?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
    "Appeal",
    "Use another account",
  ]);
});

test("the one way out a group holds is that group's only child, the button a phone gives the notice's width", () => {
  const { container } = render(
    <Notice
      icon="alert"
      title="João's AI account is on hold."
      action={
        <span className="ac-acts">
          {false}
          <Button size="sm">Use another account</Button>
        </span>
      }
    />,
  );
  const [, group] = [...line(container).children];
  expect(group?.matches("span.ac-acts")).toBe(true);
  expect(group?.children.length).toBe(1);
  expect(group?.firstElementChild?.matches("button.ac-btn:only-child:not(.ac-btn--ghost)")).toBe(true);
});

test("with no icon the words lead alone, so the action under them starts at their edge", () => {
  const { container } = render(
    <Notice tone="warn" action={<Button size="sm">Show me how</Button>}>
      Developer Mode is off.
    </Notice>,
  );
  const notice = line(container);
  expect(notice.classList.contains("ac-notice--warn")).toBe(true);
  const [words, action] = [...notice.children];
  expect(words?.matches("p.ac-notice__text")).toBe(true);
  expect(words?.classList.contains("ac-iconline")).toBe(false);
  expect(words?.querySelector("svg")).toBeNull();
  expect(words?.textContent).toBe("Developer Mode is off.");
  expect(action?.matches("button.ac-btn")).toBe(true);
});

test("one the person may put away ends with its ×, after the action, so a keyboard reaches the way out first", () => {
  const { container } = render(
    <Notice action={<Button size="sm">Connect</Button>} close={<CloseButton label="Dismiss" />}>
      Connect once.
    </Notice>,
  );
  expect(
    [...line(container).querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent),
  ).toEqual(["Connect", "Dismiss"]);
});

test("a notice that is part of the page from the start is announced as no news", () => {
  const role = (page: Parameters<typeof render>[0]) => line(render(page).container).getAttribute("role");
  expect(role(<Notice tone="warn">Saved a moment ago</Notice>)).toBe("status");
  expect(
    role(
      <Notice tone="warn" role="note">
        Not verified
      </Notice>,
    ),
  ).toBe("note");
});
