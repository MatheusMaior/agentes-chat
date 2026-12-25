import { redactCommon } from "@agenteschat/adapters";
import type { schema } from "@agenteschat/db";
import type { CodingAppId } from "@agenteschat/providers/coding";
import type { McpCallResult } from "../connectors/mcp";
import { cutText } from "../format";
import type { CodingProvider, CodingSession } from "./provider";

/** Who a mentioned session belongs to, as people see it: an app we know (`id`), or a server that says it has some. */
export interface SessionApp {
  id: CodingAppId | null;
  name: string;
  /** A server's own picture (`/api/connector-icons/…`). An app we know has its logo in the apps. */
  icon: string | null;
}

/** One of the person's sessions as its app lists it. */
export interface ListedSession {
  id: string;
  title: string;
  project: string;
  state: CodingSession["state"];
  updatedAt: string;
}

/** What a session in the app can take from here. */
export type SessionCan = schema.CodingLinkCan;

/**
 * Where `#` finds sessions, and all it knows of the app behind them (ADR 0320). An app we adapt answers in code
 * (`McpCodingAdapter.sessions`), any other server by what it declares (`declared.ts`): nothing past here asks which.
 */
export interface SessionSource {
  app: SessionApp;
  can: SessionCan[];
  /** The latest, or those these words name. */
  list(query: string): Promise<ListedSession[]>;
  open(): Pick<CodingProvider, "read" | "send" | "stop" | "activity" | "edits">;
}

/** One line of a connected service's text: masked, no control characters. */
export const cleanLine = (text: string, limit: number) =>
  cutText(redactCommon(text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()), limit);

/** What a tool answered, typed or as JSON in its text. Undefined for anything else. */
export function mcpData(result: McpCallResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  try {
    return JSON.parse(result.content);
  } catch {
    return undefined;
  }
}

const BODY = 8000;
/** What was said, whole up to a message's size, its lines kept. A name in it calls nobody here. */
export const stepBody = (text: string) =>
  cutText(redactCommon(text.replaceAll("\0", "").trim()), BODY).replaceAll("@", "@\u200b");
