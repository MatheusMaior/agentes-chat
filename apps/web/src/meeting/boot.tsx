import { ApiError, createMeetingClient, type MeetingSession } from "@agenteschat/client";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { switchTheme } from "@agenteschat/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { CallMediaContext, connectRoomMedia } from "@/calls/media";
import { DEFAULT_LOCALE, loadI18n } from "@/i18n";
import { meetingHandle } from "./handle";
import { MeetingCamera, RETRY_MS } from "./MeetingCamera";
import { MeetingStageRoot } from "./MeetingStage";

/**
 * Draws one of the guest's two pages in #root and starts nothing else of the app: no session cookie, router, socket,
 * version check, sounds or reports. The returned promise never settles, so an entry that awaits it goes no further.
 */
export async function showMeetingView(): Promise<never> {
  const handle = meetingHandle();
  const root = document.getElementById("root");
  if (!handle || !root) throw new Error("meeting view without its token or #root");
  const stage = new URLSearchParams(window.location.search).get("view") === "stage";
  // The guest shares the stage's window by this name, for as long as the page lives.
  if (stage) document.title = handle.title;
  const client = createMeetingClient(handle.token);
  let session: MeetingSession;
  for (;;) {
    try {
      session = await client.session();
      break;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        handle.ended = true;
        return new Promise<never>(() => {});
      }
      // Core restarting: the guest waits for the page, and nobody is there to reload it.
      await new Promise((r) => setTimeout(r, RETRY_MS));
    }
  }
  const i18n = await loadI18n(isAppLocale(session.locale) ? session.locale : DEFAULT_LOCALE);
  document.documentElement.lang = i18n.language;
  switchTheme("light");
  createRoot(root).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        {stage ? (
          <MeetingStageRoot session={session} client={client} />
        ) : (
          <CallMediaContext.Provider value={connectRoomMedia}>
            <MeetingCamera session={session} client={client} />
          </CallMediaContext.Provider>
        )}
      </I18nextProvider>
    </StrictMode>,
  );
  return new Promise<never>(() => {});
}
