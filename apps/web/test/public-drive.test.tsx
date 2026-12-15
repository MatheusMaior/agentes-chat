import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";

afterEach(cleanup);

const file = { key: "poster", name: "poster.png", title: "Poster", preview: false, media: "image/png" };
const show = (single: boolean, files: (typeof file)[]) =>
  render(
    <I18nextProvider i18n={createI18n("en")}>
      <PublicDriveListing api="/api/public-drive/example" data={{ single, files, expiresAt: null }} />
    </I18nextProvider>,
  );

test("a public viewer only shows the named file with its own download", () => {
  const page = show(true, [file]);
  expect(page.getByRole("heading", { name: file.title })).toBeTruthy();
  expect(page.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    "/api/public-drive/example/poster/content",
  );
  expect(page.getByRole("img", { name: file.title }).getAttribute("src")).toBe(
    "/api/public-drive/example/poster/content",
  );
});

test("a legacy collection with one file or a listing with extra files offers no access", () => {
  for (const single of [false, true]) {
    const page = show(single, single ? [file, { ...file, key: "other" }] : [file]);
    expect(page.getByText("This link is unavailable")).toBeTruthy();
    expect(page.queryByText(file.title)).toBeNull();
    expect(page.queryByRole("link")).toBeNull();
    expect(page.queryByRole("img", { name: file.title })).toBeNull();
    page.unmount();
  }
});
