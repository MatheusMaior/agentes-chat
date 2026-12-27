import { type AgentStyle, useSetAgentStyle, useSetChatPrefs } from "@agenteschat/client";
import {
  CHAT_STYLES,
  CHAT_TEXT_SIZES,
  CHAT_WIDTHS,
  type ChatOpenAt,
  type ChatStyle,
  type ChatTextSize,
  type ChatTone,
  type ChatWidth,
  chatLookOf,
  chatWidthOf,
  DEFAULT_TEXT_SIZE,
  dockRequestsOf,
  facesShown,
  openAtOf,
  textSizeOf,
} from "@agenteschat/client/lib/chat-look";
import {
  defaultWallpaperOf,
  hasWallpaper,
  resolveWallpaper,
  type Wallpaper,
  wallpaperHueOf,
} from "@agenteschat/client/lib/wallpaper";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  agentGradient,
  Button,
  Card,
  CardHeader,
  MessageLookContext,
  Segmented,
  Select,
  SettingRow,
  SettingRows,
  Switch,
  useDarkTheme,
} from "@agenteschat/ui";
import { wallpaperStrength } from "@agenteschat/ui/sky/wallpaper";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SAMPLE_AGENT, type SampleLine, SampleMini, SampleRows } from "@/components/ChatSamples";
import { ChatWallpaper, WallpaperThumb } from "@/components/ChatWallpaper";
import { useOrg } from "@/components/org-context";
import { useWallpaperName, WallpaperDialog } from "@/components/WallpaperDialog";
import { useToast } from "@/lib/toast";
import { wallpaperVars } from "@/lib/wallpaper-paint";

/**
 * Aparência › Conversa (ADR 0159 addendum of 2026-12-13): how conversations look to me, on every device. Channels and
 * DMs side by side as they look now, drawn by the conversation's own code over the background, then one control for
 * each choice: each kind's style (a DM has two speakers, so bubbles say who spoke) and in Bolhas its tone,
 * the size of the words, the background, whole messages, where a conversation opens and how agents talk to me. The
 * phone's twin is Você › Aparência › Conversa.
 */
export function ChatLookSettings() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const set = useSetChatPrefs(org.id);
  const agentStyle = useSetAgentStyle(org.id);
  const toast = useToast();
  const [choosingWallpaper, setChoosingWallpaper] = useState(false);
  const wallpaperName = useWallpaperName();
  const prefs = org.chatPrefs;
  const channels = chatLookOf(prefs, false);
  const dms = chatLookOf(prefs, true);
  const textSize = textSizeOf(prefs);
  const wallpaper = defaultWallpaperOf(prefs);
  const failed = () => toast.show(t("settings.account.activityFailed"));
  const save = (patch: Parameters<typeof set.mutate>[0]) => set.mutate(patch, { onError: failed });
  const names: Record<ChatStyle, string> = {
    comfortable: t("settings.account.chat.comfortable"),
    left: t("settings.account.chat.left"),
    bubbles: t("settings.account.chat.bubbles"),
    compact: t("settings.account.chat.compact"),
  };
  const styles = CHAT_STYLES.map((s) => ({ value: s, label: names[s] }));
  const tones = [
    { value: "ink", label: t("settings.account.chat.toneInk") },
    { value: "light", label: t("settings.account.chat.toneLight") },
    { value: "strong", label: t("settings.account.chat.toneStrong") },
  ];
  const sizes: Record<ChatTextSize, string> = {
    xs: t("settings.account.chat.textXs"),
    sm: t("settings.account.chat.textSm"),
    md: t("settings.account.chat.textMd"),
    lg: t("settings.account.chat.textLg"),
    xl: t("settings.account.chat.textXl"),
  };
  // A personal workspace calls its channels group conversations (ADR 0159).
  const toneChannels = modeKey(org, "settings.account.chat.toneChannels");
  const styleChannels = modeKey(org, "settings.account.chat.styleChannels");
  return (
    <Card aria-labelledby="look-chat">
      <CardHeader
        id="look-chat"
        title={t("settings.account.chat.title")}
        subtitle={t("settings.account.chat.densityHelp")}
      />
      <div className="chat-look__previews">
        <LookPreview
          label={t(modeKey(org, "settings.account.chat.channels"))}
          dm={false}
          style={channels.style}
          tone={channels.tone}
          size={textSize}
          wallpaper={wallpaper}
        />
        <LookPreview
          label={t("settings.account.chat.dms")}
          dm
          style={dms.style}
          tone={dms.tone}
          size={textSize}
          wallpaper={wallpaper}
        />
      </div>
      <SettingRows>
        <SettingRow id="look-style-channels" title={t(styleChannels)}>
          <Select
            size="sm"
            align="end"
            aria-label={t(styleChannels)}
            value={channels.style}
            options={styles}
            onValueChange={(v: ChatStyle) => save({ channelStyle: v })}
          />
        </SettingRow>
        {channels.style === "bubbles" && (
          <SettingRow
            nested
            id="look-tone-channels"
            title={t(toneChannels)}
            hint={t("settings.account.chat.toneChannelsHelp")}
          >
            <Segmented
              size="sm"
              label={t(toneChannels)}
              value={channels.tone}
              onValueChange={(v) => save({ channelTone: v as ChatTone })}
              options={tones}
            />
          </SettingRow>
        )}
        <SettingRow id="look-style-dms" title={t("settings.account.chat.styleDms")}>
          <Select
            size="sm"
            align="end"
            aria-label={t("settings.account.chat.styleDms")}
            value={dms.style}
            options={styles}
            onValueChange={(v: ChatStyle) => save({ dmStyle: v })}
          />
        </SettingRow>
        {dms.style === "bubbles" && (
          <SettingRow
            nested
            id="look-tone-dms"
            title={t("settings.account.chat.toneDms")}
            hint={t("settings.account.chat.toneDmsHelp")}
          >
            <Segmented
              size="sm"
              label={t("settings.account.chat.toneDms")}
              value={dms.tone}
              onValueChange={(v) => save({ dmTone: v as ChatTone })}
              options={tones}
            />
          </SettingRow>
        )}
        <SettingRow
          id="look-text-size"
          title={t("settings.account.chat.textSize")}
          hint={t("settings.account.chat.textSizeHelp")}
          under={
            <Segmented
              size="sm"
              block
              label={t("settings.account.chat.textSize")}
              value={textSize}
              onValueChange={(v) => save({ textSize: v })}
              options={CHAT_TEXT_SIZES.map((s) => ({
                value: s,
                // An A in the step's own size; the default also says its name, the others to screen readers only.
                label: (
                  <>
                    <span className="chat-look__a" data-text-size={s} aria-hidden="true">
                      A
                    </span>
                    {s === DEFAULT_TEXT_SIZE ? sizes[s] : <span className="ac-visually-hidden">{sizes[s]}</span>}
                  </>
                ),
                title: sizes[s],
              }))}
            />
          }
        />
        <SettingRow
          id="look-width"
          title={t("settings.account.chat.width")}
          hint={t("settings.account.chat.widthHelp")}
        >
          <Select
            size="sm"
            align="end"
            aria-label={t("settings.account.chat.width")}
            value={chatWidthOf(prefs)}
            options={CHAT_WIDTHS.map((w) => ({ value: w, label: t(`settings.account.chat.width_${w}`) }))}
            onValueChange={(v: ChatWidth) => save({ width: v })}
          />
        </SettingRow>
        {/* Background: the one behind every conversation, mine alone, chosen in a dialog. */}
        <SettingRow
          id="look-wallpaper"
          title={t("settings.account.chat.wallpaper.title")}
          hint={t("settings.account.chat.wallpaper.rowHelp")}
          value={
            <>
              {/* "auto" in the samples' agent's color; none shows no thumbnail (a blank one reads as a checkbox). */}
              {hasWallpaper(wallpaper) && (
                <WallpaperThumb wallpaper={resolveWallpaper(wallpaper, wallpaperHueOf(SAMPLE_AGENT.color))} />
              )}
              <span className="wallpaper-row__name">{wallpaperName(wallpaper, null)}</span>
            </>
          }
        >
          <Button size="sm" onClick={() => setChoosingWallpaper(true)}>
            {t("settings.account.chat.wallpaper.choose")}
          </Button>
        </SettingRow>
        <WallpaperDialog open={choosingWallpaper} onOpenChange={setChoosingWallpaper} />
        <SettingRow
          id="look-full"
          title={t("settings.account.chat.fullMessages")}
          hint={t("settings.account.chat.fullMessagesHelp")}
        >
          <Switch checked={prefs?.fullMessages === true} onCheckedChange={(on) => save({ fullMessages: on })} />
        </SettingRow>
        <SettingRow
          id="look-dock"
          title={t("settings.account.chat.dockRequests")}
          hint={t("settings.account.chat.dockRequestsHelp")}
        >
          <Switch checked={dockRequestsOf(prefs)} onCheckedChange={(on) => save({ dockRequests: on })} />
        </SettingRow>
        <SettingRow id="look-open-at" title={t("settings.account.chat.openAt")}>
          <Select
            size="sm"
            align="end"
            aria-label={t("settings.account.chat.openAt")}
            value={openAtOf(prefs)}
            options={[
              { value: "read", label: t("settings.account.chat.openRead") },
              { value: "latest", label: t("settings.account.chat.openLatest") },
            ]}
            onValueChange={(v: ChatOpenAt) => save({ openAt: v })}
          />
        </SettingRow>
        {/* Yours in this workspace, for every agent (ADR 0147). */}
        <SettingRow
          id="look-agent-style"
          title={t("settings.account.agentStyle")}
          hint={t("settings.account.agentStyleHelp")}
        >
          <Segmented
            size="sm"
            label={t("settings.account.agentStyle")}
            value={org.agentStyle ?? "simple"}
            onValueChange={(v) => agentStyle.mutate(v as AgentStyle, { onError: failed })}
            options={[
              { value: "simple", label: t("settings.account.agentStyleSimple") },
              { value: "technical", label: t("settings.account.agentStyleTechnical") },
            ]}
          />
        </SettingRow>
      </SettingRows>
    </Card>
  );
}

/**
 * One kind of conversation as it looks now: a few of its rows, drawn by its own code at the chosen size, over the
 * background ("auto" is the samples' agent's sky in a DM, the workspace's in a channel). A picture: out of focus and
 * reading, its caption says which kind it is.
 */
function LookPreview({
  label,
  dm,
  style,
  tone,
  size,
  wallpaper,
}: {
  label: string;
  dm: boolean;
  style: ChatStyle;
  tone: ChatTone;
  size: ChatTextSize;
  wallpaper: Wallpaper;
}) {
  const { t } = useTranslation();
  const dark = useDarkTheme();
  const shown = resolveWallpaper(wallpaper, dm ? wallpaperHueOf(SAMPLE_AGENT.color) : null);
  const faces = facesShown(style, dm);
  const look = { style, tone, mine: agentGradient(dm ? SAMPLE_AGENT.color : "sky")[1], names: !dm, faces };
  const talk: SampleLine[] = [
    { who: "me", text: t("settings.account.chat.sample.ask") },
    { who: "agent", text: t("settings.account.chat.sample.answer") },
    { who: "me", text: t("settings.account.chat.sample.go") },
  ];
  return (
    <figure className="chat-look__preview">
      <figcaption className="chat-look__caption">{label}</figcaption>
      <span className="chat-look__stage" style={wallpaperVars(dark)}>
        {hasWallpaper(shown) && <ChatWallpaper wallpaper={shown} strength={wallpaperStrength(style === "bubbles")} />}
        <MessageLookContext.Provider value={look}>
          <SampleMini look={style} size={size} faces={faces} wallpaper={hasWallpaper(shown) ? shown.kind : undefined}>
            <SampleRows lines={talk} />
          </SampleMini>
        </MessageLookContext.Provider>
      </span>
    </figure>
  );
}
