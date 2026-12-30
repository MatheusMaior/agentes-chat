import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { fileSaver, saveBlob } from "@/components/artifacts/fileSaver";
import { objectUrls } from "@/lib/object-urls";

interface ClickedAnchor {
  href: string;
  download: string;
  rel: string;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

describe("fileSaver", () => {
  let clicked: ClickedAnchor[] = [];
  let fetchCalls: { url: string; credentials: RequestCredentials | undefined }[] = [];
  let createdBlobs: Blob[] = [];
  let originalClick: typeof HTMLAnchorElement.prototype.click;
  let originalFetch: typeof globalThis.fetch;
  let originalCreate: typeof objectUrls.create;
  let originalRevoke: typeof objectUrls.revoke;
  let originalTopDesc: PropertyDescriptor | undefined;

  const setEmbedded = (mode: "top" | "iframe" | "throwing") => {
    if (mode === "top") {
      Object.defineProperty(window, "top", { configurable: true, value: window });
    } else if (mode === "iframe") {
      Object.defineProperty(window, "top", { configurable: true, value: {} });
    } else {
      Object.defineProperty(window, "top", {
        configurable: true,
        get() {
          throw new DOMException("Blocked cross-origin frame access", "SecurityError");
        },
      });
    }
  };

  beforeEach(() => {
    clicked = [];
    fetchCalls = [];
    createdBlobs = [];
    originalClick = HTMLAnchorElement.prototype.click;
    originalFetch = globalThis.fetch;
    originalCreate = objectUrls.create;
    originalRevoke = objectUrls.revoke;
    originalTopDesc = Object.getOwnPropertyDescriptor(window, "top");

    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      clicked.push({
        href: this.getAttribute("href") ?? "",
        download: this.download,
        rel: this.rel,
      });
    };

    objectUrls.create = (blob: Blob) => {
      createdBlobs.push(blob);
      return `blob:mock/${createdBlobs.length}`;
    };
    objectUrls.revoke = () => {};

    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push({ url, credentials: init?.credentials });
        return new Response("spreadsheet-bytes", {
          status: 200,
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition":
              "attachment; filename=\"Relatorio_Mensal.xlsx\"; filename*=UTF-8''Relat%C3%B3rio%20Mensal.xlsx",
          },
        });
      },
      { preconnect: originalFetch.preconnect },
    );
  });

  afterEach(() => {
    HTMLAnchorElement.prototype.click = originalClick;
    globalThis.fetch = originalFetch;
    objectUrls.create = originalCreate;
    objectUrls.revoke = originalRevoke;
    if (originalTopDesc) {
      Object.defineProperty(window, "top", originalTopDesc);
    } else {
      Object.defineProperty(window, "top", { configurable: true, value: window });
    }
  });

  test("clicks anchor directly without fetch when running top-level", async () => {
    setEmbedded("top");
    const url = "/api/app/organizations/org-1/artifacts/art-1/file?version=1";

    fileSaver.save(url, "report.xlsx");
    await flush();

    expect(fetchCalls).toHaveLength(0);
    expect(clicked).toEqual([{ href: url, download: "report.xlsx", rel: "noopener" }]);
  });

  test("fetches same-origin /api/ downloads with same-origin credentials when embedded in an iframe", async () => {
    setEmbedded("iframe");
    const url = "/api/app/organizations/org-1/artifacts/art-1/file?version=1";

    fileSaver.save(url, "fallback.xlsx");
    await flush();

    expect(fetchCalls).toEqual([{ url, credentials: "same-origin" }]);
    expect(createdBlobs).toHaveLength(1);
    expect(await createdBlobs[0]?.text()).toBe("spreadsheet-bytes");
    expect(clicked).toEqual([{ href: "blob:mock/1", download: "Relatório Mensal.xlsx", rel: "noopener" }]);
  });

  test("falls back to caller name when Content-Disposition is missing", async () => {
    setEmbedded("iframe");
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push({ url, credentials: init?.credentials });
        return new Response("csv,data", { status: 200 });
      },
      { preconnect: originalFetch.preconnect },
    );

    fileSaver.save("/api/app/organizations/org-1/usage/people.csv", "usage-2026-12-30.csv");
    await flush();

    expect(fetchCalls).toHaveLength(1);
    expect(clicked).toEqual([{ href: "blob:mock/1", download: "usage-2026-12-30.csv", rel: "noopener" }]);
  });

  test("treats SecurityError on window.top as embedded iframe", async () => {
    setEmbedded("throwing");
    const url = "/api/app/organizations/org-1/artifacts/art-2/file";

    fileSaver.save(url, "sheet.xlsx");
    await flush();

    expect(fetchCalls).toEqual([{ url, credentials: "same-origin" }]);
    expect(clicked[0]?.href).toBe("blob:mock/1");
  });

  test("uses direct anchor without fetch for cross-origin signed URLs and blob/data URLs inside an iframe", async () => {
    setEmbedded("iframe");
    const signedUrl = "https://storage.example.com/bucket/report.xlsx?X-Amz-Signature=abc";
    const dataUrl = "data:text/csv;charset=utf-8,a%2Cb";

    fileSaver.save(signedUrl, "report.xlsx");
    fileSaver.save(dataUrl, "transcript.csv");
    saveBlob(new Blob(["local-bytes"]), "local.txt");
    await flush();

    expect(fetchCalls).toHaveLength(0);
    expect(clicked).toEqual([
      { href: signedUrl, download: "report.xlsx", rel: "noopener" },
      { href: dataUrl, download: "transcript.csv", rel: "noopener" },
      { href: "blob:mock/1", download: "local.txt", rel: "noopener" },
    ]);
  });

  test("falls back to direct anchor when authenticated fetch returns a non-OK status", async () => {
    setEmbedded("iframe");
    globalThis.fetch = Object.assign(async () => new Response("Unauthorized", { status: 401 }), {
      preconnect: originalFetch.preconnect,
    });
    const url = "/api/app/organizations/org-1/artifacts/art-3/file";

    fileSaver.save(url, "secret.xlsx");
    await flush();

    expect(createdBlobs).toHaveLength(0);
    expect(clicked).toEqual([{ href: url, download: "secret.xlsx", rel: "noopener" }]);
  });
});
