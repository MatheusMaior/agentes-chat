import type { ApiClient } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";
import { current } from "../world";
import { swapped } from "../worlds";

const absent = new Set<string>();

/**
 * A part the made-up workspace lacks reads as absent, as on the web tests' fake (the client checks for some, such as
 * `orgs.boot`), and the log says which were asked for, once each.
 */
function lacking(path: string) {
  if (absent.has(path)) return;
  absent.add(path);
  console.log(`[pictures] api-missing ${path}`);
}

const wrapped = new WeakMap<object, unknown>();

/**
 * Swaps the workspace's fixed ids for the fake's own on the way in and back (`firstFile`), in every call at any depth.
 * The same part gives the same wrapper every time it is read.
 */
function withIds<T extends object>(target: T, path: string): T {
  const known = wrapped.get(target);
  if (known) return known as T;
  const proxy = new Proxy(target, {
    get(object, key, receiver) {
      const value = Reflect.get(object, key, receiver);
      if (typeof key === "symbol") return value;
      const at = path ? `${path}.${key}` : key;
      if (value === undefined && key !== "then") lacking(at);
      if (typeof value === "function") {
        if (!wrapped.has(value))
          wrapped.set(value, (...args: unknown[]) => {
            const { ids } = current();
            const call = () => value.apply(object, swapped(args, ids.in));
            // A URL is made at once; any other call reaches the fake once the fixed ids are known.
            const out = ids.known || key.endsWith("Url") ? call() : ids.ready.then(call);
            return out instanceof Promise ? out.then((answer) => swapped(answer, ids.out)) : out;
          });
        return wrapped.get(value);
      }
      return value && typeof value === "object" ? withIds(value, at) : value;
    },
  });
  wrapped.set(target, proxy);
  return proxy;
}

let api: ApiClient | null = null;

/** The made-up workspace's server, whatever the place. */
export const createApi = (_place: string): ApiClient => {
  api ??= withIds(current().api, "");
  return api;
};

export const startupRequestCount = (): number => 0;

export const refreshCookieOnRefusal =
  (_queryClient: QueryClient): (() => void) =>
  () => {};

type Real = typeof import("@/lib/api");
type Mine = typeof import("./api");
const _all: Record<Exclude<keyof Real, keyof Mine>, never> = {};
