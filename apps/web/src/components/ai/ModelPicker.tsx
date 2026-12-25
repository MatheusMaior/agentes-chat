import type { Agent, Message } from "@agenteschat/client";
import { useAiAccounts, useAiStatus } from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { mayPickModel } from "@agenteschat/client/lib/brain-picker";
import { aiStateOf } from "@agenteschat/client/lib/no-ai";

import { modelStandInKey } from "@agenteschat/client/lib/plan-usage";
import { planOf } from "@agenteschat/client/lib/plans";

import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { BrainIcon, Button, cx, EventPill, EventPillAction, Icon, ProviderLogo } from "@agenteschat/ui";

import { type ReactElement, type ReactNode, type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePlanHold } from "@/components/ai/plan-hold";
import { useConnectAi } from "@/components/connect-ai-context";

import { useOrg } from "@/components/org-context";
import { useAgentThinks } from "@/hooks/useAgentThinks";

import { UseOnAgentsDialog } from "./UseOnAgents";
import { WhoThinksDialog } from "./WhoThinksDialog";
import "./model-picker.css";

/**
 * How much the button says where its line is short of room (a DM's header, `DmHeadLine`): its whole line, its model
 * alone ("Opus 5.5" of "Opus 5.5 pelo plano do Claude"), or its maker's mark alone, as one of the header's glyphs.
 */
export type ModelPickerForm = "full" | "model" | "mark";

interface ModelPickerButtonProps {
  agent: Agent;
  size?: "sm" | "row" | "status";
  className?: string;
  /** In it after the model, on a `status` line. */
  after?: ReactNode;
  form?: ModelPickerForm;
}

/**
 * The words in the button for its `form`: the model alone where it has a shorter name than its line (`short`), else
 * the line, and none for the mark. Saying less than the whole line, the product's tip says it whole (`data-tip-whole`,
 * `data-tip-cut`), on the button and on the read-only label.
 */
function FormWords({ text, short, form }: { text: string; short?: string | null; form: ModelPickerForm }) {
  const shown = form === "model" && short ? short : text;
  const cut = form === "mark" || shown !== text;
  return (
    <span className="mp-label__text" {...(cut ? { "data-tip-whole": text, "data-tip-cut": "" } : {})}>
      {shown}
    </span>
  );
}

/**
 * The agent's AI and model, changed in place (a DM's header, its profile card, its side panel): a button saying what
 * it thinks with, opening the picker under the agent's sky. Whoever can't change it (not an admin, not its owner)
 * reads the same words, with nothing to press. `status`: a code session's status line under its composer (ADR 0215),
 * quiet words with `after` (its plan's limits) in them, a plate only under the pointer.
 */
export function ModelPickerButton(
  props: ModelPickerButtonProps & {
    /**
     * "No AI" in place of the model while the agent has none (a DM's header, over the line that says so): a model it
     * can't think with would contradict that line, and pressing it opens Connect. Off where a "No AI" chip already
     * stands by the agent's name.
     */
    saysNoAi?: boolean;
    /** Opened from elsewhere (a phone header's ⋯): it draws no button and hands over how it opens. */
    opener?: RefObject<(() => void) | null> | undefined;
  },
) {
  const { opener, ...button } = props;
  const { agent, size = "sm", className, after, saysNoAi = false, form = "full" } = button;
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const thinks = useAgentThinks(agent);
  const status = useAiStatus(org.id).data;
  const held = usePlanHold() !== null;
  const connect = useConnectAi();
  if (!thinks?.text) return null;
  const none = saysNoAi && !held && aiStateOf(status, agent.id) === "no_ai";
  const mark = none ? (
    <Icon name="plug" size={14} className="mp-trigger__none" />
  ) : thinks.mark ? (
    <ProviderLogo id={thinks.mark} size="xs" />
  ) : (
    <BrainIcon kind={thinks.kind} size={14} />
  );
  const text = none ? t("noAi.chip") : thinks.text;
  const short = none ? null : thinks.short;
  // The right hand's DM uses the viewer's own picker instead of changing the agent for everyone.
  const may = mayPickModel(agent, me.user.id, managesAgent(agent));
  if (opener && !may) return null;
  if (!may)
    return (
      <span
        className={cx("mp-label", className)}
        data-size={size}
        data-form={form === "full" ? undefined : form}
        title={isRightHand(agent) ? undefined : t("brain.picker.readOnly")}
      >
        {mark}
        <FormWords text={text} short={short} form={form} />
        {size === "status" && after}
      </span>
    );
  if (none && connect)
    return (
      <ModelPickerTrigger
        {...props}
        open={false}
        onOpen={() => connect.open({ agentId: agent.id, chat: true })}
        label={t("connectAi.title.any")}
        mark={mark}
        text={text}
      />
    );
  return (
    <ModelPickerPopover
      agent={agent}
      trigger={(open, onOpen) => {
        if (opener) opener.current = onOpen;
        return opener ? null : (
          <ModelPickerTrigger {...button} open={open} onOpen={onOpen} mark={mark} text={text} short={short} />
        );
      }}
    />
  );
}

/** The same button opens an agent's picker and the right hand's personal picker. */
export function ModelPickerTrigger({
  agent,
  mark,
  text,
  short,
  open,
  onOpen,
  label,
  size = "sm",
  className,
  after,
  form = "full",
}: ModelPickerButtonProps & {
  /** What it does, where that isn't changing the agent's model. */
  label?: string;
  mark: ReactNode;
  text: string;
  /** The model alone, where the line says more (`form` "model"). */
  short?: string | null;
  open: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      variant="bare"
      className={cx("mp-trigger", className)}
      data-size={size}
      data-form={form === "full" ? undefined : form}
      aria-label={label ?? t("brain.picker.open", { agent: agent.name })}
      aria-expanded={open}
      aria-haspopup="dialog"
      onClick={onOpen}
    >
      {mark}
      <FormWords text={text} short={short} form={form} />
      {size === "status" && after}
      <Icon name="chevronDown" size={14} className="mp-trigger__chevron" />
    </Button>
  );
}

/**
 * The picker, opened from `trigger` (the header's button, a reply's "Escolher modelo"): the one "Quem pensa" dialog.
 */
function ModelPickerPopover({
  agent,
  trigger,
}: {
  agent: Agent;
  trigger: (open: boolean, onOpen: () => void) => ReactElement | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {trigger(open, () => setOpen(true))}
      <WhoThinksDialog open={open} onClose={() => setOpen(false)} onReopen={() => setOpen(true)} agent={agent} />
    </>
  );
}

/**
 * Under a reply "Automático" gave with another model because the plan refused the one it maps to
 * (`meta.modelStandIn`). Whoever may change the agent gets "Usar o <modelo> em todos" (the key's dialog, on that
 * model) when the key is theirs to share, and "Escolher modelo" (the picker).
 */
export function ModelStandInLine({
  text,
  agent,
  meta,
}: {
  text: string;
  agent?: Agent | undefined;
  meta: Message["meta"];
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const may = mayPickModel(agent, me.user.id, managesAgent(agent));
  const key = may ? modelStandInKey(meta) : null;
  const ai = useAiAccounts(org.id, Boolean(key));
  const account = key
    ? ai.data?.accounts.find((a) => a.id === key.account && a.machineId === key.machineId && a.status === "active")
    : undefined;
  const [all, setAll] = useState(false);
  return (
    <>
      <EventPill
        className="cn-pill cn-pill--part"
        mark={<Icon name="info" size={14} />}
        actions={
          may &&
          agent && (
            <>
              {key && account && planOf(account.provider) && (
                <EventPillAction onClick={() => setAll(true)}>
                  {t("chat.modelStandIn.useAll", { model: key.to })}
                </EventPillAction>
              )}
              <ModelPickerPopover
                agent={agent}
                trigger={(open, onOpen) => (
                  <EventPillAction aria-expanded={open} aria-haspopup="dialog" onClick={onOpen}>
                    {t("chat.modelStandIn.pick")}
                  </EventPillAction>
                )}
              />
            </>
          )
        }
      >
        {text}
      </EventPill>
      {all && account && key && (
        <UseOnAgentsDialog
          initial={{ brain: account.kind, account: account.id, machineId: account.machineId, model: key.model }}
          allPicked
          onClose={() => setAll(false)}
        />
      )}
    </>
  );
}
