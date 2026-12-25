import type { Memory } from "@agenteschat/client";
import { Field, Input, Textarea } from "@agenteschat/ui";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

export interface MemoryDraft {
  title: string;
  text: string;
}

export const memoryDraft = (m: Memory): MemoryDraft => ({ title: m.summary ?? "", text: m.text });

/** A memory's title and text, edited together: a text saved without its title loses it on the server. */
export function MemoryFields({
  id,
  draft,
  onChange,
  limit,
  hint,
}: {
  id: string;
  draft: MemoryDraft;
  onChange: (draft: MemoryDraft) => void;
  limit: ComponentProps<typeof Textarea>["limit"];
  hint?: ComponentProps<typeof Field>["hint"];
}) {
  const { t } = useTranslation();
  return (
    <div className="ac-form">
      <Field label={t("wiki.form.title")} id={`${id}-title`}>
        <Input maxLength={300} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} />
      </Field>
      <Field label={t("memory.text")} id={id} {...(hint ? { hint } : {})}>
        <Textarea
          rows={3}
          limit={limit}
          value={draft.text}
          onChange={(e) => onChange({ ...draft, text: e.target.value })}
        />
      </Field>
    </div>
  );
}
