import { and, eq, isNull, schema } from "@agenteschat/db";

const { connectorConnections } = schema;

/** Account removal and revocation cover all transports. */
export const activeConnection = (orgId: string) =>
  and(eq(connectorConnections.orgId, orgId), isNull(connectorConnections.revokedAt));

/** Service connections grant tools. Paired apps inherit the computer's access rules. */
export const activeService = (orgId: string) => and(activeConnection(orgId), isNull(connectorConnections.machineId));

export const MACHINE_PREFIX = "machine:";
export const machineAppId = (connector: string) =>
  connector.startsWith(MACHINE_PREFIX) ? connector.slice(MACHINE_PREFIX.length) : null;
