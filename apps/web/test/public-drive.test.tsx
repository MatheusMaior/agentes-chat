import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@/i18n";
import { PublicDriveListing } from "@/public-drive/PublicDrive";
import { PublicHome, ReportForm } from "@/public-drive/PublicPages";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  cleanup();
});
const server = { product: "Northwind", report: true };

const file = { key: "poster", name: "poster.png", title: "Poster", preview: false, media: "image/png" };
const draw = (page: ReactNode) => render(<I18nextProvider i18n={createI18n("en")}>{page}</I18nextProvider>);
const show = (single: boolean, files: (typeof file)[], from = server) =>
  draw(<PublicDriveListing code="example" data={{ single, files, expiresAt: null }} server={from} />);

test("a public viewer only shows the named file with its own download", () => {
  const page = show(true, [file]);
  expect(page.getByRole("heading", { name: file.title })).toBeTruthy();
  expect(page.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    "/api/public-drive/example/poster/content?download",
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
    expect(page.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/report#example"]);
    expect(page.queryByRole("img", { name: file.title })).toBeNull();
    page.unmount();
  }
});

test("every state of a link's page starts with the notice, Report only where someone reads reports", () => {
  const notice = "Made by a user or an agent. Not verified by Northwind.";
  for (const data of [undefined, null, { single: true, files: [file], expiresAt: null }]) {
    const page = draw(<PublicDriveListing code="example" data={data} server={server} />);
    expect(page.getByRole("main").firstElementChild?.textContent).toBe(`${notice} Report`);
    expect(page.queryByRole("img", { name: /agentes/i })).toBeNull();
    page.unmount();
  }
  const page = show(true, [file], { ...server, report: false });
  expect(page.getByRole("main").firstElementChild?.textContent).toBe(notice);
});

test("the notice is drawn exactly as the server wrote it into the page, so nothing moves", () => {
  // The same words as apps/server/test/drive-links.test.ts.
  const page = show(true, [file], { product: "agentes.chat", report: true });
  expect(page.getByRole("main").firstElementChild?.outerHTML).toBe(
    '<div role="note" class="ac-notice ac-actline ac-notice--warn public-drive__notice"><p class="ac-notice__text"><span>Made by a user or an agent. Not verified by agentes.chat. <a class="ac-link public-drive__report" href="/report#example">Report</a></span></p></div>',
  );
});

test("the first page of the address says what is there", () => {
  const page = draw(<PublicHome server={server} />);
  expect(page.getByRole("heading", { level: 1 }).textContent).toMatch(/They aren't verified by Northwind\.$/);
  expect(page.getByRole("link", { name: "Report" }).getAttribute("href")).toBe("/report");
});

test("a report goes once with the link already filled in, and a refusal keeps what was written", async () => {
  const sent: unknown[] = [];
  let answer = 404;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(null, { status: answer });
  }) as unknown as typeof fetch;
  const link = "https://files.example.com/s/example";
  const page = draw(<ReportForm link={link} />);
  const send = page.getByRole("button", { name: "Send report" }) as HTMLButtonElement;
  expect((page.getByLabelText("Link") as HTMLInputElement).value).toBe(link);
  expect(send.disabled).toBe(true);
  fireEvent.click(page.getByRole("radio", { name: "It is harmful software" }));
  fireEvent.change(page.getByLabelText("Details (optional)"), { target: { value: " A fake update " } });
  fireEvent.click(send);
  await waitFor(() => expect(page.getByText("This link is unavailable")).toBeTruthy());
  answer = 429;
  fireEvent.click(send);
  await waitFor(() => expect(page.getByText("Too many tries. Try again later.")).toBeTruthy());
  answer = 204;
  fireEvent.click(send);
  // The pressed button is gone: the thanks hold the focus, under the page's own title.
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Thanks. We'll look at it."));
  expect(page.getByRole("heading", { level: 1 }).textContent).toBe("Report a link");
  expect(page.queryByRole("button")).toBeNull();
  expect(sent).toEqual(Array(3).fill({ link, reason: "malware", details: "A fake update" }));
});
