/**
 * Where Connectors' screens stand: routes under `/connectors`, pushed over the app's screens (from You, the menu under
 * Conversas, an agent's page, a card in a conversation).
 */
export const CONNECTORS = "/connectors";

/** A screen of Connectors (`""`, `"/category"`, `"/<id>"`) with its params. */
export function connectorsHref(path: string, params: Record<string, string | undefined> = {}) {
  const query = Object.entries(params)
    .filter((pair): pair is [string, string] => pair[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `${CONNECTORS}${path}${query ? `?${query}` : ""}`;
}
