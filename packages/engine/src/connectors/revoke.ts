import { and, type Executor, eq, schema } from "@agenteschat/db";
import { isCodingApp } from "@agenteschat/providers/coding";
import { type AuditEntry, recordAudit } from "../audit";
import { auditLabel } from "./personal";
import { machineAppId } from "./transport";

const { connectorConnections, agentScopes, approvalRules } = schema;
type ConnectorConnection = typeof connectorConnections.$inferSelect;

/** Revokes a live connection in the caller's transaction: agents lose its scopes and its "Aprovar sempre" rules. */
export async function dropConnection(
  tx: Executor,
  orgId: string,
  row: ConnectorConnection,
  actor: AuditEntry["actor"],
) {
  await tx
    .update(connectorConnections)
    .set({ revokedAt: new Date() })
    .where(and(eq(connectorConnections.orgId, orgId), eq(connectorConnections.id, row.id)));
  await tx.delete(agentScopes).where(and(eq(agentScopes.orgId, orgId), eq(agentScopes.connectionId, row.id)));
  await tx.delete(approvalRules).where(and(eq(approvalRules.orgId, orgId), eq(approvalRules.connectionId, row.id)));
  const app = machineAppId(row.connector);
  if (isCodingApp(app)) {
    const { codingDestinations } = schema;
    await tx
      .delete(codingDestinations)
      .where(
        and(
          eq(codingDestinations.orgId, orgId),
          eq(codingDestinations.targetId, row.id),
          eq(codingDestinations.provider, app),
        ),
      );
  }
  await recordAudit(tx, {
    orgId,
    actor,
    action: "connector.disconnected",
    target: { type: "connector", id: row.id },
    details: { connector: row.connector, label: auditLabel(row) },
  });
  return row;
}
