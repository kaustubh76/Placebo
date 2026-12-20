# Speed benchmark: Fireworks Ultra-fast vs standard serving (pre-registered)

This file fixes the benchmark's method before any benchmark number exists. It was written and committed first. Every run is published, whatever it shows.

## Question

PLACEBO cannot judge a strategy until an AI has written up to 128 look-alike strategies, so this benchmark asks how long that step takes on Fireworks **Ultra-fast** serving. It compares that with the **same model** on Fireworks **standard** serving.

## The two lanes

| Lane | Fireworks model id |
|---|---|
| Ultra-fast | `accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast` |
| Standard | `accounts/fireworks/models/deepseek-v4p1-flash-1214` |

Both lanes run the same weights, DeepSeek V4.1 Flash (1214), so only the serving differs. A probe before this file was written confirmed that each id is served as `deepseek-v4p1-flash-1214-ultrafast` and `deepseek-v4p1-flash-1214` respectively. Every call records its served model id.

## Workload

- **Strategy:** the production look-alike prompt for the library's EMA 20/100 crossover (BTCUSDT, 4h): `prompts.SIBLINGS_SYSTEM` plus `prompts.siblings_user(candidate, manifest, i)` for i = 1…128.
  - Prompt i is identical in both lanes.
  - Each prompt is about 5.5k tokens.
- **Request settings:**
  - `max_tokens` 1600;
  - temperature 1.0;
  - the strict sibling JSON schema as `response_format`;
  - `reasoning_effort: "none"`;
  - streaming on.
  - These are the production settings.
- **Concurrency:** 64 requests in flight, the production default `PLACEBO_CONCURRENCY`. All 128 are queued at t = 0, and a request starts as soon as a slot frees.
- **Completion:** every call is waited for, with no straggler cut. This differs from production on purpose, so the slowest call is measured too.

## Repeats and order

There are 3 repeats per lane, run one at a time in the order **U, S, S, U, U, S**, with 5 s between runs. The alternating order spreads any drift over time across both lanes.

## Metrics

- **Headline:** the median, across the 3 repeats, of the **wall time for the 128-call phase**. That is the time from the first request to the last answer: how long the look-alike step takes.
- **Secondary:**
  - time until 90% of calls have answered (production cuts stragglers after this point);
  - median time to first token;
  - median per-stream generation speed, which is output tokens ÷ (total − first token);
  - total output tokens and aggregate tokens/s;
  - errors per lane.

## Rules

- **No retries.** An error (a 429, a 5xx, a timeout) is counted and shown, never re-sent. An errored call counts as answered at the moment its error returned.
- **No tuning after the fact.** The workload, lanes, concurrency, repeats and metrics above are not changed after results are seen. Any later change would be a new, separately labelled benchmark.
- **The client** is described only as *a laptop on home broadband*. Network time from the client is in both lanes.
- **Raw data:** every call's record is committed in `bench/speed-benchmark.json`: lane, repeat, index, start, first token, total, tokens, cached tokens, served model, status, error. The site and the README read their numbers from that file.

## What this does not claim

The comparison is one model, one workload, one day and one client. Standard serving is shared serverless capacity, so its speed varies with load. The live race on `/speed` lets anyone measure it again.

## Outcome of the run (added after it ran, 20 Dec 2026)

This section was written after the results, and nothing above it changed.

- **The run:** started 11:14:24 UTC and finished 11:15:08 UTC, in the registered order U, S, S, U, U, S.
- **What stopped it:** the account's Fireworks Nexus plan has a rolling 5-hour usage cap. It was reached
  during the first standard run. From then on Fireworks refused calls with `usage_limit_reached`: 530 of
  the 768 calls.

| Run | Answered | Refused (plan cap) |
|---|---|---|
| Ultra-fast 1 | 128 / 128 | 0 |
| Standard 1 | 97 / 128 | 31 |
| Standard 2 | 13 / 128 | 115 |
| Ultra-fast 2 | 0 / 128 | 128 |
| Ultra-fast 3 | 0 / 128 | 128 |
| Standard 3 | 0 / 128 | 128 |

- **The headline was not measured.** No standard run, and only one Ultra-fast run, answered all 128
  calls, so the registered headline (the median over three runs per lane of the time to the last
  answer) does not exist. No time-to-finish ratio is claimed from this benchmark.
- **What was measured**, over every answered call:

  | Lane | Answered calls | Writing speed, median | First token, median |
  |---|---|---|---|
  | Ultra-fast | 128 | 1,877 tok/s | 1.37 s |
  | Standard | 110 | 488 tok/s | 1.71 s |

  The single complete Ultra-fast run took 4.0 s from the first request to the last answer.
- **Why it was not re-run:** the same key serves the public site's trials, so a re-run could cut the
  site off for hours. The project owner chose not to spend more of the cap.
- **What replaces the headline:**
  - the live race on `/speed`, which measures both servings on demand;
  - the run log of real trials, where the router served 173 look-alike calls on standard serving
    (434 tok/s against Ultra-fast's 1,296 tok/s over 6,046 calls).
- **A few bursts:** a few calls in both lanes delivered the whole answer in one network burst, so their
  writing time is near zero and their speed reads in the tens of thousands of tok/s. They are kept, as
  registered. Medians are robust to them, and the plots draw them at the axis edge.
