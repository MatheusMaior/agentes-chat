import { describe, expect, test } from "bun:test";
import { readAction } from "../../src/features/channel-sectors/logic";

describe("Marcar como lida or não lida in a conversation's long press, as the web's right click", () => {
  const ME = "u-ana";
  const line = (over: object) => ({ authorType: "person", authorId: null, ...over });

  test("while unread, lida; once read, não lida when someone else wrote last; a muted channel, neither", () => {
    expect(readAction(3, line({ authorId: ME }), ME)).toBe("read");
    // A channel names its author.
    expect(readAction(0, line({ authorId: "u-bento" }), ME)).toBe("unread");
    expect(readAction(0, line({ authorId: ME }), ME)).toBeNull();
    expect(readAction(0, line({ authorId: "u-bento" }), ME, true)).toBeNull();
    expect(readAction(0, null, ME)).toBeNull();
  });

  test("a DM's line says mine: an agent's or the other person's words offer não lida, my own never", () => {
    expect(readAction(0, line({ authorType: "agent", mine: false }), ME)).toBe("unread");
    expect(readAction(0, line({ mine: false }), ME)).toBe("unread");
    expect(readAction(0, line({ mine: true }), ME)).toBeNull();
    // Heard live, a line names its author in place of `mine`.
    expect(readAction(0, line({ authorId: ME }), ME)).toBeNull();
  });
});
