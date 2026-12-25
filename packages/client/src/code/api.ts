import { enc, type Requester } from "../api/http";
import type {
  AgentCoding,
  CodingAction,
  CodingProvider,
  CodingTarget,
  CodingTask,
  ConversationCodingTask,
} from "./coding";
import type { CodingActivity, CodingFileDiff, CodingFiles, OwnCodingSessions } from "./session";
import type {
  CodeCommand,
  CodeDiff,
  CodeDiffScope,
  CodeFile,
  CodeFiles,
  CodeGitLog,
  CodeSession,
  CodeSessionLink,
  CodeStartOptions,
  CodeSuggestion,
  CodeTerminals,
  CreateCodeSessionInput,
} from "./types";

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

export interface MaestriDevices {
  computers: { id: string; label: string }[];
  links: { id: string; machineId: string; label: string }[];
}
export interface PairMaestri {
  machineId: string;
  code: string;
  port: number;
  host?: string;
  securityKey?: string;
}

/** Connected coding apps and existing code sessions (ADR 0215). */
export interface CodeApi {
  maestri(orgId: string): Promise<MaestriDevices>;
  pairMaestri(orgId: string, input: PairMaestri): Promise<void>;
  forgetMaestri(orgId: string, linkId: string): Promise<void>;
  conversationTasks(orgId: string, channelId: string): Promise<ConversationCodingTask[]>;
  task(orgId: string, id: string): Promise<CodingTask>;
  act(orgId: string, id: string, input: CodingAction): Promise<CodingTask>;
  /** What the session did after `after` (a step's position), and everything said to it from here. */
  activity(orgId: string, id: string, after: number): Promise<CodingActivity>;
  sessionFiles(orgId: string, id: string): Promise<CodingFiles>;
  sessionDiff(orgId: string, id: string, path: string): Promise<CodingFileDiff>;
  merge(orgId: string, id: string): Promise<CodingTask & { queued: boolean }>;
  /** My own sessions in the app I connected, to mention one. */
  ownSessions(orgId: string, q: string): Promise<OwnCodingSessions>;
  agentCoding(orgId: string, agentId: string): Promise<AgentCoding>;
  setAgentCoding(orgId: string, agentId: string, input: CodingTarget): Promise<AgentCoding>;
  projects(
    orgId: string,
    agentId: string,
    input: { provider: CodingProvider; connectionId: string | null },
  ): Promise<{ id: string; name: string }[]>;

  /** The sessions I take part in, most recent activity first. */
  list(orgId: string): Promise<CodeSession[]>;
  /** @deprecated New coding tasks start in chat. */
  start(orgId: string): Promise<CodeStartOptions>;
  /** @deprecated New coding tasks start in chat. */
  create(orgId: string, input: CreateCodeSessionInput): Promise<CodeSession>;
  get(orgId: string, sessionId: string): Promise<CodeSession>;
  /** "Tentar de novo" on a failed worktree. */
  retry(orgId: string, sessionId: string): Promise<CodeSession>;
  /**
   * Closes it: out of the list, the worktree removed (the branch stays). What wasn't committed is kept on its computer
   * when that computer can (`savesOnClose`, ADR 0215 §17).
   */
  close(orgId: string, sessionId: string): Promise<void>;
  /** The change, read with git in the worktree (`sha`: the commit, with `scope` "commit"). */
  diff(orgId: string, sessionId: string, scope: CodeDiffScope, sha?: string): Promise<CodeDiff>;
  /** The Git tab: what isn't committed and the branch's commits. */
  gitLog(orgId: string, sessionId: string): Promise<CodeGitLog>;
  /** The Files tab's list. */
  files(orgId: string, sessionId: string): Promise<CodeFiles>;
  /** One file, read-only. */
  file(orgId: string, sessionId: string, path: string): Promise<CodeFile>;
  /** Saves a file over the one read with `rev`; a file that changed since then is refused unless `overwrite`. */
  saveFile(
    orgId: string,
    sessionId: string,
    input: { path: string; content: string; rev: string; overwrite?: boolean },
  ): Promise<CodeFile>;
  /** @deprecated Old suggestions can still continue in chat through keepHere. */
  openSuggestion(orgId: string, messageId: string): Promise<CodeSession>;
  /** "Fazer aqui": the agent goes on in the conversation. */
  keepHere(orgId: string, messageId: string): Promise<{ suggestion: CodeSuggestion }>;
  /**
   * Adds a phone to the session (ADR 0215 §18), for its agent to work on and its people to watch: the session as it is
   * now. Refused with `code_session.devices_full`, `code_session.device_not_allowed` or `code_session.device_gone`.
   */
  addDevice(orgId: string, sessionId: string, phoneId: string): Promise<CodeSession>;
  /** Takes a phone out of the session (ADR 0215 §18); one already out stays out. The session as it is now. */
  removeDevice(orgId: string, sessionId: string, phoneId: string): Promise<CodeSession>;
  /** Its terminals on its computer and the caps they count against (ADR 0215 §4), read from the computer each time. */
  terminals(orgId: string, sessionId: string): Promise<CodeTerminals>;
  /** Closes one of its terminals: one I opened, or any of them for who opened the session and admins (ADR 0215 §4). */
  endTerminal(orgId: string, sessionId: string, terminalId: string): Promise<void>;
  /** The commands its agent ran lately, oldest first (ADR 0215 §4); the running ones come as live events. */
  commands(orgId: string, sessionId: string): Promise<{ commands: CodeCommand[] }>;
  /** New tab › Conversation (ADR 0215 §16): another conversation in the same worktree and branch, by its root. */
  newConversation(orgId: string, sessionId: string): Promise<{ rootId: string; n: number }>;
  /** Names one of its conversations (ADR 0215 §16); empty gives the name back to the thread's assessment. */
  renameConversation(orgId: string, sessionId: string, rootId: string, title: string): Promise<void>;
  /**
   * Closes one of its added conversations for everyone (ADR 0215 §16), or opens it again. `stop`: its agent at work
   * there stops first (without it, 409 `code_session.conversation_working`).
   */
  closeConversation(orgId: string, sessionId: string, rootId: string, stop?: boolean): Promise<void>;
  reopenConversation(orgId: string, sessionId: string, rootId: string): Promise<void>;
  /** A session's card in the conversation it was opened from, by its milestone notice there (ADR 0215 §19). */
  link(orgId: string, messageId: string): Promise<CodeSessionLink>;
}

export function createCodeApi(request: Requester): CodeApi {
  const one = (orgId: string, sessionId: string) => `${org(orgId)}/code-sessions/${enc(sessionId)}`;
  const task = (orgId: string, id: string) => `${org(orgId)}/coding-tasks/${enc(id)}`;
  const settings = (orgId: string, id: string) => `${org(orgId)}/agents/${enc(id)}/coding`;
  const maestri = (orgId: string) => `${org(orgId)}/maestri`;
  return {
    maestri: (orgId) => request<MaestriDevices>(maestri(orgId)),
    pairMaestri: (orgId, input) => request<void>(maestri(orgId), { json: input }),
    forgetMaestri: (orgId, linkId) => request<void>(`${maestri(orgId)}/${enc(linkId)}`, { method: "DELETE" }),
    conversationTasks: async (orgId, channelId) =>
      (await request<{ tasks: ConversationCodingTask[] }>(`${org(orgId)}/channels/${enc(channelId)}/coding-tasks`))
        .tasks,
    task: (orgId, id) => request<CodingTask>(task(orgId, id)),
    act: (orgId, id, input) => request<CodingTask>(task(orgId, id), { json: input }),
    activity: (orgId, id, after) => request<CodingActivity>(`${task(orgId, id)}/activity`, { query: { after } }),
    sessionFiles: (orgId, id) => request<CodingFiles>(`${task(orgId, id)}/files`),
    sessionDiff: (orgId, id, path) => request<CodingFileDiff>(`${task(orgId, id)}/diff`, { query: { path } }),
    merge: (orgId, id) => request<CodingTask & { queued: boolean }>(`${task(orgId, id)}/merge`, { json: {} }),
    ownSessions: (orgId, q) => request<OwnCodingSessions>(`${org(orgId)}/coding-sessions`, { query: { q } }),
    agentCoding: (orgId, id) => request<AgentCoding>(settings(orgId, id)),
    setAgentCoding: (orgId, id, input) => request<AgentCoding>(settings(orgId, id), { method: "PUT", json: input }),
    projects: async (orgId, id, input) =>
      (await request<{ projects: { id: string; name: string }[] }>(`${settings(orgId, id)}/projects`, { json: input }))
        .projects,
    list: async (orgId) => (await request<{ sessions: CodeSession[] }>(`${org(orgId)}/code-sessions`)).sessions,
    start: (orgId) => request<CodeStartOptions>(`${org(orgId)}/code-sessions/start`),
    create: (orgId, input) => request<CodeSession>(`${org(orgId)}/code-sessions`, { json: input }),
    get: (orgId, sessionId) => request<CodeSession>(one(orgId, sessionId)),
    retry: (orgId, sessionId) => request<CodeSession>(`${one(orgId, sessionId)}/retry`, { json: {} }),
    close: (orgId, sessionId) => request<void>(one(orgId, sessionId), { method: "DELETE" }),
    diff: (orgId, sessionId, scope, sha) =>
      request<CodeDiff>(`${one(orgId, sessionId)}/diff`, { query: sha ? { scope, sha } : { scope } }),
    gitLog: (orgId, sessionId) => request<CodeGitLog>(`${one(orgId, sessionId)}/git/log`),
    files: (orgId, sessionId) => request<CodeFiles>(`${one(orgId, sessionId)}/files`),
    file: (orgId, sessionId, path) => request<CodeFile>(`${one(orgId, sessionId)}/file`, { query: { path } }),
    saveFile: (orgId, sessionId, input) =>
      request<CodeFile>(`${one(orgId, sessionId)}/file`, { method: "PUT", json: input }),
    openSuggestion: (orgId, messageId) =>
      request<CodeSession>(`${org(orgId)}/code-sessions/suggestions/${enc(messageId)}/open`, { json: {} }),
    keepHere: (orgId, messageId) =>
      request<{ suggestion: CodeSuggestion }>(`${org(orgId)}/code-sessions/suggestions/${enc(messageId)}/here`, {
        json: {},
      }),
    addDevice: (orgId, sessionId, phoneId) =>
      request<CodeSession>(`${one(orgId, sessionId)}/devices`, { json: { phoneId } }),
    removeDevice: (orgId, sessionId, phoneId) =>
      request<CodeSession>(`${one(orgId, sessionId)}/devices/${enc(phoneId)}`, { method: "DELETE" }),
    terminals: (orgId, sessionId) => request<CodeTerminals>(`${one(orgId, sessionId)}/terminals`),
    endTerminal: (orgId, sessionId, terminalId) =>
      request<void>(`${one(orgId, sessionId)}/terminals/${enc(terminalId)}`, { method: "DELETE" }),
    commands: (orgId, sessionId) => request<{ commands: CodeCommand[] }>(`${one(orgId, sessionId)}/commands`),
    newConversation: (orgId, sessionId) =>
      request<{ rootId: string; n: number }>(`${one(orgId, sessionId)}/conversations`, { json: {} }),
    renameConversation: (orgId, sessionId, rootId, title) =>
      request<void>(`${one(orgId, sessionId)}/conversations/${enc(rootId)}`, { method: "PATCH", json: { title } }),
    closeConversation: (orgId, sessionId, rootId, stop) =>
      request<void>(`${one(orgId, sessionId)}/conversations/${enc(rootId)}/close`, { json: stop ? { stop } : {} }),
    reopenConversation: (orgId, sessionId, rootId) =>
      request<void>(`${one(orgId, sessionId)}/conversations/${enc(rootId)}/open`, { json: {} }),
    link: (orgId, messageId) => request<CodeSessionLink>(`${org(orgId)}/code-sessions/links/${enc(messageId)}`),
  };
}
