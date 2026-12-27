import { schema, sql } from "@agenteschat/db";

const { auditLog, connectorConnections: c } = schema;

/**
 * Who last signed in to a connection, so whose account it holds; null when nothing says. A row from before
 * `signed_in_by_user_id` asks the activity log, where every connect and Reconnect names its person: only people's rows
 * are read, the ones its index by actor keeps apart from agents' tool calls.
 */
export const signedInBySql = sql<string | null>`coalesce(${c.signedInByUserId}, (
  select a.actor_id from ${auditLog} a
  where a.org_id = ${c.orgId} and a.actor_type = 'person' and a.target_id = ${c.id}::text
    and a.action in ('connector.custom_connected', 'connector.custom_reconnected')
  order by a.id desc limit 1))`;
