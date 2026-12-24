import { current } from "../world";

export { appHeaders } from "@/lib/auth";

/**
 * A part of the sign-in client the made-up workspace has no answer for: logged, and refused as a server's error would
 * be, so the screen shows its own failure.
 */
function missing(path: string): unknown {
  return new Proxy(() => {}, {
    get: (_target, key) => (typeof key === "symbol" || key === "then" ? undefined : missing(`${path}.${key}`)),
    apply: () => {
      console.log(`[pictures] auth-missing ${path}`);
      return Promise.reject(new Error(`Not in the made-up workspace: ${path}`));
    },
  });
}

const refused = { data: null, error: { message: "Not in the made-up workspace", status: 404 } };

/** One object, so `useSession` gives the same value on every render (a new one each time renders for ever). */
const session = (() => {
  const user = current().user;
  return {
    data: user
      ? {
          user: { ...user, emailVerified: true, createdAt: new Date(0), updatedAt: new Date(0) },
          session: { id: "s-pictures", userId: user.id, token: "pictures" },
        }
      : null,
    isPending: false,
    isRefetching: false,
    error: null,
    refetch: async () => {},
  };
})();

const client: Record<string, unknown> = {
  useSession: () => session,
  getSession: async () => ({ data: session.data, error: null }),
  getCookie: () => "pictures",
  signOut: async () => ({ data: { success: true }, error: null }),
  $fetch: async () => refused,
};

/** Better Auth's client as the app uses it: signed in as Walter, never on the network. */
const proxied = new Proxy(client, {
  get: (target, key) => {
    if (typeof key === "symbol") return undefined;
    if (key in target) return target[key];
    return missing(key);
  },
});

export const authClient = (_place?: string) => proxied as unknown as ReturnType<typeof import("@/lib/auth").authClient>;
export const forgetSession = async (_place?: string) => {};
export const signInOneTime = async (_token: string, _place?: string) => false;
export const signInWithBrowser = async (..._args: unknown[]) => refused;
export const refreshCookie = async (_place?: string) => "pictures";
export const readCookie = async (_place?: string) => "pictures";
export const cookieNow = (_place?: string): string | undefined => "pictures";
export const lastCookie = (_place?: string) => "pictures";
export const useSessionCookie = (_place?: string): string | undefined => "pictures";

/** No request leaves the phone: whatever asked gets a 404, and the log says what it was. */
export async function authedFetch(input: string, _init?: RequestInit, _place?: string): Promise<Response> {
  console.log(`[pictures] fetch-blocked ${input}`);
  return new Response(null, { status: 404 });
}

type Real = typeof import("@/lib/auth");
type Mine = typeof import("./auth");
const _all: Record<Exclude<keyof Real, keyof Mine>, never> = {};
