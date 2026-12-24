import type { ConnectorDef, CustomServer } from "@agenteschat/client";
import { codingStoreBrand, isT3Server } from "@agenteschat/client/lib/coding-store";
import { CONNECTOR_MARK, OWN_MARK, SERVER_ICON } from "@agenteschat/client/lib/connected";
import { Icon } from "@agenteschat/ui";
import { type CSSProperties, useState } from "react";

// A module of its own: the cards that show a service's mark (the Home's first steps, a run's tools) don't bring the
// catalog of services and its connect flows with them.

/** One mark for a connection's tile and the cover behind it. */
export function connectionMark(def: Pick<ConnectorDef, "iconUrl" | "brandColor"> | null, server?: CustomServer | null) {
  return server && isT3Server(server) ? codingStoreBrand("t3") : def;
}

/**
 * The service's one-color brand icon drawn as a mask in its brand color (the
 * ink for near-black brands); else a mark in its own colors, ours or the
 * icon a server connected by address gave (`image`); else a plug on a neutral tile, never initials (two letters read as
 * a word beside the name, "AC Acme Cloud").
 * `line`: the bare mark at a line of words' icon size, no tile (`hasOwnMark` first: the plug never goes in a line).
 * `sm`: a tile as tall as a menu's line (20), in a row of a list (a search's suggestions).
 */
export function ConnectorIcon({
  def: catalog,
  size = "md",
  image,
  server,
}: {
  def: Pick<ConnectorDef, "iconUrl" | "brandColor"> | null;
  /** The service's name, said beside the mark by the caller (the mark itself is hidden from screen readers). */
  label: string;
  size?: "sm" | "md" | "lg" | "line";
  image?: string | null;
  server?: CustomServer | null | undefined;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const def = connectionMark(catalog, server);
  const cls = `connector-icon${size === "md" ? "" : ` connector-icon--${size}`}`;
  // Only a file of ours goes into the CSS `url()`.
  if (def?.iconUrl && CONNECTOR_MARK.test(def.iconUrl)) {
    const style = {
      "--connector-icon": `url("${def.iconUrl}")`,
      ...(def.brandColor && /^#[0-9a-fA-F]{6}$/.test(def.brandColor) ? { "--connector-color": def.brandColor } : {}),
    } as CSSProperties;
    return (
      <span className={`${cls} connector-icon--brand`} aria-hidden="true">
        <span className="connector-icon__mark" style={style} />
      </span>
    );
  }
  const own =
    def?.iconUrl && OWN_MARK.test(def.iconUrl) ? def.iconUrl : image && SERVER_ICON.test(image) ? image : null;
  // A saved call keeps the icon its server had then, and a newer icon deletes that file: the plug instead.
  if (own && own !== failed) {
    return (
      <span className={`${cls} connector-icon--brand`} aria-hidden="true">
        <img className="connector-icon__img" src={own} alt="" onError={() => setFailed(own)} />
      </span>
    );
  }
  return (
    <span className={`${cls} connector-icon--mono connector-icon--initial`} aria-hidden="true">
      <Icon name="plug" />
    </span>
  );
}

/**
 * Whether a service has a mark of its own to draw (`ConnectorIcon`): the catalog's icon, its maker's, or the icon a
 * server connected by address gave. Without one (a server with no icon, the catalog still loading) it is a plug on
 * a neutral tile, which a line of words never carries: there the service goes by its name.
 */
export function hasOwnMark(def: Pick<ConnectorDef, "iconUrl"> | null, image?: string | null): boolean {
  const icon = def?.iconUrl ?? "";
  return CONNECTOR_MARK.test(icon) || OWN_MARK.test(icon) || Boolean(image && SERVER_ICON.test(image));
}
