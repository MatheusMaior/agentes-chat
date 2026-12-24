# 0146. A workspace's own model endpoint ("Outro provedor")

- Status: Accepted (built)
- Date: 2026-11-04
- Extends: ADR 0007 (provider keys sealed per org), 0012 (budget reservations), 0087 (OpenRouter's Chat Completions adapter)
- Code: providers `custom.ts` (`createCustomProvider`, `listEndpointModels`, `parseEndpointModels`), `catalog.ts` (`custom` in `PROVIDERS`, `customModelId`, `parseCustomModel`, `setCustomModels`, `customModelOf`, `ModelInfo.unpriced` and `endpoint`), `openrouter.ts` (`compatible`), `types.ts` (`StreamOptions.endpoint`); engine `endpoints.ts` (`endpointAddress`, `cleanEndpointModels`, `loadEndpointModels`, `listEndpoint`, `checkEndpoint`, `updateEndpointModels`, `allowsPrivateEndpoints`, `modelListOrgsOf`, `pickerEndpoint`), `credentials.ts` (`createCredential` with `endpoint`, `modelInfoFor` and `pickerModels` by organization), `gateway.ts` (the model's own credential, `OrgCall.tools`), `agents.ts`; db `schema/agents.ts` (`StoredEndpoint` in `provider_credentials.options`, no migration); config `MODEL_ENDPOINTS_PRIVATE`; server `routes/app/agents.ts` (`POST …/credentials` with `endpoint` and `checks`, `POST …/credentials/endpoint-models`, `PUT …/credentials/{id}/models`, endpoint models on `GET /models`), `credential-view.ts`, `management.ts`, `start.ts`; client `lib/endpoints.ts`, `lib/providers.ts` (`modelChoices` by endpoint); web `components/ai/EndpointForm.tsx`, `ConnectAiSteps.tsx` (`KeyPanel`), `ConnectAi.tsx`, `pages/SettingsPage.tsx`, `pages/agent/SettingsTab.tsx`; phone `features/ai/EndpointForm.tsx`, `ConnectAiSteps.tsx`, `features/agents/AgentProfileScreen.tsx`

## Context

A workspace uses gateways that speak OpenAI's or Anthropic's API at another address (OpenGateway, LiteLLM) and model APIs the catalog doesn't carry. Self-hosters run their own models next to the server (Ollama, vLLM, LM Studio). Each catalog provider is a code change (a `PROVIDERS` entry and prices); these are addresses an admin types.

## Decision

### 1. An endpoint is a credential of provider `custom`

"Outro provedor (compatível com OpenAI ou Claude)" under Chave de API (Connect AI and Settings › Chaves de IA) adds a `provider_credentials` row of provider `custom`. Its key is sealed like every provider key (envelope encryption, never returned, ADR 0007); a server that takes no key gets the word `none`, which the SDKs require, and the row shows no key hint. Its `options.endpoint` holds what isn't secret: the API style (`openai`: Chat Completions, `anthropic`: Messages), the base address as that API's SDK takes it (`…/v1`, `…/anthropic`; a pasted `/chat/completions` or `/v1/messages` is left out), and the chosen models, each with optional prices and its last test. Only `manage_credentials` adds, lists or changes one. The JSON column already exists, so no migration.

Extra headers were left out: the key goes as each API sends it (`Authorization: Bearer`, `x-api-key`). A header-only gateway is the case to add them for, sealed like the key.

### 2. Models: listed, chosen, tested

Before saving, `POST …/credentials/endpoint-models` reads the endpoint's list with the key, which isn't stored (`GET {base}/models`, or `{base}/v1/models` for Anthropic's; `{ data: [{ id }] }` or Ollama's `{ models }`, ten seconds, 2 MB, at most 500 ids that look like one). When there is no list the reason shows and the admin types ids. At most 30 models are kept.

Saving runs one call per model through the Model Gateway (`kind = summary`, so tokens and cost are recorded with `org_id`), asking it to call a `report_status` tool: `ok` when it calls it, `no_tools` when it only answers (agents work through tools, so the admin is told), `failed` with the server's words (masked like every provider error). `PUT …/credentials/{id}/models` changes the models and prices and tests them again; each model keeps its last result.

### 3. Model ids carry their credential

An endpoint's model is `custom:<credentialId>:<model>`. The credential in the id keeps two workspaces' models apart, and a gateway's `claude-sonnet-5-5` from the catalog's (it is never priced at the catalog's prices: the adapter answers with the full id). The gateway takes the key named in the id, whatever the agent's key setting, and decrypts it org-scoped, so another workspace's id finds nothing. The models live in memory per organization (`setCustomModels`), refreshed from the rows read like other credential rows (30 s cache, dropped on any key change), so synchronous lookups (`modelInfo`, context windows, cost) work everywhere; `modelInfoFor` and the pickers ask by organization. `GET /models` adds the models of the signed-in person's workspaces with `endpoint: { credentialId, name }`; the pickers group them under the endpoint's name and show only the current workspace's. They are never picks for routing, the judge or summaries (`structuredOutput: false`), nor Automático's tiers.

*Amendment (2026-11-14):* Automático on an endpoint key (the agent's own, or the workspace's default or newest when that is an endpoint's) runs one of that endpoint's own models for every tier: the first whose last test was `ok`, then one never tested, then `no_tools`, then `failed` (`endpointModelId`). Connecting the key on Automático pins the same model, and changing the key clears its models' tests.

### 4. Calls reuse the catalog's adapters

`createCustomProvider` is registered once as `custom` and each call names its endpoint (`StreamOptions.endpoint`): Anthropic's adapter in its compatible mode (text only, no top-level caching, no fallbacks, structured output as a tool), or the Chat Completions adapter OpenRouter uses in a `compatible` mode (the endpoint's address, no OpenRouter attribution, routing, reasoning or cache markers, `stream_options.include_usage`, the server's error words kept, a cost it reports ignored). No new SDK.

### 5. Prices and budgets

Prices are optional, per model, in US$ per million tokens (input and output; cache read and write default to the input's). With prices, calls are reserved and recorded like any other. Without, the model is `unpriced`: its calls cost 0 and are recorded with their tokens, so its reservation is 0 and money never limits it. Budget checks still run on known costs: an agent whose budget priced calls used up stops on an unpriced model too. The agent's budget (web and phone) says its model has no price, so the budget can't count what it spends.

### 6. Where it may connect

On agentes.chat Cloud the address must be https and every address its host resolves to public (`assertPublicHttpsUrl` when saved or listed), and every call goes through `publicHttpsFetch` (the guarded fetch, checked again at connect time, pinned to the checked address so DNS rebinding can't move it, no redirects). A self-hosted server allows private addresses and http by default, for an Ollama next to it; `MODEL_ENDPOINTS_PRIVATE` sets it either way (unset: allowed except on the Cloud and with `ALLOW_SIGNUP=true`, where strangers' workspaces would reach the server's network). The SDKs' timeouts stop at the response's headers and a server may ignore the output cap, so each exchange with an endpoint is bounded on its own (`boundedFetch`): 20 minutes and 32 MB, the streamed body included. An endpoint model removed while a call runs keeps its prices in memory for that call's cost (`modelInfo`), while only the workspace's current models may be called (`customModelOf`).

## Consequences

- A workspace with only an endpoint needs another provider for routing, the judge and other jobs that require a JSON schema. See the plain-text exception below.
- Telemetry counts endpoint models as `other`; their names never leave the server.

## Addendum (2026-12-15) · The selected models' limits

A workspace endpoint can list a model the catalog has never seen. Its credential now keeps the last model list in `options.listed`, separate from the administrator's choices in `options.endpoint`. The first picker or turn reads the list, including for an existing key. A turn only asks its selected key. Later reads use the stored values while an hourly refresh runs. A failed read keeps the previous list. The request uses the same network restrictions as calls to the endpoint, with a ten-second timeout and a 2 MB response limit. A rotated key cannot inherit a late answer from the old one.

Only an exact id chosen by the administrator can acquire a context window, output ceiling, supported efforts or the Chat Completions replay field. The list cannot add a model, change a price or select a route. Missing limits keep the existing defaults. The output reservation on a small endpoint stays within a quarter of its window. The gateway still honors a lower limit learned from a refusal.

The [OpenCode Go model list](https://opencode.ai/inference/go/v1/models) carries nested `limit.context`, `limit.output` and `capabilities.reasoning.effort`. Its public list also supplies limits for the same ids at Go's official Anthropic address and for its coding plan. The apps show the supported efforts. Adapters map a previously saved unsupported level to the nearest supported one. With low, high and max, medium and xhigh both go as high. An unset effort on a custom endpoint stays unset.

When a Chat Completions endpoint declares `reasoning_content`, the adapter keeps the streamed field on tool calls in an opaque transcript block, as required for [continued tool use](https://api-docs.deepseek.com/guides/thinking_mode/). Only requests with tools for the same credential-qualified model can replay it. It never goes to the chat text or the progress stream.

### Plain-text summaries (2026-12-15)

The workspace summary model takes priority when it has a usable credential. Otherwise the API agent's selected custom model can summarize its own run and thread, including a request through `get_summary` (ADR 0051). The executor supplies the credential-qualified model id. The tool caller cannot choose an endpoint. These are plain-text calls without tools through the Model Gateway. Structured reflection, routing and judging keep their existing requirements.

### Pictures for models that read them (2026-12-21)

Each chosen model has a "Reads images" switch (`images` on the stored model, JSON options, no migration). The model list prefills it where it says either way: OpenRouter-style `architecture.input_modalities`, Venice-style `model_spec.capabilities.supportsVision`, a flat `supports_vision` or a `capabilities` list with `vision`. The administrator's choice wins over the list. On a Chat Completions endpoint a tool result's pictures then go as `image_url` data parts of a user message right after the tool messages, since a tool message takes text only. PDFs still go as their text. On an Anthropic-compatible endpoint the switch replaces the `claude` name check. A model left off keeps today's note that names the AI and the way out. OpenRouter's catalog rows read the same `input_modalities`.

### Tool caps (2026-12-21)

A request lists at most what the model's API takes (`toolLimitOf`, 150 on Chat Completions for servers we don't know), the rest behind `find_tools`. A provider that refuses a request for its tool count sets a lower cap that the turn retries with once. That cap is kept in the process for six hours per credential and model (an endpoint's model names its credential), so the next runs list within it from their first turn. The run's details say "at most N per request, shown N of M" with a link to the agent's Access, and a refusal that survives the retry fails with its own line (`run.provider_too_many_tools`) and a Choose tools fix.
