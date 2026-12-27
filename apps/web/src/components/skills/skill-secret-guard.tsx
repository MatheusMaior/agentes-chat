import { type FoundKey, findSecret, readAfterRemoval, withoutSecret } from "@agenteschat/client/lib/api-key-text";
import { useRef, useState } from "react";
import { KeyGuardDialog } from "@/components/NoAi";

/**
 * Before a skill's text is saved: each key or password in it is asked about, one at a time, and nothing is saved until
 * the person chooses. `onRemove` gets what takes the one asked about out of each text, which stays unsaved.
 */
export function useSkillSecretGuard(onRemove: (out: (text: string) => string) => void) {
  const [ask, setAsk] = useState<{ found: FoundKey; text: string; again: () => void } | null>(null);
  const kept = useRef<string[]>([]);
  const guard = (text: string, save: () => void, passed: { saved?: string; told?: string } = {}) => {
    const found = findSecret(text, { ...passed, kept: kept.current });
    if (found) setAsk({ found, text, again: () => guard(text, save, passed) });
    else save();
  };
  return {
    guard,
    /** Another text begins: what was saved anyway in the last one is asked about again. */
    reset: () => {
      kept.current = [];
    },
    dialog: (
      <KeyGuardDialog
        skill
        ask={ask}
        onClose={() => setAsk(null)}
        onAnyway={() => {
          if (!ask) return;
          kept.current.push(ask.found.key);
          setAsk(null);
          ask.again();
        }}
        onRemove={() => {
          if (!ask) return;
          kept.current.push(...readAfterRemoval(ask.text, ask.found));
          setAsk(null);
          onRemove((text) => withoutSecret(text, ask.found));
        }}
      />
    ),
  };
}
