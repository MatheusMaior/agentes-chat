import { createRecorderClient, type RecorderSession } from "@agenteschat/client";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { switchTheme } from "@agenteschat/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { CallMediaContext, connectRoomMedia } from "@/calls/media";
import { DEFAULT_LOCALE, loadI18n } from "@/i18n";
import { recorderHandle } from "./handle";
import { RecordingViewRoot, recorderApi, recorderQueryClient, seedRecorderSession } from "./RecordingView";

/**
 * Draws the recording view in #root and starts nothing else of the app: no session cookie, router, socket, version
 * check, sounds or reports. The returned promise never settles, so an entry that awaits it goes no further.
 */
export async function showRecordingView(): Promise<never> {
  const handle = recorderHandle();
  const root = document.getElementById("root");
  if (!handle || !root) throw new Error("recording view without its token or #root");
  const client = createRecorderClient(handle.token);
  let session: RecorderSession;
  try {
    session = await client.session();
  } catch {
    // A token gone stale (the recording stopped) or a server that refuses: the recorder stops by itself.
    handle.ended = true;
    return new Promise<never>(() => {});
  }
  const i18n = await loadI18n(isAppLocale(session.locale) ? session.locale : DEFAULT_LOCALE);
  document.documentElement.lang = i18n.language;
  switchTheme(session.theme);
  const queryClient = recorderQueryClient();
  const api = recorderApi(client);
  const view = createRoot(root);
  let asking = false;
  // The people's and agents' names, faces and rooms go into the cache before the view draws them.
  const render = (s: RecorderSession) => {
    seedRecorderSession(queryClient, api, s);
    view.render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <CallMediaContext.Provider value={connectRoomMedia}>
            <RecordingViewRoot session={s} client={client} api={api} queryClient={queryClient} onSession={again} />
          </CallMediaContext.Provider>
        </I18nextProvider>
      </StrictMode>,
    );
  };
  // Someone the directory doesn't know joined: their name and face, once per wave of newcomers.
  function again() {
    if (asking) return;
    asking = true;
    client
      .session()
      .then(render, () => {})
      .finally(() => {
        asking = false;
      });
  }
  render(session);
  return new Promise<never>(() => {});
}
