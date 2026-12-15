import { type ArtifactDetail, isLiveFileKind, useApi, useArtifact } from "@agenteschat/client";
import { highlightCode } from "@agenteschat/client/lib/code";
import { whoSees } from "@agenteschat/client/lib/drive";
import { mediaKindOfArtifact } from "@agenteschat/client/lib/files";
import { keepWhole } from "@agenteschat/client/lib/format";
import { isolatedPage } from "@agenteschat/client/lib/isolated-page";
import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode, useEffect, useMemo, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import { Button, EmptyState, type HeaderAction, type HeaderMenuItem, SCREEN_X, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { ISOLATED_WEB_VIEW, STORAGE_STANDINS } from "../blocks/logic";
import { CodeText, RawToggle } from "../chat/CodeCard";
import { MessageText } from "../chat/MessageText";
import { DeckPage, EditAs, SheetPage, useOfficeHtml } from "../live-files/office/OfficePages";
import { liveRoute } from "../live-files/routes";
import { useTalkFocus } from "../live-files/talk/hooks";
import { FileTalkLine } from "../live-files/talk/TalkLine";
import { chooseAction } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { copyText, PushedHeader, successHaptic } from "../shared/parts";
import { useFileActions } from "./actions";
import { documentPage, documentText, documentTooLarge, supportsDocumentTalk } from "./document-preview";
import { FileVoice } from "./FileVoice";
import { fileInfo, fileRoute, textChunks } from "./logic";
import { useFileLine } from "./MessageFiles";
import { openFile } from "./open";
import { PageBones } from "./PageBones";
import { PdfPages } from "./PdfPages";
import { fileText } from "./source";

/**
 * A file opened from a message, the Drive or a link: a screen pushed with the platform's push. Its bar is the native
 * one: back, the file's name with its line under it ("Documento · 4 KB · Theo"), and two buttons: Enviar cópia (the
 * system's share sheet with the file) and the "…" with Baixar, Compartilhar (who sees it and its link, ADR 0157), Copiar texto
 * and Ver no Drive (the system's own menu on iOS, the app's list of the same choices on Android). Under it the file
 * itself, the screen's whole width: Markdown and text drawn by the app, a page in a web view, a PDF page by page by
 * the system's own renderer (`PdfPages`), an Office file as the server read it (ADR 0198: a workbook in the
 * spreadsheet's grid, a deck's slides, a Word document's page) and an old table in the same grid, an audio file in the
 * voice-message player (`FileVoice`), anything else says
 * it opens in another app. Pictures and videos open straight in the picture viewer (`openFile`), live files on their
 * own screens (ADR 0196); one reached here anyway (a file's link that didn't say what it was) goes on there, and a link
 * to a message of a picture's or a video's conversation opens the viewer, its conversation pushed over it at the
 * message (ADR 0208). A PDF has its conversation's line under it, which pushes the conversation over the pages.
 */
export function DocumentViewer({
  id,
  version,
  focusId = null,
}: {
  id: string;
  version?: number;
  /**
   * A message of the file's conversation to open at (`?m=`, ADR 0199): handed on to a live file's own screen, opened
   * over a PDF, or the conversation itself for a picture or a video (ADR 0208).
   */
  focusId?: string | null;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const line = useFileLine();
  const toast = useToast();
  const query = useArtifact(orgId, id, version);
  const detail = query.data;
  const actions = useFileActions(detail);
  const info = useMemo(() => (detail ? fileInfo(detail) : null), [detail]);
  const inlineHtml = detail?.content.kind === "html" ? detail.content.html : undefined;
  const tooLarge = useMemo(() => documentTooLarge(info, inlineHtml), [info, inlineHtml]);
  const textual = !tooLarge && (info?.view === "markdown" || info?.view === "text");
  // The page's own text, read once for the page and for Copiar texto.
  const text = useFileText(detail, textual);
  // A PDF, drawn by the system's own renderer on both platforms.
  const pdf = info?.view === "pdf";
  // Only a fallback: every way into a file opens a picture or a video in the picture viewer at once, and a live file on
  // its own screen. A link that didn't say what it was (a deep link, a name with no extension) lands here, and this
  // screen gives way to the right one.
  const media = info?.view === "image" || info?.view === "video" || info?.view === "live";
  useEffect(() => {
    if (!media || !detail) return;
    if (isLiveFileKind(detail.kind)) router.replace(liveRoute(detail.kind, detail.id, focusId));
    // A picture's or a video's: the viewer, its conversation pushed over it at the message (ADR 0208).
    else if (focusId && mediaKindOfArtifact(detail)) {
      const route = fileRoute({ id: detail.id, detail });
      router.replace({ ...route, params: { ...route.params, m: focusId } });
    } else openFile({ id: detail.id, detail }, undefined, { replace: true });
  }, [media, detail, focusId]);
  // A PDF's or a page's conversation (ADR 0208): its line under it, and a link to one of its messages opens it over
  // the file. A page's element is marked on the web; here its conversation is about the page.
  const docTalk = supportsDocumentTalk(info?.view, detail) ? detail : undefined;
  useTalkFocus(docTalk, focusId);

  // The copy's word is copyText's to say (Android 13 and later say it themselves); a refusal is said everywhere.
  const copy = () => {
    if (text.data === undefined) return;
    void copyText(text.data, { confirm: () => toast({ title: t("contextMenu.textCopied"), icon: "copy" }) }).then(
      (ok) => {
        if (ok) successHaptic();
        else toast({ title: t("mobile.app.failed"), icon: "x" });
      },
    );
  };
  // A block or a vote lives in its conversation, not in the Drive (ADR 0113): nothing to share or find there.
  const inDrive = detail?.inDrive !== false;
  const choices: HeaderMenuItem[] = [
    { icon: "down", sf: "arrow.down.to.line", label: t("artifacts.download"), onPress: () => void actions.download() },
    ...(inDrive
      ? [
          {
            icon: "person" as const,
            sf: "person.badge.plus" as const,
            label: t("share.button"),
            onPress: actions.shareSheet,
          },
        ]
      : []),
    ...(textual && text.data !== undefined
      ? [{ icon: "copy" as const, sf: "doc.on.doc" as const, label: t("contextMenu.copyText"), onPress: copy }]
      : []),
    ...(inDrive
      ? [{ icon: "drive" as const, sf: "folder" as const, label: t("mobile.files.drive"), onPress: actions.drive }]
      : []),
  ];
  // Large text previews offer a download without fetching the file first. Other unsupported files can be shared.
  const noPreview = (
    <EmptyState
      size="page"
      icon="file"
      title={t("mobile.files.noPreviewTitle")}
      subtitle={tooLarge ? t("files.tooBigToPreview") : t("mobile.files.noPreview")}
      action={
        <Button
          variant="secondary"
          icon={tooLarge ? "download" : "share"}
          label={tooLarge ? t("artifacts.download") : t("mobile.files.sendCopy")}
          loading={actions.busy === (tooLarge ? "download" : "share")}
          disabled={actions.busy !== null}
          onPress={() => void (tooLarge ? actions.download() : actions.share())}
        />
      }
    />
  );
  const bar: HeaderAction[] = detail
    ? [
        {
          icon: "share",
          sf: "square.and.arrow.up",
          label: t("mobile.files.sendCopy"),
          disabled: actions.busy !== null,
          onPress: () => void actions.share(),
        },
        {
          icon: "more",
          sf: "ellipsis",
          label: t("mobile.files.more"),
          disabled: actions.busy !== null,
          menu: choices,
          onPress: () => chooseAction(info?.name ?? "", choices, t("mobile.common.cancel")),
        },
      ]
    : [];

  return (
    <>
      {/* The file's name as the bar's title; the line under it, who sees a private one first (a narrow bar cuts the
          line's end), then what it is and who sent it. */}
      <PushedHeader
        title={info?.name ?? ""}
        subtitle={
          info && detail
            ? [keepWhole(whoSees(t, detail, dir.nameOf, meId) ?? ""), line(info, [dir.nameOf(detail.createdBy)])]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        actions={bar}
      />
      {query.isError && !detail ? (
        <Middle>
          <LoadFailed onRetry={() => void query.refetch()} />
        </Middle>
      ) : !detail || !info || media ? (
        // The text's shape while the file's details come (a picture or a video only until the viewer takes its place).
        <PageBones />
      ) : tooLarge ? (
        noPreview
      ) : info.view === "html" ? (
        <HtmlPage detail={detail} />
      ) : info.view === "sheet" ? (
        <SheetPage detail={detail} />
      ) : info.view === "deck" ? (
        <DeckPage detail={detail} />
      ) : info.view === "word" ? (
        <WordPage detail={detail} />
      ) : textual ? (
        text.isError && text.data === undefined ? (
          <Middle>
            <LoadFailed onRetry={() => void text.refetch()} />
          </Middle>
        ) : text.data === undefined ? (
          <PageBones />
        ) : (
          <TextPage
            key={detail.shownVersion}
            name={info.name}
            mime={info.mime}
            source={text.data}
            markdown={info.view === "markdown"}
          />
        )
      ) : pdf ? (
        <PdfPages key={`${detail.id}@${detail.shownVersion}`} detail={detail} talkFile={docTalk} />
      ) : info.view === "audio" ? (
        <Middle>
          <View style={styles.audio}>
            <FileVoice
              id={detail.id}
              name={info.name}
              version={detail.shownVersion}
              wave={detail.content.kind === "file" ? detail.content.wave : undefined}
              fallback={noPreview}
            />
          </View>
        </Middle>
      ) : (
        noPreview
      )}
      {docTalk && !pdf ? <FileTalkLine file={docTalk} /> : null}
    </>
  );
}

/** What fills the screen under the bar, centred (a failure and its retry). */
function Middle({ children }: { children: ReactNode }) {
  return <View style={styles.middle}>{children}</View>;
}

/** A Markdown or text file's text, loaded once per version. */
function useFileText(detail: ArtifactDetail | undefined, enabled: boolean) {
  const api = useApi();
  const orgId = useOrgId();
  return useQuery({
    queryKey: ["org", orgId, "artifacts", "text", detail?.id, detail?.shownVersion] as const,
    queryFn: () => fileText(api, orgId, detail as ArtifactDetail),
    enabled: enabled && detail !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Keep Markdown whole for its links and blocks. Only mount and highlight chunks near the reader for other text. */
function TextPage({ name, mime, source, markdown }: { name: string; mime: string; source: string; markdown: boolean }) {
  const insets = useSafeAreaInsets();
  const [raw, setRaw] = useState(false);
  const { formatted, language } = useMemo(() => documentText(name, mime, source), [name, mime, source]);
  const shown = raw ? source : (formatted ?? source);
  const pieces = useMemo(() => (markdown ? [] : textChunks(shown)), [markdown, shown]);
  const page = [styles.page, { paddingBottom: insets.bottom + 24 }];
  if (markdown)
    return (
      <ScrollView style={styles.fill} contentContainerStyle={page}>
        <MessageText body={source} />
      </ScrollView>
    );
  return (
    <FlatList
      style={styles.fill}
      contentContainerStyle={page}
      data={pieces}
      keyExtractor={(_, i) => String(i)}
      initialNumToRender={1}
      maxToRenderPerBatch={2}
      windowSize={5}
      ListHeaderComponent={
        formatted !== null ? (
          <View style={styles.toggle}>
            <RawToggle on={raw} onPress={() => setRaw((r) => !r)} />
          </View>
        ) : undefined
      }
      renderItem={({ item }) => <TextPiece text={item} language={language} />}
    />
  );
}

const TextPiece = memo(function TextPiece({ text, language }: { text: string; language: string }) {
  if (language) return <CodeText lines={highlightCode(text, language)} wrap />;
  return (
    <Text selectable tone="ink2">
      {text}
    </Text>
  );
});

/** Before a page's own head: the phone's width, and stand-ins for the storage a page here has none of. */
const PAGE_HEAD = `<meta name="viewport" content="width=device-width, initial-scale=1">${STORAGE_STANDINS}`;

/**
 * A page (an HTML file, a page an agent made) drawn as a page, apart from the app as everything an agent writes runs
 * (ADR 0019: `ISOLATED_WEB_VIEW` with `isolatedPage`'s policy: no network, cookies, storage or way off it), at the
 * phone's width, scrolling by itself. On white, as a page is when it sets no background of its own.
 */
function HtmlPage({ detail }: { detail: ArtifactDetail }) {
  const insets = useSafeAreaInsets();
  const inline = detail.content.kind === "html" ? detail.content.html : undefined;
  const text = useFileText(detail, inline === undefined);
  const html = inline ?? text.data;
  return (
    <View style={styles.fill}>
      <IsolatedHtml
        key={`${detail.id}@${detail.shownVersion}`}
        html={html}
        failed={text.isError}
        onRetry={() => void text.refetch()}
      />
      {/* The page's end above Android's navigation bar, on its white (iOS insets the page's own scroll instead). */}
      {Platform.OS === "android" && html !== undefined ? (
        <View style={[styles.white, { height: insets.bottom }]} />
      ) : null}
    </View>
  );
}

/**
 * A Word document as the server read it (ADR 0198): clean HTML, drawn in the same isolated page as an agent's, with
 * what it is and "Editar como documento" under it.
 */
function WordPage({ detail }: { detail: ArtifactDetail }) {
  const doc = useOfficeHtml(detail, true);
  return (
    <View style={styles.fill}>
      <IsolatedHtml
        key={`${detail.id}@${detail.shownVersion}`}
        html={doc.html}
        failed={doc.failed}
        onRetry={doc.retry}
      />
      <EditAs detail={detail} view="word" />
      <BottomRoom />
    </View>
  );
}

/** The home indicator's room under a bar at the screen's foot. */
function BottomRoom() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  return <View style={{ height: insets.bottom, backgroundColor: c.bg }} />;
}

/** HTML in the isolated web view (see `HtmlPage`), its shape while it comes, why it didn't. */
function IsolatedHtml({ html, failed, onRetry }: { html: string | undefined; failed: boolean; onRetry: () => void }) {
  const source = useMemo(() => (html !== undefined ? { html: isolatedPage(html, PAGE_HEAD) } : null), [html]);
  const [page, update] = useReducer(documentPage, "open");
  if (source === null)
    return failed ? (
      <Middle>
        <LoadFailed onRetry={onRetry} />
      </Middle>
    ) : (
      <PageBones />
    );
  if (page === "failed")
    return (
      <Middle>
        <LoadFailed onRetry={() => update("retry")} />
      </Middle>
    );
  return (
    <WebView
      key={page}
      source={source}
      {...ISOLATED_WEB_VIEW}
      startInLoadingState
      renderLoading={() => <PageBones cover />}
      onError={() => update("error")}
      onContentProcessDidTerminate={() => update("discarded")}
      onRenderProcessGone={(event) => update(event.nativeEvent.didCrash ? "error" : "discarded")}
      // iOS: the page scrolls under the home indicator and ends above it (a web view's own default is "never").
      contentInsetAdjustmentBehavior="automatic"
      style={[styles.fill, styles.white]}
    />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: SCREEN_X },
  // The voice player's own width (it caps itself), whatever the centred column would shrink it to.
  audio: { width: "100%", maxWidth: 320 },
  page: { paddingHorizontal: SCREEN_X, paddingTop: 12 },
  white: { backgroundColor: "#fff" },
  toggle: { paddingBottom: 12, alignItems: "flex-start" },
});
