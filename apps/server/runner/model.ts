import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { FormFactor } from "@agenteschat/adapters/machine-protocol";

/** Makers as people say them, from what firmware writes ("ASUSTeK COMPUTER INC.", "Hewlett-Packard"). */
const MAKERS: [RegExp, string][] = [
  [/^asus/i, "ASUS"],
  [/hewlett|^hp\b/i, "HP"],
  [/^lenovo/i, "Lenovo"],
  [/^dell/i, "Dell"],
  [/^acer/i, "Acer"],
  [/micro-star|^msi\b/i, "MSI"],
  [/^samsung/i, "Samsung"],
  [/^microsoft/i, "Microsoft"],
  [/^gigabyte/i, "Gigabyte"],
  [/^razer/i, "Razer"],
  [/^framework/i, "Framework"],
  [/^lg electronics/i, "LG"],
];

/**
 * "Dell Inspiron 15 3520", "ThinkPad X1 Carbon Gen 9", "Surface Laptop 5" from the maker, product and version the
 * firmware says (Lenovo keeps its product's name in the version, its model field holds a part number). The server
 * leaves out filler and virtual machines (`reportedModel`).
 */
export function modelFrom(parts: { vendor?: string; product?: string; version?: string }) {
  const vendor = (parts.vendor ?? "").trim();
  const maker = MAKERS.find(([pattern]) => pattern.test(vendor))?.[1] ?? "";
  const version = (parts.version ?? "").trim();
  const lenovo = maker === "Lenovo" && /\p{L}{3,}/u.test(version);
  const product = lenovo ? version : (parts.product ?? "").trim();
  if (!product) return "";
  // Surface and ThinkPad say who made them on their own.
  const named = lenovo || maker === "Microsoft" || product.toLowerCase().startsWith(maker.toLowerCase());
  return (named || !maker ? product : `${maker} ${product}`).replace(/\s+/g, " ").slice(0, 100);
}

const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(cmd, args, { timeout: 8000, windowsHide: true }, (error, stdout) => resolve(error ? "" : String(stdout))),
  );

const dmi = (field: string) => readFile(`/sys/class/dmi/id/${field}`, "utf8").catch(() => "");

/** SMBIOS chassis types (DMTF DSP0134, 7.4.1) by what kind of box each is; the rest (VMs say "Other") unknown. */
const CHASSIS: [FormFactor, number[]][] = [
  ["laptop", [8, 9, 10, 14, 30, 31, 32]],
  ["desktop", [3, 4, 5, 6, 7, 13, 15, 16, 24, 35, 36]],
  ["server", [17, 23, 25, 28, 29]],
];

/** What kind of box the firmware's chassis types say (`9`, `"10"`, `"3,9"`: the first one known wins). */
export function chassisFormFactor(types: string): FormFactor | undefined {
  for (const n of types
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number))
    for (const [kind, codes] of CHASSIS) if (codes.includes(n)) return kind;
  return undefined;
}

/** A Mac's kind from its model: every MacBook is a laptop, every other Mac a desktop. */
export const macFormFactor = (model: string): FormFactor | undefined =>
  model ? (/macbook/i.test(model) ? "laptop" : "desktop") : undefined;

export interface MachineDevice {
  model: string;
  formFactor?: FormFactor;
}

/** This computer's model ("MacBook Pro") and what kind of box it is; an empty model when it can't tell. */
export async function machineDevice(): Promise<MachineDevice> {
  try {
    if (process.platform === "darwin") {
      const out = JSON.parse((await run("system_profiler", ["SPHardwareDataType", "-json"])) || "{}");
      const model = String(out.SPHardwareDataType?.[0]?.machine_name ?? "").slice(0, 100);
      return { model, formFactor: macFormFactor(model) };
    }
    if (process.platform === "win32") {
      const [vendor, product, version, chassis = ""] = (
        await run("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$s=Get-CimInstance Win32_ComputerSystem; $p=Get-CimInstance Win32_ComputerSystemProduct; $e=Get-CimInstance Win32_SystemEnclosure; $s.Manufacturer; $s.Model; $p.Version; ($e.ChassisTypes -join ',')",
        ])
      ).split(/\r?\n/);
      return { model: modelFrom({ vendor, product, version }), formFactor: chassisFormFactor(chassis) };
    }
    if (process.platform === "linux") {
      const [vendor, product, version, chassis = ""] = await Promise.all(
        ["sys_vendor", "product_name", "product_version", "chassis_type"].map(dmi),
      );
      return { model: modelFrom({ vendor, product, version }), formFactor: chassisFormFactor(chassis) };
    }
  } catch {
    // An unreadable answer names it by its system instead.
  }
  return { model: "" };
}

/** This computer's model ("MacBook Pro"), for its default name on the server; empty when it can't tell. */
export const machineModel = async () => (await machineDevice()).model;
