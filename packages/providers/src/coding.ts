/** Public metadata shared by the API, web and phone. Credentials, native tool names and
 * access checks live with the server adapters. Only these ids are valid on the wire. */
type CodingApp = { label: string; setup: string; aliases?: readonly string[] } & (
  | { target: "mcp"; access: string; steps?: boolean }
  | { target: "computer"; paired: true }
  | { target: "computer"; paired: false; toolchains: { linux: string; darwin: string } }
);
export const codingApps = {
  t3: {
    label: "T3 Code",
    target: "mcp",
    setup: "coding.t3Setup",
    access: "coding.t3Access",
    aliases: ["t3code"],
    steps: true,
  },
  // The bare orca executable on Linux is a screen reader.
  orca: {
    label: "Orca",
    target: "computer",
    paired: false,
    toolchains: { linux: "orca-ide", darwin: "orca" },
    setup: "coding.orcaSetup",
    aliases: ["orca-ide"],
  },
  maestri: {
    label: "Maestri",
    target: "computer",
    paired: true,
    setup: "coding.maestriSetup",
    aliases: ["maestri wire"],
  },
} as const satisfies Record<string, CodingApp>;

export type CodingAppId = keyof typeof codingApps;
export const codingAppIds = Object.keys(codingApps) as CodingAppId[];

export function isCodingApp(value: unknown): value is CodingAppId {
  return typeof value === "string" && Object.hasOwn(codingApps, value);
}

/** Apps that report each step of a session (ADR 0320). The others only say how its turn stands. */
export const reportsSteps = (id: CodingAppId) => "steps" in codingApps[id];

/** Direct apps use a computer ID. Paired apps require a separate, revocable connection on that computer. */
type ComputerAppId<Paired extends boolean> = {
  [Id in CodingAppId]: (typeof codingApps)[Id] extends { paired: Paired } ? Id : never;
}[CodingAppId];
export type PairedCodingAppId = ComputerAppId<true>;
export type DirectCodingAppId = ComputerAppId<false>;

export function isPairedCodingApp(id: CodingAppId): id is PairedCodingAppId {
  const app = codingApps[id];
  return app.target === "computer" && app.paired;
}

export function isDirectCodingApp(id: CodingAppId): id is DirectCodingAppId {
  const app = codingApps[id];
  return app.target === "computer" && !app.paired;
}

const ROUTED_TOOL =
  /^(coding_projects|import_coding_project|start_coding_task|coding_task_status|send_coding_message|stop_coding_task)__([a-z0-9_]+)_[a-f0-9]{16}$/;

/** A coding operation's shared name. Keep the full tool name when routing a call to a connection. */
export function codingToolBaseName(name: string): string {
  const match = ROUTED_TOOL.exec(name);
  return match?.[1] && isCodingApp(match[2]) ? match[1] : name;
}
