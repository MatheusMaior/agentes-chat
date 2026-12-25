import { describe, expect, test } from "bun:test";
import { readAction } from "../../src/features/channel-sectors/logic";

describe("Marcar como lida or não lida in a conversation's long press, as the web's right click", () => {
  const ME = "u-ana";
  const line = (over: object) => ({ authorType: "person", authorId: null, ...over });

  test("while unread, lida; once read, não lida when someone else wrote last; a muted channel, neither", () => {
    expect(readAction(true, line({ authorId: ME }), ME)).toBe("read");
    // A channel names its author.
    expect(readAction(false, line({ authorId: "u-bento" }), ME)).toBe("unread");
    expect(readAction(false, line({ authorId: ME }), ME)).toBeNull();
    expect(readAction(false, line({ authorId: "u-bento" }), ME, true)).toBeNull();
    expect(readAction(false, null, ME)).toBeNull();
  });

  test("a DM's line says mine: an agent's or the other person's words offer não lida, my own never", () => {
    expect(readAction(false, line({ authorType: "agent", mine: false }), ME)).toBe("unread");
    expect(readAction(false, line({ mine: false }), ME)).toBe("unread");
    expect(readAction(false, line({ mine: true }), ME)).toBeNull();
    // Heard live, a line names its author in place of `mine`.
    expect(readAction(false, line({ authorId: ME }), ME)).toBeNull();
  });
});
