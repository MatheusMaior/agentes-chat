import { expect, test } from "bun:test";
import { mayDelete, standsForSomething } from "@agenteschat/engine";
import { mayDelete as offered } from "../../../packages/client/src/lib/message-changes";

const PLACES = ["channel", "dm", "task", "file", "code"] as const;
const AUTHORS = [
  { type: "person", id: "me" },
  { type: "person", id: "someone" },
  { type: "agent", id: "me" },
  { type: "agent", id: "ada" },
  { type: "app", id: "hook" },
] as const;
const METAS = ["", "threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession", "approvalId"];

test("the menu offers Delete exactly where the server takes it: every place, author, role and root", () => {
  let allowed = 0;
  for (const kind of PLACES)
    for (const author of AUTHORS)
      for (const administrator of [false, true])
        for (const key of METAS) {
          const meta = key ? { [key]: { id: "x" } } : {};
          const who = { userId: "me", administrator, kind };
          const row = { authorType: author.type, authorUserId: author.type === "person" ? author.id : null, meta };
          const server = mayDelete(row, who) && !standsForSomething(row);
          expect({
            who,
            author,
            key,
            may: offered({ author, meta } as unknown as Parameters<typeof offered>[0], who),
          }).toEqual({
            who,
            author,
            key,
            may: server,
          });
          if (server) allowed++;
        }
  // Mine anywhere, as an administrator or not (5 places, 2 roles), and the four others' in a channel, for one role;
  // each with the two metas that stand for nothing else.
  expect(allowed).toBe((5 * 2 + 4) * 2);
});
