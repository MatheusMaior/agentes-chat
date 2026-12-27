import { and, asc, eq, schema } from "@agenteschat/db";
import { codingAppIds, codingApps } from "@agenteschat/providers/coding";
import { UUID } from "../authority";
import { escapeRegExp } from "../format";
import { ownBody, ownTyped } from "../message-origin";
import { getMessage } from "../messages";
import { personBehindCall } from "../requester";
import type { ToolContext } from "../tools/types";

/** The request and this person's answers in this run, never a forwarded message, a tool result or a teammate's reply. */
export async function codingRequestTexts(ctx: ToolContext): Promise<string[]> {
  if (!UUID.test(ctx.runId) || !UUID.test(ctx.triggerMessageId)) return [];
  const person = await personBehindCall(ctx);
  if (!person) return [];
  const message = await getMessage(ctx.db, ctx.orgId, ctx.triggerMessageId);
  if (
    !message ||
    message.deletedAt ||
    message.channelId !== ctx.channelId ||
    message.authorUserId !== person ||
    !ownTyped(message)
  )
    return [];
  const q = schema.agentQuestions;
  const answers = await ctx.db
    .select({ answer: q.answer })
    .from(q)
    .where(
      and(
        eq(q.orgId, ctx.orgId),
        eq(q.channelId, ctx.channelId),
        eq(q.agentId, ctx.agentId),
        eq(q.runId, ctx.runId),
        eq(q.kind, "question"),
        eq(q.status, "answered"),
        eq(q.answeredByUserId, person),
      ),
    )
    .orderBy(asc(q.answeredAt));
  return [ownBody(message), ...answers.flatMap(({ answer }) => (answer ? [answer] : []))];
}

// App names come from the same catalog as the picker. A mention alone can make a choice ambiguous.
const choices = codingAppIds.map((id) => {
  const app = codingApps[id];
  const names = [id, app.label, ...("aliases" in app ? app.aliases : [])];
  const alternatives = names.map((name) => name.split(/\s+/).map(escapeRegExp).join("\\s+")).join("|");
  const name = `(?:${alternatives})\\b`;
  return {
    id,
    mention: new RegExp(`\\b${name}`, "iu"),
    choice: new RegExp(
      `(?:^|\\b(?:use|usar|usando|usa|via|with|using|in|no|pelo|para|pro)\\s+(?:(?:o|the)\\s+)?)${name}`,
      "iu",
    ),
    excluded: new RegExp(
      `\\b(?:sem|without|n[aã]o|never|do not|don't)\\s+(?:[^.,;!?\\n]{0,32}\\b(?:use|usar|usa|using)\\s+)?(?:(?:o|the)\\s+)?${name}`,
      "iu",
    ),
  };
});

/** Read the person's latest corrections first. A refusal also rules out an older choice or saved default. */
function appRequest(texts: string[]) {
  const excluded = new Set<string>();
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i]?.trim() ?? "";
    for (const app of choices) if (app.excluded.test(text)) excluded.add(app.id);
    const mentioned = choices.filter((app) => !excluded.has(app.id) && app.mention.test(text));
    const selected = mentioned.find((app) => app.choice.test(text));
    if (selected) return { selected: mentioned.length === 1 ? selected.id : undefined, excluded };
  }
  return { selected: undefined, excluded };
}

export function requestedApp(texts: string[]) {
  return appRequest(texts).selected;
}

export function allowsRequestedApp(texts: string[], provider: string) {
  const { selected, excluded } = appRequest(texts);
  return !excluded.has(provider) && (!selected || selected === provider);
}
