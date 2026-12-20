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
