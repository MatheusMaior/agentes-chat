import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { PGLITE_EXTENSIONS } from "../src/pglite";

test("widget looks preserve an existing widget, its settings and its refresh history", async () => {
  const before = readMigrationFiles({ migrationsFolder }).findIndex((migration) =>
    migration.sql.some((sql) => sql.includes('ALTER TABLE "dashboard_widgets" ADD COLUMN "look"')),
  );
  expect(before).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: PGLITE_EXTENSIONS });
  try {
    const db = drizzle(pg);
    await migrateInSteps(db, migrationsFolder, before);
    const org = crypto.randomUUID();
    const agent = crypto.randomUUID();
    const person = crypto.randomUUID();
    const board = crypto.randomUUID();
    const widget = crypto.randomUUID();
    const spec = JSON.stringify({ kind: "kpi", value: 128, delta: { text: "+12%", up: true } });
    await pg.query("insert into organizations(id,name) values($1,'Acme')", [org]);
    await pg.query("insert into agents(id,org_id,name,handle,model) values($1,$2,'Ada','ada','demo')", [agent, org]);
    await pg.query("insert into users(id,name,email) values($1,'Alex','alex@example.com')", [person]);
    await pg.query("insert into dashboards(id,org_id,title) values($1,$2,'Launch')", [board, org]);
    await pg.query(
      `insert into dashboard_widgets
       (id,org_id,dashboard_id,agent_id,title,title_set_by_user,kind,status,spec,position,w,h,format,prompt,
        schedule,alert_enabled,alert_condition,alert_user_id)
       values($1,$2,$3,$4,'Signups today',true,'kpi','ok',$5,3.5,4,3,'kpi','Compare to yesterday.',
              'hour',true,'Below 100',$6)`,
      [widget, org, board, agent, spec, person],
    );
    await pg.query(
      `insert into dashboard_widget_updates(id,org_id,widget_id,summary,status,spec)
       values($1,$2,$3,'128 (+12%)','ok',$4)`,
      [crypto.randomUUID(), org, widget, spec],
    );
    const widgets = async () =>
      (await pg.query<Record<string, unknown>>("select * from dashboard_widgets where org_id=$1", [org])).rows;
    const history = async () =>
      (await pg.query<Record<string, unknown>>("select * from dashboard_widget_updates where org_id=$1", [org])).rows;
    const [original] = await widgets();
    const [refresh] = await history();
    expect(original?.spec).toEqual(JSON.parse(spec));
    expect(refresh?.summary).toBe("128 (+12%)");
    await migrateInSteps(db, migrationsFolder, before + 1);
    expect(await widgets()).toEqual([{ ...original, look: null, look_set_by_user: false }]);
    expect(await history()).toEqual([{ ...refresh, pressed_by_user_id: null, press: null }]);

    // A later startup must keep the look chosen on the same card.
    const look = { layout: "score", ground: "lime", voice: "mono", texture: "plain" };
    await pg.query("update dashboard_widgets set look=$1,look_set_by_user=true where org_id=$2 and id=$3", [
      JSON.stringify(look),
      org,
      widget,
    ]);
    await migrateInSteps(db, migrationsFolder, before + 1);
    expect(await widgets()).toEqual([{ ...original, look, look_set_by_user: true }]);
    expect(await history()).toEqual([{ ...refresh, pressed_by_user_id: null, press: null }]);
  } finally {
    await pg.close();
  }
}, 180_000);
