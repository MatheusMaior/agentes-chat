import { type Message, useEditMessage } from "@agenteschat/client";
import { focusIdle } from "@agenteschat/ui";
import { type RefObject, useEffect, useRef, useState } from "react";
import { type DraftStore, draftStore } from "./useComposerDraft";

/**
 * A message of mine in the composer, to change its words. Its text is a draft of its own: what I was writing waits
 * untouched and is in the box again once this ends, with the focus either way. `stop` leaves it for something else: what
 * was typed over it is there when it is edited again. `cancel` throws that away.
 */
export function useMessageEdit(orgId: string, composer: RefObject<HTMLTextAreaElement | null>) {
  const edit = useEditMessage(orgId);
  const saving = edit.isPending;
  const [editing, setEditing] = useState<{ message: Message; draft: DraftStore } | null>(null);
  const unsaved = useRef(new Map<string, { from: string; draft: DraftStore }>());
  const was = useRef({ editing, saving });
  useEffect(() => {
    const before = was.current;
    was.current = { editing, saving };
    const box = composer.current;
    if (!box) return;
    if (before.editing !== editing) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(box.value.length, box.value.length);
    }
    // Refused: the box, off while it saved, lost the focus with it.
    else if (before.saving && !saving && focusIdle()) box.focus({ preventScroll: true });
  }, [editing, saving, composer]);
  const cancel = () => {
    if (editing) unsaved.current.delete(editing.message.id);
    setEditing(null);
  };
  return {
    message: editing?.message ?? null,
    draft: editing?.draft ?? null,
    saving,
    start: (message: Message) => {
      const left = unsaved.current.get(message.id);
      const draft = left?.from === message.body ? left.draft : draftStore(message.body);
      unsaved.current.set(message.id, { from: message.body, draft });
      setEditing({ message, draft });
    },
    stop: () => setEditing(null),
    cancel,
    save: (body: string, onSaved: (message: Message) => void) => {
      if (!editing) return;
      if (body === editing.message.body.trim()) return cancel();
      edit.mutate(
        { messageId: editing.message.id, body },
        {
          onSuccess: (message) => {
            onSaved(message);
            unsaved.current.delete(message.id);
            setEditing((now) => (now === editing ? null : now));
          },
        },
      );
    },
  };
}
