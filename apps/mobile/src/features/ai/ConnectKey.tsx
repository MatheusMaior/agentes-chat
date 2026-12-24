import type { Credential } from "@agenteschat/client";
import { keys, useApi, useModels } from "@agenteschat/client";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  AUTO,
  keyLooksValid,
  keyStepHint,
  keyThinks,
  PROVIDERS,
  providerGuess,
  providerLabel,
  providerOf,
  providersForKey,
} from "@agenteschat/client/lib/providers";
import { isRightHand, rightHandOnKey, type SavedKey, settleSavedKey } from "@agenteschat/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedList, GroupedRow, Icon, Locked, ProviderLogo, Text, useToast } from "@/ui";
import { SCREEN_X, SPACE } from "@/ui/rhythm";
import { editNewAgent } from "../agents/new-agent-flow";
import { pickOne } from "../shared/PickerSheet";
import { AgentThinks } from "./ConnectEnd";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { type ConnectAiFlow, type KeyDraft, patchConnectAi } from "./connect-flow";
import { EndpointForm } from "./EndpointForm";
import { keyEnding } from "./logic";
import { Note, OpenPage, PasteField, Step, StepsCard, useSaid } from "./parts";
import type { Flow } from "./use-connect-flow";
import { keySaid } from "./who-uses";

/**
 * The API key's page: whose key it is (the makers in the app's sheet, with a search; "Outro provedor", the workspace's
 * own endpoint with a form of its own, last), where its keys are made and the key, then one button at the foot, over the
 * keyboard. Saved, the agent the flow is for goes on it and the flow ends there; else it becomes the workspace's default
 * where the default can't think, and "Quem usa?" asks who uses it. A key its maker refused says why, by night, and
 * tries again with an empty field.
 */
export function KeyStep({ f, flow }: { f: Flow; flow: ConnectAiFlow }) {
  const save = useKeySave(f, flow.key);
  const { saved, refused } = save;
  if (saved) return f.one ? <AgentThinks f={f} agent={f.one} now={saved} /> : <KeyKept f={f} saved={saved.key} />;
  if (refused) return <RefusedKey f={f} refusal={refused} provider={flow.key.provider} onRetry={save.retry} />;
  return <KeyForm f={f} draft={flow.key} save={save} />;
}

type Refusal = NonNullable<ReturnType<typeof keyRefusal>>;

/** The key being typed, its save and what the save came to. A refused key keeps nothing: the maker stays. */
function useKeySave(f: Flow, draft: KeyDraft) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const models = useModels().data?.models ?? [];
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refused, setRefused] = useState<Refusal | null>(null);
  const [saved, setSaved] = useState<{ key: Credential; outcome: SavedKey | null }>();
  const { one, ask } = f;
  const change = (patch: Partial<KeyDraft>) => patchConnectAi(f.id, (now) => ({ key: { ...now.key, ...patch } }));

  /** Whom a key saved here reaches: the agent it is for, else (one that thinks) whoever has no AI of their own. */
  const reach = async (key: Credential): Promise<SavedKey | null> => {
    if (one && isRightHand(one)) {
      await rightHandOnKey(api, orgId, one, key, models);
      return { kind: "agent", agent: one.name };
    }
    if (!one && !keyThinks(key)) return null;
    const agent = one && { id: one.id, name: one.name, model: one.model, brain: one.brain?.kind };
    return settleSavedKey(api, orgId, key, agent, models);
  };
  /** Then the flow's end: on the agent, in the draft of the one being made, or in "Quem usa?". */
  const settle = async (key: Credential) => {
    setSaving(true);
    // Saved all the same when moving anyone onto it fails: the end says so and no more.
    const outcome = await reach(key).catch((error: unknown) => {
      toast({ title: errorText(t, error), icon: "x" });
      return null;
    });
    // Its field is gone: the flow keeps no copy of the key.
    change({ text: "" });
    for (const k of [keys.credentials(orgId), keys.agents(orgId), keys.settings(orgId), keys.agentPages(orgId)])
      void qc.invalidateQueries({ queryKey: k });
    setSaving(false);
    if (one || !keyThinks(key)) {
      setSaved({ key, outcome });
      if (one && outcome) f.answer();
    } else if (ask.forNew === "1") {
      // The workspace's default by now, unless another one still answers for it.
      const mine = outcome && outcome.kind !== "other" ? null : key.id;
      editNewAgent({ aiPick: { brain: "model", model: AUTO, key: mine }, optionsBefore: null });
      toast({ title: t("aiFlow.connected", { name: key.label }), icon: "check" });
      f.leave();
    } else f.added({ key: key.id }, keySaid(key, outcome));
  };
  const save = async () => {
    setSaving(true);
    setFailed(false);
    let key: Credential;
    try {
      const { provider, text } = draft;
      key = await api.agents.addCredential(orgId, { provider, label: providerLabel(provider), apiKey: text.trim() });
    } catch (error) {
      const refusal = keyRefusal(t, error);
      setRefused(refusal);
      setFailed(!refusal);
      setSaving(false);
      return;
    }
    await settle(key);
  };
  /** What the field holds now: a key says whose it is when only one maker's keys look like it. */
  const type = (text: string) => {
    setFailed(false);
    change({ text, ...(text.trim().length > 12 ? { provider: providerGuess(text, draft.provider) } : {}) });
  };
  const retry = () => {
    setRefused(null);
    change({ text: "" });
  };
  return { saving, failed, refused, saved, change, type, save, settle, retry };
}

function KeyForm({ f, draft, save: s }: { f: Flow; draft: KeyDraft; save: ReturnType<typeof useKeySave> }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const [touched, setTouched] = useState(false);
  const [opened, setOpened] = useState(false);
  const { provider, custom } = draft;
  const maker = providerOf(provider);
  const site = maker && new URL(`https://${maker.site}`);
  const hint = maker && keyStepHint(maker);
  const clean = draft.text.trim();
  const valid = keyLooksValid(provider, clean);
  const wrong = touched && clean.length > 0 && !valid;
  const others = wrong ? providersForKey(clean) : [];
  const send = () => {
    setTouched(true);
    if (valid && !s.saving) void s.save();
  };
  const pickMaker = async () => {
    const picked = await pickOne({
      title: t("mobile.ai.whose"),
      options: [
        ...PROVIDERS.map((p) => ({ key: p.id as string, label: p.label, leading: makerLead(p.id) })),
        {
          key: CUSTOM_PROVIDER as string,
          label: t("endpoint.option"),
          sub: t("endpoint.optionSub"),
          // Whole: the servers it names are how a person knows it's theirs.
          subLines: 0,
          leading: makerLead(CUSTOM_PROVIDER),
        },
      ],
      value: custom ? CUSTOM_PROVIDER : provider,
      search: true,
    });
    if (picked === null) return;
    const next = PROVIDERS.find((p) => p.id === picked);
    s.change(next ? { custom: false, provider: next.id } : { custom: true });
  };
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene y={y} height={height} agents={f.cast} asleep={f.asleep} mark={<Icon name="key" size={18} />} />
      )}
      title={t("connectAi.title.api_key")}
      fields
      // An endpoint's form has its own button: it tests each model before it is done.
      {...(custom
        ? {}
        : {
            foot: (
              <Button
                variant="primary"
                wide
                label={
                  s.saving
                    ? t("mobile.ai.saving")
                    : f.one
                      ? t("mobile.ai.useOn", agentGrammar(f.one.name))
                      : t("mobile.ai.save")
                }
                loading={s.saving}
                disabled={!valid || s.saving}
                onPress={send}
              />
            ),
          })}
    >
      <View style={styles.steps}>
        <Locked when={s.saving}>
          <GroupedList>
            <GroupedRow
              leading={<ProviderLogo id={custom ? CUSTOM_PROVIDER : provider} size="row" />}
              label={custom ? t("endpoint.option") : providerLabel(provider)}
              menu
              onPress={() => void pickMaker()}
            />
          </GroupedList>
        </Locked>
        {custom ? (
          <EndpointForm orgId={orgId} onDone={s.settle} />
        ) : maker && site ? (
          <Locked when={s.saving}>
            <StepsCard>
              <Step
                n={1}
                state={opened || clean ? "done" : "now"}
                title={t("connectAi.key.create", { provider: providerLabel(provider) })}
                hint={hint && t(hint, { provider: maker.label })}
                side={
                  <OpenPage
                    href={site.href}
                    primary={!clean}
                    wide
                    label={t("aiAccounts.add.openKeys", { site: site.host })}
                    onOpened={() => setOpened(true)}
                  />
                }
              />
              <Step n={2} divider title={t("connectAi.key.paste")}>
                <PasteField
                  value={draft.text}
                  onChangeText={s.type}
                  onPasted={s.type}
                  onBlur={() => setTouched(true)}
                  label={t("connectAi.key.paste")}
                  placeholder={maker.placeholder}
                  secret
                  onSubmit={send}
                />
                {wrong ? (
                  <View style={styles.others}>
                    <Text variant="small" tone="danger" accessibilityLiveRegion="polite">
                      {t(`onboarding.keyInvalid.${provider}`)}
                    </Text>
                    {others.length > 0 ? (
                      <>
                        <Text variant="small" tone="faint">
                          {t("onboarding.keyFromOther")}
                        </Text>
                        {/* Buttons, not tag pills: each one switches the key's maker. */}
                        {others.map((p) => (
                          <Button
                            key={p.id}
                            variant="secondary"
                            size="sm"
                            leading={() => <ProviderLogo id={p.id} size="xs" />}
                            label={p.label}
                            onPress={() => s.change({ provider: p.id })}
                          />
                        ))}
                      </>
                    ) : null}
                  </View>
                ) : null}
              </Step>
            </StepsCard>
          </Locked>
        ) : null}
        {s.failed && !custom ? (
          <Note icon="x" live inset>
            {t("mobile.ai.failed")}
          </Note>
        ) : null}
      </View>
    </CoverStep>
  );
}

const makerLead = (id: string) => ({ kind: "node" as const, node: <ProviderLogo id={id} size="row" /> });

/**
 * An endpoint saved for nobody in particular, none of whose models passed its test: saved and no more, so nobody is
 * asked about.
 */
function KeyKept({ f, saved }: { f: Flow; saved: Credential }) {
  const { t } = useTranslation();
  const { title, line } = keyEnding(t, saved, null);
  useSaid(`${title}. ${line}`);
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene y={y} height={height} agents={f.cast} asleep mark={<Icon name="key" size={18} />} />
      )}
      title={title}
      line={line}
      onEnd={f.leave}
      foot={<Button variant="primary" wide label={t("connectAi.done")} onPress={f.leave} />}
    />
  );
}

/** The key its maker refused: why, the page that fixes it, and the key's page again with an empty field. */
function RefusedKey({
  f,
  refusal,
  provider,
  onRetry,
}: {
  f: Flow;
  refusal: Refusal;
  provider: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const title = t("connectAi.result.refused");
  useSaid(`${title}. ${refusal.text}`);
  return (
    <CoverStep
      scene={(y, height) => (
        <ConnectScene y={y} height={height} agents={f.cast} failed mark={<ProviderLogo id={provider} size="sm" />} />
      )}
      title={title}
      line={refusal.text}
      foot={<Button variant="primary" wide label={t("common.retry")} onPress={onRetry} />}
    >
      {refusal.href ? (
        <View style={styles.fix}>
          <OpenPage href={refusal.href} label={t("aiAccounts.add.openKeys", { site: refusal.site })} />
        </View>
      ) : null}
    </CoverStep>
  );
}

const styles = StyleSheet.create({
  steps: { gap: SPACE[4] },
  others: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE[2], marginTop: SPACE[2] },
  // Under the title's words, in their column.
  fix: { paddingHorizontal: SCREEN_X, alignItems: "flex-start" },
});
