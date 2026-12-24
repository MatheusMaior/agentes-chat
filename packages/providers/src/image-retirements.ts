/**
 * Image models their maker has retired, mapped to the catalog id that replaces them (ADR 0197). Stored selections (a
 * request queued before the change, a retried canvas request) keep running on the replacement.
 */
export const RETIRED_IMAGE_MODELS: Readonly<Record<string, string>> = {
  "gpt-image-1-mini": "gpt-image-2.5-flare",
};

/** The catalog id a stored selection runs as now: a retired id goes to its replacement, anything else stays. */
export const currentImageModelId = (model: string): string =>
  Object.hasOwn(RETIRED_IMAGE_MODELS, model) ? (RETIRED_IMAGE_MODELS[model] ?? model) : model;
