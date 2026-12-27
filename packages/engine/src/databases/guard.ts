import { DatabaseError, type DatabaseRows, type DatabaseRun } from "@agenteschat/adapters";
import { parse } from "libpg-query";
import { identPath, parseIdentPath, quoteIdent, tableRuleNames } from "./identifiers";

/**
 * What an agent's SQL may be (ADR 0039), checked with Postgres's own parser
 * (libpg-query, WASM) before anything reaches the database:
 * one statement; a `SELECT` (with `WITH`) or an `EXPLAIN` of one without
 * `ANALYZE`; no other statement anywhere (data-changing CTEs, `SELECT INTO`,
 * `FOR UPDATE`); no function that sleeps, reads files, signals backends or
 * runs SQL from text, called as `f(x)` or as a field (`(x).f`, `alias.f`);
 * and the agent's rules (tables, hidden columns). The read-only transaction
 * and the role are the other layers.
 */

/** A relation as `schema.table` (`identPath`: exact names, quoted where needed; unqualified = `public`). */
export type RelationName = string;

export interface SqlRules {
  /** `schema.table` (`identPath`); empty = every table. */
  tables: string[];
  /** `schema.table.column` (`identPath`). */
  hiddenColumns: string[];
}

/**
 * `alias.field` on a table with hidden columns. When the table has no such column Postgres calls a function (or a cast)
 * of that name with the whole row, which only the database's catalog can tell: `runGuarded` asks it.
 */
export interface RowField {
  /** As written, for the refusal. */
  ref: string;
  field: string;
  /** What the alias stands for: the table, or the tables under a join. */
  tables: RelationName[];
}

export type GuardResult =
  | { ok: true; kind: "select" | "explain"; body: string; relations: RelationName[]; rowFields: RowField[] }
  | { ok: false; reason: string };

const BLOCKED_FUNCTIONS = new Set([
  "pg_sleep",
  "pg_sleep_for",
  "pg_sleep_until",
  "pg_read_file",
  "pg_read_binary_file",
  "pg_stat_file",
  "pg_logdir_ls",
  "pg_terminate_backend",
  "pg_cancel_backend",
  "pg_reload_conf",
  "pg_rotate_logfile",
  "pg_switch_wal",
  "pg_promote",
  "pg_notify",
  "set_config",
  "pg_drop_replication_slot",
  "pg_backup_start",
  "pg_backup_stop",
  "pg_start_backup",
  "pg_stop_backup",
  "dblink",
  // Run the SQL text they are given (full-text statistics and rewrites, the tablefunc and xml2 extensions).
  "ts_stat",
  "ts_rewrite",
  "connectby",
  "xpath_table",
  // Graph queries from text (Apache AGE), a query's rows to a bucket (aws_s3), a query on the workers (Citus).
  "cypher",
  "query_export_to_s3",
  "master_run_on_worker",
  "pg_background_launch",
  // A table's extent by its name (PostGIS), raw pages of a table or index by its name (pageinspect).
  "st_findextent",
  "get_raw_page",
  "bt_page_items",
  // Large objects, by name: `lo_` also starts ordinary columns (`l.lo_quantity`).
  ..."close creat create export from_bytea get import lseek lseek64 manage oid open put tell tell64 truncate truncate64 unlink"
    .split(" ")
    .map((n) => `lo_${n}`),
  "loread",
  "lowrite",
]);
/** Refused by prefix: dblink, advisory locks, SQL-from-text (XML, crosstab, Citus, pgRouting), files, replication, WAL. */
const BLOCKED_PREFIXES = [
  "crosstab",
  "run_command_on_",
  "pgr_",
  "pg_ls_",
  "pg_get_wal_record",
  "pg_get_wal_block",
  "dblink_",
  "pg_advisory_",
  "pg_try_advisory_",
  "query_to_xml",
  "cursor_to_xml",
  "table_to_xml",
  "schema_to_xml",
  "database_to_xml",
  "pg_file_",
  "pg_copy_",
  "pg_create_",
  "pg_replication_",
  "pg_logical_",
];
/** Schemas of extensions that run a query from text (pg_graphql, pg_duckdb), whose function names are ordinary words. */
const BLOCKED_FUNCTION_SCHEMAS = new Set(["graphql", "graphql_public", "duckdb"]);
/** Catalogs that hold data values (statistics, large objects) or secrets: never read. */
const BLOCKED_RELATIONS = new Set([
  "pg_catalog.pg_statistic",
  "pg_catalog.pg_statistic_ext",
  "pg_catalog.pg_statistic_ext_data",
  "pg_catalog.pg_stats",
  "pg_catalog.pg_stats_ext",
  "pg_catalog.pg_stats_ext_exprs",
  "pg_catalog.pg_authid",
  "pg_catalog.pg_shadow",
  "pg_catalog.pg_user_mapping",
  "pg_catalog.pg_user_mappings",
  "pg_catalog.pg_largeobject",
  "pg_catalog.pg_subscription",
  "information_schema._pg_user_mappings",
  "information_schema.user_mapping_options",
]);
/** The long values of every table, under names that don't say whose. */
const TOAST_SCHEMA = "pg_toast";
/**
 * A whole-server connection's role reaches every customer's database: what shows other databases' names or
 * sessions (the SQL text of the same role's queries elsewhere) is never read there.
 */
const WHOLE_SERVER_BLOCKED_RELATIONS = new Set([
  "pg_catalog.pg_stat_activity",
  "pg_catalog.pg_database",
  "pg_catalog.pg_stat_database",
  "pg_catalog.pg_stat_database_conflicts",
  "pg_catalog.pg_prepared_xacts",
  "pg_catalog.pg_replication_slots",
  "pg_catalog.pg_db_role_setting",
  "pg_catalog.pg_shdescription",
  "pg_catalog.pg_hba_file_rules",
]);
/** Extensions' and the server's own views in families: each shows a database's name or its queries. */
const WHOLE_SERVER_BLOCKED_RELATION_PREFIXES = ["pg_stat_statements", "pg_stat_progress_"];
const WHOLE_SERVER_BLOCKED_FUNCTIONS = new Set([
  "pg_stat_get_activity",
  "pg_stat_statements",
  "pg_stat_statements_info",
  // Name a database outside the agent's list, or probe whether it exists.
  "pg_database_size",
  "has_database_privilege",
  "pg_describe_object",
  "pg_identify_object",
  "pg_identify_object_as_address",
  "pg_get_object_address",
  "pg_hba_file_rules",
  "shobj_description",
]);
/** `pg_stat_get_backend_activity(n)` and its siblings: another session's SQL text, database and user. */
const WHOLE_SERVER_BLOCKED_PREFIXES = ["pg_stat_get_backend"];
const CATALOG_SCHEMAS = new Set(["pg_catalog", "information_schema"]);
/**
 * Relations of `pg_catalog` that an unqualified name resolves to (Postgres searches `pg_catalog` before
 * `public`). Any other unqualified `pg_*` name is a table in `public` and goes through the agent's rules.
 * Kept to those every Postgres from 14 on has, so a listed name is a catalog on any of them; newer catalogs
 * are read schema-qualified (`pg_catalog.pg_stat_io`).
 */
const CATALOG_RELATIONS = new Set(
  `
  pg_aggregate pg_am pg_amop pg_amproc pg_attrdef pg_attribute pg_authid pg_auth_members pg_cast pg_class
  pg_collation pg_constraint pg_conversion pg_database pg_db_role_setting pg_default_acl pg_depend
  pg_description pg_enum pg_event_trigger pg_extension pg_foreign_data_wrapper pg_foreign_server
  pg_foreign_table pg_index pg_inherits pg_init_privs pg_language pg_largeobject pg_largeobject_metadata
  pg_namespace pg_opclass pg_operator pg_opfamily pg_partitioned_table pg_policy pg_proc pg_publication
  pg_publication_rel pg_range pg_replication_origin pg_rewrite pg_seclabel pg_sequence pg_shdepend
  pg_shdescription pg_shseclabel pg_statistic pg_statistic_ext pg_statistic_ext_data pg_subscription
  pg_subscription_rel pg_tablespace pg_transform pg_trigger pg_ts_config pg_ts_config_map pg_ts_dict
  pg_ts_parser pg_ts_template pg_type pg_user_mapping
  pg_available_extensions pg_available_extension_versions pg_backend_memory_contexts pg_config pg_cursors
  pg_file_settings pg_group pg_hba_file_rules pg_indexes pg_locks pg_matviews pg_policies pg_prepared_statements
  pg_prepared_xacts pg_publication_tables pg_replication_origin_status pg_replication_slots pg_roles pg_rules
  pg_seclabels pg_sequences pg_settings pg_shadow pg_shmem_allocations pg_stats pg_stats_ext pg_stats_ext_exprs
  pg_tables pg_timezone_abbrevs pg_timezone_names pg_user pg_user_mappings pg_views pg_stat_activity
  pg_stat_all_indexes pg_stat_all_tables pg_stat_archiver pg_stat_bgwriter pg_stat_database
  pg_stat_database_conflicts pg_stat_gssapi pg_stat_progress_analyze pg_stat_progress_basebackup
  pg_stat_progress_cluster pg_stat_progress_copy pg_stat_progress_create_index pg_stat_progress_vacuum
  pg_stat_replication pg_stat_replication_slots pg_stat_slru pg_stat_ssl pg_stat_subscription
  pg_stat_sys_indexes pg_stat_sys_tables pg_stat_user_functions pg_stat_user_indexes pg_stat_user_tables
  pg_stat_wal pg_stat_wal_receiver pg_stat_xact_all_tables pg_stat_xact_sys_tables pg_stat_xact_user_functions
  pg_stat_xact_user_tables pg_statio_all_indexes pg_statio_all_sequences pg_statio_all_tables
  pg_statio_sys_indexes pg_statio_sys_sequences pg_statio_sys_tables pg_statio_user_indexes
  pg_statio_user_sequences pg_statio_user_tables
  `
    .trim()
    .split(/\s+/),
);

const lower = (s: string) => s.toLowerCase();
/** `schema.table` or `table` (SQL, quoted parts kept exact) → the stored form; null when it isn't a table name. */
export function relationName(name: string): RelationName | null {
  const parts = parseIdentPath(name, 2);
  return parts && identPath(parts);
}

/** The agent's allowed tables as stored; empty = every table. */
export const allowedRelations = (tables: string[]) =>
  new Set(tables.map(relationName).filter((n): n is RelationName => n !== null));

/** Whether `allowedRelations` lets the agent read one table (empty = every table). */
export const relationAllowed = (allowed: Set<string>, schema: string, table: string) =>
  allowed.size === 0 || tableRuleNames(schema, table).some((n) => allowed.has(n));

/**
 * The hidden columns of one table, matched case-insensitively: rules saved before names were kept exact are
 * lowercase, and hiding a column that differs only in case is the safe side. A stored entry that doesn't parse
 * hides its last part on every table rather than nothing.
 */
export function hiddenColumnsOf(hiddenColumns: string[], schema: string, table: string): string[] {
  return hiddenColumns.flatMap((h) => {
    const parts = parseIdentPath(h, 3);
    if (!parts) {
      const last = h.slice(h.lastIndexOf(".") + 1).trim();
      return last ? [last] : [];
    }
    const [s = "", t = "", column = ""] = parts;
    return lower(s) === lower(schema) && lower(t) === lower(table) ? [column] : [];
  });
}

type Node = Record<string, unknown>;
/** The `FROM` items whose name stands for a row, never for a single value (a function's may). */
const ROW_ITEMS = new Set(["RangeVar", "RangeSubselect", "JoinExpr", "RangeTableFunc", "JsonTable"]);
/** The most tables a query's `alias.field` names may stand for, counted once for each name. */
const MAX_ROW_TABLES = 50_000;
/** Joins inside joins are read once for each level around them. */
const MAX_JOINS = 300;
const isObject = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const svalsOf = (list: unknown): string[] =>
  Array.isArray(list)
    ? list.map((n) => (isObject(n) && isObject(n.String) ? String(n.String.sval ?? "") : "")).filter(Boolean)
    : [];

/** `a.b`, `s.a.b` as its names; null for one name alone (never a function) and for `a.*`. */
const qualified = (fields: unknown): string[] | null => {
  const names = svalsOf(fields);
  return Array.isArray(fields) && names.length === fields.length && names.length > 1 ? names : null;
};

/** The names visible at one place of a query. */
interface Names {
  ctes: ReadonlySet<string>;
  /** What each `FROM` name may stand for: the tables whose columns are its row's (none for a subquery or function). */
  rows: ReadonlyMap<string, Relation[][]>;
}
const NO_NAMES: Names = { ctes: new Set(), rows: new Map() };
const cteNameOf = (item: unknown) =>
  isObject(item) && isObject(item.CommonTableExpr) && typeof item.CommonTableExpr.ctename === "string"
    ? item.CommonTableExpr.ctename
    : null;

interface Relation {
  schema: string;
  table: string;
  alias: string | null;
  cte: boolean;
  name: RelationName;
}

/**
 * A `RangeVar` as Postgres resolves it: unqualified names that aren't a CTE visible where they are written are
 * catalogs (pg_catalog is searched first) or tables in `public` (the search path we set).
 */
function relationOf(node: Node, ctes: ReadonlySet<string>): Relation {
  const table = String(node.relname);
  const written = typeof node.schemaname === "string" ? node.schemaname : null;
  const schema = written ?? (CATALOG_RELATIONS.has(table) ? "pg_catalog" : "public");
  const alias = isObject(node.alias) && typeof node.alias.aliasname === "string" ? node.alias.aliasname : null;
  return { schema, table, alias, cte: written === null && ctes.has(table), name: identPath([schema, table]) };
}

/** The tables whose columns a `FROM` item's row has; a subquery's row is its own select list. */
const tablesUnder = (item: unknown, ctes: ReadonlySet<string>): Relation[] =>
  typeof item !== "object" || item === null
    ? []
    : Object.entries(item).flatMap(([key, child]) => {
        if (key === "SelectStmt") return [];
        return key === "RangeVar" && isObject(child)
          ? [relationOf(child, ctes)].filter((r) => !r.cte)
          : tablesUnder(child, ctes);
      });

interface RowSource {
  alias: string;
  tables: Relation[];
  /** False under a join that has a name of its own, which hides the names inside it. */
  visible: boolean;
}

/** The names a `FROM` item gives. */
function rowSources(item: unknown, ctes: ReadonlySet<string>): RowSource[] {
  if (!isObject(item)) return [];
  if (isObject(item.RangeTableSample)) return rowSources(item.RangeTableSample.relation, ctes);
  const node = Object.values(item)[0];
  if (!isObject(node)) return [];
  const given = isObject(node.alias) ? node.alias.aliasname : node.relname;
  const own = typeof given === "string" ? [{ alias: given, tables: tablesUnder(item, ctes), visible: true }] : [];
  if (!isObject(item.JoinExpr)) return own;
  const sides = [node.larg, node.rarg].flatMap((side) => rowSources(side, ctes));
  return own.length > 0 ? [...own, ...sides.map((x) => ({ ...x, visible: false }))] : sides;
}

/**
 * The `FROM` names as Postgres looks them up: the nearest query's first, then the ones around it. Inside `FROM` itself
 * which of its names are visible depends on the place (`ON`, `LATERAL`), and a name that isn't there is looked up
 * around it, so both count.
 */
function fromNames(around: Names["rows"], from: RowSource[]): { body: Names["rows"]; inFrom: Names["rows"] } {
  const own = new Map<string, Relation[][]>();
  const inFrom = new Map(around);
  for (const { alias, tables, visible } of from) {
    if (visible) own.set(alias, [...(own.get(alias) ?? []), tables]);
    if (tables.length > 0) inFrom.set(alias, [...(inFrom.get(alias) ?? []), tables]);
  }
  return { body: new Map([...around, ...own]), inFrom };
}

/**
 * Every node of the tree with its key (`SelectStmt`, `FuncCall`…) and the names visible there, scoped as Postgres
 * does: a `WITH` names its queries for its own statement and everything nested in it, never outside; a query of the
 * list sees the ones before it, and itself and the ones after it only under `RECURSIVE`, and never the `FROM` names
 * of its statement.
 */
function walk(value: unknown, visit: (key: string, node: Node, names: Names) => void, names: Names = NO_NAMES) {
  if (Array.isArray(value)) {
    for (const v of value) walk(v, visit, names);
    return;
  }
  if (!isObject(value)) return;
  const withClause = isObject(value.withClause) ? value.withClause : null;
  const items = withClause && Array.isArray(withClause.ctes) ? withClause.ctes : [];
  const added = items.map(cteNameOf).filter((n): n is string => n !== null);
  const ctes = added.length > 0 ? new Set([...names.ctes, ...added]) : names.ctes;
  const from = Array.isArray(value.fromClause) ? value.fromClause.flatMap((item) => rowSources(item, ctes)) : [];
  const { body, inFrom } = fromNames(names.rows, from);
  for (const [key, child] of Object.entries(value)) {
    if (child === withClause && withClause) {
      visit(key, withClause, names);
      let seen = withClause.recursive === true ? ctes : names.ctes;
      for (const item of items) {
        walk(item, visit, { ctes: seen, rows: names.rows });
        const name = cteNameOf(item);
        if (name !== null && withClause.recursive !== true) seen = new Set([...seen, name]);
      }
      continue;
    }
    const inner = { ctes, rows: key === "fromClause" ? inFrom : body };
    if (isObject(child)) visit(key, child, inner);
    walk(child, visit, inner);
  }
}

/**
 * The statements of a text, each with exactly the text the parser read for it. Throws on what it can't parse, and on a
 * NUL or half a surrogate pair, where the parser and a server could read different texts.
 */
async function parseStatements(sqlText: string): Promise<{ stmt: Node; text: string }[]> {
  // The parser's positions count UTF-8 bytes, not the string's characters.
  const bytes = Buffer.from(sqlText);
  if (sqlText.includes("\0") || bytes.toString() !== sqlText) throw new Error("it has an invalid character");
  const tree: { stmts?: { stmt: Node; stmt_location?: number; stmt_len?: number }[] } = await parse(sqlText);
  return (tree.stmts ?? []).map(({ stmt, stmt_location: start = 0, stmt_len }) => ({
    stmt,
    text: bytes.subarray(start, stmt_len ? start + stmt_len : undefined).toString(),
  }));
}

/**
 * Checks one agent query; `rules` are the agent's tables and hidden columns there. `wholeServer`: the connection
 * reads every database of its server (see `WHOLE_SERVER_BLOCKED_RELATIONS`).
 */
export async function guardSql(
  text: string,
  rules: SqlRules,
  options: { wholeServer?: boolean } = {},
): Promise<GuardResult> {
  const sqlText = text.trim();
  if (!sqlText) return { ok: false, reason: "The query is empty." };
  if (sqlText.length > 20_000) return { ok: false, reason: "The query is too long (at most 20,000 characters)." };
  if ((sqlText.match(/\bjoin\b/gi)?.length ?? 0) > MAX_JOINS)
    return { ok: false, reason: `The query has too many joins (at most ${MAX_JOINS}).` };
  let stmts: Awaited<ReturnType<typeof parseStatements>>;
  try {
    stmts = await parseStatements(sqlText);
  } catch (error) {
    return { ok: false, reason: `Postgres can't parse this query: ${error instanceof Error ? error.message : error}` };
  }
  if (stmts.length !== 1) return { ok: false, reason: "Send exactly one statement per call." };
  const first = stmts[0];
  if (!first) return { ok: false, reason: "The query is empty." };
  const top = first.stmt;
  let kind: "select" | "explain";
  if (isObject(top.SelectStmt)) kind = "select";
  else if (isObject(top.ExplainStmt)) {
    const explain = top.ExplainStmt;
    if (!isObject(explain.query) || !isObject(explain.query.SelectStmt))
      return { ok: false, reason: "Only EXPLAIN of a SELECT is allowed." };
    const analyze = (Array.isArray(explain.options) ? explain.options : []).some(
      (o) => isObject(o) && isObject(o.DefElem) && lower(String(o.DefElem.defname ?? "")) === "analyze",
    );
    if (analyze) return { ok: false, reason: "EXPLAIN ANALYZE runs the query; use EXPLAIN without ANALYZE." };
    kind = "explain";
  } else {
    return {
      ok: false,
      reason: "Only SELECT queries (and EXPLAIN of a SELECT) are allowed: this database is read-only.",
    };
  }

  const problems: string[] = [];
  const relations: Relation[] = [];
  const aliases: string[] = [];
  const joinColumns: string[] = [];
  let naturalJoin = false;
  let crossDatabase = false;
  const functions: string[] = [];
  let blockedSchema: string | null = null;
  const columnRefs: { ref: string[]; rows: Relation[][] }[] = [];
  const aliasFields: string[][] = [];
  const rowAliases = new Set<string>();
  const callAliases = new Set<string>();
  let unnamedCall = false;
  let star = false;
  let aliasColumns = false;
  walk(top, (key, node, { ctes, rows }) => {
    if (key.endsWith("Stmt") && key !== "SelectStmt" && key !== "ExplainStmt")
      problems.push(`${key.replace(/Stmt$/, "").toUpperCase()} is not allowed: this database is read-only.`);
    // On any node: the sides of a UNION are selects under the keys `larg` and `rarg`.
    if (node.intoClause) problems.push("SELECT INTO is not allowed.");
    if (node.lockingClause) problems.push("FOR UPDATE / FOR SHARE is not allowed.");
    // The parser already folds unquoted names to lowercase and keeps quoted ones exact, as Postgres resolves them.
    if (key === "RangeVar" && typeof node.catalogname === "string") crossDatabase = true;
    if (key === "RangeVar" && typeof node.relname === "string") relations.push(relationOf(node, ctes));
    // The name given to a join (`AS j`, `JOIN … USING (id) AS j`): a row of every column of the tables under it.
    // A subquery's alias is left out: its row is only its own select list, which is checked like any other.
    // A function's alias too: it is also the name of its one column (`generate_series(…) AS d`).
    if (key === "JoinExpr") {
      for (const a of [node.alias, node.join_using_alias])
        if (isObject(a) && typeof a.aliasname === "string") aliases.push(a.aliasname);
      joinColumns.push(...svalsOf(node.usingClause));
      if (node.isNatural === true) naturalJoin = true;
    }
    // `t(a, b)` after a table, join, subquery or function renames its columns by position.
    if (key === "alias" && Array.isArray(node.colnames) && node.colnames.length > 0) aliasColumns = true;
    if (ROW_ITEMS.has(key)) {
      const name = isObject(node.alias) ? node.alias.aliasname : node.relname;
      if (typeof name === "string") rowAliases.add(name);
    } else if (key === "RangeFunction") {
      if (isObject(node.alias) && typeof node.alias.aliasname === "string") callAliases.add(node.alias.aliasname);
      else unnamedCall = true;
    }
    if (key === "FuncCall") {
      const names = svalsOf(node.funcname).map(lower);
      functions.push(names.at(-1) ?? "");
      // The schema is the name before the function's: a database may come first.
      if (BLOCKED_FUNCTION_SCHEMAS.has(names.at(-2) ?? "")) blockedSchema = names.join(".");
    }
    // Postgres calls a one-argument function when the value or row has no such column: `(x).f`, `alias.f`.
    if (key === "A_Indirection") functions.push(...svalsOf(node.indirection).map(lower));
    if (key === "ColumnRef" && Array.isArray(node.fields)) {
      const fields = node.fields as unknown[];
      const names = qualified(fields);
      if (names?.length === 2) aliasFields.push(names);
      if (fields.some((f) => isObject(f) && "A_Star" in f)) star = true;
      const ref = svalsOf(fields);
      columnRefs.push({ ref, rows: rows.get(ref.at(-2) ?? "") ?? [] });
    }
  });
  if (problems[0]) return { ok: false, reason: problems[0] };
  if (crossDatabase)
    return {
      ok: false,
      reason: options.wholeServer
        ? "Name tables as schema.table: pass the database in `database`, one per query."
        : "Name tables as schema.table, without a database name.",
    };

  // The listed functions take single values, so after a name that is surely a row's (`t.pgr_total`) comes a column.
  for (const [alias = "", field = ""] of aliasFields)
    if (unnamedCall || callAliases.has(alias) || !rowAliases.has(alias)) functions.push(lower(field));
  if (blockedSchema) return { ok: false, reason: `The function ${blockedSchema}() is not allowed here.` };
  for (const fn of functions) {
    if (
      BLOCKED_FUNCTIONS.has(fn) ||
      BLOCKED_PREFIXES.some((p) => fn.startsWith(p)) ||
      (options.wholeServer &&
        (WHOLE_SERVER_BLOCKED_FUNCTIONS.has(fn) || WHOLE_SERVER_BLOCKED_PREFIXES.some((p) => fn.startsWith(p))))
    )
      return { ok: false, reason: `The function ${fn}() is not allowed here.` };
  }

  const resolved = relations.filter((r) => !r.cte);
  const allowed = allowedRelations(rules.tables);
  for (const r of resolved) {
    if (BLOCKED_RELATIONS.has(r.name) || r.schema === TOAST_SCHEMA)
      return { ok: false, reason: `${r.name} is not allowed (it holds data values).` };
    if (
      options.wholeServer &&
      (WHOLE_SERVER_BLOCKED_RELATIONS.has(r.name) ||
        WHOLE_SERVER_BLOCKED_RELATION_PREFIXES.some((x) => r.table.startsWith(x)))
    )
      return { ok: false, reason: `${r.name} is not allowed here (it shows other databases of this server).` };
    if (CATALOG_SCHEMAS.has(r.schema)) continue;
    if (!relationAllowed(allowed, r.schema, r.table))
      return {
        ok: false,
        reason: `Not allowed: this agent may only read the tables ${[...allowed].join(", ")}.`,
      };
  }

  // Hidden columns of the tables this query reads: never named, never through * or a whole-row reference.
  const hiddenByTable = new Map<RelationName, string[]>();
  const hiddenOf = (r: Relation) => {
    const known = hiddenByTable.get(r.name) ?? hiddenColumnsOf(rules.hiddenColumns, r.schema, r.table);
    hiddenByTable.set(r.name, known);
    return known;
  };
  const touched = resolved.filter((r) => hiddenOf(r).length > 0);
  const rowFields: RowField[] = [];
  if (touched.length > 0) {
    const hidden = new Set(touched.flatMap((r) => hiddenOf(r).map(lower)));
    // A join's alias stands for a whole row too, with every column of the tables under it.
    const rowNames = new Set(
      [...touched.flatMap((r) => [r.alias, r.table]), ...aliases].filter((x): x is string => !!x).map(lower),
    );
    const list = touched.map((r) => `${r.name}: ${hiddenOf(r).map(quoteIdent).join(", ")}`).join("; ");
    if (aliasColumns)
      return {
        ok: false,
        reason: `Some columns are hidden from this agent (${list}); don't rename columns with an alias list like t(a, b).`,
      };
    if (star)
      return {
        ok: false,
        reason: `Some columns are hidden from this agent (${list}). Name the columns you need instead of *.`,
      };
    // A join on a hidden column answers whether it holds a value.
    if (naturalJoin)
      return {
        ok: false,
        reason: `Some columns are hidden from this agent (${list}); say what a join compares with ON instead of NATURAL.`,
      };
    let rowTables = 0;
    for (const { ref, rows } of [...columnRefs, ...joinColumns.map((c) => ({ ref: [c], rows: [] }))]) {
      const last = ref.at(-1);
      if (last && hidden.has(lower(last)))
        return { ok: false, reason: `The column ${quoteIdent(last)} is hidden from this agent (${list}).` };
      // `t`, `dbo.t` or `(dbo.t).col`: the whole row of a table or alias (a column named like one is refused too).
      if (last && rowNames.has(lower(last)))
        return {
          ok: false,
          reason: `Some columns are hidden from this agent (${list}); ${quoteIdent(last)} would read a whole row: name the columns you need, like alias.column.`,
        };
      if (!last || ref.length < 2) continue;
      // `schema.table.f` skips the aliases on its way out, so it is matched with every table of that name.
      const named = ref.length === 2 ? rows : touched.filter((r) => r.table === ref.at(-2)).map((r) => [r]);
      for (const tables of named) {
        rowTables += tables.length;
        if (rowTables > MAX_ROW_TABLES)
          return { ok: false, reason: "The query names too many tables and columns: split it into smaller ones." };
        if (tables.some((r) => hiddenOf(r).length > 0))
          rowFields.push({ ref: identPath(ref), field: last, tables: tables.map((r) => r.name) });
      }
    }
  }

  const names = [...new Set(resolved.map((r) => r.name))];
  return { ok: true, kind, body: first.text, relations: names, rowFields };
}

/** The first field that isn't a column of the tables its alias names. */
const NOT_A_COLUMN_SQL = `select f->>'ref' from jsonb_array_elements($1::text::jsonb) f
where not exists (select 1 from jsonb_array_elements_text(f->'tables') n
  join pg_attribute a on a.attrelid = to_regclass(n) and a.attname = f->>'field' and not a.attisdropped)
limit 1`;

/** The tables each relation is a partition or child of, at any depth. */
const PARENTS_SQL = `with recursive up(name, parent) as (
  select n, i.inhparent from jsonb_array_elements_text($1::text::jsonb) n
    join pg_inherits i on i.inhrelid = to_regclass(n)
  union select up.name, i.inhparent from up join pg_inherits i on i.inhrelid = up.parent)
select up.name, n.nspname, c.relname from up join pg_class c on c.oid = up.parent
  join pg_namespace n on n.oid = c.relnamespace`;

/**
 * Runs a query `guardSql` let through (`text` = its body, wrapped or not), in the caller's read-only transaction, after
 * what only the database's catalog can tell: a partition or child table hides what its parents hide, and `rowFields`.
 */
export async function runGuarded(
  run: DatabaseRun,
  guarded: Extract<GuardResult, { ok: true }>,
  rules: SqlRules,
  text: string,
  params: unknown[] = [],
): Promise<DatabaseRows> {
  let { rowFields } = guarded;
  if (rules.hiddenColumns.length > 0 && guarded.relations.length > 0) {
    const parents = (await run(PARENTS_SQL, [JSON.stringify(guarded.relations)])).rows;
    const inherited = parents.flatMap(([name, schema, table]) =>
      hiddenColumnsOf(rules.hiddenColumns, String(schema), String(table)).map((c) => `${name}.${quoteIdent(c)}`),
    );
    if (inherited.length > 0) {
      const again = await guardSql(guarded.body, {
        tables: rules.tables,
        hiddenColumns: [...rules.hiddenColumns, ...inherited],
      });
      if (!again.ok) throw new DatabaseError(`Not allowed: ${again.reason}`, "query");
      rowFields = again.rowFields;
    }
  }
  if (rowFields.length > 0) {
    const ref = (await run(NOT_A_COLUMN_SQL, [JSON.stringify(rowFields)])).rows[0]?.[0];
    if (ref)
      throw new DatabaseError(
        `${ref} is not a column of its table, which has columns hidden from this agent. Name the table's own columns, like alias.column; give each table or subquery an alias of its own, and a join none.`,
        "query",
      );
  }
  return run(text, params);
}

/**
 * Built-in functions that only compute (aggregates, windows, text, numbers, dates, JSON, sizes): with no read-only
 * transaction around it, a call of anything else (a sequence's `nextval`, the workspace's own functions, which can
 * write) keeps a query from being proven read-only.
 */
const COMPUTING_FUNCTIONS = new Set(
  `
  count sum avg min max array_agg string_agg json_agg jsonb_agg json_object_agg jsonb_object_agg bool_and bool_or
  every bit_and bit_or stddev stddev_samp stddev_pop variance var_samp var_pop corr covar_pop covar_samp
  regr_slope regr_intercept percentile_cont percentile_disc mode row_number rank dense_rank percent_rank
  cume_dist ntile lag lead first_value last_value nth_value coalesce nullif greatest least
  now current_date current_timestamp localtimestamp statement_timestamp transaction_timestamp clock_timestamp
  date_trunc date_part date_bin extract age make_date make_time make_timestamp make_timestamptz make_interval
  to_char to_date to_timestamp to_number timezone justify_days justify_hours justify_interval isfinite
  lower upper initcap length char_length octet_length bit_length trim btrim ltrim rtrim lpad rpad substring
  substr replace translate concat concat_ws left right position strpos split_part repeat reverse starts_with
  regexp_replace regexp_match regexp_matches regexp_split_to_array regexp_split_to_table regexp_like
  regexp_count regexp_substr format quote_ident quote_literal quote_nullable md5 sha256 encode decode
  string_to_array array_to_string unaccent
  abs round ceil ceiling floor trunc mod power pow sqrt cbrt exp ln log log10 sign div pi random width_bucket
  generate_series generate_subscripts unnest array_length array_lower array_upper array_position
  array_positions array_remove array_append array_prepend array_cat cardinality
  to_json to_jsonb row_to_json array_to_json json_build_object jsonb_build_object json_build_array
  jsonb_build_array json_object jsonb_object json_array_length jsonb_array_length json_typeof jsonb_typeof
  json_extract_path json_extract_path_text jsonb_extract_path jsonb_extract_path_text json_object_keys
  jsonb_object_keys json_each json_each_text jsonb_each jsonb_each_text json_array_elements
  json_array_elements_text jsonb_array_elements jsonb_array_elements_text jsonb_pretty jsonb_set jsonb_insert
  jsonb_strip_nulls jsonb_path_query jsonb_path_query_array jsonb_path_query_first jsonb_path_exists
  jsonb_path_match
  pg_size_pretty pg_total_relation_size pg_relation_size pg_table_size pg_indexes_size pg_database_size
  pg_column_size current_database current_schema current_schemas current_user session_user version
  format_type pg_get_indexdef pg_get_viewdef pg_get_constraintdef pg_get_functiondef pg_get_triggerdef
  pg_get_expr pg_get_userbyid pg_get_serial_sequence obj_description col_description shobj_description
  pg_table_is_visible pg_typeof has_table_privilege has_schema_privilege has_column_privilege
  gen_random_uuid uuid_generate_v4
  `
    .trim()
    .split(/\s+/),
);

/**
 * Built-in operators (and the names the parser gives `LIKE`, `BETWEEN`, `IN`…): any other symbol is one the workspace
 * made, whose function can write.
 */
const BUILTIN_OPERATORS = new Set([
  ..."= <> < > <= >= + - * / % ^ || ~~ !~~ ~~* !~~* ~ ~* !~ !~* @> <@ ? ?| ?& -> ->> #> #>> #- @? @@ &&".split(" "),
  "between",
  "not between",
  "between symmetric",
  "not between symmetric",
]);
/** Built-in types a cast may name without `pg_catalog.` (the parser qualifies the SQL-standard ones itself). */
const BUILTIN_TYPES = new Set(
  "text date timestamptz timetz uuid json jsonb bytea name oid regclass regtype inet cidr macaddr money tsvector tsquery".split(
    " ",
  ),
);

/** A function in `FROM`: the name it goes by and the columns it surely has under it. */
function functionColumns(node: Node): { alias: string; columns: ReadonlySet<string> } {
  const calls: Node[] = [];
  walk(node.functions, (key, call) => {
    if (key === "FuncCall") calls.push(call);
  });
  const fn = svalsOf(calls[0]?.funcname).at(-1) ?? "";
  const given = isObject(node.alias) ? node.alias : {};
  const alias = typeof given.aliasname === "string" ? given.aliasname : fn;
  const named = [
    ...svalsOf(given.colnames),
    ...(Array.isArray(node.coldeflist) ? node.coldeflist : []).flatMap((c) =>
      isObject(c) && isObject(c.ColumnDef) ? [String(c.ColumnDef.colname)] : [],
    ),
  ];
  if (named.length > 0) return { alias, columns: new Set(named) };
  // Several functions side by side, which `unnest(a, b)` also is, name their columns after themselves.
  const several =
    (Array.isArray(node.functions) && node.functions.length > 1) ||
    (fn === "unnest" && Array.isArray(calls[0]?.args) && calls[0].args.length > 1);
  const own = /^jsonb?_each(_text)?$/.test(fn)
    ? ["key", "value"]
    : /^jsonb?_array_elements(_text)?$/.test(fn)
      ? ["value"]
      : [alias];
  return { alias, columns: new Set(several ? [] : node.ordinality === true ? [...own, "ordinality"] : own) };
}

/**
 * Whether Postgres's own parser shows this SQL can't change anything (ADR 0015, "Aprovar sempre leituras"): one or
 * more statements, each a `SELECT` or an `EXPLAIN` of one that `guardSql` lets through (no data-changing CTE, no
 * `SELECT INTO`, no lock), calling only built-in functions that compute, built-in operators and casts to built-in
 * types, and no `TABLESAMPLE`. `(x).f` and `alias.f` count as calls of `f`, unless the alias is a table's or a
 * query's (`o.total`) or gives a function's own columns (`e.key` of `jsonb_each(…) e`). Comments and trailing
 * semicolons are fine. Anything it can't parse is not proven.
 * ponytail: what the database resolves by the values' types is not seen: a view that calls a writing function, or the
 * workspace's own function of a table's row called as its column (`o.archive`), or its own overload of a built-in name
 * for its own type (`lower(my_type)`, `=` on it, a cast from it); a workspace that has one removes the rule, or the
 * database's own read-only role covers it.
 */
export async function provenReadOnly(text: string): Promise<boolean> {
  if (text.length > 20_000) return false;
  let stmts: Awaited<ReturnType<typeof parseStatements>>;
  try {
    stmts = await parseStatements(text);
  } catch {
    return false;
  }
  if (stmts.length === 0) return false;
  for (const s of stmts) if (!(await guardSql(s.text, { tables: [], hiddenColumns: [] })).ok) return false;
  let computes = true;
  const builtin = (names: string[], known: ReadonlySet<string>) =>
    names[0] === "pg_catalog" ? names.length === 2 : names.length === 1 && known.has(names[0] ?? "");
  const rowAliases = new Set<string>();
  const functionAliases = new Map<string, ReadonlySet<string>[]>();
  const aliasRefs: { alias: string; field: string }[] = [];
  walk(stmts, (key, node) => {
    if (key === "RangeFunction") {
      const { alias, columns } = functionColumns(node);
      functionAliases.set(alias, [...(functionAliases.get(alias) ?? []), columns]);
    } else if (ROW_ITEMS.has(key)) {
      const name = isObject(node.alias) ? node.alias.aliasname : node.relname;
      if (typeof name === "string") rowAliases.add(name);
    } else if (key === "ColumnRef") {
      const [alias, field] = qualified(node.fields)?.slice(-2) ?? [];
      if (field && alias) aliasRefs.push({ alias, field });
    } else if (key === "A_Indirection") computes &&= svalsOf(node.indirection).every((f) => COMPUTING_FUNCTIONS.has(f));
    if (key === "RangeTableSample") computes = false;
    else if (key === "TypeCast")
      computes &&= builtin(svalsOf((node.typeName as Node | undefined)?.names).map(lower), BUILTIN_TYPES);
    else if (key === "A_Expr" || key === "SubLink") {
      const names = svalsOf(key === "A_Expr" ? node.name : node.operName).map(lower);
      computes &&= names.length === 0 || builtin(names, BUILTIN_OPERATORS);
    } else if (key === "FuncCall") {
      const names = svalsOf(node.funcname).map(lower);
      if (names.length > 1 && names[0] !== "pg_catalog") computes = false;
      if (!COMPUTING_FUNCTIONS.has(names.at(-1) ?? "")) computes = false;
    }
  });
  return (
    computes &&
    aliasRefs.every(
      ({ alias, field }) =>
        COMPUTING_FUNCTIONS.has(field) ||
        (functionAliases.get(alias)?.every((columns) => columns.has(field)) ?? rowAliases.has(alias)),
    )
  );
}
