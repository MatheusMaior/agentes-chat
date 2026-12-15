import { keys, useApi, type WidgetDetail } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { Button, GroupedRow, Sheet, SheetBar, Text } from "@/ui";
import { useDirectory } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { cardLook } from "./appearance";
import { homeCard } from "./card";
import { useWidgetScope } from "./HomeWidgetWork";
import { type HomeStore, inScope } from "./logic";

const android = Platform.OS === "android";
const canChoose = !android && Number.parseInt(String(Platform.Version), 10) >= 17;

/** Available to readers too. Opting in shares a reading with the system, independently of placing a widget. */
export function HomeWidgetRow({ store, widget }: { store: HomeStore; widget: WidgetDetail }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const dir = useDirectory();
  const qc = useQueryClient();
  const scope = useWidgetScope();
  const choices = useSyncExternalStore(store.subscribe, store.choices);
  const choice = choices.find((c) => inScope(c, scope) && c.widgetId === widget.id);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState(false);
  const attempt = useRef(0);
  useEffect(() => {
    return () => {
      attempt.current++;
    };
  }, []);
  if (!scope) return null;

  const close = () => {
    attempt.current++;
    setOpen(false);
    setPending(false);
  };
  const add = async () => {
    const current = ++attempt.current;
    setPending(true);
    setFailed(false);
    try {
      // Check read access again before sending anything from a possibly cached screen to the system.
      const w = await qc.fetchQuery({
        queryKey: keys.widget(scope.orgId, widget.id),
        queryFn: () => api.dashboards.widget(scope.orgId, widget.id),
        staleTime: 0,
        retry: false,
      });
      if (current !== attempt.current) return;
      if (w.id !== widget.id) return setFailed(true);
      const key = store.choose(scope, w, (key) =>
        homeCard(key, w, cardLook(dir, w.agentId), i18n.language, (k) => t(k)),
      );
      if (!key) return setFailed(true);
      successHaptic();
      if (android && store.requestPin(key)) close();
      else setManual(true);
    } catch {
      if (current === attempt.current) setFailed(true);
    } finally {
      if (current === attempt.current) setPending(false);
    }
  };
  const withdraw = () => {
    if (!choice || !store.withdraw(scope, choice.key)) return setFailed(true);
    successHaptic();
    close();
  };

  const title = t("mobile.dashboards.widget.screenTitle");
  const place = t("mobile.dashboards.widget.screenAdd");
  const guide = choice && (!android || manual);
  return (
    <>
      <GroupedRow
        icon="home"
        label={choice ? title : place}
        labelLines={2}
        chevron
        onPress={() => {
          setFailed(false);
          setManual(false);
          setOpen(true);
        }}
      />
      <Sheet open={open} onClose={close} header={<SheetBar title={title} onClose={close} />}>
        {guide ? (
          <>
            <Text>{t(android ? "mobile.dashboards.widget.screenAndroid" : "mobile.dashboards.widget.screenIos")}</Text>
            {!android ? (
              <Text tone="muted">
                {t(canChoose ? "mobile.dashboards.widget.screenChoose" : "mobile.dashboards.widget.screenLatest")}
              </Text>
            ) : null}
          </>
        ) : (
          <Text>{t("mobile.dashboards.widget.screenPrivacy")}</Text>
        )}
        {failed ? <Text tone="danger">{t("mobile.app.failed")}</Text> : null}
        {guide ? (
          <Button variant="primary" wide label={t("mobile.common.done")} onPress={close} />
        ) : (
          <Button
            variant="primary"
            wide
            wrap
            label={choice ? place : t("mobile.dashboards.widget.screenAllow")}
            loading={pending}
            onPress={add}
          />
        )}
        {choice ? (
          <Button
            variant="text"
            danger
            wide
            wrap
            label={t("mobile.dashboards.widget.screenStop")}
            disabled={pending}
            onPress={withdraw}
          />
        ) : null}
      </Sheet>
    </>
  );
}
