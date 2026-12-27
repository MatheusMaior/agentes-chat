import { beforeEach, expect, mock, test } from "bun:test";

/** The phone's folder of faces, by file name; null once signing out deleted it. */
let files: Map<string, string> | null = new Map();
const folder = {
  get exists() {
    return files !== null;
  },
  create: () => {
    files = new Map();
  },
  delete: () => {
    files = null;
  },
};
mock.module("expo-file-system", () => ({
  Directory: class {
    constructor() {
      // biome-ignore lint/correctness/noConstructorReturn: the one folder there is.
      return folder;
    }
  },
  File: class {
    constructor(
      _: unknown,
      readonly name: string,
    ) {}
    get exists() {
      return files?.has(this.name) === true;
    }
    textSync = () => files?.get(this.name) ?? "";
    delete = () => files?.delete(this.name);
    write(what: string | Uint8Array) {
      if (!files) throw new Error("no such folder");
      if (full && this.name.endsWith(".png")) throw new Error("no space left");
      if (this.name === "index.json") kept.push(Object.keys(JSON.parse(String(what))).length);
      files.set(this.name, String(what));
    }
  },
}));
let kept: number[] = [];
let full = false;
let drawn: string[] = [];
/** Runs as an agent's face is drawn. */
let meanwhile: (id: string) => void = () => undefined;
mock.module("expo", () => ({
  requireOptionalNativeModule: () => ({ directory: () => "file:///faces", keepRing: () => undefined }),
}));
mock.module("react-native", () => ({ PixelRatio: { get: () => 3 } }));
mock.module("@shopify/react-native-skia", () => ({
  FilterMode: {},
  ImageFormat: { PNG: 4 },
  MipmapMode: {},
  Skia: {},
}));
mock.module("../src/features/live-activity/faces", () => ({
  faceKey: (look: { color: string }) => look.color,
  stillFace: (id: string) => {
    drawn.push(id);
    meanwhile(id);
    if (id === "broken") throw new Error("a look no drawing knows");
    return { encodeToBytes: () => new Uint8Array([1]) };
  },
}));
mock.module("../src/features/push-faces/ring-frames", () => ({ ringNumbers: async () => new Float32Array(1) }));
mock.module("../src/features/push-faces/others", () => ({ saveOtherFaces: async () => true }));
mock.module("../src/lib/api", () => ({ createApi: () => ({}) }));
mock.module("../src/lib/auth", () => ({ appHeaders: () => ({}), readCookie: async () => null }));
mock.module("../src/lib/photo", () => ({ photoSource: () => null }));
mock.module("../src/lib/server-choice", () => ({ serverOf: (place: string) => place }));
mock.module("../src/lib/push-registration", () => ({ keptRegistration: () => "", registrationDue: () => false }));

const { writePushFaces } = await import("../src/features/push-faces/faces");
const { forgetPushFaces } = await import("../src/features/push-faces/native");

const agents = (...ids: string[]) => ids.map((id) => ({ id, look: { color: "sky" } as never }));
const twelve = Array.from({ length: 12 }, (_, i) => `a${i}`);
const write = (...ids: string[]) =>
  writePushFaces({ place: "https://example.com", agents: agents(...ids), people: [] });

beforeEach(() => {
  files = new Map();
  kept = [];
  drawn = [];
  meanwhile = () => undefined;
});

test("the list of what is drawn is kept as it goes, so an app closed meanwhile goes on from there", async () => {
  await write(...twelve);
  expect(kept).toEqual([5, 10, 12]);
  drawn = [];
  await write(...twelve);
  expect(drawn).toEqual([]);
});

test("an agent whose look can't be drawn isn't tried again until it changes", async () => {
  await write("broken", "ada");
  expect(files?.has("ada.png")).toBe(true);
  drawn = [];
  await write("broken", "ada");
  expect(drawn).toEqual([]);
});

test("a face the phone had no room for is drawn again the next time", async () => {
  full = true;
  await write("ada");
  full = false;
  expect(files?.has("ada.png")).toBe(false);
  await write("ada");
  expect(files?.has("ada.png")).toBe(true);
});

test("signing out stops the drawing, and nothing of that account is saved after", async () => {
  meanwhile = (id) => void (id === "a2" && forgetPushFaces());
  await write(...twelve);
  expect(drawn).toEqual(["a0", "a1", "a2"]);
  expect(files).toBeNull();
});
