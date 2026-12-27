# 0293. Video generation through the Model Gateway

- Status: Proposed
- Date: 2026-12-09
- Amends: 0012 (a usage kind `video`), 0197 (a picture model with no resolution field)
- Code: `packages/providers/src/videos.ts` (`VIDEO_CATALOG`, `VideoRequest`, `VideoCheck`, costs) and each adapter's
  `startVideo`/`checkVideo` (`gemini.ts`, `openrouter.ts`, the fake in `fake.ts`), engine `gateway.ts`
  (`startVideo`, `checkVideo`, `settleVideo`, `availableVideoModels`), `packages/engine/src/videos.ts` (the request,
  the `video.check` job, the posted clip, the agent's notice), the `generate_video` tool in `live/tools.ts`, table
  `video_requests`; migration adding `usage_kind` `video`

## Context

People ask agents for short videos: an ad, a product shot, a scene, a picture brought to life. Agents can make
pictures through the gateway (ADR 0197), but a clip could only come from a computer brain's own tools, unpriced and
outside the workspace's budget. Video models answer in minutes, not seconds: a tool call can't wait for one, and a
run shouldn't stay open while the provider works.

## Decision

**One catalog of video models, apart from the chat and picture models.** `VIDEO_CATALOG` lists each model with its
provider, the lengths it makes (seconds), its aspect ratios and resolutions, whether its sound can be turned off,
whether it starts and ends on a picture, and its price per second at each resolution (with and without sound),
checked against each maker's price page on the date it records. It never enters `MODEL_CATALOG` or
`IMAGE_CATALOG`. The first model a workspace has a key for is its default.

- Google's Gemini Omni Flash through the Gemini API's Interactions endpoint, as a background interaction (`background`
  and `store`), asked after with `GET …/interactions/{id}` and deleted once read. Veo is no longer served by the
  Gemini API, so it isn't offered there.
- OpenRouter's video models (Veo 3.1 and Veo 3.1 Fast, Gemini Omni Flash, Seedance 2.0, Grok Imagine Video, Wan)
  through `/api/v1/videos`: a job id, its status, then the clip from its content address. OpenRouter reports what a
  clip cost; that figure is recorded when the model reports it, the catalog's price otherwise.
- Lengths up to 15 s and resolutions up to 1080p: a longer or sharper clip doesn't fit a Drive file (50 MB). A longer
  piece is several clips, one a scene, kept alike by starting each on a picture, and joined on a computer.

**The provider's job is ours to follow, not the run's.** `generate_video` checks what was asked against the model
(the nearest length, shape and resolution it makes, said back to the agent), reads the pictures to start and end on
as files the agent may read, keeps the request in `video_requests`, and asks the gateway to start it. The gateway
does what it does for every call (the workspace's standing, the person's monthly limit, the agent's budget) and
reserves the clip's worst case for 45 minutes instead of the usual reservation's life, since the clip is paid for
when it is made. The tool answers at once: the clip is on its way, posted by itself, and the agent should neither
wait for it nor check on it. An agent may have four clips in the making at once.

**The `video.check` job** asks the provider after the request, sooner at first and then every 15 to 30 seconds, until
it ends or has been working for 30 minutes:

- Made: the clip becomes a video file in the Drive where the run posts (the same place as the run's own files), its
  cost is settled as usage of kind `video` against the reservation, and, in one transaction guarded on the request
  still working, it is posted in the run's conversation as the agent's message (its `caption`, the file as the
  message's card with its name, type, size and shape, so the apps draw the player at once). When the agent said what
  it would do with the clip (`follow_up`), it is woken with a notice saying so.
- Failed (refused, the provider's own error, too long, too large): the reservation is released, the request marked
  failed with the provider's words, and the agent is woken with why and what can be done, in the same causes as
  pictures' (ADR 0197): no key, no credit, a key refused, a model not available to that key, a refusal of the prompt
  or the clip.
- A provider that can't be reached is asked again later; one that refuses the job for good ends it.

The notice (`video_result`) is only for the agent: people see the clip, and what went wrong in the agent's words.
Running the job twice changes nothing: the file, the usage row and the message are each written once.

**The content address is trusted only on OpenRouter's own host.** A completed OpenRouter job lists where its clip
is; the key goes only to an https address on `openrouter.ai`, and the clip comes from the documented content
endpoint otherwise.

**A picture model with no resolution field.** Meta's Muse Image on OpenRouter takes no resolution, so its catalog
entry says so (`noSize`) and the gateway sends none. It is in the picture catalog for agents to pick, not the
default.

## Consequences

- A workspace with a Gemini or OpenRouter key has `generate_video`; one without is never offered it. The tool is in
  the Drive's write scope (`drive:write`), like `generate_image`.
- Videos show in the workspace's and the agent's usage as their own kind.
- Clips on a canvas, and a board of scenes to arrange and join, are left for later: today a clip is a file in the
  conversation and the Drive.

## Amendment 2026-12-26. A rejected default Gemini key

When a request leaves the model open and Gemini definitively rejects authentication before accepting the job,
the engine can submit the same Gemini Omni Flash clip once through OpenRouter if the workspace has it connected,
with a key of its own: the server's OpenRouter key (`PLATFORM_OPENROUTER_API_KEY`) doesn't count. This sends the
prompt and any frames to that provider and uses its billing. Both routes have the same catalog price and support
the same clip settings. The first attempt stays recorded as failed with its reservation released. The second goes
through all the usual access and budget checks and uses its own request and job.

Naming a model pins the route. A content refusal, a timeout or a failure after acceptance never triggers this
switch. Without a usable generator, an agent with a computer can still render an animation locally when that
meets the request.
