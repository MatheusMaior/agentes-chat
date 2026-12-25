import { type ConnectorDef, useCatalog } from "@agenteschat/client";
import { hiddenWithoutComposio } from "@agenteschat/client/lib/composio";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { connectorDescription, connectorName } from "@agenteschat/client/lib/scopes";
import { Button, Dialog, DialogBody, DialogFooter, GroupHeading, Icon, SearchField } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { searchCatalog } from "@/components/ConnectorCatalog";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import { ErrorState, LoadingList } from "@/components/Loading";
import "./new-agent-card.css";

/**
 * "Outro app" on a new agent's card (ADR 0164): the catalog as rows, its starting point's apps on top. A connected
 * app is used at once ("Usar"); another runs the usual connect flow (the card's own `ConnectFlow`), then lands on the
 * card. Nothing here leaves the card for Settings.
 */
export function AppsPickerDialog({
  agentName,
  connectors,
  suggested,
  connected,
  onCard,
  inList = false,
  canConnect,
  onUse,
  onConnect,
  onClose,
}: {
  agentName: string;
  /** The catalog. */
  connectors: ConnectorDef[];
  /** Its starting point's apps (catalog ids), in order. */
  suggested: string[];
  /** Catalog ids connected in the workspace. */
  connected: Set<string>;
  /** Catalog ids already on the card. */
  onCard: Set<string>;
  /** Over a form that lists its apps (Criar agente's steps) instead of a card: the words say "list". */
  inList?: boolean;
  /** Whoever opened it may connect this app: for the team, or as their own (`personalAllowed`). */
  canConnect: (def: ConnectorDef) => boolean;
  onUse: (def: ConnectorDef) => void;
  onConnect: (def: ConnectorDef) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const [q, setQ] = useState("");
  const g = agentGrammar(agentName);
  // What may be offered: ready on this server, and through Composio only where it is on (or already connected).
  const offered = connectors.filter(
    (d) => d.available && !d.soon && (!hiddenWithoutComposio(d) || connected.has(d.id)),
  );
  const found = searchCatalog(t, offered, q);
  // Searching, the closest first (`searchCatalog`'s order); else by name.
  const byName = (a: ConnectorDef, b: ConnectorDef) =>
    q.trim() ? 0 : connectorName(t, a).localeCompare(connectorName(t, b));
  const top = suggested.flatMap((id) => found.filter((d) => d.id === id));
  const rest = found.filter((d) => !suggested.includes(d.id));
  // The rest: what is connected here first (one click away), then the catalog by name.
  const groups = [
    {
      id: "suggested",
      title: agentName ? t("newAgentCard.picker.suggested", g) : t("newAgentCard.picker.suggestedBlank"),
      list: top,
    },
    {
      id: "connected",
      title: t("connectors.connectedFilter"),
      list: rest.filter((d) => connected.has(d.id)).sort(byName),
    },
    { id: "more", title: t("connectors.more"), list: rest.filter((d) => !connected.has(d.id)).sort(byName) },
  ].filter((group) => group.list.length > 0);

  const action = (d: ConnectorDef) =>
    onCard.has(d.id) ? (
      <span className="nac-pick__on ac-iconline">
        <Icon name="check" size={16} />
        <span>{t(inList ? "newAgentCard.picker.addedList" : "newAgentCard.picker.added")}</span>
      </span>
    ) : connected.has(d.id) ? (
      <Button size="sm" onClick={() => onUse(d)}>
        {t("newAgentCard.picker.use")}
      </Button>
    ) : canConnect(d) ? (
      <Button size="sm" onClick={() => onConnect(d)}>
        {t("agentSetup.firstRun.apps.connect")}
      </Button>
    ) : null;
  const row = (d: ConnectorDef) => {
    const name = connectorName(t, d);
    return (
      // The kit's MediaRow: the mark, the name and its action on one line, what the app reaches whole under them.
      <li key={d.id} className="nac-pick__row ac-mediarow">
        <span className="ac-mediarow__face">
          <ConnectorIcon def={d} label={name} />
        </span>
        <span className="ac-mediarow__head">
          <b>{name}</b>
        </span>
        <span className="ac-mediarow__end">{action(d)}</span>
        <small className="ac-mediarow__body nac-pick__desc">{connectorDescription(t, d)}</small>
      </li>
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={agentName ? t("newAgentCard.picker.title", g) : t("newAgentCard.picker.titleBlank")}
      closeLabel={t("common.close")}
      className="nac-pick"
    >
      <DialogBody>
        <SearchField
          size="sm"
          className="nac-pick__search"
          aria-label={t("connectors.search")}
          placeholder={t("connectors.searchPlaceholder")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onClear={() => setQ("")}
          clearLabel={t("filters.clearSearch")}
        />
        {catalog.isLoading ? (
          <LoadingList count={4} />
        ) : catalog.isError && !catalog.data ? (
          <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
        ) : groups.length === 0 ? (
          <p className="small muted">{t("common.noMatch", { q: q.trim() })}</p>
        ) : (
          groups.map((group) => (
            <section key={group.id} aria-label={group.title}>
              {/* "More services" says nothing with no other group above it. */}
              {groups.length > 1 && <GroupHeading level={3} title={group.title} />}
              <ul className="nac-pick__list">{group.list.map(row)}</ul>
            </section>
          ))
        )}
      </DialogBody>
      {/* A list's footer on its line: the catalog scrolls under it, so a row cut there reads as more to come. */}
      <DialogFooter bar>
        <Button variant="primary" onClick={onClose}>
          {t("newAgentCard.app.done")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
