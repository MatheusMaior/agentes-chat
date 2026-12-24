# 0330. A routine script is judged by its result, and a right handover counts

- Status: Accepted
- Date: 2026-12-23
- Supersedes part of [0317](0317-routine-scripts.md) §3, §4 and §6: what an agent's own computer work, a handover,
  a widget's note in other words and a number that moved do to a script's proof.
- Supersedes part of [0325](0325-routine-script-validation.md): the early repair is no longer a widget's alone.

## Context

A script goes active after three firings beside its agent that came to the same. On an hourly widget, the script read
both of its sources in three seconds and worked out its data. The agent then did the same firing and ran one command
on its computer along the way. Every call of a computer's own tools counted as an action the script had missed, so the
script was retired and its data were never compared with the agent's. An agent on a computer runs such commands (the
date, a sum, a page read with curl) as a matter of course, so its routines could hardly get a script through the
proof.

Three other rules ended good scripts for the wrong reason:

- A handover proved nothing, and three in a row retired the script. A script that stays silent when nothing changed
  and hands the agent the rest was the one shape its proof punished, and it is the shape that suits a routine whose
  news needs judgment.
- A widget's note had to have the agent's exact words, which an agent changes from one update to the next.
- One number apart retired the script, though the two read their sources minutes apart: the agent's turn waits for
  its computer.

The alternative weighed was a second kind of script, a mixed one with fixed steps for a model in the middle. It
would need its own steps, limits, screens and proof. A script that hands over already is the mixed form: its
handover goes to the same run, with what it read.

## Decision

### 1. The agent's own computer

What a run did beside a script is one of three things (`firingWork`):

- **It acted**: a write, an approval, or a gateway call of unknown effect. A script that did the firing itself missed
  it, and is retired as before.
- **It used its computer** in a way that may have left something behind. That proves nothing against the script. The
  results are compared: a difference counts as any other, a match gives no verdict and adds to the three inconclusive
  firings that end a proof.
- **Neither.** Calls of the computer's own tools that left nothing behind are marked as they are recorded
  (`leavesNothing` in `command-policy.ts`): reading a page or a file, a GET, the date, a calculator, inline code that
  only computes. The results are compared as usual.

`leavesNothing` only describes a call that already ran. It never allows one, and answers no for whatever it can't
follow.

### 2. Handovers

In shadow and at a recheck a handover agrees when the firing shows that the agent was needed: it acted, or it
reported on a routine that may stay silent. On a routine that reports every time, or for a widget, a report alone
shows nothing, and gives no verdict as before.

Handovers count toward the three agreements, but the firing that promotes a script is one it did itself. A script
that has only handed over for 14 days is retired (`failing`), which leaves room for a better one. The question and
the tool say that a script need not do every firing.

### 3. Notes and numbers

A widget's note that says the same in other words agrees, by the comparison two reports already get: code first, then
the judge at 0.8. It is asked only when nothing but the note's wording sets the two updates apart, in the trial too.
Every other text still has to match.

Where numbers alone differ, those inside a text included, the first difference no longer retires the script. Its
agreements start over, and three inconclusive or different firings in a row retire it. A recheck follows the same
limit.

### 4. The early repair

The single early repair of 0325 is offered for a conversation's routine too, with a fixed hint for a report that
said something else, a wrong silence and an action the script didn't hand over. A widget whose agent acts on every
update gets none: no other script would end that.

A script retired for its agent's computer work under the old rule was never compared. It may be offered again even
when an earlier version failed in the last 14 days, and the hint says that nothing was found wrong with it.

## Consequences

What decides a script is what people would see of it. The proof still fails closed: work
of unknown effect is never evidence for a script, an action it missed retires it, and only the agent publishes
until then.

A script that hands over at the right times can go active and spare its agent the quiet firings. Those are the ones
that bring nobody anything. The firings it hands over cost a whole agent run, as before.

A widget's proof may ask the judge one question a firing. A script whose number is wrong now lives up to three
firings instead of one, beside an agent that still does every update.

No migration: the calls' mark, the verdict and the mismatch are fields of JSON records that already exist, and no
word was added to the operator API's lists. A computer's calls recorded by an older worker have no mark and count as
work of unknown effect.
