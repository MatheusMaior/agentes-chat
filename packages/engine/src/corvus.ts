import { readFileSync } from "node:fs";

type Args = Record<string, unknown>;

const ALLOWED_RUN_CODE_LANGS = new Set(["python", "node", "bash"]);

export function normalizeCorvusToolInput(name: string, schema: Args | undefined, input: Args): Args {
  const props = schema?.properties;
  if (!props || typeof props !== "object" || !input || typeof input !== "object" || Array.isArray(input)) {
    return input;
  }
  const propRecord = props as Record<string, unknown>;

  // Recover run_code calls where a model placed the script in `language` and omitted `code`.
  if (name === "run_code" && Object.hasOwn(propRecord, "code") && Object.hasOwn(propRecord, "language")) {
    const rawCode = input.code;
    const rawLang = input.language;
    if (
      (rawCode === undefined || rawCode === null || (typeof rawCode === "string" && !rawCode.trim())) &&
      typeof rawLang === "string" &&
      !ALLOWED_RUN_CODE_LANGS.has(rawLang) &&
      /[\n\s;|<>()'"`=$]/.test(rawLang.trim())
    ) {
      const snippet = rawLang.trim();
      const lang =
        /^(cd|ls|cat|grep|find|sed|awk|head|tail|stat|python3?\b|node\b|bash\b|sh\b|mkdir|rm|cp|mv|echo|printf|curl|timeout|env|export|TZ=|#!\/bin\/(ba)?sh)/m.test(
          snippet,
        )
          ? "bash"
          : /^(import\s+\w|from\s+\w+\s+import\b|def\s+\w+\(|class\s+\w+)/m.test(snippet)
            ? "python"
            : /^(const|let|var|import\s+\{|import\s+.*\s+from\s+['"]|console\.log\()/m.test(snippet)
              ? "node"
              : "bash";
      return { ...input, language: lang, code: rawLang };
    }
  }

  let to = "";
  let keys: string[] = [];
  if (/^erp_[a-z0-9_]+_tabelas_do_banco$/.test(name)) {
    to = "busca";
    keys = ["filtro", "termo", "query"];
  } else if (name === "list_issues") {
    if (Object.hasOwn(input, "search")) {
      to = "query";
      keys = ["search"];
    } else {
      to = "issue";
      keys = ["number", "issue_id", "id"];
    }
  } else if (name === "expand") {
    to = "item_id";
    keys = ["id"];
  } else if (name === "comment_issue") {
    to = "text";
    keys = ["body"];
  } else if (name === "tell_agent") {
    to = "message";
    keys = ["Message"];
  } else if (/(?:^|_)enviar_mensagem$/.test(name)) {
    to = "texto";
    keys = ["mensagem"];
  } else if (/(?:^|_)ver_conversa$/.test(name)) {
    to = "apelido";
    keys = ["pessoa"];
  }

  if (!to || Object.hasOwn(input, to) || !Object.hasOwn(propRecord, to)) return input;
  const from = keys.filter((k) => Object.hasOwn(input, k));
  const aliasKey = from[0];
  if (from.length !== 1 || !aliasKey || Object.hasOwn(propRecord, aliasKey)) return input;
  const rawValue = input[aliasKey];
  const value =
    to === "issue" && typeof rawValue === "number" && Number.isSafeInteger(rawValue) && rawValue > 0
      ? String(rawValue)
      : rawValue;
  if (typeof value !== "string" || !value.trim()) return input;
  const copy: Args = { ...input, [to]: value };
  delete copy[aliasKey];
  return copy;
}

export function corvusCodexSlots(
  kind: string,
  account: string | undefined,
  personWaiting: boolean,
): { key: string; cap: number } | undefined {
  if (kind !== "codex" || !account) return undefined;
  return { key: account, cap: personWaiting ? 5 : 3 };
}

export function corvusStrictTaskProofEnabled(): boolean {
  return process.env.CORVUS_STRICT_TASK_PROOF === "1";
}

export function corvusReadyCriteria(criteria: readonly { done: boolean }[]): boolean {
  return criteria.length > 0 && criteria.every((c) => c.done === true);
}

export function corvusDefaultCriteria(title: string): string[] {
  const base = [
    "Registrar o resultado e como foi conferido, com referência verificável.",
    "Confirmar retorno a quem pediu ou registrar por que não se aplica.",
  ];
  if (/\b(T3|PR|deploy|publicaç[ãa]o|laptop)\b/i.test(title)) {
    base.unshift("Conferir a publicação da versão e testar o caso original, ou justificar se não exige publicação.");
  }
  if (/\b(pagamento|baixa|boleto|borderô|recebimento|lançamento)\b/i.test(title)) {
    base.unshift("Conferir empresa, documento, autorização e ausência de duplicidade no ERP.");
  }
  return base;
}

export function corvusProvisionalMemoryEnabled(): boolean {
  return process.env.CORVUS_PROVISIONAL_JOB_MEMORY === "1";
}

export function corvusProvisionalMemory(kind: string, by?: string | null): boolean {
  return (
    corvusProvisionalMemoryEnabled() &&
    (by ?? "job") === "job" &&
    (kind === "lesson" || kind === "decision" || kind === "preference")
  );
}

export function corvusDisableLlmJudgeFallback(): boolean {
  return process.env.CORVUS_DISABLE_LLM_JUDGE_FALLBACK === "1";
}

export function corvusRoutineSkillCreationEnabled(): boolean {
  const flag = process.env.CORVUS_ROUTINE_CREATE_SKILL;
  if (flag === "0") return false;
  return flag === "1" || process.env.CORVUS_ERP_FORK === "1";
}

export function corvusSkillCreatePerRun(routineRun = false): number {
  return routineRun && corvusRoutineSkillCreationEnabled() ? 4 : 2;
}

export function corvusWebSearchFallbackEnabled(): boolean {
  const flag = process.env.CORVUS_WEB_SEARCH_FALLBACK;
  if (flag === "0") return false;
  return flag === "1" || process.env.CORVUS_ERP_FORK === "1";
}

export function corvusPriorityWebhookRoutines(): string[] {
  const raw = process.env.CORVUS_PRIORITY_WEBHOOK_ROUTINES ?? "whatsapp-entrada";
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function corvusSameVersion(raw: string, now: number): boolean {
  try {
    const s = JSON.parse(raw) as {
      verificado_em?: string;
      erro?: unknown;
      atrasado?: boolean;
      no_ar?: unknown;
      mais_nova?: unknown;
    };
    const lag = now - Date.parse(String(s.verificado_em ?? ""));
    return (
      lag >= 0 &&
      lag < 45 * 60_000 &&
      !s.erro &&
      s.atrasado === false &&
      typeof s.no_ar === "string" &&
      /^\d+\.\d+\.\d+$/.test(s.no_ar) &&
      s.mais_nova === s.no_ar
    );
  } catch {
    return false;
  }
}

type PrecheckRule = [string, string, number] | { key: string; reason: string; maxLagMs: number };

export function corvusSkipScheduledRoutine(id: string, trigger: string, now = Date.now()): string | null {
  if (trigger !== "schedule") return null;

  const versionRoutineId = process.env.CORVUS_VERSION_ROUTINE_ID?.trim();
  if (versionRoutineId && id === versionRoutineId) {
    const versionFile = process.env.CORVUS_VERSION_STATE_FILE?.trim() || "/run/corvus-erp/version-state.json";
    const skipReason = process.env.CORVUS_VERSION_SKIP_REASON?.trim() || "corvus_version_current";
    try {
      if (corvusSameVersion(readFileSync(versionFile, "utf8"), now)) return skipReason;
    } catch {
      // fall through
    }
  }

  const rawRules = process.env.CORVUS_PRECHECK_ROUTINES_JSON?.trim();
  if (!rawRules) return null;
  try {
    const parsed = JSON.parse(rawRules) as Record<string, PrecheckRule>;
    const rule = parsed?.[id];
    if (!rule) return null;
    const [key, reason, maxLagMs] = Array.isArray(rule) ? rule : [rule.key, rule.reason, rule.maxLagMs];
    if (!key || !reason || typeof maxLagMs !== "number" || maxLagMs <= 0) return null;
    const precheckFile = process.env.CORVUS_PRECHECK_FILE?.trim() || "/run/corvus-erp/precheck-erp.json";
    const all = JSON.parse(readFileSync(precheckFile, "utf8")) as Record<
      string,
      { verificado_em?: string; clean?: boolean; erro?: unknown }
    >;
    const state = all?.[key];
    const lag = now - Date.parse(String(state?.verificado_em ?? ""));
    return state?.clean === true && !state?.erro && lag >= 0 && lag < maxLagMs ? reason : null;
  } catch {
    return null;
  }
}
