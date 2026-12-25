import { Input, Textarea } from "@agenteschat/ui";
import { type ClipboardEvent, type ComponentProps, useState } from "react";

/**
 * A field whose value never shows. A one-line field drops the line breaks of what is pasted, which breaks a private
 * key or a JSON credential, so a paste with several lines turns it into a masked box that keeps them; `lines` starts
 * as that box. One line copied with the break after it is still one line.
 */
export function SecretInput({
  value,
  onValue,
  lines = false,
  invalid,
  autoFocus,
  ...props
}: Pick<
  ComponentProps<typeof Input>,
  "invalid" | "disabled" | "placeholder" | "autoComplete" | "autoFocus" | "aria-label"
> & {
  "data-1p-ignore"?: boolean;
  value: string;
  onValue: (value: string) => void;
  lines?: boolean;
}) {
  const [pasted, setPasted] = useState(false);
  const shared = { autoComplete: "off", ...props, value, invalid, spellCheck: false };
  if (lines || pasted) {
    const keepInside = (e: ClipboardEvent) => e.preventDefault();
    return (
      <Textarea
        {...shared}
        className="ac-input--masked"
        rows={3}
        autoFocus={pasted || autoFocus}
        autoCapitalize="none"
        onChange={(e) => onValue(e.target.value)}
        onCopy={keepInside}
        onCut={keepInside}
      />
    );
  }
  return (
    <Input
      {...shared}
      type="password"
      autoFocus={autoFocus}
      onChange={(e) => onValue(e.target.value)}
      onPaste={(e) => {
        const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
        if (!text.trim().includes("\n")) return;
        e.preventDefault();
        const { selectionStart, selectionEnd } = e.currentTarget;
        onValue(value.slice(0, selectionStart ?? value.length) + text + value.slice(selectionEnd ?? value.length));
        setPasted(true);
      }}
    />
  );
}
