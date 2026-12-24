/**
 * The app's "Send a report" panel, plain DOM so the cover (no React there) and Preferences share it: notes for what's
 * missing, the note and reply address, everything that's sent behind a disclosure (Copy report in it), then Cancel and
 * Send. With sending off, Copy report is the main button. Sent, it shows the report's code.
 */
import { redactCommon } from "@agenteschat/adapters/redact";
import { replyAddressOk } from "@agenteschat/client/lib/problem-report";
import { invoke } from "@tauri-apps/api/core";
import type { DesktopTranslations } from "../i18n/keys.en";
import { fillIn } from "../ui/time";
import { type DesktopReport, reportText, type SendAnswer } from "./report";
import "./report.css";

const NOTE_MAX = 2000;

export interface PanelOptions {
  words: DesktopTranslations["report"];
  /** The report, or why it couldn't be made (shown, with Copy and Send off). */
  report: DesktopReport | null;
  notes?: string[];
  /** The buttons are the app's own (`.ac-btn`), where the app's styles are loaded. */
  kitButtons?: boolean;
  onClose: () => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The panel's words in a React window: the raw templates (the panel fills them in), English under what's missing. */
export function reportWords(i18n: {
  language: string;
  getResource(lng: string, ns: string, key: string): unknown;
}): DesktopTranslations["report"] {
  return {
    ...(i18n.getResource("en", "translation", "desktop.report") as DesktopTranslations["report"]),
    ...(i18n.getResource(i18n.language, "translation", "desktop.report") as Partial<DesktopTranslations["report"]>),
  };
}

/** Builds the panel into `host` (emptied first). Returns a function that removes it. */
export function mountReportPanel(
  host: HTMLElement,
  { words, report, notes = [], kitButtons = false, onClose }: PanelOptions,
) {
  const button = (text: string, primary: boolean) => {
    const node = el(
      "button",
      kitButtons ? `ac-btn${primary ? " ac-btn--primary" : ""}` : primary ? "is-primary" : "",
      text,
    );
    node.type = "button";
    return node;
  };
  const panel = el("div", "dk-report");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", words.title);
  host.replaceChildren(panel);
  let on = true;
  void invoke<boolean>("problem_report_on").then(
    (yes) => {
      on = yes;
      draw();
    },
    () => undefined,
  );
  let note = "";
  let replyTo = "";
  let busy = false;
  let error = "";

  const copy = (text: string, button: HTMLButtonElement, label: string) =>
    void navigator.clipboard.writeText(text).then(() => {
      button.textContent = words.copied;
      setTimeout(() => {
        button.textContent = label;
      }, 2000);
    });

  function sentView(id: string) {
    panel.replaceChildren(
      el("h2", "dk-report__title", fillIn(words.sentTitle, { id })),
      el(
        "p",
        "dk-report__lead",
        replyTo.trim() ? fillIn(words.sentTextReply, { email: replyTo.trim() }) : words.sentText,
      ),
    );
    const acts = el("div", "dk-report__acts");
    const code = button(words.copyCode, false);
    code.addEventListener("click", () => copy(id, code, words.copyCode));
    const done = button(words.done, true);
    done.addEventListener("click", onClose);
    acts.append(code, done);
    panel.append(acts);
    done.focus();
  }

  function draw() {
    const title = el("h2", "dk-report__title", words.title);
    const list = el("ul", "dk-report__notes");
    for (const n of [...notes, ...(on ? [] : [words.offApp])]) list.append(el("li", "", n));

    const noteLabel = el("label", "dk-report__label", words.noteLabel);
    const noteBox = el("textarea", "dk-report__input");
    noteBox.id = "dk-report-note";
    noteLabel.htmlFor = noteBox.id;
    noteBox.rows = 3;
    noteBox.value = note;
    noteBox.disabled = busy;

    const emailLabel = el("label", "dk-report__label", words.emailLabel);
    const emailBox = el("input", "dk-report__input");
    emailBox.id = "dk-report-email";
    emailLabel.htmlFor = emailBox.id;
    emailBox.type = "email";
    emailBox.autocomplete = "off";
    emailBox.value = replyTo;
    emailBox.disabled = busy;
    const emailHelp = el("p", "dk-report__help");

    const all = el("details", "dk-report__all");
    const summary = el("summary", "", words.showAll);
    const text = el("pre", "dk-report__text");
    all.append(summary, text);

    const errorLine = el("p", "dk-report__error", error);
    errorLine.setAttribute("role", "alert");

    const acts = el("div", "dk-report__acts");
    const cancel = button(words.cancel, false);
    cancel.disabled = busy;
    cancel.addEventListener("click", onClose);
    // Sending on: Copy report sits with what it copies. Off: it is the way to share it.
    const copyButton = button(words.copy, !on);
    copyButton.disabled = busy || !report;
    copyButton.addEventListener(
      "click",
      () => report && copy(reportText(report, note, replyTo), copyButton, words.copy),
    );
    const send = button(busy ? words.sending : words.send, true);

    const sync = () => {
      const bad = !replyAddressOk(replyTo);
      // Only a wrong address gets a line: the label already says the email is for a reply.
      emailHelp.textContent = bad ? words.emailInvalid : "";
      emailHelp.hidden = !bad;
      emailHelp.classList.toggle("is-bad", bad);
      emailBox.setAttribute("aria-invalid", String(bad));
      send.disabled = busy || !report || bad || note.trim().length > NOTE_MAX;
      if (report) text.textContent = reportText(report, note, replyTo);
    };
    noteBox.addEventListener("input", () => {
      note = noteBox.value;
      sync();
    });
    emailBox.addEventListener("input", () => {
      replyTo = emailBox.value;
      sync();
    });
    send.addEventListener("click", () => {
      if (!report || send.disabled) return;
      busy = true;
      error = "";
      draw();
      const sent = {
        ...report,
        note: note.trim() ? redactCommon(note.trim()).slice(0, NOTE_MAX) : null,
        replyTo: replyTo.trim() || null,
      };
      void invoke<SendAnswer>("problem_report_send", { json: JSON.stringify(sent) })
        .catch((): SendAnswer => ({ error: "unreachable" }))
        .then((answer) => {
          busy = false;
          if (answer.id) return sentView(answer.id);
          error =
            answer.error === "rate_limited"
              ? fillIn(words.errorRate, { minutes: String(Math.max(1, Math.ceil((answer.retryAfterS ?? 60) / 60))) })
              : answer.error === "unreachable"
                ? words.errorUnreachable
                : words.errorRefused;
          draw();
        });
    });
    if (on) all.append(copyButton);
    acts.append(cancel, ...(on ? [send] : [copyButton]));
    panel.replaceChildren(
      title,
      ...(list.childElementCount ? [list] : []),
      noteLabel,
      noteBox,
      emailLabel,
      emailBox,
      emailHelp,
      ...(report ? [all] : []),
      ...(error ? [errorLine] : []),
      acts,
    );
    sync();
  }

  const esc = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !busy) onClose();
  };
  document.addEventListener("keydown", esc);
  draw();
  return () => {
    document.removeEventListener("keydown", esc);
    host.replaceChildren();
  };
}
