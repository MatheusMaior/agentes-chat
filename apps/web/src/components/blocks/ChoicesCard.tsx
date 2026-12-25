import { useAnswerChoices, useArtifact, useChoices } from "@agenteschat/client";
import {
  answeredFirst,
  type ChoiceDraft,
  choiceDetail,
  choiceFailure,
  choiceSummary,
  emptyDraft,
  moveStep,
  otherChoice,
  pickChoice,
} from "@agenteschat/client/lib/choices";
import { whenAt } from "@agenteschat/client/lib/format";
import { MAX_MESSAGE_LENGTH } from "@agenteschat/client/lib/message-length";
import { Button, CloseButton, codeAndBold, overLimit, Spinner, Textarea } from "@agenteschat/ui";
import { type KeyboardEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { AnswerWords, type RequestAnswer, RequestCard, RequestChoices } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { inlineWords } from "@/lib/markdown";
import { useToast } from "@/lib/toast";
import "./blocks.css";

/**
 * An agent asks the person to pick (ADR 0124), drawn as an agent's question is (`ask_user`, the question card): the
 * agent's sky and face, "Question", the question at a message's size, the options as its rows with their number keys
 * (an option's description a quiet line under it), and "Another answer" the last row, opening a field to write the
 * answer instead, sent with Send (or Enter). Several questions go one at a time: "1 of 2" on the first line, Back, the
 * dots and Next at the footer's end. A click (or its number, or arrows and Enter) answers at once: it goes to the agent
 * as the person's message, and the card then shows everyone what was asked and what was picked, as a decided question.
 * The × folds the card for this reader only. The app's own card, like a vote: a pick is an act of the person's, and the
 * card waits on no one in particular, so it never joins the bar of requests waiting for you.
 */
export function ChoicesCard({ id, version }: { id: string; version?: number }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const artifact = useArtifact(org.id, id, version);
  const query = useChoices(org.id, id);
  const answer = useAnswerChoices(org.id, id);
  const [draft, setDraft] = useState<ChoiceDraft | null>(null);
  const [closed, setClosed] = useState(false);
  // "Another answer" open on the question in view, and what is being written there.
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const list = useRef<HTMLFieldSetElement>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  const limit = useTextLimit(MAX_MESSAGE_LENGTH, "choices.tooLongFix");
  const a = artifact.data;
  if (a?.content.kind !== "choices" || !query.data) {
    return (
      <div className="live-block ac-msgcard live-block--loading" aria-busy="true">
        <Spinner />
        <span>{t("blocks.building")}</span>
      </div>
    );
  }
  const { questions } = a.content;
  const answered = query.data.answer;
  const agent = dir.anyAgent(a.createdBy.id);
  const several = questions.length > 1;

  if (answered) {
    // A decided question: what was asked stays, and who picked what, and when, where the options were. One question:
    // its words, then "You answered: …". Several: each with what was picked, then who chose.
    const summary = choiceSummary(questions, answered.picks, answered.others);
    const name = dir.memberById.get(answered.userId)?.name ?? t("blocks.someone");
    const by = answered.userId === me.user.id ? null : name;
    const only = several ? undefined : summary[0];
    const how: RequestAnswer = {
      done: true,
      text: only ? (
        by ? (
          <Trans
            i18nKey="question.answered"
            values={{ name: by, answer: only.label }}
            components={{ b: <AnswerWords text={only.label} /> }}
            {...TYPED_VALUES}
          />
        ) : (
          <Trans
            i18nKey="question.answeredByYou"
            values={{ answer: only.label }}
            components={{ b: <AnswerWords text={only.label} /> }}
            {...TYPED_VALUES}
          />
        )
      ) : (
        t("choices.answeredBy", { name })
      ),
      time: whenAt(t, i18n.language, answered.at),
    };
    return (
      <RequestCard
        id={id}
        kind="question"
        agent={agent}
        label={a.title}
        mine={false}
        lead={only?.question}
        body={
          several ? (
            <ul className="choices__summary">
              {summary.map((s) => (
                <li key={s.question}>
                  <span className="choices__asked">{inlineWords(s.question, "sq")}</span>
                  <span className="choices__picked" data-written={s.written ? "" : undefined}>
                    {codeAndBold(s.label, "s")}
                  </span>
                </li>
              ))}
            </ul>
          ) : undefined
        }
        answer={how}
        // In a conversation it folds to one line: what was picked for one question, how many for several.
        receipt={
          several
            ? by
              ? t("choices.receiptBy", { name: by, count: questions.length })
              : t("choices.receipt", { count: questions.length })
            : how.text
        }
        what={a.title}
      />
    );
  }

  if (closed) {
    return (
      <p className="choices__closed">
        <span>{t("choices.closed", { title: a.title })}</span>
        <button type="button" className="ac-link" onClick={() => setClosed(false)}>
          {t("choices.reopen")}
        </button>
      </p>
    );
  }

  const d = draft ?? emptyDraft(questions);
  const q = questions[d.step];
  if (!q) return null;
  const other = otherChoice(q);
  const picked = d.picks[d.step];
  const mark = t(a.content.goOn ? "choices.goingWith" : "choices.recommended");
  // Another question's options replace the focused button: the first of them takes the focus, so keys keep working.
  const focusFirst = () =>
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(".rq__choice")?.focus());
  const closeWriting = () => {
    setWriting(false);
    setText("");
  };
  const pick = (option: number, written?: string) => {
    if (answer.isPending) return;
    const next = pickChoice(d, option, written);
    setDraft(next.draft);
    closeWriting();
    if (next.send)
      answer.mutate(next.send, {
        onError: (e) => {
          if (!answeredFirst(e)) {
            const words = { failed: t("choices.failed"), fix: t("choices.tooLongFix") };
            toast.show(choiceFailure(t, i18n.language, e, words), "error");
          }
          void query.refetch();
        },
      });
    else focusFirst();
  };
  // What was written before on this question comes back in the field.
  const write = () => {
    setText(d.others[d.step] ?? "");
    setWriting(true);
  };
  const tooLong = overLimit(text, limit);
  const send = () => {
    const words = text.trim();
    if (words && !tooLong) pick(other, words);
  };
  const go = (next: ChoiceDraft) => {
    setDraft(next);
    closeWriting();
  };
  // The number keys are the list's own (`RequestChoices`); Up and Down move between its rows, Left and Right between
  // the questions.
  const onKeyDown = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>(".rq__choice") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at >= 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const by = e.key === "ArrowDown" ? 1 : -1;
      rows[(at + by + rows.length) % rows.length]?.focus();
    } else if (several && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      const next = moveStep(d, e.key === "ArrowRight" ? 1 : -1);
      go(next);
      if (next !== d) focusFirst();
    }
  };
  return (
    <RequestCard
      id={id}
      kind="question"
      agent={agent}
      label={a.title}
      mine={false}
      source={several ? t("choices.step", { step: d.step + 1, total: questions.length }) : undefined}
      close={<CloseButton label={t("choices.close")} onClick={() => setClosed(true)} />}
      lead={q.question}
      body={
        <>
          <fieldset ref={list} className="choices__options" aria-label={q.question} onKeyDown={onKeyDown}>
            <RequestChoices
              choices={q.options.map((o, i) => ({
                label: o.label,
                description: choiceDetail(o, mark),
                picked: picked === i,
                busy: answer.isPending && picked === i,
              }))}
              words={codeAndBold}
              onPick={pick}
              disabled={answer.isPending}
              other={
                writing
                  ? undefined
                  : {
                      label: t("ask.otherAnswer"),
                      onClick: write,
                      ref: reopen,
                      picked: picked === other,
                      description: d.others[d.step] ?? undefined,
                    }
              }
            />
          </fieldset>
          {writing && (
            <div className="rq__field">
              <Textarea
                rows={2}
                autoGrow
                autoFocus
                value={text}
                limit={limit}
                placeholder={t("question.placeholder")}
                aria-label={t("question.placeholder")}
                disabled={answer.isPending}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
            </div>
          )}
        </>
      }
      actions={
        writing ? (
          <>
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={!text.trim() || tooLong || answer.isPending}
              loading={answer.isPending}
            >
              {t("channel.send")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={answer.isPending}
              onClick={() => {
                closeWriting();
                // The button leaves with the field: focus goes back to the row that opened it.
                requestAnimationFrame(() => reopen.current?.focus());
              }}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : undefined
      }
      end={
        several && (
          <>
            <Button size="sm" variant="ghost" disabled={d.step === 0} onClick={() => go(moveStep(d, -1))}>
              {t("choices.back")}
            </Button>
            <span className="choices__dots" aria-hidden="true">
              {questions.map((qq, i) => (
                <span
                  key={qq.question}
                  className="choices__dot"
                  data-on={i === d.step ? "" : undefined}
                  data-done={d.picks[i] !== null ? "" : undefined}
                />
              ))}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={d.step === questions.length - 1 || picked === null}
              onClick={() => go(moveStep(d, 1))}
            >
              {t("choices.next")}
            </Button>
          </>
        )
      }
      what={q.question}
      onSubmit={writing ? send : undefined}
      locked={answer.isPending}
    />
  );
}
