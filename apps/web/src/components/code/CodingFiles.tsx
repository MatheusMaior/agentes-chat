import { type CodingFile, linesOf, type SentNote, useCodingDiff } from "@agenteschat/client";
import { parsePatch } from "@agenteschat/client/lib/artifacts";
import { codeLangOfPath, highlightCode } from "@agenteschat/client/lib/code";
import { Button, Icon, PixelSpinner, Textarea } from "@agenteschat/ui";
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { LineCounts } from "./SessionParts";
import "./coding-files.css";

/** A session of days changes more files than a person reads at once: the biggest first, the rest behind a press. */
const MANY = 8;
const FEW = 6;
/** A long file comes in pieces: thousands of rows at once hold the page. */
const LINES = 400;

export interface CommentLine {
  path: string;
  line: number;
  text: string;
}

export function CodingFiles({
  id,
  version,
  files,
  total,
  open,
  onOpen,
  notes,
  onComment,
  sectionRef,
}: {
  id: string;
  version: string;
  files: CodingFile[];
  total: number;
  open: string[];
  onOpen: (paths: string[]) => void;
  notes: Map<string, SentNote[]>;
  /** Null: this person can't ask for changes now. */
  onComment: ((note: CommentLine) => Promise<boolean>) | null;
  sectionRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useTranslation();
  const [every, setEvery] = useState(false);
  const many = files.length > MANY;
  const shown = many && !every ? files.slice(0, FEW) : files;
  const all = files.every((f) => open.includes(f.path));
  return (
    <section ref={sectionRef} className="coding-files" aria-label={t("coding.changes")}>
      <header className="coding-files__head">
        <span>{t("coding.session.changed", { count: total })}</span>
        <LineCounts {...linesOf(files)} />
        {!many && files.length > 1 && (
          <Button variant="ghost" size="sm" onClick={() => onOpen(all ? [] : files.map((f) => f.path))}>
            {t(all ? "coding.session.closeAll" : "coding.session.openAll")}
          </Button>
        )}
      </header>
      <div className="coding-files__list">
        {shown.map((file) => (
          <FileRow
            key={file.path}
            id={id}
            version={version}
            file={file}
            open={open.includes(file.path)}
            onToggle={() =>
              onOpen(open.includes(file.path) ? open.filter((p) => p !== file.path) : [...open, file.path])
            }
            notes={notes.get(file.path) ?? []}
            onComment={onComment}
          />
        ))}
        {many && (
          <Button variant="bare" className="coding-files__more" onClick={() => setEvery(!every)}>
            {every
              ? t("coding.session.fewerFiles")
              : t("coding.session.moreFiles", { count: Math.max(files.length, total) - FEW })}
          </Button>
        )}
      </div>
    </section>
  );
}

function FileRow({
  id,
  version,
  file,
  open,
  onToggle,
  notes,
  onComment,
}: {
  id: string;
  version: string;
  file: CodingFile;
  open: boolean;
  onToggle: () => void;
  notes: SentNote[];
  onComment: ((note: CommentLine) => Promise<boolean>) | null;
}) {
  const { t } = useTranslation();
  const body = useId();
  const cut = file.path.lastIndexOf("/") + 1;
  const mark = file.change === "create" ? "created" : file.change === "delete" ? "deleted" : null;
  return (
    <section className="coding-file" aria-label={file.path}>
      <Button variant="bare" className="coding-file__head" aria-expanded={open} aria-controls={body} onClick={onToggle}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={16} tone="muted" />
        <span className="coding-file__path" dir="ltr">
          {file.path.slice(0, cut)}
          <b>{file.path.slice(cut)}</b>
        </span>
        {mark && (
          <span className="coding-file__mark" data-mark={mark}>
            {t(`coding.session.${mark}`)}
          </span>
        )}
        <LineCounts {...file} />
      </Button>
      <div id={body} hidden={!open}>
        {open && <FileCode id={id} version={version} path={file.path} notes={notes} onComment={onComment} />}
      </div>
    </section>
  );
}

function FileCode({
  id,
  version,
  path,
  notes,
  onComment,
}: {
  id: string;
  version: string;
  path: string;
  notes: SentNote[];
  onComment: ((note: CommentLine) => Promise<boolean>) | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const diff = useCodingDiff(org.id, id, path, version, true);
  const patch = diff.data?.patch ?? "";
  const lines = useMemo(() => parsePatch(patch), [patch]);
  const code = useMemo(
    () => highlightCode(lines.map((l) => (l.kind === "hunk" ? "" : l.text)).join("\n"), codeLangOfPath(path)),
    [lines, path],
  );
  const [upTo, setUpTo] = useState(LINES);
  const [on, setOn] = useState<number | null>(null);
  // What didn't go, by its line: written again there, not lost.
  const [unsent, setUnsent] = useState<Record<number, string>>({});
  const comment = async (i: number, line: number, text: string) => {
    setOn(null);
    const sent = await onComment?.({ path, line, text });
    setUnsent((all) => ({ ...all, [i]: sent === false ? text : "" }));
    if (sent === false) setOn((now) => now ?? i);
  };
  if (!diff.data)
    return (
      <div className="coding-file__state">
        {diff.isError ? <ErrorState error={diff.error} onRetry={() => void diff.refetch()} /> : <LoadingLine />}
      </div>
    );
  const said = (kind: string) =>
    kind === "add" || kind === "del" ? (
      <span className="ac-visually-hidden">{t(kind === "add" ? "artifacts.added" : "artifacts.removed")}</span>
    ) : null;
  // A comment whose line left the change since still says what was asked, under the file.
  const placed = new Set(lines.slice(0, upTo).flatMap((l) => (l.new === null ? [] : [l.new])));
  return (
    <div className="coding-file__code">
      {lines.slice(0, upTo).map((line, i) => {
        // biome-ignore-start lint/suspicious/noArrayIndexKey: a patch's lines, in order
        if (line.kind === "hunk") return i > 0 && <div key={i} className="coding-line--gap" />;
        const no = line.new ?? line.old;
        return (
          <div key={i}>
            <div className="coding-line" data-kind={line.kind} data-on={(line.new !== null && on === i) || undefined}>
              <span className="coding-line__no" aria-hidden="true">
                {no}
              </span>
              <code>
                {said(line.kind)}
                {code[i]?.map((token, k) => (
                  <span key={k} className={token.kind === "plain" ? undefined : `code-tok code-tok--${token.kind}`}>
                    {token.text}
                  </span>
                ))}
              </code>
              {onComment && line.new !== null && (
                <Button
                  variant="bare"
                  className="coding-line__add"
                  aria-label={t("coding.session.comment", { line: line.new })}
                  onClick={() => setOn(i)}
                >
                  <span>
                    <Icon name="plus" size={14} />
                  </span>
                </Button>
              )}
            </div>
            {on === i && line.new !== null && onComment && (
              <NewNote
                initial={unsent[i] ?? ""}
                onClose={() => {
                  setUnsent((all) => ({ ...all, [i]: "" }));
                  setOn(null);
                }}
                onSend={(text) => void comment(i, line.new ?? 0, text)}
              />
            )}
            {line.new !== null &&
              notes.filter((n) => n.line === line.new).map((note) => <Sent key={note.key} note={note} />)}
          </div>
        );
        // biome-ignore-end lint/suspicious/noArrayIndexKey: a patch's lines, in order
      })}
      {notes
        .filter((n) => !placed.has(n.line))
        .map((note) => (
          <Sent key={note.key} note={note} away />
        ))}
      {lines.length > upTo && (
        <Button variant="bare" className="coding-files__more" onClick={() => setUpTo(upTo + LINES * 2)}>
          {t("coding.session.moreLines", { count: lines.length - upTo })}
        </Button>
      )}
      {lines.length === 0 && <p className="coding-file__state">{t("coding.session.noCode")}</p>}
      {lines.length > 0 && lines.length <= upTo && diff.data.partial && (
        <p className="coding-file__state">{t("coding.session.partial")}</p>
      )}
    </div>
  );
}

function Sent({ note, away = false }: { note: SentNote; away?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="coding-note" data-sent="">
      {away && <span className="coding-note__line">{t("coding.session.atLine", { line: note.line })}</span>}
      <p>{note.text}</p>
      <span className="coding-note__fate" data-done={note.done || undefined}>
        {note.done ? <Icon name="check" size={14} /> : <PixelSpinner size={14} />}
        {t(note.done ? "agentPage.activity.done" : "agentPage.activity.running")}
      </span>
    </div>
  );
}

function NewNote({
  initial,
  onSend,
  onClose,
}: {
  initial: string;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial);
  const box = useRef<HTMLDivElement>(null);
  // The whole note in sight, its buttons too.
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, []);
  const send = () => text.trim() && onSend(text.trim());
  return (
    <div className="coding-note" ref={box}>
      <Textarea
        autoFocus
        rows={2}
        aria-label={t("coding.session.commentHint")}
        placeholder={t("coding.session.commentHint")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          } else if (e.key === "Escape") {
            // Only the note closes, not the panel around it.
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <div className="ac-acts">
        <Button size="sm" variant="primary" disabled={!text.trim()} onClick={send}>
          {t("coding.session.askChange")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
