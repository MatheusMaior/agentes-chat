import { AppState } from "react-native";
import { createApi } from "@/lib/api";
import { readCookie } from "@/lib/auth";
import { chooseOrg, openOrgs } from "@/lib/org-choice";
import { orgValueName, placeAccounts, placeKey, signedInServers } from "@/lib/server";
import { readValueSync } from "@/lib/storage";
import { setupI18n } from "@/providers/i18n";
import { refreshHomeCards } from "./refresh";
import { homeWidgets } from "./store";

/** Use the app's ordinary cookie and GETs. The launcher and widget extension never authenticate. */
export async function refreshInBackground() {
  const place = placeKey();
  const userId = placeAccounts()[place]?.id;
  if (!homeWidgets || !userId || !signedInServers().includes(place) || !(await readCookie(place))) return;
  const remembered = readValueSync(orgValueName(place));
  const api = createApi(place);
  const i18n = setupI18n();
  return refreshHomeCards(homeWidgets, {
    current: (scope) =>
      AppState.currentState !== "active" &&
      scope.place === place &&
      scope.userId === userId &&
      placeKey() === place &&
      placeAccounts()[place]?.id === userId &&
      readValueSync(orgValueName(place)) === remembered,
    async canRead({ orgId }) {
      const me = await api.account.me();
      if (!me || me.user.id !== userId || me.user.deletion) return false;
      const orgs = openOrgs(me.organizations);
      return chooseOrg(orgs, remembered) === orgId && orgs.find((o) => o.id === orgId)?.standing?.state !== "suspended";
    },
    widget: (orgId, id) => api.dashboards.widget(orgId, id),
    language: i18n.language,
    say: (key) => i18n.t(key),
  });
}
