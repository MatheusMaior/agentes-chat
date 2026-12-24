# 0325. Recover a routine script after a failed read or widget comparison

- Status: Proposed
- Date: 2026-12-21
- Supersedes part of [0317](0317-routine-scripts.md) §3 for failed reads in shadow and early widget repairs.
- Extends [0056](0056-operator-api-and-external-provisioning.md) with script progress and result codes.
- Superseded in part by [0330](0330-routine-scripts-judged-by-result.md): the early repair is a conversation's too, and
  a script that was never compared may be offered again.

## Context

A script could pass its trial, then lose its first comparison because a source was unavailable.
One failed read retired it. The invitation that produced the script also kept the agent from writing
another for 14 days. On an hourly widget the failed comparison soon disappeared from the five most
recent firings. The operator could see that the run tried a script without seeing how it ended.

## Decision

When the host observes a failed read and the script ends with a tool error or exception in shadow,
the agent does the firing. The script keeps its cursor and prior agreements. The next scheduled
firing tries it again. The existing limit of three consecutive failures or inconclusive comparisons
applies. A confirmed agreement clears the streak. Skipping a read, returning invalid data, breaking
a limit or disagreeing with the agent still ends the proof immediately.

An invited widget script that never became active can get one early repair. After 24 hours, during
the original invitation's 14-day hold, a scheduled update can offer the tool again if the last
completed shadow run records a data mismatch, a read failure, an exception, invalid data or an invalid
ending. Check the same agent, widget fingerprint, eligibility and schedule. A prior version retired
within 14 days before this version was saved rules out another early repair. Undo and all normal
permission checks still apply.

The offer reserves the failed proof with an atomic update to `routine_runs.script.repairRunId`.
Only that firing may use the reservation. After the agent produces its own update, the question gives
a fixed hint about what failed. It carries no previous code, field paths, values or error text.
Older comparisons without a mismatch category get a generic hint. A replacement must pass a new
trial and earn three independent agreements. Only the agent publishes during validation.

The operator's routine list shows the latest version's status, counters, retirement reason and the
agent runs that proposed and last attempted it. The trace reads the settled comparison from the
routine run by workspace, run, version and mode. The step's `code` identifies the phase and result,
such as `script.trial.differs` or `script.shadow.widget_number`. Each part comes from a fixed list.

## Consequences

Recovery adds no job or immediate retry. A bad source can cost two more scheduled script attempts.
The early offer can cost one additional question with the existing turn and trial limits. A declined
or interrupted offer consumes the reservation. The ordinary invitation policy continues to apply.
The extra fields in the existing JSON record are optional. Historical comparisons cannot recover
details that were never recorded.
