import { createGoogleTokens, GoogleAuthError, type GoogleServiceAccount } from "./google-token";

const GOOGLE_MEET_URL = "https://meet.googleapis.com/v2";
export const GOOGLE_MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.readonly";
const PAGE = 250;
const PAGES = 20;

/** Google didn't say who is in a meeting. The status alone (0: no answer): its own words may name people or the meeting. */
export class GoogleMeetError extends Error {
  constructor(readonly status: number) {
    super(`Google Meet answered ${status}`);
    this.name = "GoogleMeetError";
  }
}

/** Whose Google account each device in a Google Meet is. Every call throws `GoogleMeetError` when it got no whole answer. */
export interface MeetAccounts {
  /** The people in with a Google account now, each as the meeting names them and with their account's id. */
  signedIn(code: string): Promise<{ participant: string; accountId: string }[]>;
  /** The numbers of the devices one of them is in with now: the last part of a tile's id on the meeting's page. */
  devices(participant: string): Promise<number[]>;
}

/** Google Meet as `address`, through a service account that may act as it (domain-wide delegation). */
export function createMeetAccounts(options: {
  address: string;
  account: GoogleServiceAccount;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): MeetAccounts {
  const http = options.fetch ?? fetch;
  const tokens = createGoogleTokens({
    ...options,
    scope: GOOGLE_MEET_SCOPE,
    subject: options.address,
    named: "meetings' service account",
  });

  async function get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    try {
      const token = await tokens.token();
      const res = await http(`${GOOGLE_MEET_URL}/${path}?${new URLSearchParams(query)}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
      if (res.status === 401) tokens.forget(token);
      if (!res.ok) throw new GoogleMeetError(res.status);
      return (await res.json()) as T;
    } catch (error) {
      if (error instanceof GoogleMeetError) throw error;
      throw new GoogleMeetError(error instanceof GoogleAuthError ? error.status : 0);
    }
  }

  /** Every page of a list, or nothing: half of it would say that people aren't there. */
  async function all<T>(path: string, field: string, filter: string): Promise<T[]> {
    const found: T[] = [];
    let pageToken = "";
    for (let i = 0; i < PAGES; i++) {
      const got = await get<Record<string, unknown> & { nextPageToken?: string }>(path, {
        filter,
        pageSize: String(PAGE),
        ...(pageToken ? { pageToken } : {}),
      });
      found.push(...((got[field] as T[] | undefined) ?? []));
      pageToken = got.nextPageToken ?? "";
      if (!pageToken) return found;
    }
    throw new GoogleMeetError(0);
  }

  return {
    async signedIn(code) {
      const space = await get<{ activeConference?: { conferenceRecord?: string } }>(
        `spaces/${encodeURIComponent(code)}`,
      );
      const conference = space.activeConference?.conferenceRecord;
      if (!conference) return [];
      const people = await all<{ name?: string; signedinUser?: { user?: string } }>(
        `${conference}/participants`,
        "participants",
        "latest_end_time IS NULL",
      );
      return people.flatMap(({ name, signedinUser }) => {
        const accountId = /^users\/(\S+)$/.exec(signedinUser?.user ?? "")?.[1];
        return name && accountId ? [{ participant: name, accountId }] : [];
      });
    },
    async devices(participant) {
      const open = await all<{ name?: string; endTime?: string }>(
        `${participant}/participantSessions`,
        "participantSessions",
        "end_time IS NULL",
      );
      return open.flatMap(({ name, endTime }) => {
        const number = /\/(\d{1,9})$/.exec(name ?? "")?.[1];
        return number && !endTime ? [Number(number)] : [];
      });
    },
  };
}

/** For tests: who is in the meeting (`in`, an account id and its devices), and what is asked of Google, one call each. */
export function createFakeMeetAccounts() {
  const fake = {
    in: [] as { accountId: string; devices: number[] }[],
    calls: [] as string[],
    /** Runs before each answer: to fail it, or to hold it. */
    before: (async () => {}) as (call: string) => Promise<void>,
    async signedIn(code: string) {
      fake.calls.push(`people ${code}`);
      await fake.before("people");
      return fake.in.map(({ accountId }) => ({
        participant: `conferenceRecords/c1/participants/${accountId}`,
        accountId,
      }));
    },
    async devices(participant: string) {
      fake.calls.push(`devices ${participant.split("/").at(-1)}`);
      await fake.before("devices");
      return fake.in.find((p) => participant.endsWith(`/${p.accountId}`))?.devices ?? [];
    },
  };
  return fake satisfies MeetAccounts;
}
