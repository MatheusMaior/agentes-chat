import { ApiError, type Widget } from "@agenteschat/client";
import { safeOpenUrl } from "@agenteschat/ui/widgets/custom";
import { isSafeId } from "../shared/logic";
import type { HomeCard } from "./card";

/** A place is one account on a server (ADR 0183). A different person can sign in there later. */
export interface WidgetScope {
  place: string;
  userId: string;
  orgId: string;
}

export interface Choice extends WidgetScope {
  key: string;
  widgetId: string;
  dashboardId: string;
}

export function inScope(choice: WidgetScope, scope: WidgetScope | null): boolean {
  return (
    scope !== null && choice.place === scope.place && choice.userId === scope.userId && choice.orgId === scope.orgId
  );
}

export function readChoices(value: string | null): Choice[] {
  try {
    const rows = JSON.parse(value ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows.filter(
      (r) =>
        typeof r?.place === "string" &&
        r.place &&
        isSafeId(r.userId) &&
        isSafeId(r.orgId) &&
        isSafeId(r.key) &&
        isSafeId(r.widgetId) &&
        isSafeId(r.dashboardId),
    );
  } catch {
    return [];
  }
}

/** Only resolve the opaque key after the session and workspace gates. An old link cannot switch accounts. */
export function openedWidget(choices: Choice[], scope: WidgetScope, key: unknown): string | null {
  if (!isSafeId(key)) return null;
  return choices.find((choice) => choice.key === key && inScope(choice, scope))?.widgetId ?? null;
}

/** An ended session hides data now. A missing or forbidden widget also leaves the list of choices. */
export function onWidgetError(error: unknown): "hide" | "forget" | "keep" {
  if (error instanceof ApiError) {
    if (error.status === 401) return "hide";
    if ([403, 404, 410].includes(error.status)) return "forget";
  }
  return "keep";
}

export interface WidgetDisplay {
  read(): string | null;
  replace(json: string): boolean;
  /** Android only. True means that the launcher took the request. The person can still decline. */
  requestPin?(key: string): boolean;
}

interface Storage {
  read: () => string | null;
  save: (json: string) => void;
  makeKey: () => string;
  display: WidgetDisplay;
}

type Source = Pick<Widget, "id" | "dashboardId" | "draft">;
export type Change = { key: string; card: HomeCard; dashboardId: string } | { key: string; action: "hide" | "forget" };

function readCards(display: WidgetDisplay) {
  let raw: string | null = null;
  const saved = new Map<string, HomeCard>();
  try {
    raw = display.read();
    const cards: HomeCard[] = JSON.parse(raw ?? "[]");
    for (const card of cards) saved.set(card.key, card);
  } catch {
    // An unreadable file is rebuilt from authorized data only.
    saved.clear();
  }
  return { raw, saved };
}

export type HomeStore = ReturnType<typeof createHomeStore>;

/**
 * Keep the private choices and the native display separate. The latter holds only the current workspace's compact
 * cards. The key survives a rename or move, but a new choice after removal gets a new key. Outstanding query results
 * can only update a key that still belongs to the active workspace.
 */
export function createHomeStore({ read, save, makeKey, display }: Storage) {
  let choices = readChoices(read());
  let active: WidgetScope | null = null;
  const listeners = new Set<() => void>();

  function commit(next: Choice[], changes: Change[] = [], interactive = false, scope = active): boolean {
    const updates = new Map(changes.map((change) => [change.key, change]));
    const remaining = next
      .filter((c) => {
        const change = updates.get(c.key);
        return !change || !("action" in change) || change.action !== "forget";
      })
      .map((c) => {
        const change = updates.get(c.key);
        return change && "card" in change && change.dashboardId !== c.dashboardId
          ? { ...c, dashboardId: change.dashboardId }
          : c;
      });
    const { raw, saved } = readCards(display);
    const shown: HomeCard[] = [];
    // A 401 concerns the session shared by every card. Another read in the same batch may already have succeeded.
    const denied = changes.some((c) => "action" in c && c.action === "hide");
    for (const choice of remaining) {
      if (denied || !inScope(choice, scope)) continue;
      const change = updates.get(choice.key);
      const card = change ? ("card" in change ? change.card : null) : saved.get(choice.key);
      if (card?.key !== choice.key) continue;
      shown.push(card);
    }
    const json = JSON.stringify(shown);
    // A status event may carry the same data. Don't spend another WidgetKit reload on it.
    let written = json === (raw ?? "[]");
    try {
      if (!written) written = display.replace(json);
    } catch {
      // A launcher or extension failure must never prevent signing out.
    }
    // Keep the previous setting on a failed user action so the person can retry. Revocations always take effect.
    if (!written && interactive) return false;
    if (remaining.length !== choices.length || remaining.some((c, i) => choices[i] !== c)) {
      choices = remaining;
      save(JSON.stringify(choices));
      for (const listener of listeners) listener();
    }
    return written;
  }

  return {
    choices: () => choices,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate(scope: WidgetScope | null) {
      active = scope;
      // The same local place signed in as another person. Old choices must not return after a later sign-in.
      const retained = scope ? choices.filter((c) => c.place !== scope.place || c.userId === scope.userId) : choices;
      commit(retained.length === choices.length ? choices : retained);
    },
    signOut(place: string) {
      if (active?.place === place) active = null;
      commit(choices.filter((c) => c.place !== place));
    },
    choose(scope: WidgetScope, w: Source, makeCard: (key: string) => HomeCard): string | null {
      if (!inScope(scope, active) || w.draft || !isSafeId(w.id) || !isSafeId(w.dashboardId)) return null;
      const current = choices.find((c) => inScope(c, scope) && c.widgetId === w.id);
      const key = current?.key ?? makeKey();
      const choice = { ...scope, key, widgetId: w.id, dashboardId: w.dashboardId };
      const ok = commit(
        [choice, ...choices.filter((c) => c !== current)],
        [{ key, card: makeCard(key), dashboardId: w.dashboardId }],
        true,
      );
      return ok ? key : null;
    },
    /**
     * Where a press on a card's button on the Home Screen goes (ADR 0324 §7): the address its `open` button opens, for
     * a choice of this scope only. Null: the widget opens in the app, where a change counts.
     */
    pressedAddress(scope: WidgetScope, key: unknown): string | null {
      if (!isSafeId(key) || !choices.some((c) => c.key === key && inScope(c, scope))) return null;
      const url = readCards(display).saved.get(key)?.button?.url;
      return url ? safeOpenUrl(url) : null;
    },
    withdraw(scope: WidgetScope, key: string) {
      if (!inScope(scope, active) || !choices.some((c) => c.key === key && inScope(c, scope))) return false;
      return commit(choices, [{ key, action: "forget" }], true);
    },
    update(scope: WidgetScope, changes: Change[]) {
      if (!inScope(scope, active)) return false;
      const keys = new Set(choices.filter((c) => inScope(c, scope)).map((c) => c.key));
      return commit(
        choices,
        changes.filter((c) => keys.has(c.key)),
      );
    },
    // A system wake may start without React, hence without an active screen. Refresh only what is already visible.
    // Any newer reading, workspace switch or withdrawal while the network was busy wins over this one.
    snapshot() {
      const before = choices;
      const { raw, saved } = readCards(display);
      const shown = choices.flatMap((choice) => {
        const card = saved.get(choice.key);
        return card ? [{ choice, card }] : [];
      });
      const scope = shown[0]?.choice;
      if (!scope || shown.some(({ choice }) => !inScope(choice, scope))) return null;
      return {
        scope,
        shown,
        apply(changes: Change[]) {
          if (before !== choices || (active && !inScope(scope, active)) || display.read() !== raw) return false;
          return commit(
            choices,
            changes.filter((change) => saved.has(change.key)),
            false,
            scope,
          );
        },
      };
    },
    requestPin(key: string) {
      if (!choices.some((c) => c.key === key && inScope(c, active))) return false;
      try {
        return display.requestPin?.(key) ?? false;
      } catch {
        return false;
      }
    },
  };
}
