import { useState } from "react";
import { useMeId } from "./hooks";

/** What each person typed and hasn't saved, and the saved text they started from. In memory: gone with the app. */
const unsaved = new Map<string, { from: string; text: string }>();

/**
 * A text written in a sheet, which a flick takes away with no way to ask first: opened again, what this person typed is
 * still there, until it is saved or `forget` drops it. `id` names what it is the text of; `saved`: what it holds now. Once
 * that changes, what was typed over the old one is dropped, so saving never undoes someone else's change. `kept`: it
 * opened with words typed before, for the sheet to offer the saved ones back. With no `id` nothing is kept: a name, or
 * words that may hold a password.
 */
export function useKeptText(id: string | undefined, saved = "") {
  const key = `${useMeId() ?? ""}:${id}`;
  const [opened] = useState(() => {
    const was = unsaved.get(key);
    return was?.from === saved ? was.text : saved;
  });
  const [text, setText] = useState(opened);
  return {
    text,
    kept: opened !== saved,
    write: (next: string) => {
      if (next === saved) unsaved.delete(key);
      else if (id) unsaved.set(key, { from: saved, text: next });
      setText(next);
    },
    forget: () => void unsaved.delete(key),
  };
}
