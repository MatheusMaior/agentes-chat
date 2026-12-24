import { describe, expect, test } from "bun:test";
import type { Artifact } from "@agenteschat/client";
import {
  DRIVE_TOP,
  DRIVE_TYPES,
  driveBare,
  driveFilters,
  driveKinds,
  driveListFilters,
  driveView,
  folderSteps,
  keepsLooking,
  matchesType,
} from "../../src/features/drive/logic";

const item = (kind: Artifact["kind"], title: string) => ({ kind, title });

describe("the Drive's type chips", () => {
  test("each chip narrows the list on the server to the kinds that can hold its type", () => {
    expect(driveKinds("all")).toBeUndefined();
    expect(driveKinds("documents")).toEqual(["document", "file"]);
    expect(driveKinds("images")).toEqual(["file"]);
    expect(driveKinds("tables")).toEqual(["table", "file"]);
    expect(driveKinds("diffs")).toEqual(["diff"]);
    expect(driveFilters("", "all")).toEqual({});
    expect(driveFilters("plano", "all")).toEqual({ q: "plano" });
    expect(driveFilters("plano", "documents")).toEqual({ q: "plano", kinds: ["document", "file"] });
  });

  test("a screen lists its folder while browsing; words or a chip look through the whole Drive", () => {
    expect(driveListFilters("", "all", "f1")).toEqual({ folderId: "f1" });
    expect(driveListFilters("plano", "all", "f1")).toEqual({ q: "plano" });
    expect(driveListFilters("", "documents", "f1")).toEqual({ kinds: ["document", "file"] });
    // The top level as the Drive opens: its key is the one read ahead on the iPhone's toolbar.
    expect(driveListFilters("", "all", null)).toEqual({ folderId: null });
    expect(DRIVE_TOP).toEqual({ folderId: null });
  });

  test("whatever the server sends for a chip, the phone keeps only the files its name says are of the type", () => {
    for (const type of DRIVE_TYPES) {
      const kinds = driveKinds(type);
      // Every match is of a kind the server was asked for.
      for (const a of [
        item("document", "Plano"),
        item("table", "Vendas"),
        item("diff", "Ajuste"),
        item("file", "notas.md"),
        item("file", "foto.png"),
        item("file", "planilha.csv"),
      ])
        if (matchesType(a, type))
          expect({ type, a, ok: !kinds || kinds.includes(a.kind) }).toEqual({ type, a, ok: true });
    }
    expect(matchesType(item("file", "foto.png"), "documents")).toBe(false);
    expect(matchesType(item("file", "foto.png"), "images")).toBe(true);
  });

  test("past the pages read, the next one comes by itself until a page of matches or none left, never twice at once", () => {
    const at = { matched: 3, wanted: 24, hasNextPage: true, fetching: false, placeholder: false, failed: false };
    expect(keepsLooking(at)).toBe(true);
    expect(keepsLooking({ ...at, matched: 24 })).toBe(false);
    expect(keepsLooking({ ...at, hasNextPage: false })).toBe(false);
    expect(keepsLooking({ ...at, fetching: true })).toBe(false);
    // The last filter's list, shown while the new one loads, says nothing about the new one's pages.
    expect(keepsLooking({ ...at, placeholder: true })).toBe(false);
    // A page that failed waits for the person: asking again at once would never stop.
    expect(keepsLooking({ ...at, failed: true })).toBe(false);
  });

  test("a chip with nothing found yet shows the rows' shape while it looks, then says nothing matched", () => {
    const at = { loading: false, failed: false, matched: 0, hasNextPage: true, placeholder: false, filtered: true };
    expect(driveView(at)).toBe("loading");
    expect(driveView({ ...at, hasNextPage: false, placeholder: true })).toBe("loading");
    expect(driveView({ ...at, hasNextPage: false })).toBe("noMatch");
    expect(driveView({ ...at, hasNextPage: false, filtered: false })).toBe("empty");
    expect(driveView({ ...at, matched: 2 })).toBe("grid");
    expect(driveView({ ...at, loading: true })).toBe("loading");
    expect(driveView({ ...at, failed: true })).toBe("failed");
  });
});

describe("a Drive with nothing and a folder's path", () => {
  test("search and filters only where there is something to sift: a search that finds nothing keeps them", () => {
    expect(driveBare("empty", 0)).toBe(true);
    expect(driveBare("empty", 2)).toBe(false);
    expect(driveBare("noMatch", 0)).toBe(false);
    expect(driveBare("loading", 0)).toBe(false);
    expect(driveBare("grid", 0)).toBe(false);
  });

  test("the path names the folders above, never the folder its title names, and nothing right under the Drive", () => {
    const reports = { id: "f1", name: "Reports" };
    const year = { id: "f2", name: "2026" };
    expect(folderSteps([], "Drive")).toEqual([]);
    expect(folderSteps([reports], "Drive")).toEqual([]);
    expect(folderSteps([reports, year], "Drive")).toEqual([
      { id: null, name: "Drive" },
      { id: "f1", name: "Reports" },
    ]);
  });
});
