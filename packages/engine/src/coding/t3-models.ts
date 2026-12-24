import { redactCommon } from "@agenteschat/adapters";
import { z } from "zod";
import type { CodingMcpCall } from "./provider";

export const T3_MODELS = "orchestrator_capabilities";

const catalog = z.object({
  providers: z.array(
    z.object({
      providerInstanceId: z.string(),
      canRunChildTask: z.boolean(),
      runtimeModes: z.array(z.string()).nullish(),
      models: z.array(z.object({ id: z.string(), favorite: z.boolean().nullish() })),
    }),
  ),
});

export interface T3Model {
  instanceId: string;
  model: string;
}

// Only a provider and a model, never runtime modes, model options or other launch arguments.
export function parseT3Model(value: string): T3Model | undefined {
  if (value.length > 200 || value !== value.trim() || redactCommon(value) !== value) return;
  const match = /^([\w][\w.-]*)\/([\w][\w.:+-]*(?:\/[\w][\w.:+-]*)*)$/.exec(value);
  if (!match?.[1] || !match[2]) return;
  return { instanceId: match[1], model: match[2] };
}

/** Offer favorites first, then a choice from each provider before filling in more from the same one.
 * Keep private account labels, options and free-form descriptions off the question card. */
export async function t3Models(call: CodingMcpCall, search?: string): Promise<string[]> {
  const result = await call(T3_MODELS, search ? { search } : {});
  if (result.isError) throw new Error("T3 Code could not list models");
  const { providers } = catalog.parse(result.structuredContent ?? JSON.parse(result.content));
  const models = providers.flatMap((p) => {
    if (!p.canRunChildTask || (p.runtimeModes?.length && !p.runtimeModes.includes("approval-required"))) return [];
    return p.models.flatMap(({ id, favorite }, index) => {
      const name = `${p.providerInstanceId}/${id}`;
      return parseT3Model(name)?.instanceId === p.providerInstanceId ? [{ name, rank: favorite ? -1 : index }] : [];
    });
  });
  return [...new Set(models.sort((a, b) => a.rank - b.rank).map((m) => m.name))];
}

/** A typed model alone is unambiguous only if it matches a single option on this card.
 * A connection without a catalog can still launch an exact provider/model chosen by the requester. */
export async function chosenT3Model(
  answer: string,
  choices: string[] | null,
  list?: (search?: string) => Promise<string[]>,
): Promise<T3Model | undefined> {
  const matches = choices?.filter((entry) => parseT3Model(entry)?.model === answer);
  const name = !answer.includes("/") && matches?.length === 1 ? matches[0] : answer;
  if (!name) return;
  const model = parseT3Model(name);
  if (!model) return;
  if (!list) return choices?.length ? undefined : model;
  // A grant can be withdrawn or the provider can disappear while the question is open.
  const available = await list(choices?.includes(name) ? undefined : model.model).catch(() => null);
  if (!available && !choices?.length) return model;
  return available?.includes(name) ? model : undefined;
}
