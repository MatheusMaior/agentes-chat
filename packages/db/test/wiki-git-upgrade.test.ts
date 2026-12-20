import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { PGLITE_EXTENSIONS } from "../src/pglite";

test("adding Git sync leaves an existing wiki, permissions, trash, links and version history untouched and disconnected", async () => {
  const migrations = readMigrationFiles({ migrationsFolder });
  const before = migrations.findIndex((m) =>
    m.sql.some((statement) => statement.includes('CREATE TABLE "wiki_git_syncs"')),
  );
  expect(before).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: PGLITE_EXTENSIONS });
  try {
    const db = drizzle(pg);
    await migrateInSteps(db, migrationsFolder, before);
    const org = crypto.randomUUID();
    const guide = crypto.randomUUID();
    const team = crypto.randomUUID();
    const trashed = crypto.randomUUID();
    await pg.query("insert into organizations(id,name) values($1,'Acme')", [org]);
    await pg.query(
      `insert into wiki_pages
      (org_id,id,slug,title,folder,body,tags,version,restricted,audience_user_ids,locked,deleted_at,
        created_by_type,created_by_id,updated_by_type,updated_by_id)
      values
      ($1,$2,'guide','Guide','Docs','See [[Team]]','{help}',2,false,'{}',false,null,'person','owner','person','owner'),
      ($1,$3,'team','Team','','Internal','{}',1,true,'{owner}',true,null,'person','owner','person','owner'),
      ($1,$4,'old','Old','','Retired','{}',1,false,'{}',false,now(),'person','owner','person','owner')`,
      [org, guide, team, trashed],
    );
    await pg.query(
      `insert into wiki_page_versions(org_id,page_id,version,title,body,author_type,author_id)
      values($1,$2,1,'Guide','Original','person','owner'),($1,$2,2,'Guide','See [[Team]]','person','owner')`,
      [org, guide],
    );
    await pg.query(
      `insert into wiki_links(org_id,from_type,from_id,from_page_id,to_slug,to_page_id)
      values($1,'page',$2,$2,'team',$3)`,
      [org, guide, team],
    );
    const snapshot = async () => ({
      pages: (await pg.query("select * from wiki_pages where org_id=$1 order by id", [org])).rows,
      versions: (await pg.query("select * from wiki_page_versions where org_id=$1 order by version", [org])).rows,
      links: (await pg.query("select * from wiki_links where org_id=$1", [org])).rows,
    });
    const original = await snapshot();
    expect(original.pages).toHaveLength(3);
    expect(original.versions).toHaveLength(2);
    expect(original.links).toHaveLength(1);
    await migrateInSteps(db, migrationsFolder, before + 1);
    expect(await snapshot()).toEqual(original);
    expect((await pg.query("select * from wiki_git_syncs")).rows).toEqual([]);
    expect((await pg.query("select * from wiki_git_sync_files")).rows).toEqual([]);
  } finally {
    await pg.close();
  }
}, 180_000);
