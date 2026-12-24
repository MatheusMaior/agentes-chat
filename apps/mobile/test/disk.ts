import { mock } from "bun:test";
import "./native";

/** The files on the phone, by address: a stand-in for `expo-file-system`, after `native.tsx`'s own. They outlive the app being closed. */
export const disk = new Map<string, Uint8Array>();

type Part = string | { uri: string };
const addressOf = (parts: Part[]) => parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");

class File {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = addressOf(parts);
  }
  get exists() {
    return disk.has(this.uri);
  }
  get size() {
    return disk.get(this.uri)?.byteLength ?? 0;
  }
  private read() {
    const bytes = disk.get(this.uri);
    if (!bytes) throw new Error(`no file at ${this.uri}`);
    return bytes;
  }
  textSync() {
    return new TextDecoder().decode(this.read());
  }
  async bytes() {
    return this.read();
  }
  write(text: string) {
    if (!folders.has(this.uri.slice(0, this.uri.lastIndexOf("/")))) throw new Error(`no folder for ${this.uri}`);
    disk.set(this.uri, new TextEncoder().encode(text));
  }
  delete() {
    if (!disk.delete(this.uri)) throw new Error(`no file at ${this.uri}`);
  }
}

/** The system may clear the cache; the app's documents stay. */
const Paths = { document: "file:///documents", cache: "file:///cache" };
const folders = new Set(Object.values(Paths));

class Directory {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = addressOf(parts);
  }
  get exists() {
    return folders.has(this.uri);
  }
  create() {
    folders.add(this.uri);
  }
}

// What else the app takes from it still throws, named (`native.tsx`).
const lacking = await import("expo-file-system");
mock.module("expo-file-system", () => ({ ...lacking, File, Directory, Paths }));
