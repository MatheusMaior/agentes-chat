import { useState } from "react";
import { type MaestriDevices, usePairMaestri } from "./maestri";

type Computer = MaestriDevices["computers"][number];

/** Pairings have their own IDs. Never use a machine's ID to resume or disconnect a session. */
export function availableMaestriComputers(data?: { computers: Computer[]; links: { machineId: string }[] }) {
  const linked = new Set(data?.links.map((link) => link.machineId));
  return data?.computers.filter((computer) => !linked.has(computer.id)) ?? [];
}

const wirePort = "7434";

export function wireFields(
  port: string,
  host: string,
  key: string,
): "errors.said.checkAddress" | "coding.maestriUntrusted" | null {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return "errors.said.checkAddress";
  if (!host && !key) return null;
  const [a, b, ...rest] = host.split(".");
  if (
    a !== "100" ||
    !b ||
    Number(b) < 64 ||
    Number(b) > 127 ||
    rest.length !== 2 ||
    ![b, ...rest].every((n) => /^(0|[1-9]\d{0,2})$/.test(n) && Number(n) < 256) ||
    host === "100.100.100.200" ||
    !/^(?:[0-9a-f]{64}|(?:[0-9a-f]{2}:){31}[0-9a-f]{2})$/i.test(key)
  )
    return "coding.maestriUntrusted";
  return null;
}

/** A short-lived code stays in the form until a person submits it. Never queue or replay a pairing. */
export function useMaestriPairing(orgId: string, computers: Computer[], onPaired: () => void) {
  const pair = usePairMaestri(orgId);
  const [machineId, select] = useState(computers.length === 1 ? (computers[0]?.id ?? "") : "");
  const [code, setCode] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [port, setPort] = useState(wirePort);
  const [host, changeHost] = useState("");
  const [key, setKey] = useState("");
  function setHost(value: string) {
    if (!value.trim()) setKey("");
    changeHost(value);
  }
  const [touched, setTouched] = useState(false);
  const invalid = wireFields(port, host.trim(), key.trim());
  const selected = computers.find((computer) => computer.id === machineId);
  const canPair = !!selected && /^\d{6}$/.test(code) && !pair.isPending;
  function submit() {
    if (!canPair) return;
    setTouched(true);
    if (invalid) {
      setAdvanced(true);
      return;
    }
    pair.mutate(
      {
        machineId,
        code,
        port: Number(port),
        ...(host.trim() && { host: host.trim(), securityKey: key.trim() }),
      },
      { onSuccess: onPaired, onSettled: () => setCode("") },
    );
  }
  return {
    selected,
    select,
    code,
    setCode,
    advanced,
    setAdvanced,
    port,
    setPort,
    host,
    setHost,
    key,
    setKey,
    invalid: touched && invalid,
    submit,
    canPair,
    pair,
  };
}
