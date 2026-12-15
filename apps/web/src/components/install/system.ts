import type { Platform } from "@agenteschat/client/lib/machines";

// The router validates URLs at startup. Keep the guide and its styles in the download page's chunk.
export type InstallSystem = Platform;
export const INSTALL_SYSTEMS: InstallSystem[] = ["mac", "windows", "linux"];

export function systemOfParam(value: unknown): InstallSystem | undefined {
  return INSTALL_SYSTEMS.find((s) => s === value);
}
