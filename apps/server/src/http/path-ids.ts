import { getPath } from "hono/utils/url";

const ID = /(?<=\/)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;

/**
 * A request's path with its ids in lower case. Postgres reads an id in any case, but a lock, a limit or a cache keyed
 * by one takes each spelling for another id.
 */
export const pathOf = (request: Request) => getPath(request).replace(ID, (id) => id.toLowerCase());
