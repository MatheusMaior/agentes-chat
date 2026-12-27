import { type Database, type Executor, eq, schema, sql } from "@agenteschat/db";
import { nextAccountKinds } from "@agenteschat/providers/plans";
import { type Agent, getAgent } from "../agents";
import { chainWhereSql } from "../ai-accounts/chain";
import { replyAllowsSql } from "../ai-accounts/reply";
import { isComputerBrain } from "../brains/types";
import type { ModelGateway } from "../gateway";
import { isRightHand, rightHandPlanRefusal, rightHandStandIn, thinkingAgent } from "../right-hand";

/**
 * Whether an agent's AI plan refuses whoever wrote to it by email (ADR 0333), asked before a run is started that would
 * only fail for it.
 */

const { agents, machineAccounts } = schema;

/** Who a stranger's email is asked for as: an integration app's id, nobody's, so only a plan open to everyone takes it. */
const SOMEBODY_OUTSIDE = "app:";

/**
 * Whether no plan the agent may think with answers `person`; null: somebody outside. Another account of its computer
 * that does counts as one, since the run would go on with it (`nextAccountPlan`). `keyThinks`: of the right hand, whose
 * plan a key may stand in for (`keyThinksInstead`), and which thinks for the member who wrote (`rightHandPerson`).
 */
export async function planRefuses(
  db: Executor,
  agent: Agent,
  person: string | null,
  keyThinks: boolean,
): Promise<boolean> {
  if (isRightHand(agent)) return !keyThinks && rightHandRefuses(db, agent, person);
  if (person && person === agent.ownerUserId) return false;
  const asker = person ?? SOMEBODY_OUTSIDE;
  const [row] = await db
    .select({ answers: replyAllowsSql("agents", sql`${asker}::text`) })
    .from(agents)
    .where(eq(agents.id, agent.id));
  if (!row || row.answers) return false;
  const { orgId, machineId, ownerUserId, brain, brainAccountPinned } = agent;
  if (!machineId || !ownerUserId || brainAccountPinned) return true;
  const [other] = await db
    .select({ id: machineAccounts.id })
    .from(machineAccounts)
    .where(
      sql`${chainWhereSql(orgId, machineId, nextAccountKinds(brain, [brain]), ownerUserId, [], false, asker)}
        and ${machineAccounts.status} = 'active'
        and (select a.provider from machine_accounts a where a.id = ${agent.brainAccountId}) is null`,
    )
    .limit(1);
  return !other;
}

/** Whether the plan the right hand thinks with for `person` refuses them; null: a run nobody is behind. */
async function rightHandRefuses(db: Executor, agent: Agent, person: string | null): Promise<boolean> {
  const thinks = await thinkingAgent(db, agent, person);
  if (!isComputerBrain(thinks.brain) || !(thinks.brainAccountId || thinks.machineId)) return false;
  return (await rightHandPlanRefusal(thinks, person, null)) !== null;
}

/**
 * Whether an API key would answer in place of the right hand's own plan (ADR 0137 §7). False for any other agent, whose
 * plan nothing stands in for. The gateway reads over a connection of its own: never inside a transaction.
 */
export async function keyThinksInstead(
  db: Database,
  gateway: Pick<ModelGateway, "hasModelCredential">,
  { orgId, agentId }: { orgId: string; agentId: string },
): Promise<boolean> {
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || !isRightHand(agent)) return false;
  const thinks = await thinkingAgent(db, agent, null);
  return (await rightHandStandIn({ db, gateway }, thinks, null, "plan_unattended", { keyOnly: true })) !== null;
}
