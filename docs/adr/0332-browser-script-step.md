# 0332. A browser plan can run a script of the same moves, in our interpreter

- Status: Accepted
- Date: 2026-12-23
- Amends [0054](0054-fast-browser.md) §4 (a plan's steps gain `script`)
- Builds on [0040](0040-agent-browser.md) (the agent browser), [0317](0317-routine-scripts.md) (the QuickJS interpreter
  inside the server) and [0117](0117-injection-hardening.md) (what may leave in an address)
- Code: `packages/engine/src/screen/script.ts` (`runPageScript`), `scriptStep` in `screen/plan.ts`,
  `browser/page-read.ts` (the one reader), `screen/costly.ts` (which controls cost)

## Context

A plan (ADR 0054) saves the agent's model a turn for every step it can write ahead. It can't write ahead what it must
repeat until something happens: the next slide until there is none, each page of a list, the same thing on ten posts.
Those tasks still cost a model turn per handful of moves, and each turn reads the whole conversation again. Reading
three carousels took Codex nine turns and close to a minute, most of it the model deciding to press Next again.

Agents elsewhere write a loop in JavaScript for this and run it in the page. That is fast, and it opens a door ours
keeps shut: code in the page can send what it reads anywhere with one `fetch`, reads cookies, storage and typed
passwords, and presses any button without the plan's checks.

## Decision

### 1. A step whose code has only the plan's moves

`browser_do` takes a step `script` with `code`: the body of an async JavaScript function. It runs in the interpreter
routine scripts use, inside the server, never in the page. It has no DOM, network, timers or tools. All it has is
`page`:

- `open(url)`, `click(name, nth?)`, `press(key)`, `scroll(pixels)`, `wait(ms)`, `waitFor(css)`;
- `text(css?)`, `all(css)` and `url()`.

Every move is one of the plan's own steps, so it finds, waits, settles, accepts a cookie banner and shows in the
chat's trail as the step does. `click` answers false when no control has that name or it is switched off, which is
how a loop ends. `text` answers null when nothing matches. What the script returns goes to the agent whole, up to
40,000 characters.

It needs nothing new of a connected computer: the moves are commands every runner already takes.

### 2. A script looks and moves; anything that counts is a step of its own

- **It never types, and never sends, pays, deletes or confirms.** A control whose words, or whose dialog's words, say
  it costs is refused, then the judge is asked the question it is asked for a target in words, once per control in a
  script. Without a calibrated judge the words alone decide. A control with no name is refused.
- **Keys** are the arrows, PageUp, PageDown, Home, End, Tab and Escape. Enter, Space and letters act on whatever has
  the focus.
- **Reading** is one fixed function of ours, run in the page. It never returns what is typed in a field, and reads
  nothing while the page holds a typed password or one-time code.
- **Every address it opens passes the checks `open` passes** (what may leave in an address, meetings, the allowed
  sites). All the script is told is recorded before it gets it: what it reads, the address a page ended at, the
  words of an error. So an address built from any of it is refused within the same script.
- **A person who takes the browser ends it** at its next move, even when the script catches the error.
- **What it returns, logs or fails with** goes inside the untrusted `page_content` block. The summary outside has only
  counts.

A confidential conversation refuses it with the rest of the browser (ADR 0190). The desktop has no `script`.

### 3. Limits

300 moves, 10 s for one wait, 40,000 characters returned and 16,000 of code, with the interpreter's own 120 s in all
and one second of computing. A script that fails stops the plan, says the line, and says what it had already done.

No script starts once its plan has run 120 s: the agent is told to send it in a new call. Codex waits 300 s for a call,
and past that its agent would go on while the script still moved the page.

### 4. The agent has to know what `page` is

An agent whose browser tools aren't loaded ahead (no judge, or the judge didn't expect them) finds `browser_do` with
`find_tools`, which cut every schema at 1,500 characters. The last field of a step, `code`, was gone, and the agent
spent five calls on finding out what `page` has. So:

- `find_tools` shows its best match whole (its description to 3,000 characters, its input to 9,000), the others cut as
  before with a line that says how to see the rest, and a tool the query names in full comes first. The input a refused
  call is shown is whole too. Fifteen more tools had lost fields to the cut.
- A script that reaches for `document`, `fetch` or a move `page` lacks is told everything `page` has.
- A selector given to `click` is refused as one. A name that no control ever had is listed with the result, since the
  `false` alone looks like the end of a list.

### Rejected

- **The agent's JavaScript in the page.** The outbound check can't see a `fetch`, an image's address or a form it
  submits, and a page's own words could write the code. In the measurement below it was no faster.
- **A `repeat` step** ("click Next until it is gone"). It covers carousels and not the list whose every row opens a
  page, and each new case would be one more field for every model to learn.

## Measured (2026-12-23)

The task: read three carousels on a local site (19 slides, 22 facts to bring back). Codex with `gpt-6.2-sol` at low
effort and real Chrome.

In the app, asked in a direct message, on a server with no judge, a new agent for every run:

| | Time | Tool calls | Input tokens | Facts |
| --- | --- | --- | --- | --- |
| Before | 96 s, 81 s | 26, 26 | 1.12M | 22 and 22 of 22 |
| Script step alone | 80 s, 81 s | 11, 12 | 0.57M | 21 and 22 of 22 |
| With §4 | 52 s, 49 s | 3, 3 | 0.21M | 22 and 22 of 22 |

On a bench where all 153 tools are listed whole, the judge simulated at 250 ms a question, medians of three runs:

| | Time | Model turns | Input tokens | Facts |
| --- | --- | --- | --- | --- |
| Before | 58.9 s | 9 | 487k | 17 to 22 of 22 |
| JavaScript in the page (rejected) | 47.9 s | 3 | 159k | 22 of 22 |
| This decision | 38.0 s | 3 | 162k | 22 of 22 |

What a script refuses doesn't stop an agent. Asked to find an order across four pages, confirm it and leave a note, the
same agent read the pages in a script and did the rest in steps, once in a direct message and once as a routine. It
asked nobody.

Runs of one version vary by 10 to 15 seconds, so the difference between the bench's last two rows says nothing. One
click costs about 0.4 s, 0.3 s of it the page settling.

## Consequences

- Work that repeats takes one or two turns of the model, whatever its length.
- Three runs of one kind of task on made-up pages say little about a site that fights automation or loads as it
  scrolls. There the script stops with its error and the agent goes on in steps, as before.
- The description of `browser_do` grows by about a thousand characters in every prompt that lists it, and an answer of
  `find_tools` by up to 9,000, once.
- A control with an unusual name that the judge finds costly stops a script that was harmless. The agent clicks it in
  a step.
