import { expect, test } from "bun:test";
import { guardSql, normalizeDatabasePolicy, provenReadOnly, type SqlRules } from "../src";

const open: SqlRules = { tables: [], hiddenColumns: [] };
const reason = async (sql: string, rules = open) => {
  const r = await guardSql(sql, rules);
  return r.ok ? null : r.reason;
};

test("one SELECT (with WITH, or EXPLAIN without ANALYZE) passes, trailing semicolons and comments out of the body", async () => {
  const r = await guardSql("with x as (select id from orders) select count(*) from x; ", open);
  expect(r).toMatchObject({
    ok: true,
    kind: "select",
    body: "with x as (select id from orders) select count(*) from x",
  });
  expect(r.ok && r.relations).toEqual(["public.orders"]);
  expect(await guardSql("explain select * from analytics.daily", open)).toMatchObject({ ok: true, kind: "explain" });
});

test("anything that writes, locks, sleeps, reads files or runs SQL from text is refused", async () => {
  expect(await reason("delete from orders")).toContain("read-only");
  expect(await reason("select 1; select 2")).toBe("Send exactly one statement per call.");
  expect(await reason("with d as (delete from orders returning *) select * from d")).toContain("DELETE is not allowed");
  expect(await reason("select * into copy from orders")).toBe("SELECT INTO is not allowed.");
  expect(await reason("select * from orders for update")).toContain("FOR UPDATE");
  expect(await reason("explain analyze select 1")).toContain("ANALYZE");
  expect(await reason("explain delete from orders")).toBe("Only EXPLAIN of a SELECT is allowed.");
  expect(await reason("copy orders to stdout")).toContain("read-only");
  expect(await reason("set statement_timeout = 0")).toContain("read-only");
  expect(await reason("do $$ begin end $$")).toContain("read-only");
  expect(await reason("select pg_sleep(10)")).toContain("pg_sleep");
  expect(await reason("select pg_catalog.pg_read_file('/etc/passwd')")).toContain("pg_read_file");
  expect(await reason("select lo_import('/etc/passwd')")).toContain("lo_import");
  expect(await reason("select query_to_xml('delete from orders', true, true, '')")).toContain("query_to_xml");
  expect(await reason("select * from dblink('host=x', 'select 1') as t(a int)")).toContain("dblink");
  expect(await reason("select * from pg_stats")).toContain("pg_catalog.pg_stats");
  expect(await reason("select from where")).toContain("can't parse");
});

test("the agent's tables: other tables refused, CTE names and catalogs fine", async () => {
  const rules = { tables: ["orders", "analytics.daily"], hiddenColumns: [] };
  expect(await reason("select * from orders o join analytics.daily d on true", rules)).toBeNull();
  expect(await reason("with users as (select 1) select * from users", rules)).toBeNull();
  expect(await reason("select relname from pg_class", rules)).toBeNull();
  expect(await reason("select * from users", rules)).toContain(
    "may only read the tables public.orders, analytics.daily",
  );
  expect(await reason("select * from orders where customer_id in (select id from customers)", rules)).toContain(
    "may only read",
  );
});

test("hidden columns: never named, never through * or a whole-row value", async () => {
  const rules = { tables: [], hiddenColumns: ["public.customers.cpf", "users.password_hash"] };
  expect(await reason("select name, phone from customers", rules)).toBeNull();
  expect(await reason("select count(*) from customers", rules)).toBeNull();
  expect(await reason("select * from orders", rules)).toBeNull();
  expect(await reason("select cpf from customers", rules)).toContain("cpf is hidden");
  expect(await reason("select c.CPF from customers c", rules)).toContain("cpf is hidden");
  expect(await reason("select name from customers where cpf like '1%'", rules)).toContain("cpf is hidden");
  expect(await reason("select * from customers", rules)).toContain("instead of *");
  expect(await reason("select c.* from orders o join customers c on c.id = o.customer_id", rules)).toContain("*");
  expect(await reason("select row_to_json(c) from customers c", rules)).toContain("name the columns");
  expect(await reason("select to_jsonb(users) from users", rules)).toContain("name the columns");
});

test("a CTE's name stands for its query only where Postgres sees it", async () => {
  const rules = { tables: ["public.orders"], hiddenColumns: [] };
  // Ordinary use: one CTE, several where a later one reads an earlier one, one inside a subquery, a set operation.
  expect(await reason("with x as (select id from orders) select count(*) from x", rules)).toBeNull();
  expect(
    await reason("with a as (select id from orders), b as (select id from a) select * from b join a using (id)", rules),
  ).toBeNull();
  expect(
    await reason(
      "select id from orders where id in (with firsts as (select id from orders limit 3) select id from firsts)",
      rules,
    ),
  ).toBeNull();
  expect(
    await reason("with a as (select id from orders) select id from a union all select id from a", rules),
  ).toBeNull();
  // Nested: the inner query still sees the outer CTE, and its own.
  expect(
    await reason(
      "with a as (select id from orders) select * from (with b as (select id from a) select b.id from b, a) s",
      rules,
    ),
  ).toBeNull();
  expect(
    await reason("with a as (with b as (select id from orders) select id from b) select id from a", rules),
  ).toBeNull();
  // Recursive: a query reads itself, and one written after it.
  expect(
    await reason(
      "with recursive n as (select 1 as i union all select i + 1 from n where i < 5) select i from n",
      rules,
    ),
  ).toBeNull();
  expect(
    await reason("with recursive a as (select id from b), b as (select id from orders) select id from a", rules),
  ).toBeNull();
  // A CTE named like a table the agent may not read hides nothing real.
  expect(await reason("with users as (select id from orders) select * from users", rules)).toBeNull();

  // Outside the WITH's own statement the name is the real table again.
  expect(
    await reason("select email from users where exists (with users as (select 1) select 1 from users)", rules),
  ).toContain("may only read");
  expect(await reason("select * from (with users as (select 1) select * from users) s, users", rules)).toContain(
    "may only read",
  );
  // Without RECURSIVE a CTE's own query doesn't see its name, nor the ones after it.
  expect(await reason("with users as (select email from users) select * from users", rules)).toContain("may only read");
  expect(await reason("with a as (select * from users), users as (select 1) select * from a", rules)).toContain(
    "may only read",
  );
  // A schema-qualified name is never a CTE.
  expect(await reason("with users as (select 1) select * from public.users", rules)).toContain("may only read");
});

test("a CTE's name never covers a hidden column or a blocked catalog outside its scope", async () => {
  const rules = { tables: [], hiddenColumns: ["users.password_hash"] };
  expect(await reason("with users as (select password_hash from users) select count(*) from users", rules)).toContain(
    "password_hash is hidden",
  );
  expect(
    await reason("select password_hash from users where exists (with users as (select 1) select 1 from users)", rules),
  ).toContain("password_hash is hidden");
  expect(await reason("with pg_stats as (select * from pg_stats) select * from pg_stats")).toContain(
    "pg_catalog.pg_stats",
  );
  const whole = await guardSql(
    "with pg_database as (select datname from pg_database) select * from pg_database",
    open,
    { wholeServer: true },
  );
  expect(whole.ok).toBe(false);
});

test("hidden columns: no whole row through any alias, alias.column still fine", async () => {
  const rules = { tables: [], hiddenColumns: ["users.password_hash"] };
  expect(await reason("select row_to_json(j) from (users join orders o on true) as j", rules)).toContain("whole row");
  expect(await reason("select j from (users u join users u2 on true) as j", rules)).toContain("whole row");
  // A subquery's row is only its select list, so its alias is fine as a value; what it selects is still checked.
  expect(await reason("select to_jsonb(s) from (select id, email from users) s", rules)).toBeNull();
  expect(await reason("select to_jsonb(s) from (select u from users u) s", rules)).toContain("whole row");
  expect(await reason("select s from (select * from users) s", rules)).toContain("instead of *");
  expect(await reason("select s from (table users) s", rules)).not.toBeNull();
  expect(await reason("select s from (select j from (users u join orders o on true) as j) s", rules)).toContain(
    "whole row",
  );
  expect(await reason("select x from users a join users b using (password_hash) as x", rules)).toContain("whole row");
  // The refusal says what to write instead.
  expect(await reason("select j from (users u join orders o on true) as j", rules)).toContain("alias.column");
  // Naming columns through an alias, of a table, a join or a subquery.
  expect(await reason("select u.id, u.email from users u", rules)).toBeNull();
  expect(
    await reason("select j.email, j.total from (users u join orders o on o.customer_id = u.id) as j", rules),
  ).toBeNull();
  expect(
    await reason(
      "select s.email, o.total from (select id, email from users) s join orders o on o.customer_id = s.id",
      rules,
    ),
  ).toBeNull();
  // A function's alias is its column.
  expect(await reason("select u.email, d from users u, generate_series(1, 3) as d", rules)).toBeNull();
  // Without hidden columns in the query, a whole row through an alias is fine.
  expect(
    await reason("select row_to_json(j) from (orders o join customers c on c.id = o.customer_id) as j", rules),
  ).toBeNull();
});

test("hidden columns: never read under new names through an alias column list", async () => {
  const rules = { tables: [], hiddenColumns: ["public.users.password_hash"] };
  expect(await reason("select c from users as x(a, b, c)", rules)).toContain("alias list");
  expect(await reason("select x.c from users x(a, b, c) join orders o on o.user_id = x.a", rules)).toContain(
    "alias list",
  );
  expect(await reason("select j.c from (users u join orders o on true) as j(a, b, c)", rules)).toContain("alias list");
  expect(await reason("select n from users u, generate_series(1, 3) g(n)", rules)).toContain("alias list");
  // Without hidden columns in the query, alias lists are fine.
  expect(await reason("select n from orders, generate_series(1, 3) g(n)", rules)).toBeNull();
});

test("functions that run SQL from text are refused", async () => {
  expect(await reason("select * from ts_stat('select password_hash::tsvector from users')")).toContain("ts_stat");
  const rewrite = "select ts_rewrite('a'::tsquery, 'select cpf::tsquery, cpf::tsquery from customers')";
  expect(await reason(rewrite)).toContain("ts_rewrite");
  expect(await reason("select * from crosstab('select 1, 2, 3') as t(a int, b int)")).toContain("crosstab");
  expect(await reason("select * from pg_catalog.ts_stat('select 1')")).toContain("ts_stat");
});

test("a function named as a field, (x).f or alias.f, follows the same rules as f(x)", async () => {
  const text = "'a text'";
  for (const sql of [
    `select (${text}::text).ts_stat`,
    `select ((${text}::text)).ts_stat.word`,
    `select x.ts_stat from unnest(array[${text}]) as x`,
    `select unnest.ts_stat from unnest(array[${text}])`,
    `select (array[${text}])[1].ts_stat`,
    `select (s.q).ts_stat from (select ${text}::text as q) s`,
    `select (select ${text}::text).ts_stat`,
    "select ($1::text).ts_stat",
    `select 1 where exists (select (${text}::text)."ts_stat")`,
    `with w as (select (${text}::text).ts_stat) select * from w`,
    `select id from orders order by (${text}::text).ts_stat`,
    `select (x.ts_stat).* from unnest(array[${text}]) x`,
  ])
    expect(await reason(sql)).toContain("ts_stat() is not allowed");
  expect(await reason("select (1).pg_terminate_backend")).toContain("pg_terminate_backend");
  expect(await reason("select x.pg_ls_dir from unnest(array['/']) x")).toContain("pg_ls_dir");
  expect(await reason("select (5::oid).lo_get")).toContain("lo_get");
  const whole = await guardSql("select ('app'::name).pg_database_size", open, { wholeServer: true });
  expect(whole.ok).toBe(false);
});

test("functions and relations that read tables the query doesn't name are refused", async () => {
  for (const sql of [
    "select pg_copy_physical_replication_slot('a', 'b')",
    "select pg_backup_start('x')",
    "select table_to_xml('notes', true, true, '')",
    "select database_to_xml(true, true, '')",
    "select schema_to_xml_and_xmlschema('public', true, true, '')",
    "select cursor_to_xml('c', 1, true, true, '')",
    "select loread(0, 100)",
    "select pg_ls_logicalmapdir()",
    "select get_raw_page('notes', 0)",
    "select * from bt_page_items('notes_pkey', 1)",
    "select * from run_command_on_workers('select 1')",
    "select * from pgr_dijkstra('select 1', 1, 2)",
    "select aws_s3.query_export_to_s3('select 1', 'b', 'k')",
    "select graphql.resolve('{ a }')",
    "select app.graphql.resolve('{ a }')",
    "select graphql_public.graphql(query => '{ a }')",
    "select * from ag_catalog.cypher('g', 'match (n) return n') as (n text)",
    "select chunk_data from pg_toast.pg_toast_16400",
    "select data from pg_largeobject",
    "select subconninfo from pg_subscription",
    "select * from information_schema.user_mapping_options",
  ])
    expect([sql, await reason(sql)]).toEqual([sql, expect.stringContaining("is not allowed")]);
});

test("ordinary queries pass: composite types, JSON, arrays, alias.column, names close to a blocked one", async () => {
  const rules = { tables: ["orders", "customers", "lineorder"], hiddenColumns: ["customers.cpf"] };
  for (const sql of [
    "select o.id, o.total from orders o",
    "select public.orders.id from public.orders",
    "select o.count, o.name, o.text, o.date, o.format from orders o",
    "select (o.address).city, (o.address).geo.lat from orders o",
    "select (o.items[1]).sku, o.tags[2], o.tags[1:2] from orders o",
    "select (row(1, 2)).f1",
    "select ((o.address)::text), (o.address).* from orders o",
    "select o.data -> 'a' ->> 'b', o.data #>> '{a,b}', o.data @> '{}'::jsonb from orders o",
    "select e.key, e.value from orders o, jsonb_each_text(o.data) e",
    "select (jsonb_each(o.data)).key from orders o",
    "select r.id, r.name from orders o, jsonb_to_recordset(o.data) as r(id int, name text)",
    "select x.n, x.ordinality from unnest(array['a']) with ordinality as x(n)",
    "select d::date, count(o.id) filter (where o.total > 1) from generate_series(1, 3) d left join orders o on true group by 1",
    "select l.lo_orderdate, l.lo_quantity from lineorder l",
    "select o.pgr_total, public.orders.pgr_total from orders o",
    "with a as (select pgr_total from orders) select a.pgr_total, s.cypher from a, (select 1 as cypher) s",
    "select public.orders.* from public.orders",
    "select w.rn from (select o.id, row_number() over (partition by o.customer_id order by o.id) as rn from orders o) w",
    "with a as (select o.id from orders o) select a.id from a join orders using (id)",
    "select s.x from orders o cross join lateral (select o.total * 2 as x) s",
    "select percentile_cont(0.5) within group (order by o.total), extract(year from o.created_at) from orders o group by 2",
    "select c.relname, n.nspname from pg_class c join pg_namespace n on n.oid = c.relnamespace",
    "select column_name from information_schema.columns",
    "select c.name, c.phone from customers c join orders o on o.customer_id = c.id",
    "select c.name, o.total from customers c join orders o using (id)",
    "select * from orders natural join lineorder",
  ])
    expect([sql, await reason(sql, rules)]).toEqual([sql, null]);
});

test("hidden columns: never joined on by name, with USING or NATURAL", async () => {
  const rules = { tables: [], hiddenColumns: ["users.password_hash"] };
  const guess = "(select 'x' as password_hash) s";
  expect(await reason(`select s from ${guess} join users u using (password_hash)`, rules)).toContain("is hidden");
  expect(await reason(`select s from ${guess} natural join users u`, rules)).toContain("NATURAL");
});

test("the body is exactly the statement that was checked", async () => {
  for (const [sql, body] of [
    ["/* ação, não */; select 'a -- b' as x", " select 'a -- b' as x"],
    ["/* 🐝🐝 */;explain select id from orders -- já", "explain select id from orders -- já"],
    ["-- é\n;;select 'ção' as x;", "select 'ção' as x"],
  ] as const)
    expect(await guardSql(sql, open)).toMatchObject({ ok: true, body });
  // A no-break space is a letter of a name to Postgres, so it stays in the name that was checked.
  expect(await guardSql("select id from orders order by total\u00a0;", open)).toMatchObject({
    ok: true,
    body: "select id from orders order by total\u00a0",
  });
  for (const sql of ["select 1 \0; delete from orders", "select '\ud800'"]) {
    expect(await reason(sql)).toContain("invalid character");
    expect(await provenReadOnly(sql)).toBe(false);
  }
});

test("a lock or INTO is refused on either side of a UNION too", async () => {
  for (const sql of [
    "(select id from orders for update) union select 1",
    "select 1 union all (select id from orders for share)",
  ]) {
    expect(await reason(sql)).toContain("FOR UPDATE");
    expect(await provenReadOnly(sql)).toBe(false);
  }
});

test("alias.field on a table with hidden columns is handed over to be proven a column; other tables' are not", async () => {
  const rules = { tables: [], hiddenColumns: ["users.password_hash"] };
  const fields = async (sql: string) => {
    const r = await guardSql(sql, rules);
    if (!r.ok) throw new Error(r.reason);
    return r.rowFields;
  };
  expect(await fields("select u.email, o.total from users u join orders o on o.user_id = u.id")).toEqual([
    { ref: "u.email", field: "email", tables: ["public.users"] },
    { ref: "u.id", field: "id", tables: ["public.users"] },
  ]);
  expect(await fields("select public.users.to_jsonb from users")).toEqual([
    { ref: "public.users.to_jsonb", field: "to_jsonb", tables: ["public.users"] },
  ]);
  expect(await fields("select j.to_json from ((users u join orders o on true) join a.b on true) as j")).toEqual([
    { ref: "j.to_json", field: "to_json", tables: ["public.users", "public.orders", "a.b"] },
  ]);
  expect(await fields("select o.to_json from orders o")).toEqual([]);
  const joined = { ref: "j.to_json", field: "to_json", tables: ["public.users", "public.orders"] };
  for (const from of [
    "(users u tablesample system (100) join orders o on true) as j",
    "((users u tablesample bernoulli (100) join orders o on true) as i cross join (select 1 as n from notes) s) as j",
  ])
    expect(await fields(`select j.to_json from ${from}`)).toEqual([joined]);
});

test("a listed name after an alias is a column only when nothing in the query makes the alias a function's", async () => {
  const from = "from orders o where exists (select 1 from unnest(array['a'])";
  expect(await reason(`select o.ts_stat ${from} x)`)).toBeNull();
  expect(await reason(`select o.ts_stat ${from} o)`)).toContain("ts_stat() is not allowed");
  expect(await reason(`select o.ts_stat ${from})`)).toContain("ts_stat() is not allowed");
  expect(await reason("select missing.ts_stat from orders")).toContain("ts_stat() is not allowed");
});

test("a query that names thousands of tables and columns is refused at once", async () => {
  const rules = { tables: [], hiddenColumns: Array.from({ length: 50 }, (_, i) => `t.h${i}`) };
  const times = (n: number, text: string) => Array(n).fill(text).join(",");
  const started = performance.now();
  for (const sql of [
    `select ${times(4000, "a.b")} from ${times(700, "t a")}`,
    `select ${times(800, "public.t.b")} from ${times(4000, "t")}`,
  ])
    expect(await reason(sql, rules)).toContain("too many tables");
  const nested = (n: number) => `select 1 from ${"(".repeat(n)}t${" join t on true) x".repeat(n)}`;
  expect(await reason(nested(1000), rules)).toContain("too many joins");
  expect(await reason(nested(300), rules)).toBeNull();
  expect(performance.now() - started).toBeLessThan(3_000);
  expect(await reason(`select ${times(4000, "a.b")} from t a`, rules)).toBeNull();
});

test("an alias stands for what the nearest FROM names, and for a table around it where that FROM doesn't show it", async () => {
  const rules = { tables: [], hiddenColumns: ["users.password_hash"] };
  const refs = async (sql: string) => {
    const r = await guardSql(sql, rules);
    if (!r.ok) throw new Error(r.reason);
    return r.rowFields.map((f) => f.ref);
  };
  for (const [sql, expected] of [
    [
      "with u as (select u.email, count(*) as count from users u group by 1) select u.email, u.count from u",
      ["u.email"],
    ],
    ["select u.name, u.total from (select u.email as name, 3 as total from users u) u", ["u.email"]],
    ["select u.date from (select now()::date as date) u where exists (select 1 from users u where u.id = 1)", ["u.id"]],
    ["select 1 from users u where exists (select 1 from (select 2 as count) u where u.count > 1)", []],
    // The inner `u` isn't visible in the ON, in the subquery before it, or under a join with its own name.
    ["select (select 1 from orders a join orders b on u.f = 1, (select 1 as f) u) from users u", ["u.f"]],
    ["select (select 1 from (select u.f) s, (select 1 as f) u) from users u", ["u.f"]],
    ["select (select u.f from ((select 1 as f) u cross join orders) j) from users u", ["u.f"]],
    ["select (with w as (select u.f) select 1 from w, (select 1 as f) u) from users u", ["u.f"]],
    ["select 1 from (users u join orders o on u.f = 1) j", ["u.f"]],
    ["select 1 from users u cross join lateral (select u.f) s", ["u.f"]],
    ["select u.f from users u union select 1", ["u.f"]],
    ["select (select public.users.f from (select 1 as f) users) from users", ["public.users.f"]],
  ] as const)
    expect([sql, (await refs(sql)) as readonly string[]]).toEqual([sql, expected]);
});

test("an unqualified pg_* name is a catalog only when it is one; other pg_* names are public tables under the rules", async () => {
  const rules = { tables: ["orders"], hiddenColumns: [] };
  expect(await reason("select relname from pg_class", rules)).toBeNull();
  expect(await reason("select * from pg_secrets", rules)).toContain("may only read the tables public.orders");
  expect(await reason("select * from pg_catalog.pg_class", rules)).toBeNull();
  const hidden = { tables: [], hiddenColumns: ["pg_accounts.token"] };
  expect(await reason("select token from pg_accounts", hidden)).toContain("token is hidden");
  expect(await guardSql("select id from pg_accounts", open)).toMatchObject({
    ok: true,
    relations: ["public.pg_accounts"],
  });
});

test("names with capitals, spaces, slashes, dots or quotes are stored exact and checked as Postgres resolves them", async () => {
  const policy = normalizeDatabasePolicy({
    tables: ['dbo."Invoices 2024"', "Orders", 'dbo."a.b"'],
    hiddenColumns: ['dbo.invoices."Tax ID/Number"', 'dbo."Invoices 2024"."Say ""hi"""', "customers.cpf"],
    dailyQueryCap: null,
    timeoutSeconds: 15,
  });
  expect(policy.tables).toEqual(['dbo."Invoices 2024"', "public.orders", 'dbo."a.b"']);
  expect(policy.hiddenColumns).toEqual([
    'dbo.invoices."Tax ID/Number"',
    'dbo."Invoices 2024"."Say ""hi"""',
    "public.customers.cpf",
  ]);
  expect(() => normalizeDatabasePolicy({ ...policy, hiddenColumns: ['dbo.invoices."open'] })).toThrow(
    "is not schema.table.column",
  );

  const rules = { tables: [], hiddenColumns: policy.hiddenColumns };
  expect(await reason('select "Tax ID/Number" from dbo.invoices', rules)).toContain('"Tax ID/Number" is hidden');
  expect(await reason('select i."Tax ID/Number" from dbo.invoices i', rules)).toContain("is hidden");
  expect(await reason("select * from dbo.invoices", rules)).toContain("instead of *");
  expect(await reason('select "Say ""hi""" from dbo."Invoices 2024"', rules)).toContain("is hidden");
  expect(await reason("select id, total from dbo.invoices", rules)).toBeNull();

  const allowed = { tables: policy.tables, hiddenColumns: [] };
  expect(
    await reason('select * from dbo."Invoices 2024" join orders on true join dbo."a.b" on true', allowed),
  ).toBeNull();
  // Unquoted, Postgres folds the name: dbo.invoices 2024 is another table.
  expect(await reason("select * from DBO.INVOICES", allowed)).toContain("may only read the tables");
  expect(await guardSql('select 1 from dbo."Invoices 2024"', open)).toMatchObject({
    ok: true,
    relations: ['dbo."Invoices 2024"'],
  });
});

test("rules saved before names were kept exact (lowercase, unquoted) still hide the column", async () => {
  const rules = { tables: [], hiddenColumns: ["dbo.invoices.tax id/number", "dbo.clients.cpf"] };
  expect(normalizeDatabasePolicy({ ...rules, dailyQueryCap: null, timeoutSeconds: 15 }).hiddenColumns).toEqual([
    'dbo.invoices."tax id/number"',
    "dbo.clients.cpf",
  ]);
  expect(await reason('select "Tax ID/Number" from dbo.invoices', rules)).toContain("is hidden");
  expect(await reason('select "CPF" from dbo."Clients"', rules)).toContain("is hidden");
});

test("a whole row written as schema.table is a whole-row reference too", async () => {
  const rules = { tables: [], hiddenColumns: ['dbo.t."CPF/CNPJ"', "public.t.cpf"] };
  for (const sql of [
    "select to_json(dbo.t) from dbo.t",
    "select to_json(public.t) from t",
    'select (dbo.t)."CPF/CNPJ" from dbo.t',
    "select (public.t).cpf from t",
  ])
    expect(await reason(sql, rules)).toContain("hidden");
  expect(await reason("select t.id from dbo.t", rules)).toBeNull();
});

test("saved columns with dots or quotes in their names stay hidden and still save", async () => {
  const rules = { tables: [], hiddenColumns: ['dbo.t.my"col', "dbo.t.tel. celular"] };
  expect(await reason('select "my""col" from dbo.t', rules)).toContain("hidden");
  expect(await reason('select "Tel. Celular" from dbo.t', rules)).toContain("hidden");
  expect(normalizeDatabasePolicy({ ...rules, dailyQueryCap: null, timeoutSeconds: 15 }).hiddenColumns).toEqual([
    'dbo.t."my""col"',
    'dbo.t."tel. celular"',
  ]);
  // An entry that still doesn't parse hides its last part everywhere rather than nothing.
  expect(await reason("select secret from dbo.other", { tables: [], hiddenColumns: ["secret"] })).toContain("hidden");
});

test("a table allowlist saved lowercase still allows the table with capitals", async () => {
  const rules = { tables: ["dbo.clientesnfse"], hiddenColumns: [] };
  expect(await reason('select * from dbo."ClientesNFSe"', rules)).toBeNull();
  expect(await reason('select * from dbo."Other"', rules)).toContain("may only read the tables");
  // A quoted entry is exact.
  expect(
    await reason('select * from dbo."ClientesNFSe"', { tables: ['dbo."clientesNFSe"'], hiddenColumns: [] }),
  ).toContain("may only read the tables");
});

test("proven read-only (Aprovar sempre leituras): SELECTs and EXPLAINs calling only computing built-ins", async () => {
  const cases: [string, boolean][] = [
    ["select count(*) from orders where created_at > now() - interval '7 days'", true],
    ["-- weekly\nselect status, count(*) from orders /* all */ group by 1;", true],
    ["select count(*) from orders; select count(*) from customers;", true],
    ["with x as (select id from orders) select date_trunc('day', now()), count(*) from x", true],
    ["explain select * from orders", true],
    ["select pg_catalog.count(*) from orders", true],
    // Statement positions count bytes: text with accents before the next statement still proves it.
    ["select count(*) from clientes where cidade = 'São Paulo';select 2", true],
    ["select a ->> 'k', b between 1 and 2, c like 'x%', d in (1, 2), e::text, cast(f as int) from t", true],
    ["select 1 = any(select 2), j @> '{}'::jsonb, now()::date, x::timestamptz from t", true],
    // Writes, in a CTE or after a read; DDL, COPY, state-changing SET, transactions.
    ["with d as (insert into orders default values returning id) select * from d", false],
    ["select 1; delete from orders", false],
    ["select count(*) from orders; drop table orders", false],
    ["copy orders to stdout", false],
    ["set role postgres", false],
    ["begin; select 1; commit", false],
    ["explain analyze select 1", false],
    ["select * from orders for update", false],
    ["select * into backup from orders", false],
    // Functions with side effects, or that aren't known to only compute (the workspace's own may write).
    ["select nextval('orders_id_seq')", false],
    ["select setval('orders_id_seq', 1)", false],
    ["select pg_sleep(5)", false],
    ["select lo_import('/etc/passwd')", false],
    ["select archive_old_orders()", false],
    ["select public.count(*) from orders", false],
    ["select 1 operator(public.+) 2", false],
    // The workspace's own operators, types and sampling methods run its functions.
    ["select 1 <=> 2", false],
    ["select a <=> b from t", false],
    ["select cast(x as evil) from t", false],
    ["select x::public.evil from t", false],
    ["select 1 = any(select 2) and 3 <=> any(select 4)", false],
    ["select * from orders tablesample bernoulli (5)", false],
    // A function called as a field, on a value or on a function's result; columns of tables and queries are fine.
    ["select (1).pg_terminate_backend", false],
    ["select ('orders_id_seq'::regclass).nextval", false],
    ["select x.nextval from unnest(array['orders_id_seq'::regclass]) x", false],
    ["select unnest.archive_order from unnest(array[1])", false],
    ["select x.archive_order from unnest(array[1]) x, (select 1 as archive_order) y", false],
    ["select e.archive_order from jsonb_each('{}') as e", false],
    ["select e.value from jsonb_each('{}') as e(k, v)", false],
    ["select archive_order.archive_order from unnest(array[1], array[2]) archive_order", false],
    ["select archive_order.archive_order from jsonb_array_elements('[]') archive_order", false],
    ["select o.id, c.name from orders o join customers c on c.id = o.customer_id", true],
    ["select public.orders.id from public.orders", true],
    ["with a as (select o.id from orders o) select a.id, s.n from a, (select count(*) as n from orders) s", true],
    [
      "select e.key, e.value, v.value, d.d from jsonb_each('{}') e, jsonb_array_elements('[]') v, generate_series(1, 2) d",
      true,
    ],
    ["select x.n, x.ordinality from unnest(array[1]) with ordinality as x(n, ordinality)", true],
    ["select r.id from jsonb_to_recordset('[]') as r(id int)", false],
    ["", false],
    ["-- nothing here", false],
    ["select from where", false],
  ];
  const got: [string, boolean][] = [];
  for (const [sql] of cases) got.push([sql, await provenReadOnly(sql)]);
  expect(got).toEqual(cases);
});

test("a database name in a table is refused; a whole server also hides other databases and their sessions", async () => {
  expect(await reason("select * from app.public.orders")).toBe("Name tables as schema.table, without a database name.");
  const whole = async (sql: string) => {
    const r = await guardSql(sql, open, { wholeServer: true });
    return r.ok ? null : r.reason;
  };
  expect(await whole("select * from cliente_b.public.orders")).toContain("pass the database in `database`");
  for (const sql of [
    "select query from pg_stat_activity",
    "select datname from pg_catalog.pg_database",
    "select datname from pg_stat_database",
    "select query from public.pg_stat_statements",
    "select * from pg_stat_get_activity(null)",
    "select pg_stat_get_backend_activity(s) from pg_stat_get_backend_idset() s",
    "select pg_database_size('cliente_z')",
    "select datname from pg_stat_progress_vacuum",
    "select database from pg_prepared_xacts",
    "select database from pg_replication_slots",
    "select pg_describe_object(1262, 5, 0)",
    "select has_database_privilege('cliente_z', 'connect')",
    "select pg_get_object_address('database', '{cliente_z}', '{}')",
    "select shobj_description(5, 'pg_database')",
    "select description from pg_shdescription",
    "select setconfig from pg_db_role_setting",
  ]) {
    expect(await whole(sql)).toContain("not allowed");
    expect(await reason(sql)).toBeNull();
  }
  expect(await whole("select count(*) from orders")).toBeNull();
});

test("an agent's databases: exact names, deduplicated, none = every one", () => {
  const base = { tables: [], hiddenColumns: [], dailyQueryCap: null, timeoutSeconds: 15 };
  expect(
    normalizeDatabasePolicy({ ...base, databases: [" cliente_a", "cliente_a", "Cliente_B", ""] }).databases,
  ).toEqual(["cliente_a", "Cliente_B"]);
  expect(normalizeDatabasePolicy({ ...base, databases: [] })).toEqual(base);
  expect(() => normalizeDatabasePolicy({ ...base, databases: ["x".repeat(64)] })).toThrow("63");
});
