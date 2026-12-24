import { and, type Executor, eq, schema, sql } from "@agenteschat/db";
import { cutMarked } from "./format";
import { addRunStep } from "./runs";

/**
 * A tool's error is written for the agent, in English: what it may do next, not what people should read. A model
 * that passes it on as-is (a routine's report, a widget's failure) shows people an English line about "this run" in a
 * conversation held in their language, with advice meant for the model. Words people read say the cause in their
 * language with the one way out, in the agent's own words.
 */

/** Shorter sentences ("Not allowed.", "Unknown tool x") are words anyone could write: never taken as pasted. */
const MIN_SENTENCE = 40;

const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The first sentence of an error that `text` repeats word for word; null when it says things its own way. */
export function pastedSentence(text: string, errors: readonly string[]): string | null {
  const said = flat(text);
  for (const error of errors) {
    for (const sentence of error.replace(/^Failed: /, "").split(/(?<=[.!?])\s+/)) {
      const s = flat(sentence);
      if (s.length >= MIN_SENTENCE && said.includes(s)) return sentence.trim();
    }
  }
  return null;
}

const HELD_KEY = "heldPastedError";

/**
 * Holds, once per run and tool, words for people that repeat one of the run's tool errors: the answer is a nudge to
 * say it in the people's language and its own words, then call `tool` again (that call goes through, as quoted). Null:
 * let it through.
 */
export async function holdPastedError(
  db: Executor,
  run: { id: string; orgId: string },
  text: string,
  tool: string,
  again: string,
): Promise<string | null> {
  const steps = await db
    .select({ kind: schema.agentRunSteps.kind, data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(
      and(
        eq(schema.agentRunSteps.orgId, run.orgId),
        eq(schema.agentRunSteps.runId, run.id),
        sql`((${schema.agentRunSteps.kind} = 'tool_result' and ${schema.agentRunSteps.data}->>'isError' = 'true') or (${schema.agentRunSteps.kind} = 'context' and ${schema.agentRunSteps.data}->>${HELD_KEY} = ${tool}))`,
      ),
    );
  if (steps.some((s) => s.kind === "context")) return null;
  const sentence = pastedSentence(
    text,
    steps.map((s) => String(s.data.content ?? "")),
  );
  if (!sentence) return null;
  await addRunStep(db, run, "context", { [HELD_KEY]: tool });
  return `${again} It repeats a tool's error word for word ("${cutMarked(sentence, 160)}"): that was written for you, not for the people. Tell them in their own language (the one they write in there) and in your own words what you couldn't do, the real cause in plain terms and the one step that fixes it (who does what, and where). Quote an error's exact words only when they need them to act. Then call ${tool} again: that one goes through.`;
}
