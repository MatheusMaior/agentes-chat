import type { Credential, OrgSettings } from "@agenteschat/client";
import {
  useAddCredential,
  useAuthConfig,
  useComposioUsage,
  useCredentials,
  useJoinRequests,
  usePlatformKey,
  useRemoveCredential,
  useRemoveCredentialCopies,
  useRotateCredential,
  useServerTelemetry,
  useSetServerTelemetry,
  useSettings,
  useUpdateSettings,
  useUsageReport,
  useWorkspaceUsesApi,
} from "@agenteschat/client";
import { selfHosted, showsAbout } from "@agenteschat/client/lib/about";
import { keyRemovalText } from "@agenteschat/client/lib/ai-accounts";
import { composioUsageText, showsComposioUsage } from "@agenteschat/client/lib/composio";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { formatShortDate, formatUsd, relativeTime } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { settingsSectionNameKey, settingsSectionTextKey } from "@agenteschat/client/lib/personal-view";
import {
  keyCopiesLine,
  keyLooksValid,
  keyName,
  keyNamedAfterProvider,
  type ProviderId,
  providerGuess,
  providerLabel,
  providerOf,
  shownKeys,
} from "@agenteschat/client/lib/providers";
import type { RoleTab } from "@agenteschat/client/lib/roles";
import { settingsTabs } from "@agenteschat/client/lib/settings-nav";
import { parseAmount } from "@agenteschat/client/lib/text";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  GroupHeading,
  Icon,
  Input,
  List,
  Locked,
  MenuItem,
  MoreMenu,
  overLimit,
  PageHeader,
  ProviderLogo,
  SettingNote,
  SettingRow,
  SettingRows,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  useCentreCurrent,
  useScrollSides,
} from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AboutSection } from "@/components/AboutSettings";
import { AccessMatrixSection } from "@/components/AccessLevels";
import { AccountSection } from "@/components/AccountSettings";
import { AiAppsSection } from "@/components/AiApps";
import { AppearanceSection } from "@/components/AppearanceSettings";
import { ApprovalsSection } from "@/components/ApprovalCover";
import { WorkspaceApprovalsRow } from "@/components/ApprovalsLevelDialog";
import { AppsDownloadSection } from "@/components/AppsDownload";
import { AuditSection } from "@/components/Audit";
import { AutoModelsRow } from "@/components/AutoModels";
import { AiAccountsActions, AiAccountsTab } from "@/components/ai/AiHub";
import { EndpointForm } from "@/components/ai/EndpointForm";
import { WhoPicksSection } from "@/components/ai/Jev";
import { usePlanHold } from "@/components/ai/plan-hold";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { CaptchaRecoverySwitch } from "@/components/CaptchaSettings";
import { ConnectorsSection } from "@/components/Connectors";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { DevicePage } from "@/components/devices/DevicePage";
import { DevicesSection } from "@/components/devices/DevicesSection";
import { ImportExportSection } from "@/components/ImportFlow";
import { IntegrationAppsSection } from "@/components/IntegrationApps";
import { BillingMeters } from "@/components/Limits";
import { ErrorState, LoadingList } from "@/components/Loading";
import { MediaSettingsSection } from "@/components/MediaSettings";
import { useNavDrawer } from "@/components/NavDrawer";
import { NoticePrefsSection } from "@/components/NoticePrefs";
import { useOrg } from "@/components/org-context";
import { UsageTabs } from "@/components/PeopleUsage";
import { ApiCard } from "@/components/PlanUsage";
import { MyFace, OrgLogoDialog, OrgMark } from "@/components/ProfilePhoto";
import { KeyMismatch, KeyRefused, KeySite, ProviderKeySelect } from "@/components/ProviderKey";
import { ReportProblem, useProblemReports } from "@/components/ReportProblem";
import { RolesSection } from "@/components/roles/RolesSection";
import { SettingsHeadActions, SettingsHeadSlot } from "@/components/SettingsHead";
import { StorageSection } from "@/components/StorageSettings";
import { TeamMemoryCard } from "@/components/TeamMemory";
import { OpenThisMacButton, ThisDeviceSettingsGroup, useLocalServerHere } from "@/components/ThisMac";
import { VoiceSettingsSection } from "@/components/VoiceSettings";
import { VaultSection } from "@/components/vault/VaultSection";
import { AccentRow } from "@/components/WorkspaceAccent";
import { WorkspaceDangerCard } from "@/components/WorkspaceDanger";
import { WorkspaceModeDialog } from "@/components/WorkspaceModeDialog";
import { ZoneSelect } from "@/components/ZoneSelect";
import { usePersonalView } from "@/hooks/usePersonalView";
import { useTextLimit } from "@/hooks/useTextLimit";
import { usePageTitle } from "@/lib/page-title";
import { useToast } from "@/lib/toast";
import { fitSplit } from "@/lib/work-area";
import { InvitesPage } from "./InvitesPage";
import { MembersPage } from "./MembersPage";
import {
  isSettingsSection,
  SETTINGS_SECTIONS,
  type SettingsNavItem,
  type SettingsSection,
  settingsNavEntry,
  settingsNavModel,
  settingsShort,
} from "./settings-sections";

/**
 * Settings: a left sub-nav and one section per URL (`/settings/connectors`, …).
 * Members only see what they can open.
 */
export function SettingsPage(props: ComponentProps<typeof Settings>) {
  // What this server offers decides the sections (`allowed`): the page waits for it, so none moves in afterwards.
  return useAuthConfig().isPending ? null : <Settings {...props} />;
}

function Settings({
  section,
  connected,
  outcome,
  review,
  mail,
  account,
  device,
  connect,
  agent,
  person,
  usageTab,
  role,
  tab,
  create,
  service,
}: {
  /** The section a link names; none (`/settings`): Geral for who opens it, else their first one. */
  section?: SettingsSection;
  connected?: string;
  /** Back from OAuth: what came in (`connected`, `reconnected`, `same_account`). */
  outcome?: string;
  review?: boolean;
  /** Back from Gmail/Outlook: `connected` or `failed`, and the mailbox (`account`). */
  mail?: string;
  account?: string;
  /** Devices → one device: a computer's id, or `phones/<id>` (`/settings/devices/{path}`). */
  device?: string;
  /** Devices, with the connect dialog open on this flow (the phone guide's link opens the Android one). */
  connect?: ConnectStart;
  /** Auditoria: the agent it opens filtered to. */
  agent?: string;
  /** Orçamento e uso › Pessoas: the person whose month opens (a limit's notice). */
  person?: string;
  /** IA e uso: Contas de IA opens in place of Uso (a link about the accounts, ADR 0296). */
  usageTab?: "accounts";
  /** Cargos › one cargo (its id, `everyone` or `owner`) and its tab (`/settings/roles/{role}?tab=`). */
  role?: string;
  tab?: RoleTab;
  /** Cargos, with Criar cargo open (⌘K's "Criar cargo"). */
  create?: boolean;
  /** Conectores: the service whose page is open. */
  service?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const server = useAuthConfig().data;
  const visible = SETTINGS_SECTIONS.filter((s) => s.allowed(org, server));
  // A section a link names that this person can't open: their first one, their account, saying why. Opening the
  // settings with no section named has nothing to explain. Billing where no billing service runs, or Sobre and Voz on
  // agentes.chat Cloud, isn't about their role.
  const wanted = section ?? "general";
  const current = visible.some((s) => s.id === wanted) ? wanted : (visible[0]?.id ?? "account");
  const serverLacks =
    (section === "billing" && !server?.billingUrl) ||
    (section === "about" && !showsAbout(server)) ||
    (section === "voice" && !selfHosted(server));
  const refused = section && current !== section && !serverLacks ? section : null;
  // One short list of entries, each a page whose tabs are the sections it holds, every other section under Advanced
  // (a personal workspace's own short list, ADR 0159 §3). A section's own address marks its entry.
  const personal = isPersonal(org);
  const opens = (id: SettingsSection) => visible.some((s) => s.id === id);
  // People joins a personal workspace's short list once someone else is a member (a family).
  const { others } = usePersonalView();
  const short = settingsShort(org, server, others);
  // The same list the desktop app's layer shows above This {{device}} (ADR 0265 §2).
  const nav = settingsNavModel(t, org, server, others);
  const open = visible.map((s) => s.id);
  const marked = settingsNavEntry(current, open, short);
  const tabs = settingsTabs(marked, open, short).filter(isSettingsSection);
  const waiting = useJoinRequests(org.id, tabs.includes("invites")).data?.length ?? 0;
  const inAdvanced = nav.advanced.some((s) => s.id === marked);
  const [opened, setOpened] = useState(inAdvanced);
  // A section of Advanced opened by its address (⌘K, a card, a notice) shows in the list in that same render (the
  // strip centres its key then), and the list stays open after leaving it.
  const advanced = opened || inAdvanced;
  useEffect(() => {
    if (inAdvanced) setOpened(true);
  }, [inAdvanced]);
  const strip = useRef<HTMLDivElement>(null);
  const compact = useNavDrawer()?.compact ?? false;
  const [headActs, setHeadActs] = useState<HTMLElement | null>(null);
  useCentreCurrent(strip, marked);
  const stripMore = useScrollSides(strip);
  const sectionName = (id: SettingsSection) => t(settingsSectionNameKey(org, id));
  // An entry's name in the list (`settingsNavModel`): a team's Workspace, People and Connectors hold more than the
  // section they open on.
  const entryName = (id: SettingsSection) =>
    [...nav.main, ...nav.advanced].find((e) => e.id === id)?.label ?? sectionName(id);
  // "Convites · Configurações · Acme": the entry shown, by its tab's name when another of its tabs is open.
  usePageTitle([current === marked ? entryName(marked) : sectionName(current), t("settings.title")]);
  const navigate = useNavigate();
  const link = (s: SettingsNavItem) => (
    <li key={s.id}>
      <Link
        to="/org/$orgId/settings/$section"
        params={{ orgId: org.id, section: s.id }}
        className="settings__link"
        aria-current={s.id === marked ? "page" : undefined}
      >
        {s.id === "account" ? <MyFace size="xs" /> : <Icon name={s.icon} size={18} />}
        {s.label}
      </Link>
    </li>
  );

  // Plan and billing stands on AI and usage's page: its own address opens that page at it, so the entry the list marks
  // is the page shown.
  const page = current === "billing" ? "usage" : current;
  const sections = (
    <>
      {current === "account" && <AccountSection />}
      {current === "appearance" && <AppearanceSection />}
      {current === "notifications" && <NoticePrefsSection />}
      {current === "download" && <AppsDownloadSection />}
      {current === "approvals" && <ApprovalsSection />}
      {current === "apps" && <AiAppsSection />}
      {current === "general" && <GeneralSection />}
      {current === "members" && <MembersPage embedded />}
      {current === "invites" && <InvitesPage />}
      {current === "roles" && <RolesSection roleId={role} tab={tab} create={create} />}
      {current === "vault" && <VaultSection />}
      {current === "audit" && <AuditSection agent={agent} />}
      {current === "media" && <MediaSettingsSection />}
      {current === "voice" && <VoiceSettingsSection />}
      {current === "access" && <AccessMatrixSection />}
      {current === "integrations" && <IntegrationAppsSection />}
      {current === "connectors" && (
        <ConnectorsSection
          connected={connected}
          outcome={outcome}
          review={review}
          mail={mail}
          account={account}
          service={service}
        />
      )}
      {current === "storage" && <StorageSection />}
      {current === "devices" && (device ? <DevicePage path={device} /> : <DevicesSection start={connect} />)}
      {page === "usage" && (
        <>
          <UsageTabsSection person={person} opens={usageTab} />
          {opens("billing") && (
            <SettingsPart id="billing" here={current === "billing"}>
              <BillingSection />
            </SettingsPart>
          )}
        </>
      )}
      {current === "import" && <ImportExportSection />}
      {current === "about" && <AboutSection />}
    </>
  );
  // Being deleted, what would change the workspace is greyed out in one place, as on the phone (`settingsFrozen`).
  const body = settingsFrozen(org, current) ? (
    <fieldset className="settings__frozen" disabled>
      {sections}
    </fieldset>
  ) : (
    sections
  );

  return (
    <div ref={fitSplit} className="settings page-split">
      <nav className="settings__nav" data-scroll-restoration-id="settings-nav" aria-label={t("settings.nav")}>
        {/* The pages' own header, as the inbox's list has. Whose settings: the workspace's, by its mark and name; a
            personal workspace's are the person's own and name no workspace (ADR 0159). On a phone the top bar over
            it already names the workspace. */}
        <PageHeader
          className="settings__head"
          title={t("settings.title")}
          meta={
            personal || compact ? undefined : (
              <span className="settings__org ac-iconline">
                <OrgMark logo={org.logo} size={18} />
                <span>{org.name}</span>
              </span>
            )
          }
        />
        <div className="settings__groups" ref={strip} data-more={stripMore}>
          <div className="settings__group">
            <ul>{nav.main.map(link)}</ul>
          </div>
          {nav.advanced.length > 0 && (
            <div className="settings__group">
              <ul>
                <li>
                  <button
                    type="button"
                    className="settings__link"
                    aria-expanded={advanced}
                    onClick={() => setOpened(!advanced)}
                  >
                    <Icon name={advanced ? "chevronDown" : "chevronRight"} size={18} />
                    {t("settings.advanced")}
                  </button>
                </li>
                {advanced && nav.advanced.map(link)}
              </ul>
            </div>
          )}
          {/* In the desktop app with its own settings layer: This {{device}}'s sections, opened there (ADR 0265 §2). */}
          <ThisDeviceSettingsGroup />
        </div>
      </nav>
      <div className="settings__body" data-scroll-restoration-id="settings-section">
        {refused && <Alert tone="neutral">{t("settings.notOpen", { section: sectionName(refused) })}</Alert>}
        {/* One header for every entry, its title first and then its tabs, so moving between entries moves neither;
            a section's own actions go on it (`SettingsHeadActions`). */}
        <PageHeader
          level={2}
          title={entryName(marked)}
          actions={<span ref={setHeadActs} className="settings__head-acts ac-acts" />}
        />
        <SettingsHeadSlot.Provider value={headActs}>
          {tabs.length > 0 ? (
            <Tabs
              value={current}
              onValueChange={(section) =>
                void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
              }
              label={entryName(marked)}
              items={tabs.map((id) => ({
                value: id,
                label: id === "account" ? t("settings.tab.account") : sectionName(id),
                // Convites says how many wait on the person (ADR 0184).
                count: id === "invites" && waiting > 0 ? waiting : undefined,
              }))}
            >
              <TabPanel value={current}>{body}</TabPanel>
            </Tabs>
          ) : (
            body
          )}
        </SettingsHeadSlot.Provider>
      </div>
    </div>
  );
}

/**
 * A section that stands on another one's page: Plan and billing on AI and usage, a card with its own title (a second
 * page title there read as two pages in one). Opened by its own address (`here`), the page opens at it.
 */
function SettingsPart({ id, here, children }: { id: "billing"; here: boolean; children: ReactNode }) {
  const part = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!here) return;
    // After the router has put the page's scroll where it keeps it.
    const frame = requestAnimationFrame(() => part.current?.scrollIntoView?.({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [here]);
  // Named by its card's title (`settings-part-<id>`).
  return (
    <section ref={part} className="settings__section settings__part" aria-labelledby={`settings-part-${id}`}>
      {children}
    </section>
  );
}

/**
 * Plano e cobrança (ADR 0079): people and files against the plan's limits; the plan, card and invoices live on the
 * billing service, opened signed in.
 */
function BillingSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const title = t(settingsSectionNameKey(org, "billing"));
  return (
    <Card>
      <CardHeader
        id="settings-part-billing"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t(settingsSectionTextKey(org, "billing")) }}
      />
      <BillingMeters />
      <div className="ac-acts">
        <BillingLinkButton orgId={org.id} from="settings" variant="primary" icon="external">
          {t("billing.open")}
        </BillingLinkButton>
      </div>
    </Card>
  );
}

/**
 * Geral: the org's rows, the context every agent reads, then a
 * tile per area with how it is now. Every change saves by itself: name on blur, zone on pick, context
 * while typing. In a personal workspace it is About you (ADR 0159 §3): the context first, in the person's words, then
 * the time zone, name, checks and mode, and no tiles.
 */
function GeneralSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const settings = useSettings(org.id);
  const update = useUpdateSettings(org.id);
  const editable = can(org, "configure");
  const personal = isPersonal(org);
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [timezone, setTimezone] = useState("");
  const [logo, setLogo] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [saved, setSaved] = useState(false);
  const loaded = useRef<string | null>(null);
  const contextTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const contextRef = useRef<HTMLTextAreaElement>(null);
  const contextLimit = useTextLimit(FIELD_LIMITS.workspaceContext);
  // Filled once per org: a refetch after a save must not undo what is being typed.
  useEffect(() => {
    if (!settings.data || loaded.current === org.id) return;
    loaded.current = org.id;
    setName(settings.data.name);
    setContext(settings.data.context);
    setTimezone(settings.data.timezone);
  }, [settings.data, org.id]);
  useEffect(
    () => () => {
      clearTimeout(contextTimer.current);
      clearTimeout(savedTimer.current);
    },
    [],
  );

  const save = (patch: Partial<OrgSettings>) => {
    if (!editable) return;
    update.mutate(patch, {
      onSuccess: () => {
        setSaved(true);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 1800);
      },
    });
  };
  const saveName = () => {
    const next = name.trim();
    if (!next) {
      setName(settings.data?.name ?? "");
      return;
    }
    if (next !== settings.data?.name) save({ name: next });
  };
  const changeContext = (value: string) => {
    setContext(value);
    clearTimeout(contextTimer.current);
    if (overLimit(value, contextLimit)) return;
    contextTimer.current = setTimeout(() => save({ context: value }), 800);
  };
  const flushContext = () => {
    clearTimeout(contextTimer.current);
    if (settings.data && context !== settings.data.context && !overLimit(context, contextLimit)) save({ context });
  };
  const addIdea = (label: string) => {
    const value = `${context.replace(/\s*$/, "")}${context.trim() ? "\n\n" : ""}${label}: `;
    changeContext(value);
    requestAnimationFrame(() => {
      const el = contextRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(value.length, value.length);
    });
  };
  const ideas = (["who", "now", "never"] as const).map((k) => t(modeKey(org, `settings.contextIdeas.${k}` as const)));
  const orgName = name.trim() || org.name;
  const contextTitle = t(modeKey(org, "settings.contextTitle"), { name: orgName });
  const missing = ideas.filter((label) => !context.toLowerCase().includes(label.toLowerCase()));
  const actionCheck = t(modeKey(org, "settings.actionCheck"));

  // Personal (ADR 0159 §3): About you, the context first; the logo, which a personal workspace shows nowhere it
  // matters, stays a team's row (switching to team brings it back).
  const logoRow = !personal && (
    <SettingRow title={t("orgLogo.label")}>
      <OrgMark logo={org.logo} size={32} className="settings__org-logo" />
      {editable && (
        <Button size="sm" type="button" onClick={() => setLogo(true)}>
          {org.logo ? t("orgLogo.change") : t("orgLogo.add")}
        </Button>
      )}
    </SettingRow>
  );
  const nameRow = (
    <SettingRow title={t(modeKey(org, "settings.name"))} htmlFor="set-name">
      <Input
        id="set-name"
        spellCheck={false}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        readOnly={!editable}
      />
    </SettingRow>
  );
  const zoneRow = (
    <SettingRow title={t("settings.timezone")} hint={t("settings.timezoneHelp")}>
      <ZoneSelect
        value={timezone || "UTC"}
        onChange={(zone) => {
          setTimezone(zone);
          if (zone !== settings.data?.timezone) save({ timezone: zone });
        }}
        disabled={!editable}
        aria-label={t("settings.timezone")}
      />
    </SettingRow>
  );
  const checkRow = (
    <SettingRow title={actionCheck} hint={t(modeKey(org, "settings.actionCheckHelp"))}>
      <Switch
        id="set-action-check"
        checked={settings.data?.actionCheck ?? true}
        onCheckedChange={(on) => save({ actionCheck: on })}
        disabled={!editable || !settings.data}
      />
    </SettingRow>
  ); // Who the workspace is for (ADR 0159 §4): the mode it is in now and, for who configures it, the switch to the other.
  const modeRow = (
    <SettingRow
      title={t("settings.mode.label")}
      hint={t(personal ? "settings.mode.personalHelp" : "settings.mode.teamHelp")}
      value={t(personal ? "settings.mode.personal" : "settings.mode.team")}
    >
      {editable && (
        <Button size="sm" type="button" onClick={() => setSwitching(true)}>
          {t(personal ? "settings.mode.toTeam" : "settings.mode.toPersonal")}
        </Button>
      )}
    </SettingRow>
  );
  const workspaceCard = (
    <Card aria-label={t(modeKey(org, "settings.orgTitle"))}>
      <SettingRows>
        {personal ? zoneRow : logoRow}
        {!personal && <AccentRow />}
        {nameRow}
        {!personal && zoneRow}
        {checkRow}
        <WorkspaceApprovalsRow />
        {modeRow}
        <CaptchaRecoverySwitch />
      </SettingRows>
    </Card>
  );
  const contextCard = (
    <Card aria-labelledby="sec-context">
      <CardHeader
        id="sec-context"
        title={contextTitle}
        hint={{
          name: t("common.about", { label: contextTitle }),
          text: t("common.joinSentences", {
            a: t("settings.contextSubtitle"),
            b: t(modeKey(org, "settings.contextHelp"), { name: orgName }),
          }),
        }}
      />
      <Textarea
        ref={contextRef}
        rows={7}
        limit={contextLimit}
        value={context}
        onChange={(e) => changeContext(e.target.value)}
        onBlur={flushContext}
        readOnly={!editable}
        placeholder={t(modeKey(org, "settings.contextPlaceholder"))}
        aria-label={t(modeKey(org, "settings.context"))}
      />
      {editable && missing.length > 0 && (
        <div className="settings-ideas">
          <span>{t("settings.contextMissing")}</span>
          {missing.map((label) => (
            <Button key={label} size="sm" variant="ghost" icon="plus" onClick={() => addIdea(label)}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );

  return (
    <>
      <SettingsHeadActions>
        <span className="settings__saved" data-on={saved || undefined} role="status">
          {saved && (
            <>
              <Icon name="check" size={16} />
              {t("settings.savedShort")}
            </>
          )}
        </span>
      </SettingsHeadActions>
      {!editable && <p className="page__note">{t("settings.readOnly")}</p>}

      {personal ? contextCard : workspaceCard}
      {personal ? workspaceCard : contextCard}

      <TeamMemoryCard />

      <UsageStatisticsCard />
      <ProblemReportCard />
      {org.role === "owner" && !org.deletion && <WorkspaceDangerCard org={org} />}
      <OrgLogoDialog open={logo} onClose={() => setLogo(false)} />
      <WorkspaceModeDialog
        open={switching}
        to={personal ? "team" : "personal"}
        onClose={() => setSwitching(false)}
        onSwitched={(next) => setName(next.name)}
      />
    </>
  );
}

/**
 * The usage report's switch (ADR 0060 §5): the title, the switch and "Ver o que é enviado". Only the
 * installation's owner gets it (the API answers `null` to everyone else, and on agentes.chat itself).
 */
function UsageStatisticsCard() {
  const { t } = useTranslation();
  const telemetry = useServerTelemetry();
  const set = useSetServerTelemetry();
  const [open, setOpen] = useState(false);
  const here = useLocalServerHere();
  const data = telemetry.data;
  if (!data) return null;
  // Switched off in the app that runs this server: on that very computer, its Server on this {{device}} one click away.
  const inApp = data.envOff && data.report.install === "desktop" && here;
  return (
    <Card aria-labelledby="sec-telemetry">
      <CardHeader
        id="sec-telemetry"
        title={t("settings.telemetry.title")}
        action={
          <Button
            variant="link"
            onClick={() => {
              setOpen(true);
              void telemetry.refetch();
            }}
          >
            {t("settings.telemetry.see")}
          </Button>
        }
      />
      <SettingRows>
        <SettingRow
          title={t("settings.telemetry.label")}
          hint={t("settings.telemetry.help")}
          status={
            inApp
              ? t("settings.telemetry.envOffHere")
              : data.envOff &&
                t(data.report.install === "desktop" ? "settings.telemetry.envOffDesktop" : "settings.telemetry.envOff")
          }
          // Its way there on a line of its own: beside the words it would stand next to the switch, a second control.
          under={
            inApp && (
              <span>
                <OpenThisMacButton section="server" focus="telemetry">
                  {t("machines.thisMac.openServers")}
                </OpenThisMacButton>
              </span>
            )
          }
        >
          <Switch
            id="set-telemetry"
            checked={data.enabled && !data.envOff}
            onCheckedChange={(on) => set.mutate(on)}
            disabled={data.envOff || set.isPending}
          />
        </SettingRow>
      </SettingRows>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("settings.telemetry.dialogTitle")}
        description={t("settings.telemetry.dialogText")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <pre className="md__code" style={{ margin: 0, maxHeight: 420 }}>
            {JSON.stringify(data.report, null, 2)}
          </pre>
        </DialogBody>
      </Dialog>
    </Card>
  );
}

/** "Send a report" for anything not tied to one screen: self-hosted servers only. */
function ProblemReportCard() {
  const { t } = useTranslation();
  if (!useProblemReports()) return null;
  return (
    <Card aria-labelledby="sec-problem-report">
      <CardHeader id="sec-problem-report" title={t("problemReport.settingsTitle")} />
      <SettingRows>
        <SettingRow title={t("problemReport.settingsText")}>
          <ReportProblem place="settings" />
        </SettingRow>
      </SettingRows>
    </Card>
  );
}

/**
 * The workspace's API keys, as the last group of "Contas de IA" (the account picker's "Chaves de API"): each key with
 * its default, its models (an endpoint's) and ⋯ (rotate, remove its copies, remove); "Adicionar chave" on the group's
 * line. With no key yet the group isn't there: the first one comes with "Adicionar conta", like a plan.
 */
function KeysGroup() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const allowed = can(org, "manage_credentials");
  const credentials = useCredentials(org.id, allowed);
  const settings = useSettings(org.id);
  const platform = usePlatformKey(org.id);
  const updateSettings = useUpdateSettings(org.id);
  const remove = useRemoveCredential(org.id);
  const removeCopies = useRemoveCredentialCopies(org.id);
  const toast = useToast();
  const [dialog, setDialog] = useState<
    | null
    | { type: "add" }
    | { type: "rotate"; cred: Credential }
    | { type: "remove"; cred: Credential }
    | { type: "copies"; cred: Credential }
    | { type: "models"; cred: Credential }
  >(null);
  const hold = usePlanHold();
  if (!allowed) return null;
  const all = (credentials.data ?? []).filter((c) => !c.revokedAt);
  const live = shownKeys(credentials.data ?? []);
  if (live.length === 0) return null;
  const label = t("aiHub.choice.groups.keys");
  return (
    <section aria-label={label}>
      <GroupHeading
        level={3}
        title={label}
        aside={
          !hold && (
            <Button variant="link" onClick={() => setDialog({ type: "add" })}>
              {t("settings.addKey")}
            </Button>
          )
        }
      />
      {platform.data && <p className="small muted">{t("settings.platformAvailable")}</p>}
      {hold && <SettingNote icon="alert">{t("connectAi.key.closed")}</SettingNote>}
      {live.length > 0 && (
        <List className="key-list">
          {live.map((c) => {
            const isDefault = settings.data?.defaultCredentialId === c.id;
            return (
              <div key={c.id} className="ac-list__row key-row ac-mediarow ac-mediarow--row">
                <span className="ac-mediarow__face">
                  <ProviderLogo id={c.provider} size="sm" />
                </span>
                <span className="ac-mediarow__head">
                  <b>{c.label}</b>
                </span>
                <span className="ac-mediarow__body small muted">
                  <span>
                    {c.endpoint
                      ? `${c.endpoint.baseURL} · `
                      : `${keyNamedAfterProvider(c) ? "" : `${providerLabel(c.provider)} · `}${t("settings.keyEndsIn", { hint: c.keyHint })} · `}
                    <span style={{ whiteSpace: "nowrap" }}>
                      {t("settings.keyAdded", { when: relativeTime(t, i18n.language, c.createdAt) })}
                    </span>
                    {c.copies ? (
                      <>
                        {" · "}
                        <span style={{ whiteSpace: "nowrap" }}>{keyCopiesLine(t, c)}</span>
                      </>
                    ) : null}
                  </span>
                </span>
                <span className="key-row__tail ac-mediarow__end ac-mediarow__end--wrap">
                  {c.endpoint ? (
                    <Button variant="link" onClick={() => setDialog({ type: "models", cred: c })}>
                      {t("endpoint.models")}
                    </Button>
                  ) : isDefault ? (
                    <Chip icon="check">{t("settings.default")}</Chip>
                  ) : (
                    <Button
                      variant="link"
                      disabled={updateSettings.isPending}
                      loading={updateSettings.isPending}
                      onClick={() => updateSettings.mutate({ defaultCredentialId: c.id })}
                    >
                      {t("settings.makeDefault")}
                    </Button>
                  )}
                  <MoreMenu label={t("settings.keyMore", { label: c.label })}>
                    {!hold && (
                      <MenuItem icon="key" onSelect={() => setDialog({ type: "rotate", cred: c })}>
                        {t("settings.rotate")}
                      </MenuItem>
                    )}
                    {c.copies ? (
                      <MenuItem icon="repeat" onSelect={() => setDialog({ type: "copies", cred: c })}>
                        {t("settings.removeCopies")}
                      </MenuItem>
                    ) : null}
                    <MenuItem icon="trash" danger onSelect={() => setDialog({ type: "remove", cred: c })}>
                      {t("settings.remove")}
                    </MenuItem>
                  </MoreMenu>
                </span>
              </div>
            );
          })}
        </List>
      )}
      {live.some((c) => c.provider === "openrouter") && <AutoModelsRow />}
      <KeyDialog
        mode={dialog?.type === "add" ? "add" : dialog?.type === "rotate" ? "rotate" : null}
        cred={dialog && dialog.type !== "add" ? dialog.cred : undefined}
        onClose={() => setDialog(null)}
      />
      <Dialog
        open={dialog?.type === "models"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("endpoint.modelsTitle", { name: dialog?.type === "models" ? dialog.cred.label : "" })}
        closeLabel={t("common.close")}
      >
        {dialog?.type === "models" && (
          <EndpointForm
            orgId={org.id}
            credential={dialog.cred}
            onCancel={() => setDialog(null)}
            onDone={() => setDialog(null)}
          />
        )}
      </Dialog>
      <Dialog
        open={dialog?.type === "remove"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("settings.removeTitle", { label: dialog?.type === "remove" ? dialog.cred.label : "" })}
        description={dialog?.type === "remove" ? keyRemovalText(t, dialog.cred, all, platform.data === true) : ""}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            loading={remove.isPending}
            onClick={() => {
              if (dialog?.type !== "remove") return;
              remove.mutate({ id: dialog.cred.id, purge: true, release: true }, { onSuccess: () => setDialog(null) });
            }}
          >
            {t("settings.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={dialog?.type === "copies"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("settings.removeCopiesTitle", { label: dialog?.type === "copies" ? dialog.cred.label : "" })}
        description={t("settings.removeCopiesText")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button disabled={removeCopies.isPending} onClick={() => setDialog(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={removeCopies.isPending}
            loading={removeCopies.isPending}
            onClick={() => {
              if (dialog?.type !== "copies") return;
              removeCopies.mutate(dialog.cred.id, {
                onSuccess: ({ removed }) => {
                  toast.show(t("settings.copiesRemoved", { count: removed }));
                  setDialog(null);
                },
              });
            }}
          >
            {t("settings.removeCopies")}
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}

/**
 * Adds or rotates a key. The Connect dialog (`ConnectAi`) opens it to add one with the provider it
 * guessed, or the key a person pasted in the chat, and hears when it was saved (`onAdded`).
 */
export function KeyDialog({
  mode,
  cred,
  onClose,
  provider: suggested,
  apiKey: pasted,
  title,
  onAdded,
}: {
  mode: "add" | "rotate" | null;
  cred: Credential | undefined;
  onClose: () => void;
  provider?: string;
  apiKey?: string;
  title?: string;
  onAdded?: (cred: Credential) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const add = useAddCredential(org.id, true);
  const rotate = useRotateCredential(org.id, true);
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const failed = (e: unknown) => {
    setRefused(keyRefusal(t, e));
    if (!keyRefusal(t, e)) toast.show(errorText(t, e), "error");
  };
  const unchecked = (saved: Credential) => {
    if (saved.check === "unchecked")
      toast.show(t("connectAi.key.savedUnchecked", { provider: keyName(saved) }), "info");
  };
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState<ProviderId>("anthropic");
  // "Outro provedor" (ADR 0146): its own form instead of a key's.
  const [custom, setCustom] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const [touched, setTouched] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the form each time it opens
  useEffect(() => {
    setLabel("");
    setApiKey(pasted ?? "");
    setWorkspaceId("");
    setProvider(providerGuess(pasted, suggested ?? cred?.provider));
    setCustom(mode === "add" && suggested === CUSTOM_PROVIDER);
    setTouched(false);
    setRefused(null);
  }, [mode, cred]);
  // An endpoint's key (ADR 0146) has no published format: the server's 8-character floor is the whole check.
  const endpointKey = cred?.provider === CUSTOM_PROVIDER;
  const valid = endpointKey ? apiKey.trim().length >= 8 : keyLooksValid(provider, apiKey);
  const error =
    !touched || valid ? undefined : mode === "add" ? (
      <KeyMismatch provider={provider} apiKey={apiKey} onPick={setProvider} />
    ) : endpointKey ? (
      t("settings.keyInvalid")
    ) : (
      t(`onboarding.keyInvalid.${provider}`)
    );
  const pending = add.isPending || rotate.isPending;
  const providerSelect = (
    <Field label={t("settings.provider")} id="key-provider">
      <ProviderKeySelect
        value={custom ? CUSTOM_PROVIDER : provider}
        disabled={pending}
        onChange={(v) => {
          setCustom(v === CUSTOM_PROVIDER);
          if (v !== CUSTOM_PROVIDER) setProvider(v);
        }}
      />
    </Field>
  );
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(o) => !o && onClose()}
      title={
        mode === "rotate"
          ? t("settings.rotateTitle", { label: cred?.label ?? "" })
          : (title ?? t("settings.addKeyTitle"))
      }
      description={mode === "rotate" ? t("settings.rotateHelp") : undefined}
      closeLabel={t("common.close")}
      size="sm"
    >
      {custom && mode === "add" ? (
        <EndpointForm
          orgId={org.id}
          lead={providerSelect}
          onCancel={onClose}
          onDone={(saved) => {
            onAdded?.(saved);
            onClose();
          }}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!valid) return;
            setRefused(null);
            if (mode === "rotate" && cred) {
              rotate.mutate(
                { id: cred.id, apiKey: apiKey.trim() },
                {
                  onError: failed,
                  onSuccess: (saved) => {
                    toast.show(t("settings.rotated"));
                    unchecked(saved);
                    onClose();
                  },
                },
              );
            } else {
              add.mutate(
                {
                  provider,
                  label: label.trim() || providerLabel(provider),
                  apiKey: apiKey.trim(),
                  ...(provider === "anthropic" && workspaceId.trim() ? { workspaceId: workspaceId.trim() } : {}),
                },
                {
                  onError: failed,
                  onSuccess: (saved) => {
                    if (saved.reused) toast.show(t("settings.keyResaved"));
                    unchecked(saved);
                    onAdded?.(saved);
                    onClose();
                  },
                },
              );
            }
          }}
        >
          <Locked when={pending}>
            <DialogBody>
              {mode === "add" && providerSelect}
              {mode === "add" && (
                <Field label={t("settings.keyLabel")} id="key-label">
                  <Input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={t("settings.keyLabelPlaceholder", { provider: providerLabel(provider) })}
                  />
                </Field>
              )}
              <Field
                label={t("settings.keyValue")}
                id="key-value-set"
                error={error}
                example={endpointKey ? undefined : <KeySite provider={provider} />}
              >
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder={endpointKey ? undefined : providerOf(provider)?.placeholder}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </Field>
              {refused && <KeyRefused refusal={refused} />}
              {mode === "add" && provider === "anthropic" && (
                <Field
                  label={t("onboarding.anthropicWorkspace")}
                  id="key-ws-set"
                  hint={{
                    name: t("common.about", { label: t("onboarding.anthropicWorkspace") }),
                    text: t("onboarding.anthropicWorkspaceHelp"),
                  }}
                >
                  <Input
                    value={workspaceId}
                    onChange={(e) => setWorkspaceId(e.target.value)}
                    placeholder={t("settings.workspaceIdPlaceholder")}
                    autoComplete="off"
                  />
                </Field>
              )}
            </DialogBody>
          </Locked>
          <DialogFooter>
            <Button onClick={onClose} disabled={pending}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" loading={pending}>
              {mode === "rotate" ? t("settings.rotate") : t("settings.saveKey")}
            </Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

/**
 * IA e uso: Uso first (ADR 0296: whether the AI lasts until it renews, how much was used), with what bills per use and
 * Composio's calls under it where there are any; then the AI accounts (each one's limits and who used it in its detail).
 */
function UsageTabsSection({ person, opens }: { person?: string; opens?: "accounts" }) {
  const { org } = useOrg();
  const usesApi = useWorkspaceUsesApi(org.id);
  const composio = useComposioUsage(org.id);
  const summary = usesApi || (composio.data !== undefined && showsComposioUsage(composio.data));
  return (
    <>
      <AiAccountsActions />
      <UsageTabs
        {...(person ? { person } : {})}
        {...(opens ? { opens } : {})}
        accounts={
          <>
            <AiAccountsTab keys={<KeysGroup />} />
            <WhoPicksSection />
          </>
        }
        {...(summary ? { summary: <UsageSection /> } : {})}
      />
    </>
  );
}

/**
 * IA e uso › Uso: what bills per use and Composio's calls. What bills per use (the API per agent, its
 * spend by kind, the default budget) shows only once the workspace uses the API (`workspaceUsesApi`): on plans alone
 * there is no budget to show. The accounts themselves, their permissions and order are "Contas de IA".
 */
function UsageSection() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const usesApi = useWorkspaceUsesApi(org.id);
  const allowed = can(org, "view_usage") && usesApi;
  const report = useUsageReport(org.id, allowed);
  // Calls, not money: every member sees them.
  const composio = useComposioUsage(org.id);
  return (
    <>
      {composio.data && showsComposioUsage(composio.data) && (
        <Card>
          <span className="small">{composioUsageText(t, i18n.language, composio.data)}</span>
        </Card>
      )}
      {usesApi && <ApiCard />}
      {allowed && (
        <Card aria-labelledby="sec-usage">
          <CardHeader id="sec-usage" title={t("settings.usageTitle")} />
          {report.isLoading && <LoadingList count={4} avatar={false} trailing />}
          {report.isError && !report.data && <ErrorState error={report.error} onRetry={() => void report.refetch()} />}
          {report.data && (
            <>
              <span className="small muted">
                {t("settings.usageTotal", {
                  amount: formatUsd(i18n.language, report.data.totalUsd),
                  since: formatShortDate(i18n.language, report.data.since),
                })}
              </span>
              <div>
                {report.data.byKind.map((k) => (
                  <div key={k.kind} className="connector-row">
                    <span className="connector-row__name">{t(`settings.kinds.${k.kind}`)}</span>
                    <span className="connector-row__granted tabular">
                      {t("settings.usageCalls", { count: k.calls })}
                    </span>
                    <span className="tabular">{formatUsd(i18n.language, k.costUsd)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      )}
      {allowed && <DefaultBudgetCard />}
    </>
  );
}

/** Budget of every agent without its own; members only ever see percentages of it. */
function DefaultBudgetCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const settings = useSettings(org.id);
  const update = useUpdateSettings(org.id);
  const toast = useToast();
  const editable = can(org, "configure");
  const saved = settings.data?.defaultAgentBudgetUsd;
  const [value, setValue] = useState("");
  useEffect(() => {
    if (saved !== undefined) setValue(new Intl.NumberFormat(i18n.language).format(saved));
  }, [saved, i18n.language]);
  const amount = parseAmount(value);
  const invalid = value.trim() !== "" && !(amount > 0);
  const dirty = saved !== undefined && amount > 0 && amount !== saved;
  return (
    <Card aria-labelledby="sec-default-budget">
      <CardHeader id="sec-default-budget" title={t("settings.defaultBudgetTitle")} />
      <form
        className="row"
        style={{ gap: 12, alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty) return;
          update.mutate(
            { defaultAgentBudgetUsd: amount },
            { onSuccess: () => toast.show(t("settings.defaultBudgetSaved")) },
          );
        }}
      >
        <Locked when={update.isPending}>
          <Field
            label={t("settings.defaultBudget")}
            id="set-default-budget"
            hint={{
              name: t("common.about", { label: t("settings.defaultBudget") }),
              text: t("settings.defaultBudgetHelp"),
            }}
            error={invalid ? t("agent.budgetInvalid") : undefined}
          >
            <Input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              readOnly={!editable}
              disabled={saved === undefined}
            />
          </Field>
        </Locked>
        {editable && (
          <Button type="submit" variant="primary" disabled={!dirty || update.isPending} loading={update.isPending}>
            {t("common.save")}
          </Button>
        )}
      </form>
    </Card>
  );
}
