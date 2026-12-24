import type { OrgSummary } from "@agenteschat/client";
import { keys, useApi, useComputerSetup, useSetPlanCredits } from "@agenteschat/client";
import { computerEdition } from "@agenteschat/client/lib/computer";
import { errorText, type keyRefusal } from "@agenteschat/client/lib/errors";
import { planHoldOf, planHoldPhoneLine } from "@agenteschat/client/lib/no-ai";
import { can } from "@agenteschat/client/lib/permissions";
import { type CodingPlan, planReplies } from "@agenteschat/client/lib/plans";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import type { TFunction } from "i18next";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AccessibilityInfo, Alert, Pressable, StyleSheet, TextInput, View } from "react-native";
import { paysHere } from "@/lib/store";
import { useOrg } from "@/providers/org";
import {
  ACT_LINE,
  Button,
  fieldText,
  GroupedList,
  GroupedRow,
  Icon,
  type IconName,
  InfoHint,
  InkOrbit,
  LineIcon,
  ProviderLogo,
  Text,
  textLineOf,
  useTheme,
  useToast,
} from "@/ui";
import { BUTTON_SIZES } from "@/ui/Button";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { openLink } from "../links/open-link";
import { usePersonalView } from "../settings/hooks";
import { useColors } from "../shared/hooks";
import { errorHaptic, successHaptic } from "../shared/parts";
import { answerOnce } from "./connect-flow";
import { showPlanReplies } from "./logic";

/** Our own website's pages in the in-app browser (its own module, for the links opened at launch). */
export { openOwnPage } from "../links/own-page";

/**
 * The pieces the web's AI panels are made of (`SettingNote`, the numbered `Step`, `OpenPage`), on the phone.
 */

/** Has the agent answer the message its AI was connected from (`answerOnce`), and reads again who has an AI. */
export function useAnswer(from: string | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const { orgId } = useOrg();
  return () => {
    void qc.invalidateQueries({ queryKey: keys.aiStatus(orgId) });
    if (from) answerOnce(from, (id) => api.chat.answerNow(orgId, id));
  };
}

/** Says to a screen reader what took a step's place on its own screen (its end, a refused key), as it comes. */
export function useSaid(words: string) {
  useEffect(() => AccessibilityInfo.announceForAccessibility(words), [words]);
}

/** The billing hold on this workspace that stops its plans (`planHoldOf`). */
export const usePlanHold = (orgId: string, org: OrgSummary | null | undefined) =>
  planHoldOf(computerEdition(useComputerSetup(orgId).data), org?.standing);

/** A plan this workspace's billing hold stops, said where it would sign in (`planHoldPhoneLine`). */
export function PlanHoldNote({
  org,
  keys,
  inset = false,
}: {
  org: OrgSummary | null | undefined;
  keys?: boolean;
  /** On a grouped screen: on the groups' header and footer edge (`Note`'s `inset`). */
  inset?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Note icon="pause" inset={inset}>
      {planHoldPhoneLine(t, org ? paysHere(can(org, "manage_billing")) : false, keys ? "keys" : "plan")}
    </Note>
  );
}

/**
 * A row of an agent's AI (its page, Connect an AI's first group): its maker's mark, its name, the lines under it
 * (`accountRow`, `existingRows`).
 */
export function AiRow({
  row,
  checked,
  disabled,
  onPress,
  onRename,
}: {
  row: { label: string; sub?: string; below?: string; mark: string; off: boolean; unnamed?: boolean };
  checked?: boolean;
  disabled?: boolean;
  onPress: () => void;
  /** The viewer's own account: the pencil at the row's end opens its name (`openRenameAiAccount`). */
  onRename?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <GroupedRow
      leading={<ProviderLogo id={row.mark} size="row" off={row.off} />}
      label={row.label}
      labelLines={0}
      faint={row.unnamed === true}
      {...(row.sub ? { sub: row.sub } : {})}
      subLines={0}
      {...(row.below ? { belowText: row.below } : {})}
      {...(checked !== undefined ? { checked } : {})}
      {...(onRename
        ? {
            buttons: [
              { icon: "pen" as const, label: t("aiAccounts.rename.action", { label: row.label }), onPress: onRename },
            ],
          }
        : {})}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

/** Opens the name of one of the person's AI accounts (its computer's and its own id), from any list that shows it. */
export const openRenameAiAccount = (machineId: string, accountId: string) =>
  router.push({ pathname: "/ai-account-rename", params: { machineId, accountId } });

/**
 * A line with its icon (the web's `SettingNote`): why something waits, what is safe, what went wrong. `icon` may be
 * a mark of its own, 15 pt (the orbit of work under way). `inset`: on a grouped screen, where it reads as a group's
 * footer: its words start on the groups' headers and footers (16 in from the cards' side), 8 under the card above.
 */
export function Note({
  icon,
  children,
  live = false,
  inset = false,
}: {
  icon: IconName | ReactElement;
  children: ReactNode;
  live?: boolean;
  inset?: boolean;
}) {
  const c = useColors();
  return (
    <View style={[styles.note, inset && styles.noteInset]} accessibilityLiveRegion={live ? "polite" : undefined}>
      {/* On the words' first line, where the eye reads it, never at the line's top; a mark on its capitals. */}
      {typeof icon === "string" ? (
        <LineIcon name={icon} variant="small" size={15} color={icon === "x" ? c.danger : c.muted} />
      ) : (
        <LineIcon variant="small" size={15} mark>
          {icon}
        </LineIcon>
      )}
      <Text variant="small" tone={icon === "x" ? "danger" : "muted"} style={styles.grow}>
        {children}
      </Text>
    </View>
  );
}

/**
 * "Atende outras pessoas" (ADR 0059 §5), the web's `PlanReplies`: off, an agent on its owner's plan answers only them;
 * on, everyone who may talk to it. Under it, a line saying which, on which plan (whose, to an admin), and the plan's
 * terms behind its ⓘ.
 * A plan's page and the agent's AI share the switch. Its visibility in a personal workspace follows ADR 0159.
 */
export function PlanReplies({
  on,
  onChange,
  agent,
  owner,
  brain,
  plan,
  coding,
  disabled,
  advanced,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  /** The agent's name, for the line under the switch. */
  agent: string;
  /** The plan's owner's first name, to anyone else (an admin); absent: the viewer's own plan. */
  owner?: string;
  brain: "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
  /** The account's plan as the CLI says it (`max`, `team`…): a seat has its own words. */
  plan?: string | null;
  /** A coding plan, named by the line, its maker's words behind the ⓘ. */
  coding?: CodingPlan;
  disabled?: boolean;
  /** Shown even while off and alone in a personal workspace: the agent's Advanced, where the switch always is. */
  advanced?: boolean;
}) {
  const { t } = useTranslation();
  const { solo } = usePersonalView();
  if (!showPlanReplies({ solo, on, advanced })) return null;
  const says = planReplies(t, { on, agent, owner, brain, plan, coding });
  return (
    <View>
      <GroupedList>
        <GroupedRow
          label={t("aiAccounts.share.switch")}
          labelLines={2}
          toggle={on}
          disabled={disabled}
          onPress={() => onChange(!on)}
        />
      </GroupedList>
      <View style={styles.foot}>
        <InfoHint
          name={t("common.about", { label: t("aiAccounts.share.terms.about") })}
          text={says.text}
          variant="footnote"
        >
          <Text variant="footnote" tone="faint">
            {says.line}
          </Text>
        </InfoHint>
      </View>
    </View>
  );
}

/**
 * Whom agents answer on a plan, one line under a step's title: the words with the plan's terms behind their ⓘ, and what
 * changes it in place. `inset`: under a group, on its footer's edge.
 */
export function AnswersLine({
  line,
  text,
  action,
  saving,
  disabled = false,
  inset = false,
  onPress,
}: {
  line: string;
  /** The plan's terms, behind the ⓘ; null: no plan. */
  text: string | null;
  action?: string | null | undefined;
  saving: boolean;
  disabled?: boolean;
  inset?: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const words = (
    <Text variant="subhead" tone="muted">
      {line}
    </Text>
  );
  return (
    <View style={[ACT_LINE.row, styles.answers, inset && styles.noteInset]}>
      <View style={ACT_LINE.text}>
        {text === null ? (
          words
        ) : (
          <InfoHint
            name={t("common.about", { label: t("aiAccounts.share.terms.about") })}
            text={text}
            variant="subhead"
          >
            {words}
          </InfoHint>
        )}
      </View>
      {action ? (
        <Button
          variant="text"
          size="sm"
          label={action}
          loading={saving}
          disabled={disabled || saving}
          onPress={onPress}
        />
      ) : null}
    </View>
  );
}

/** The steps' white card (a grouped list of numbered rows). */
export function StepsCard({ children }: { children: ReactNode }) {
  const { colors: c, shadows } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}>
      {children}
    </View>
  );
}

/**
 * A numbered step, one row of the steps' card: its number (a check once `done`, faint while it waits), the title
 * (with an ⓘ when it has a `hint`), the words under it and its buttons under them. `divider`: a hairline above it,
 * inset to the words. `onPress`: a folded step, its title alone, that opens when tapped.
 */
export function Step({
  n,
  title,
  hint,
  children,
  side,
  divider = false,
  state = "now",
  onPress,
}: {
  n: number;
  title: string;
  hint?: string | undefined;
  children?: ReactNode;
  side?: ReactNode;
  divider?: boolean;
  state?: "now" | "done" | "later";
  onPress?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const head = (
    <Text variant="callout" tone="ink" style={styles.bold}>
      {title}
    </Text>
  );
  const row = (
    <>
      {divider ? <View style={[styles.divider, { backgroundColor: c.line2 }]} /> : null}
      <View style={[styles.n, { backgroundColor: state === "done" ? c.ok : state === "later" ? c.plate : c.ink }]}>
        {state === "done" ? (
          <Icon name="check" size={12} color={c.bg} />
        ) : (
          <Text variant="caption" style={[styles.nText, { color: state === "later" ? c.faint : c.bg }]}>
            {n}
          </Text>
        )}
      </View>
      <View style={styles.text}>
        {hint ? (
          <InfoHint name={t("common.about", { label: title })} text={hint} variant="callout">
            {head}
          </InfoHint>
        ) : (
          head
        )}
        {children}
        {side ? <View style={styles.side}>{side}</View> : null}
      </View>
    </>
  );
  return onPress ? (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ expanded: false, checked: state === "done" }}
      style={({ pressed }) => [styles.step, pressed && styles.pressed]}
    >
      {row}
    </Pressable>
  ) : (
    <View style={styles.step}>{row}</View>
  );
}

/** A step's quiet words (13 on the web). */
export function StepText({ children }: { children: ReactNode }) {
  return (
    <Text variant="small" tone="muted">
      {children}
    </Text>
  );
}

/** Opens a maker's own page (a sign-in, its settings, where a key is made) in the in-app browser's sheet (`openLink`). */
export function openPage(href: string) {
  openLink(href);
}

/** A stored key its provider refused: why, in the provider's words too, and the page that fixes it. */
export function alertKeyRefused(t: TFunction, refusal: NonNullable<ReturnType<typeof keyRefusal>>) {
  Alert.alert(refusal.text, undefined, [
    { text: t("common.close"), style: "cancel" },
    ...(refusal.href ? [{ text: refusal.site, onPress: () => openPage(refusal.href) }] : []),
  ]);
}

/** The web's `OpenPage`: a small button with the external mark. `wide`: a step's action, the card's whole width. */
export function OpenPage({
  href,
  label,
  primary = false,
  wide = false,
  onOpened,
}: {
  href: string;
  label: string;
  primary?: boolean;
  wide?: boolean;
  onOpened?: () => void;
}) {
  return (
    <Button
      size="sm"
      variant={primary ? "primary" : "secondary"}
      wide={wide}
      icon="out"
      label={label}
      onPress={() => {
        onOpened?.();
        openPage(href);
      }}
    />
  );
}

/**
 * A step's field with "Colar" in it while it is empty (a code, a plan's key, an API key), sunken inside the steps'
 * white card. `onPasted`: what the clipboard had, trimmed (nothing when it was empty).
 */
export function PasteField({
  value,
  onChangeText,
  onPasted,
  label,
  placeholder,
  secret = false,
  disabled = false,
  returnKeyType = "done",
  onSubmit,
  onBlur,
}: {
  value: string;
  onChangeText: (value: string) => void;
  onPasted: (value: string) => void;
  label: string;
  placeholder?: string | undefined;
  secret?: boolean;
  disabled?: boolean;
  returnKeyType?: "done" | "send";
  onSubmit?: () => void;
  onBlur?: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const empty = !value.trim();
  return (
    <View style={[styles.inset, !empty && styles.insetFull, { backgroundColor: c.sunken, borderColor: c.line }]}>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={c.faint}
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        secureTextEntry={secret}
        textContentType="none"
        editable={!disabled}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmit}
        onBlur={onBlur}
        style={[styles.insetInput, { color: c.ink }]}
      />
      {/* A button sits at its row's top (`alignSelf: flex-start`); this box keeps it on the field's middle. */}
      {empty ? (
        <View style={styles.insetAction}>
          <Button
            size="sm"
            variant="secondary"
            icon="copy"
            label={t("aiAccounts.add.paste")}
            disabled={disabled}
            onPress={() =>
              void Clipboard.getStringAsync()
                .catch(() => "")
                .then((v) => {
                  if (v.trim()) onPasted(v.trim());
                })
            }
          />
        </View>
      ) : null}
    </View>
  );
}

/** "Esperando…" beside a step that waits on the computer, after the pixel loader as on the web. */
export function Waiting({ label }: { label: string }) {
  const c = useColors();
  return (
    <View style={styles.wait} accessibilityLiveRegion="polite">
      <InkOrbit size={13} color={c.faint} />
      <Text variant="caption" tone="faint" style={styles.bold}>
        {label}
      </Text>
    </View>
  );
}

/** A step's number, in a circle on its title's first line. */
const N = 22;
/** The pasted-key field, and the small Paste button inside it with as much room above, below and after it. */
const FIELD = 46;
const PASTE_INSET = (FIELD - BUTTON_SIZES.sm.height) / 2;

const styles = StyleSheet.create({
  note: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 4 },
  // As a group's footer (`GroupedFooter`): the same sides and the same room under the card.
  noteInset: { paddingHorizontal: 16, paddingTop: 8 },
  // As a group's footer (`GroupedFooter`).
  foot: { paddingTop: 8, paddingHorizontal: 16 },
  answers: { alignItems: "center", columnGap: SPACE[2], rowGap: SPACE[1] },
  grow: { flex: 1, minWidth: 0 },
  card: { borderRadius: 14, overflow: "hidden" },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  divider: { position: "absolute", top: 0, left: 14 + N + 12, right: 0, height: StyleSheet.hairlineWidth },
  // Centered where the eye reads the callout title's first line.
  n: {
    width: N,
    height: N,
    borderRadius: N / 2,
    alignItems: "center",
    justifyContent: "center",
    marginTop: textLineOf("callout", 1).middle - N / 2,
  },
  nText: { fontWeight: "700", lineHeight: 14 },
  text: { flex: 1, minWidth: 0, gap: 4 },
  bold: { fontWeight: "600" },
  // A column, so a `wide` button takes the words' whole width, as a step's button does on the web's phone layout.
  side: { marginTop: 6, gap: 8 },
  pressed: { opacity: 0.6 },
  wait: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 2 },
  inset: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: FIELD,
    marginTop: 6,
    paddingLeft: 12,
    paddingRight: PASTE_INSET,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  // Without "Colar" beside it, the text keeps the same edge on both sides.
  insetFull: { paddingRight: 12 },
  insetInput: { flex: 1, minWidth: 0, paddingVertical: 8, ...fieldText("callout") },
  insetAction: { alignSelf: "center" },
});

/**
 * "Usar créditos do ChatGPT" (ADR 0118, addendum 2026-12-09), the web's `CreditsRow`: past its Codex limit a ChatGPT
 * plan's agents go on into its credits, which Automatic Reload may charge to a card, so it is off until the person who
 * connected it turns it on. `accountId` an AI account, `machineId` a computer's own sign-in.
 */
export function CreditsRow({
  target,
  on,
  mine,
}: {
  target: { accountId: string } | { machineId: string };
  on: boolean;
  mine: boolean;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const save = useSetPlanCredits(orgId);
  // What it saved shows at once: the own sign-in's comes back only with the usage views' refetch.
  const [saved, setSaved] = useState(on);
  useEffect(() => setSaved(on), [on]);
  const label = t("aiHub.credits.label");
  const hint = mine
    ? t("aiHub.credits.hint")
    : t("common.joinSentences", { a: t("aiHub.credits.hint"), b: t("aiHub.credits.ownerOnly") });
  const shown = save.isPending ? save.variables.on : saved;
  return (
    <GroupedList>
      <GroupedRow
        label={label}
        labelLines={2}
        hint={{ name: t("common.about", { label }), text: hint }}
        toggle={shown}
        disabled={!mine || save.isPending}
        onPress={() =>
          save.mutate(
            { target, on: !shown },
            {
              onSuccess: (r) => {
                setSaved(r.on);
                successHaptic();
              },
              onError: (e) => {
                errorHaptic();
                toast({ title: errorText(t, e), icon: "x" });
              },
            },
          )
        }
      />
    </GroupedList>
  );
}
