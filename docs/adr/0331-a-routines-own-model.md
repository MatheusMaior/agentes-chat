# 0331. A routine can think with a model of its own

- Status: Accepted
- Date: 2026-12-23
- Extends [0053](0053-routines-unattended-work.md): the firing's brief carries the routine's model.

## Context

A routine's run thought with its agent's model. An agent people talk to usually has a strong one, and its hourly
check then costs as much per run as a hard conversation. Changing the agent's model to save on the check makes every
conversation worse. A second agent on a lighter model loses the first one's memory, access and place in the team.

Routine scripts (ADR 0317) remove the model from a firing whose steps never change. Most routines still need judgment
in each firing, so for them the price of the model is the price of the routine.

We measured three models on the behavior evaluation's routine cases (`packages/engine/eval/behavior/`), 37 runs each.
The cases are made up and their context is far smaller than a real workspace's.

| Model | Right to speak or stay silent | Runs with a wrong or missing fact | Cost per run |
| --- | --- | --- | --- |
| Opus 5.6 | 37 of 37 | 3 | US$ 0.12 |
| Sonnet 5.5 | 37 of 37 | 1 | US$ 0.058 |
| Haiku 5.5 | 36 of 37 | 7 | US$ 0.003 |

Haiku got a morning summary of several sources wrong 4 times in 4, and was right on simple checks. So a lighter model
is a choice per routine, and no model fits all of them.

## Decision

1. `routines.model` holds the model with the brain it was picked for (`{ brain, model }`). Null means the agent's
   model, and stays the default for every routine.
2. A routine picks among what its agent's AI already offers: the same brain, computer, account or key, and `auto`. It
   never changes who pays or where the work runs. An agent on an API key gets the models that key calls.
3. The firing's brief carries the model, so a run in progress keeps the one it started with. Only that background run
   uses it. The agent's conversations, and what it does there after a routine reports, keep the agent's model.
4. The choice stops counting, without an error, when it no longer means anything: the agent moved to another brain, or
   its key can't call that model. The run then uses the agent's model, and the apps show the agent's. Moving the
   routine to another agent clears it.
5. A fixed model keeps the agent's effort. `auto` picks the effort too, as it does for an agent.
6. The right hand thinks with each person's own AI (ADR 0137), so its routine's model is applied after that AI is
   known.
7. Whoever may change the routine picks the model on the routine's page, on the web and the phone, or by asking an
   agent in the chat. A widget's routine takes one too, on its page. Anyone else reads it only while the routine has
   one of its own.
8. An agent may suggest a model and never picks one. `create_routine` and `update_routine` take `model`, a name among
   what the routine's agent's AI offers, only for the person who asked and who may change that routine. A name the AI
   doesn't have, or one that means several models, is answered with the list. `"agent"` goes back to the agent's own
   model. The change shows under the reply, and the routine's name there opens the routine.
9. When a routine is made without a model, the tool's answer names the agent's model and the lighter ones, each with
   its price per token against the agent's (four parts input, one part output, as a run reads far more than it
   writes). One under a fifth of that price is offered only for watching one thing. The agent then asks the person
   once, if the job is simple or runs many times a day. There is no suggestion when the agent is on `auto`, when a
   price isn't known, or between two agents, where nobody picks on a card and the agent would decide by itself.
   `list_routines` with an `id` shows the same list later.
10. The question never costs the rest of the work. Its card ends the turn, so the tool's answer tells the agent to do
    everything else first (one card for all the routines it made) and to say what it did in the reply after the card:
    what an agent writes before a call is narration and isn't in the message. The card's own answer (`ask_choices`)
    says the same to any agent that did something before it asked.

Nothing picks a lighter model by itself: a cheaper run that reports a wrong fact costs more than it saves, and the
person who reads the reports is the one who can tell. The routine is made first and asked about after, so nobody has
to answer about models to get a routine.

## Consequences

- A routine that runs on the hour can cost half as much on Sonnet with the same decisions, and much less on Haiku when
  it only watches one thing.
- The migration adds one nullable column. An older server ignores it.
- The list of models is read when the routine's page opens (`GET …/routines/{id}/model`), only by who may change it.
