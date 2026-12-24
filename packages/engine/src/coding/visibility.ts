import { inArray, schema, sql } from "@agenteschat/db";
import { codingAppIds } from "@agenteschat/providers/coding";
import { confidentialThreadSql } from "../confidential";

const { codingTasks: tasks } = schema;

/** A task can have two roots. Sealing the request or its separate work thread hides the task in both. */
export const visibleCodingTask = sql`
  ${inArray(tasks.provider, codingAppIds)}
  and not ${confidentialThreadSql(sql`${tasks.orgId}`, sql`${tasks.threadId}`)}
  and exists (select 1 from ${schema.agentRuns} source_run
    where source_run.id = ${tasks.runId} and source_run.org_id = ${tasks.orgId}
      and source_run.channel_id = ${tasks.channelId}
      and not ${confidentialThreadSql(sql`${tasks.orgId}`, sql`source_run.thread_root_id`)})`;
