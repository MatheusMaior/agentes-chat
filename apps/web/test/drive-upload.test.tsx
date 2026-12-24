import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, type ArtifactDetail, NetworkError, type UploadOptions } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(cleanup);

const GB = 1024 ** 3;
const sized = (name: string, size: number) => {
  const file = new File(["x"], name, { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: size });
  return file;
};
const click = (el: Element) => act(async () => fireEvent.click(el));
const pick = (input: Element | null, files: File[]) =>
  act(async () => fireEvent.change(input as HTMLInputElement, { target: { files } }));
const driveInput = () => document.querySelector("input[data-upload-input]");
const card = () => document.querySelector<HTMLElement>(".drive-uploads");

/** The app on a server that takes files of up to 10 GB, whose uploads the test answers. */
function slowUploads() {
  const api: ApiClient = createFakeApi(seedState());
  const { authConfig } = api.account;
  api.account.authConfig = async () => ({ ...(await authConfig()), maxFileBytes: 10 * GB });
  const sent: { name: string; options: UploadOptions; done: () => void; fail: (e: Error) => void }[] = [];
  const real = api.artifacts.upload;
  api.artifacts.upload = (orgId, file, options, upload = {}) =>
    new Promise<ArtifactDetail>((resolve, reject) => {
      const stopped = () => reject(Object.assign(new Error("stopped"), { name: "AbortError" }));
      upload.signal?.addEventListener("abort", stopped);
      const done = () => resolve(real(orgId, new File(["x"], file.name, { type: file.type }), options));
      sent.push({ name: file.name, options: upload, done, fail: reject });
    });
  return { api, sent };
}
const leaving = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

test("a large file: how much went, the page asks before it closes, and the card goes once it is in the Drive", async () => {
  const { api, sent } = slowUploads();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(8);
  await pick(driveInput(), [sized("show.mp4", 3 * GB)]);
  await settle(2);
  expect(leaving()).toBe(true);
  await act(async () => sent[0]?.options.onProgress?.(0.426));
  expect(within(card() as HTMLElement).getByText("42%")).toBeTruthy();
  await act(async () => sent[0]?.done());
  await settle(6);
  expect(card()).toBeNull();
  expect(leaving()).toBe(false);
  expect(screen().getByText("“show.mp4” está no Drive.")).toBeTruthy();
});

test("the server's limit is the one checked, said in the unit it reads best in", async () => {
  const { api, sent } = slowUploads();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(8);
  await pick(driveInput(), [sized("tudo.mp4", 10 * GB + 1)]);
  await settle(2);
  expect(screen().getByRole("alert").textContent).toContain("“tudo.mp4” passa de 10 GB, o limite por arquivo.");
  expect(sent).toHaveLength(0);
  expect(card()).toBeNull();
});

test("one file stops without a word and the next goes; one that failed stays, to go again", async () => {
  const { api, sent } = slowUploads();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(8);
  await pick(driveInput(), [sized("um.mp4", GB), sized("dois.mp4", GB)]);
  await settle(2);
  expect(sent.map((s) => s.name)).toEqual(["um.mp4"]);
  await click(screen().getByRole("button", { name: "Cancelar o envio de um.mp4" }));
  await settle(2);
  expect(sent[0]?.options.signal?.aborted).toBe(true);
  expect(screen().queryByRole("alert")).toBeNull();
  expect(sent.map((s) => s.name)).toEqual(["um.mp4", "dois.mp4"]);

  await act(async () => sent[1]?.fail(new NetworkError(new Error("offline"))));
  await settle(2);
  expect(within(card() as HTMLElement).getByText("1 arquivo não foi enviado")).toBeTruthy();
  // Why is on the card, not in a toast over it.
  expect(within(card() as HTMLElement).getByText(/conexão/)).toBeTruthy();
  expect(screen().queryByRole("alert")).toBeNull();
  expect(leaving()).toBe(false);
  await click(within(card() as HTMLElement).getByRole("button", { name: "Tentar de novo" }));
  await settle(2);
  expect(sent.map((s) => s.name)).toEqual(["um.mp4", "dois.mp4", "dois.mp4"]);
  await act(async () => sent[2]?.done());
  await settle(6);
  expect(card()).toBeNull();
});

test("a file taken out of the message stops going up", async () => {
  const { api, sent } = slowUploads();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  await pick(document.querySelector('.ac-composer input[type="file"]'), [sized("show.mp4", GB)]);
  await settle(2);
  await act(async () => sent[0]?.options.onProgress?.(0.5));
  expect(screen().getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");
  expect(leaving()).toBe(true);
  await click(screen().getByRole("button", { name: "Remover show.mp4" }));
  await settle(2);
  expect(sent[0]?.options.signal?.aborted).toBe(true);
  expect(leaving()).toBe(false);
  expect(screen().queryByRole("alert")).toBeNull();
});
