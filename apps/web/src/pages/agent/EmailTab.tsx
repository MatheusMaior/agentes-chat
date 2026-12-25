import {
  type Agent,
  type AgentEmailFilter,
  type AgentEmailItem,
  type AgentEmailState,
  type AgentEmailThread,
  type AgentEmailWriters,
  useAgentEmail,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useAgentEmailThread,
} from "@agenteschat/client";
import { EMAIL_SEARCH_MAX, heldReason, sentLine, unansweredReason } from "@agenteschat/client/lib/agent-email";
import { clockAt, formatShortDate, listTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { isEmail, sentText, sentLine as sentWords, visibleText } from "@agenteschat/client/lib/text";
import {
  Avatar,
  Button,
  Card,
  CardHeader,
  Chip,
  EmptyState,
  Icon,
  type IconName,
  MediaRowButton,
  Notice,
  Refreshing,
  SearchField,
  Segmented,
  Toolbar,
} from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentEmailHealth } from "@/components/AgentEmailHealth";
import { AskAgentButton } from "@/components/AskAgentButton";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { softBreaks } from "@/lib/soft-breaks";
import { CardHead, useAgentEdit } from "./context";
import { AgentEmailDialog } from "./EmailDialog";
import "./email.css";

/**
 * Email: the agent's own address and its conversations by it (ADR 0333), one open at a time in the same place. Every
 * name, subject and text here was typed by a stranger: shown as text, its links as they are written, no picture loaded,
 * and with the characters that turn its direction written out (`sentText`), or a file's name could pass for another. An
 * address has every unseen character written out (`visibleText`): it is what tells who really wrote.
 */
export function EmailTab({ mail, onMail }: { mail?: string; onMail?: (threadId: string | null) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const g = agentGrammar(agent.name);
  const [filter, setFilter] = useState<AgentEmailFilter>("all");
  const [q, setQ] = useState("");
  const search = useDeferredValue(q.trim());
  const [local, setLocal] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const copy = useCopy();
  const list = useAgentEmail(org.id, agent.id, { filter, q: search });
  const settings = useAgentEmailSettings(org.id, agent.id);
  const openId = onMail ? (mail ?? null) : local;
  const open = onMail ?? setLocal;

  // Closed, the keyboard goes back to the row that opened it.
  const rows = useRef<HTMLUListElement>(null);
  const left = useRef<string | null>(null);
  useEffect(() => {
    if (openId) left.current = openId;
    else if (left.current) {
      rows.current?.querySelector<HTMLElement>(`[data-mail="${CSS.escape(left.current)}"]`)?.focus();
      left.current = null;
    }
  }, [openId]);

  const first = list.data?.pages[0];
  const threads = list.data?.pages.flatMap((page) => page.threads) ?? [];
  const state = settings.data?.state ?? agent.email?.state ?? "off";
  const address = settings.data?.address ?? agent.email?.address ?? null;
  const writers = settings.data?.writers;
  const counts = first?.counts;

  if (openId)
    return (
      <EmailThread
        key={openId}
        id={openId}
        row={threads.find((thread) => thread.id === openId)}
        writers={writers}
        onBack={() => open(null)}
      />
    );

  // On its way back from a filter or a search with nothing in it, the list isn't empty: it hasn't come yet.
  const coming = list.isPlaceholderData && threads.length === 0;
  const any =
    threads.length > 0 || coming || filter !== "all" || Boolean(search) || Boolean(counts?.waiting || counts?.held);
  const paused = first?.notice === "workspace_paused";
  return (
    <Card as="section" className="agp-card" aria-labelledby="agent-email">
      <CardHead
        id="agent-email"
        icon="mail"
        title={
          <span className="agp-mail__address">{address ? softBreaks(address, "@.") : t("agentPage.tabs.email")}</span>
        }
        action={
          <span className="ac-acts ac-acts--icons">
            {address && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="copy"
                aria-label={t("agentEmail.copy")}
                title={t("agentEmail.copy")}
                onClick={() => void copy(address, t("agentEmail.copied"))}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="cog"
              aria-label={t("agentEmail.settings")}
              title={t("agentEmail.settings")}
              onClick={() => setSettingsOpen(true)}
            />
          </span>
        }
      />
      <AgentEmailHealth health={first?.health} />
      {first?.notice && (state === "on" || (paused && state === "creating")) && <CannotAnswer why={first.notice} />}
      {any && state !== "on" && <NotOn state={state} address={address} over />}
      {any && (
        <Toolbar
          size="sm"
          search={
            <SearchField
              size="sm"
              maxLength={EMAIL_SEARCH_MAX}
              aria-label={t("agentEmail.search")}
              placeholder={t("agentEmail.search")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onClear={() => setQ("")}
              clearLabel={t("filters.clearSearch")}
            />
          }
        >
          <Segmented
            size="sm"
            label={t("agentEmail.show")}
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: "all" as const, label: t("agentEmail.filter.all") },
              { value: "waiting" as const, label: t("agentEmail.filter.waiting"), count: counts?.waiting || undefined },
              { value: "held" as const, label: t("agentEmail.filter.held"), count: counts?.held || undefined },
            ]}
          />
        </Toolbar>
      )}
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {list.isLoading || coming ? (
          <LoadingList />
        ) : list.isError && !list.data ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : threads.length > 0 ? (
          <ul className="agp-list agp-mail" ref={rows}>
            {threads.map((thread) => (
              <li key={thread.id}>
                <EmailRow thread={thread} writers={writers} onOpen={() => open(thread.id)} />
              </li>
            ))}
          </ul>
        ) : search ? (
          <EmptyState
            size="inline"
            actions={
              <Button size="sm" onClick={() => setQ("")}>
                {t("filters.clearSearch")}
              </Button>
            }
          >
            {t("common.noMatch", { q: search })}
          </EmptyState>
        ) : filter === "waiting" ? (
          <EmptyState size="panel" title={t("agentEmail.empty.waiting")} />
        ) : filter === "held" ? (
          <EmptyState size="panel" title={t("agentEmail.empty.held")}>
            {t("agentEmail.empty.heldText", g)}
          </EmptyState>
        ) : any ? null : state === "on" ? (
          <EmptyState size="panel" agent={lookOf(agent) ?? true} title={t("agentEmail.empty.title")}>
            {t(
              writers === "team"
                ? "agentEmail.empty.textTeam"
                : writers !== "list"
                  ? "agentEmail.empty.text"
                  : settings.data?.writerRules.length
                    ? "agentEmail.empty.textList"
                    : "agentEmail.nobody",
              { ...g, org: org.name, address },
            )}
          </EmptyState>
        ) : (
          <NotOn state={state} address={address} />
        )}
      </Refreshing>
      {list.hasNextPage && threads.length > 0 && (
        <div className="agp-files__more">
          <Button size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("drive.loadMore")}
          </Button>
        </div>
      )}
      <AgentEmailDialog agent={agent} open={settingsOpen} onOpenChange={setSettingsOpen} />
    </Card>
  );
}

/** The agent takes no email now: switched off, its address on the way, or not made yet. `over`: above its email. */
function NotOn({ state, address, over }: { state: AgentEmailState; address: string | null; over?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const { update } = useAgentEmailMutations(org.id);
  const g = agentGrammar(agent.name);
  const title = t(
    state === "creating"
      ? "agentEmail.creating.title"
      : state === "failed"
        ? "agentEmail.failed.title"
        : "agentEmail.off.title",
    g,
  );
  const text =
    state === "creating"
      ? t("agentEmail.creating.text")
      : state === "failed"
        ? t("agentEmail.failed.text")
        : address
          ? t("agentEmail.off.text", { address })
          : t("agentEmail.off.textNew", g);
  const action = state !== "creating" && (
    <Button
      size={over ? "sm" : undefined}
      variant={over ? undefined : "primary"}
      icon={state === "off" ? "mail" : undefined}
      loading={update.isPending}
      onClick={() => update.mutate({ agentId: agent.id, enabled: true })}
    >
      {t(state === "failed" ? "common.retry" : "agentEmail.off.turnOn")}
    </Button>
  );
  return over ? (
    <Notice icon="mail" title={title} action={action || undefined} />
  ) : (
    <EmptyState size="panel" agent={lookOf(agent) ?? true} title={title} actions={action || undefined}>
      {text}
    </EmptyState>
  );
}

/** Why it answers nobody outside the workspace now. */
function CannotAnswer({ why }: { why: "plan" | "workspace_paused" }) {
  const { t } = useTranslation();
  const { agent, can, goTo, openWork } = useAgentEdit();
  const g = agentGrammar(agent.name);
  if (why === "workspace_paused")
    return (
      <Notice tone="warn" icon="pause">
        {t("agentEmail.notice.workspacePaused", g)}
      </Notice>
    );
  return (
    <Notice
      tone="warn"
      icon="alert"
      action={
        can("brain") ? (
          <Button size="sm" onClick={() => (isRightHand(agent) ? goTo("settings") : openWork("brain"))}>
            {t("agentEmail.notice.changePlan")}
          </Button>
        ) : undefined
      }
    >
      {t("agentEmail.notice.plan", g)}
    </Notice>
  );
}

/** What a conversation's row says of its state: nothing for one that goes on by itself. */
function useStateChip() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  return ({ state, reason, mine }: AgentEmailThread, writers: AgentEmailWriters | undefined): ReactNode => {
    if (state === "waiting")
      return (
        <Chip icon="waiting" tone="waiting">
          {t(mine ? "agentEmail.waitingYou" : "work.line.waitingApproval")}
        </Chip>
      );
    if (state === "held") return <Chip icon="shield">{heldReason(t, reason)}</Chip>;
    if (state === "failed") return <Chip icon="alert">{t("agentEmail.notDelivered")}</Chip>;
    if (state === "not_answered")
      return (
        <Chip icon={reason === "run_failed" ? "alert" : "info"}>
          {unansweredReason(t, reason, { agent: agent.name, org: org.name, writers }) ?? t("agentEmail.notAnswered")}
        </Chip>
      );
    return null;
  };
}

/** One conversation: who with and when, its subject, then its state or how it goes on. */
function EmailRow({
  thread,
  writers,
  onOpen,
}: {
  thread: AgentEmailThread;
  writers: AgentEmailWriters | undefined;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { agent } = useAgentEdit();
  const chip = useStateChip()(thread, writers);
  const address = visibleText(thread.address);
  const name = sentWords(thread.name ?? "");
  const who = name || address;
  return (
    <MediaRowButton
      data-mail={thread.id}
      className="ac-mediarow--row ac-mediarow--dense"
      face={<Avatar kind="person" name={who} size="sm" />}
      name={softBreaks(who, "@.")}
      // Whoever writes picks the name: only the address tells two of one name apart.
      meta={name ? softBreaks(address, "@.") : undefined}
      end={<span className="agp-mail__when">{listTime(t, i18n.language, thread.at)}</span>}
      onClick={onOpen}
    >
      <span className="agp-mail__subject">{sentWords(thread.subject) || t("approval.email.noSubject")}</span>
      {chip ??
        (thread.snippet && (
          <span className="agp-mail__line">
            {thread.lastIsOurs && <Icon name="reply" size={14} className="agp-mail__ours" label={`${agent.name}:`} />}
            {sentWords(thread.snippet)}
          </span>
        ))}
    </MediaRowButton>
  );
}

/** One conversation, the oldest email first. `row`: its line in the list, shown until the conversation comes. */
function EmailThread({
  id,
  row,
  writers,
  onBack,
}: {
  id: string;
  row: AgentEmailThread | undefined;
  writers: AgentEmailWriters | undefined;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const navigate = useNavigate();
  const g = agentGrammar(agent.name);
  const thread = useAgentEmailThread(org.id, agent.id, id);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  const now = thread.data ?? row;
  const subject = sentWords(now?.subject ?? "") || t("approval.email.noSubject");
  const items = thread.data?.items ?? [];
  // The agent never reads one held back.
  const last = items.findLast((item) => item.state !== "held");
  // What became of its answer is the conversation's to say: the email that waited for it carries no reason of its own.
  const why = now && unansweredReason(t, now.reason, { agent: agent.name, org: org.name, writers });
  const unanswered =
    thread.data?.state === "not_answered" && !items.findLast((item) => item.direction === "in")?.reason
      ? thread.data.reason === "run_failed"
        ? t("agentEmail.runFailed", g)
        : why && t("agentEmail.unanswered", { reason: why })
      : null;
  const other = last && (last.direction === "in" ? last.fromAddress : last.to[0]);
  return (
    <>
      <Button ref={back} size="sm" variant="ghost" icon="chevronLeft" className="agp-mail__back" onClick={onBack}>
        {t("agentEmail.back")}
      </Button>
      {thread.isError && !thread.data ? (
        <ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
      ) : (
        <Card as="section" className="agp-card" aria-labelledby="agent-mail-subject">
          <CardHeader
            id="agent-mail-subject"
            title={<span className="agp-mail__address">{now ? subject : t("common.loading")}</span>}
            action={
              last && (
                <AskAgentButton
                  size="sm"
                  agent={agent}
                  label={t("agentEmail.ask", g)}
                  // None of the stranger's words: what is in the draft goes to the agent as the person's own.
                  draft={
                    other && isEmail(other)
                      ? t("agentEmail.askDraft", {
                          address: visibleText(other),
                          date: formatShortDate(i18n.language, last.at),
                        })
                      : undefined
                  }
                />
              )
            }
          />
          {now?.state === "waiting" && (
            <Notice
              icon="waiting"
              action={
                now.mine && (
                  <Button
                    size="sm"
                    onClick={() =>
                      void navigate({
                        to: "/org/$orgId/notifications",
                        params: { orgId: org.id },
                        search: { filter: "waiting" },
                      })
                    }
                  >
                    {t("agentEmail.seeRequest")}
                  </Button>
                )
              }
            >
              {t(now.mine ? "agentEmail.waits" : "agentEmail.waitsOther", g)}
            </Notice>
          )}
          {thread.isLoading ? (
            <LoadingList count={2} />
          ) : (
            <ol className="agp-list agp-mail__thread">
              {thread.data?.more && <li className="agp-mail__fact">{t("agentEmail.earlier")}</li>}
              {items.map((item, i) => (
                <EmailItem
                  key={item.id}
                  item={item}
                  // Every read moves it, also one that finds the same: what is said of an email's age moves with it.
                  readAt={thread.dataUpdatedAt}
                  agent={agent}
                  writers={writers}
                  answers={thread.data?.more || items.slice(0, i).some((before) => before.direction === "in")}
                />
              ))}
            </ol>
          )}
          {unanswered && (
            <FactLine icon={thread.data?.reason === "not_needed" ? "info" : "alert"}>{unanswered}</FactLine>
          )}
        </Card>
      )}
    </>
  );
}

const FactLine = ({ icon, children }: { icon: IconName; children: ReactNode }) => (
  <p className="agp-mail__fact ac-iconline">
    <Icon name={icon} size={14} />
    <span>{children}</span>
  </p>
);

/** One email. `answers`: something came in before it, so one the agent sent answers it. */
function EmailItem({
  item,
  readAt,
  agent,
  writers,
  answers,
}: {
  item: AgentEmailItem;
  readAt: number;
  agent: Agent;
  writers: AgentEmailWriters | undefined;
  answers: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const g = agentGrammar(agent.name);
  const ours = item.direction === "out";
  const held = item.state === "held";
  const name = sentWords(item.fromName ?? "");
  const from = visibleText(item.fromAddress);
  const who = ours ? agent.name : name || from;
  const addresses = (all: string[]) => ({ people: all.map(visibleText).join(", ") });
  const to = ours ? t("agentEmail.to", addresses(item.to)) : null;
  const cc = item.cc.length > 0 ? t("agentEmail.cc", addresses(item.cc)) : null;
  // One address fits beside the name. More of them take the row's width under it.
  const toOne = item.to.length < 2 && !cc;
  const beside = ours ? toOne && to : name && from;
  const people = [toOne ? null : to, cc].filter(Boolean);
  const sent = ours ? sentLine(t, item, readAt) : null;
  const unanswered =
    !ours && !held ? unansweredReason(t, item.reason, { agent: agent.name, org: org.name, writers }) : null;
  const approver = item.sentBy && item.sentBy !== "itself" ? item.sentBy.userId : null;
  const left = item.state !== "sending" && item.state !== "failed";
  const approverName = approver && dir.memberById.get(approver)?.name;
  return (
    <li className="ac-mediarow ac-mediarow--dense">
      <span className="ac-mediarow__face">
        {ours ? (
          <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
        ) : (
          <Avatar kind="person" name={who} size="sm" />
        )}
      </span>
      <span className="ac-mediarow__head">
        <b>{softBreaks(who, "@.")}</b>
        {beside && <span className="ac-mediarow__meta">{softBreaks(beside, "@.")}</span>}
      </span>
      <time className="ac-mediarow__end agp-mail__when" dateTime={item.at}>
        {clockAt(i18n.language, item.at)}
      </time>
      <div className="ac-mediarow__body">
        {people.length > 0 && <span className="agp-mail__people">{softBreaks(people.join(" · "), "@.")}</span>}
        {held ? (
          <FactLine icon="shield">{t("agentEmail.heldBack", { ...g, reason: heldReason(t, item.reason) })}</FactLine>
        ) : (
          item.text && <p className="agp-mail__text">{sentText(item.text)}</p>
        )}
        {item.attachments.length > 0 && (
          <span className="agp-mail__files">
            {item.attachments.map((file, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two files of one email may have one name
              <Chip key={i} icon="file">
                {sentWords(file.name) || t("live.conversation.untitled")}
              </Chip>
            ))}
          </span>
        )}
        {ours && item.sentBy && (approver || left) && (
          <FactLine icon={approver ? "approve" : "reply"}>
            {approver
              ? approverName
                ? t("agentEmail.approvedBy", { person: approverName })
                : t("agentEmail.approvedByGone")
              : t(answers ? "agentEmail.answeredItself" : "agentEmail.sentItself")}
          </FactLine>
        )}
        {sent && (
          <FactLine icon={item.state === "sending" || item.state === "sent" ? "clock" : "alert"}>{sent}</FactLine>
        )}
        {unanswered && <FactLine icon="info">{t("agentEmail.unanswered", { reason: unanswered })}</FactLine>}
      </div>
    </li>
  );
}
