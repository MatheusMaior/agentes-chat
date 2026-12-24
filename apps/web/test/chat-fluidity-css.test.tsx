import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ArtifactDetail, ArtifactRef } from "@agenteschat/client";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup } from "@testing-library/react";
import { ArtifactCard } from "@/components/artifacts/ArtifactCard";
import { ArtifactViewerProvider } from "@/components/artifacts/viewer-context";
import { appCss } from "./app-css";
import { builtCss, declarations, topLevel } from "./built-css";
import { createFakeApi } from "./fake-api";
import { read } from "./ratchet";
import { renderPage, settle } from "./render";

afterEach(() => cleanup());

const css = read("apps/web/src/layout.css");
const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("inserting messages does not invalidate time labels across every retained conversation in WebKit", async () => {
  const sheet = await builtCss();
  const labels = sheet.match(/[^{}]*\.ac-msg__via-label::?after[^{}]*(?=\{)/g) ?? [];
  expect(labels.length).toBeGreaterThan(0);
  // A sibling lookup on the mark followed by a descendant lookup on the label scans unrelated rows on insertion.
  for (const selector of labels) expect(selector).not.toMatch(/:has\(\s*\+/);
});

test("the package fan counts cards without watching every descendant for a third child", async () => {
  // The package styles load with chat. Even a page with no fan paid for this scan when a message arrived.
  const sheet = await builtCss("src/components/agent-package.css");
  expect(sheet).toContain(".agent-package__card");
  expect(sheet).not.toMatch(/:has\(\s*:nth-child\(/);
});

test("changing link icons in chat does not invalidate the issue assignee stack in WebKit", async () => {
  // Even a direct-child image check invalidated unrelated conversations with the board closed.
  const sheet = await builtCss("src/pages/issues.css");
  expect(sheet).toContain(".issue-faces");
  expect(sheet).not.toMatch(/\.issue-faces[^{}]*:has\(\s*>?\s*img\b/);
});

describe("an attachment's box is the same before and after what it holds loads: nothing under it moves", () => {
  const SIZES = ["width", "min-width", "max-width", "height", "min-height", "max-height", "aspect-ratio", "padding"];
  const box = (el: Element | null) => SIZES.map((p) => [p, styleOf(el as Element, p)]);

  /** One old attachment, whose message names it and no more: its boxes before its details come, and after. */
  async function loading(name: string, contentType: string, boxes: string[]) {
    const unstyle = applyStyles(await appCss("components/artifacts/attachment-tiles.css"));
    const api = createFakeApi();
    const details = Promise.withResolvers<ArtifactDetail>();
    api.artifacts.get = () => details.promise;
    await renderPage(
      <ArtifactViewerProvider>
        <div className="artifact-cards">
          <ArtifactCard artifact={{ id: "a-old", title: name, name } as ArtifactRef} alone />
        </div>
      </ArtifactViewerProvider>,
      { api, org: true },
    );
    const sizes = () => boxes.map((selector) => box(document.querySelector(selector)));
    expect(document.querySelector(".artifact-tile--loading")).not.toBeNull();
    const before = sizes();
    await act(async () =>
      details.resolve({
        id: "a-old",
        kind: "file",
        title: name,
        version: 1,
        shownVersion: 1,
        content: { kind: "file", name, contentType, size: 3, sha256: "" },
      } as ArtifactDetail),
    );
    await settle(4);
    expect(document.querySelector(".artifact-tile--loading")).toBeNull();
    const after = sizes();
    return { before, after, end: unstyle };
  }

  test("a picture of unknown size: the cover it will keep, the picture inside it whole", async () => {
    const { before, after, end } = await loading("tela.png", "image/png", [".artifact-tile", ".artifact-tile__cover"]);
    expect(after).toEqual(before);
    const cover = document.querySelector(".artifact-tile__cover") as HTMLElement;
    expect(styleOf(cover, "height")).toMatch(/^\d+px$/);
    const picture = cover.querySelector(".artifact-tile__picture img") as HTMLElement;
    expect([styleOf(picture, "object-fit"), styleOf(picture, "height")]).toEqual(["contain", "100%"]);
    end();
  });

  test("a video of unknown size: the player's box", async () => {
    const { before, after, end } = await loading("demo.mp4", "video/mp4", [".ac-video", ".ac-video__media"]);
    expect(after).toEqual(before);
    expect(styleOf(document.querySelector(".ac-video__media") as HTMLElement, "height")).toMatch(/^\d+px$/);
    end();
  });
});

test("the newest rows are never skipped: a message I send is its own height when the glide down reads the end", () => {
  // A row that just came in would start skipped, at the 56px placeholder: the glide would stop short of its real
  // height, and the list jump up the rest once it ends.
  const newest = ".channel__messages > [data-newest]";
  expect(last(topLevel(css), newest, "content-visibility")).toBe("visible");
  expect(last(topLevel(css), ".channel__messages .ac-msg", "content-visibility")).toBe("auto");
});
