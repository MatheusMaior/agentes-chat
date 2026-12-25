import { onlineManager } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SERVER_STUCK_MS } from "@/lib/org-choice";

/** What a screen's first read says of itself (a query's result). */
export interface FirstRead {
  data: unknown;
  isError: boolean;
  failureCount: number;
}

/**
 * Whether a screen with nothing to show says that what it waits for isn't coming; `of` names that. A read tries for two
 * minutes, as long as a restart of the server takes (`retryBusy`), and the shapes of what loads say nothing meanwhile:
 * it is said once a read gave up, once one failed with the phone on no network, or after `SERVER_STUCK_MS`. It stays
 * said through every new try, which begins as if nothing had failed, until all of it comes.
 */
export function useUnanswered(reads: readonly FirstRead[], of: string): boolean {
  const missing = reads.filter((read) => read.data === undefined);
  const waits = missing.length > 0;
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setSaid(of), SERVER_STUCK_MS);
    return () => clearTimeout(timer);
  }, [waits, of]);
  const failed = missing.some((read) => read.isError || (read.failureCount > 0 && !onlineManager.isOnline()));
  const says = waits && (failed || said === of);
  const next = says ? of : null;
  if (next !== said) setSaid(next);
  return says;
}
