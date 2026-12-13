# Evaluation

`run_eval.py` scores `POST /v1/check` on a JSONL file with one example per line:

```json
{ "input": "He have two brothers.", "expected_corrected": "He has two brothers." }
```

An example whose `expected_corrected` equals its `input` is a correct sentence. Those
measure false positives, so keep some in every data set.

## Running it

The stack must be up (`docker compose up -d`).

```sh
pnpm eval                          # the 30 seed examples
pnpm eval --verbose                # also lists every missed and wrong edit
pnpm eval --source rules           # score only the rule suggestions (or: llm)
pnpm eval --data my.jsonl --api http://localhost:8000 --language en-GB
```

The script uses the standard library only, so `python3 eval/run_eval.py` works as well
(Python 3.12 or newer).

Example output:

```
30 examples from eval/data/seed.jsonl
API http://localhost:8000 (LLM pass off: no key), source: all

   TP    FP    FN   precision  recall    F0.5
   22     4     7       0.846   0.759   0.827

Suggestions used: 26 (rules 26)
Sentences corrected exactly as expected: 24 of 30
Correct sentences left untouched: 6 of 6
```

## Method

For each example:

1. Ask the API for suggestions and apply all of them to the input. Offsets are UTF-16, as
   in the API contract. A suggestion whose offsets do not hold its `original`, or that
   overlaps another, is skipped and reported in a warning, since either would be an API
   bug.
2. Split the input, the expected text and the output into words and punctuation marks.
3. Take the word-level edits from input to expected (gold) and from input to output
   (system). A run of n changed words replaced by n words counts as n separate edits.
4. A system edit that is also a gold edit is a true positive. Any other system edit is a
   false positive. A gold edit the system did not make is a false negative.

Counts are summed over all examples, then:

```
precision = TP / (TP + FP)
recall    = TP / (TP + FN)
F0.5      = 1.25 * precision * recall / (0.25 * precision + recall)
```

F0.5 weighs precision twice as much as recall, which matches the product's priority: a
wrong underline costs more than a missed one.

## What to keep in mind

- A wrong fix counts twice, as a false positive and as a miss. `Their` to `There`, when
  `They're` was expected, is one of each.
- There is one reference per sentence. A different but valid correction is scored as
  wrong. Write examples that have one natural fix.
- Edits come from a plain word diff, not from ERRANT's linguistic alignment, and there is
  no breakdown by error type.
- Whitespace changes are not scored.
- The API caches check results for 24 hours, so a second run is answered from Redis. The
  cache key includes the prompt and pipeline versions, so a prompt change is not hidden
  by the cache. To be sure, set `CACHE_ENABLED=false`.
- If the LLM pass is on but times out, the API falls back to rules and the scores are
  rules-only. The report counts suggestions by source, and prints a note when the LLM is
  on but contributed none.

The seed set (`data/seed.jsonl`) has 24 sentences with common errors and 6 correct ones.
It is a smoke test for regressions. For benchmark numbers, see "Running the standard
benchmarks" in the top-level README.
