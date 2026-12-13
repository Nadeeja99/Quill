# Quill

A writing assistant in two parts: a browser extension that underlines spelling and grammar
problems in the text fields of any page and rewrites text in a chosen tone, and the API
behind it, which combines LanguageTool (rules) with an LLM pass.

It is an MVP. What works, what has only been tested against stubs, and what is missing is
listed under [Known limitations](#known-limitations).

## What it does

- Underlines problems as you type in a `<textarea>`, a text `<input>` or a
  `contenteditable` editor: red for spelling and grammar, blue for clarity and style.
- Hovering an underline opens a card with the explanation, a button that applies the fix,
  "Ignore" and "Add to dictionary".
- A badge in the corner of the field shows the number of suggestions. It opens a panel
  with the list, the detected tone, and "Rewrite as…" (formal, friendly, confident,
  concise, diplomatic, persuasive) with a diff preview before anything is replaced.
- The popup has an on/off switch, a switch for the current site, the API address and the
  personal dictionary.

## Architecture

```mermaid
flowchart LR
  subgraph browser["Browser"]
    page["Web page<br/>textarea, input, contenteditable"]
    content["Content script<br/>field detection, debounce,<br/>Shadow DOM overlay"]
    worker["Background service worker<br/>every network call"]
    popup["Popup<br/>settings"]
    storage[("chrome.storage.sync")]
  end
  subgraph stack["docker compose"]
    api["FastAPI<br/>/v1/check, /v1/tone/detect, /v1/rewrite"]
    lt["LanguageTool"]
    redis[("Redis<br/>cache, rate limit")]
  end
  llm["Gemini API"]

  page <--> content
  content <-->|"one port per request"| worker
  popup --> storage
  storage --> content
  storage --> worker
  worker -->|"HTTP, X-Client-Id"| api
  api --> lt
  api --> redis
  api --> llm
```

One check, from a pause in typing to the underline:

```mermaid
sequenceDiagram
  participant C as Content script
  participant W as Service worker
  participant A as API
  participant L as LanguageTool
  participant G as LLM
  participant R as Redis

  C->>W: changed paragraphs (700 ms after the last key)
  W->>A: POST /v1/check
  A->>R: get sha256(text, language, pipeline version)
  alt cached
    R-->>A: suggestions
  else not cached
    par
      A->>L: rules check
      L-->>A: matches with offsets
    and
      A->>G: fast model, JSON only
      G-->>A: quotes with context
    end
    A->>A: validate LLM items, merge with rules
    A->>R: set, TTL 24 h
  end
  A-->>W: suggestions (UTF-16 offsets)
  W-->>C: suggestions
  C->>C: draw underlines in the overlay
```

If the user types again before the answer arrives, the content script closes the port and
the service worker aborts the request.

### How a check is decided

Precision comes before recall: a wrong underline costs more trust than a missed one.

1. **Rules.** LanguageTool runs first and its matches are mapped to suggestions.
2. **LLM pass.** The fast model returns JSON only. It never supplies offsets. Each item
   quotes the exact text to replace, with the sentence around it.
3. **Validation, on the server.** An LLM item is dropped unless its quote is found exactly
   once in the text (as whole words), its confidence is at least 0.7, it really changes
   something, and it leaves numbers, URLs, e-mail addresses and @mentions alone. The
   server computes the offsets.
4. **Merge.** Where a rule suggestion and an LLM suggestion overlap, the rule wins, unless
   the LLM suggestion fully contains it and has higher confidence. Duplicates are removed.
   Suggestions in a response never overlap.
5. **Cache.** The result is stored in Redis for 24 hours under a sha256 of the text,
   language and pipeline version. A result is not cached when the LLM call failed.

When the LLM fails or times out, the check returns the rules result alone. With no
`LLM_API_KEY`, the LLM pass is skipped.

Offsets in the API are UTF-16 code units, which is how JavaScript indexes strings. The
API converts from Python's code points, so emoji and scripts such as Sinhala keep their
positions.

### Rewrites

There is one prompt template per tone, each with two examples and the same hard rules:
keep the meaning, names, numbers, dates, URLs and line breaks, and add no facts. The
server checks the answer too, and rejects a rewrite that is empty, far longer than the
original, has a different number of lines, or changed a number, URL, e-mail address or
@mention. Rewrites are not cached.

## Requirements

| Tool           | Version                                                            |
| -------------- | ------------------------------------------------------------------ |
| Docker         | with Compose v2                                                    |
| Node.js        | 22.13 or newer                                                     |
| pnpm           | 12                                                                 |
| uv             | for API development and the eval                                   |
| Chrome         | for the extension (Edge and Firefox builds exist, see limitations) |
| Gemini API key | optional; without one the checks are rules-only                    |

## Setup

```sh
cp .env.example .env        # add LLM_API_KEY here, or leave it empty for rules-only
docker compose up -d        # API on :8000, LanguageTool on :8010, Redis on :6380
curl http://localhost:8000/health
```

LanguageTool needs up to a minute on its first start. Until it is ready, `/health` answers
with `"languagetool": false`.

```sh
pnpm install
pnpm build                  # writes apps/extension/.output/chrome-mv3
```

### Load the unpacked extension

1. Open `chrome://extensions`.
2. Switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose `apps/extension/.output/chrome-mv3`.
4. Run `pnpm test-page` and open <http://127.0.0.1:4173/test-page.html>, or use any page
   with a text field. Type `I saw teh cat` and wait a second.

After `pnpm build`, click the reload arrow on the Quill card in `chrome://extensions`, and
reload the pages that were already open.

Other browsers:

- Edge: `pnpm build:edge`, then load `apps/extension/.output/edge-mv3` at
  `edge://extensions`.
- Firefox: `pnpm build:firefox`, then at `about:debugging#/runtime/this-firefox` choose
  **Load Temporary Add-on** and pick `apps/extension/.output/firefox-mv2/manifest.json`.

`pnpm dev` starts WXT in development mode, with a browser that reloads the extension on
every change.

## Configuration

The API reads `.env` when it starts. After a change, run `docker compose up -d api`.

| Variable                      | Default              | Meaning                                                              |
| ----------------------------- | -------------------- | -------------------------------------------------------------------- |
| `LLM_PROVIDER`                | `gemini`             | The only provider so far. Others plug in behind `LLMProvider`.       |
| `LLM_API_KEY`                 | empty                | Empty means rules-only.                                              |
| `LLM_MODEL_FAST`              | `gemini-3.8-flash`   | Used for checks and tone detection.                                  |
| `LLM_MODEL_REWRITE`           | `gemini-4-carbon`    | Used for rewrites. Falls back to the fast model when empty.          |
| `LLM_TIMEOUT_SECONDS`         | `8`                  | Time the LLM pass of one check may take.                             |
| `LLM_REWRITE_TIMEOUT_SECONDS` | `30`                 | Time one rewrite may take.                                           |
| `LLM_THINKING_LEVEL`          | empty                | `minimal`, `low`, `medium` or `high`. Empty keeps the model default. |
| `CACHE_ENABLED`               | `true`               | `false` stores nothing in Redis.                                     |
| `CACHE_TTL_SECONDS`           | `86400`              |                                                                      |
| `RATE_LIMIT_PER_MINUTE`       | `120`                | Per client across `/v1/*`. `0` switches it off.                      |
| `MAX_TEXT_CHARS`              | `20000`              | Longer requests get a 413.                                           |
| `CORS_ALLOW_ORIGINS`          | empty                | Comma-separated exact origins.                                       |
| `CORS_ALLOW_ORIGIN_REGEX`     | any extension origin | Tighten to your extension ID outside development.                    |

The key is read from the environment only. It is never logged and never sent to the
extension.

In the extension, the popup stores the API address (default `http://localhost:8000`). An
address other than localhost needs a host permission, which the popup asks for when you
save it.

## API

| Endpoint               | Body                  | Answer                                    |
| ---------------------- | --------------------- | ----------------------------------------- |
| `POST /v1/check`       | `{ text, language? }` | `{ suggestions: Suggestion[] }`           |
| `POST /v1/tone/detect` | `{ text }`            | `{ tones: [{ label, score }] }`           |
| `POST /v1/rewrite`     | `{ text, tone }`      | `{ rewritten, notes? }`                   |
| `GET /health`          |                       | status of LanguageTool, Redis and the LLM |

```ts
type Suggestion = {
  id: string;
  start: number; // UTF-16 offset, inclusive
  end: number; // UTF-16 offset, exclusive
  original: string;
  replacement: string;
  type: 'spelling' | 'grammar' | 'punctuation' | 'clarity' | 'style';
  explanation: string;
  confidence: number; // 0 to 1
  source: 'rules' | 'llm';
};
```

`language` is a code such as `en-GB`, or `auto`; the default is `en-US`. Tone labels are
formal, friendly, confident, unsure, blunt and neutral.

| Status | When                                                                           |
| ------ | ------------------------------------------------------------------------------ |
| 413    | The text is longer than `MAX_TEXT_CHARS`.                                      |
| 422    | The body does not match the schema (an unknown tone, for example).             |
| 429    | Too many requests from this client. `Retry-After` says when to retry.          |
| 502    | `/v1/rewrite`: the model's rewrite broke a hard rule and was discarded.        |
| 503    | LanguageTool is down (`/v1/check`), or the LLM is unavailable (tone, rewrite). |

With the stack running, the interactive reference is at <http://localhost:8000/docs>.
`packages/shared` holds TypeScript types generated from the same OpenAPI schema;
`pnpm gen:types` regenerates them after an API change.

## Privacy

- The extension never reads password fields (also after a "show password" toggle),
  inputs whose `autocomplete` is `cc-*`, `one-time-code`, `current-password` or
  `new-password`, or anything inside an element marked `data-quill-ignore`.
- It does nothing on sites in the disabled list, and nothing at all when switched off.
- The content script makes no network calls. Text goes to the service worker, and from
  there only to the API address in the settings.
- Only the paragraphs that changed are sent, not the whole field on every keystroke.
- The API never logs text. Log lines hold lengths, counts, latencies and status codes.
- With an LLM key set, checked text is sent to the LLM provider. Without one, text stays
  between the browser and your own stack.
- Cached check results hold the suggestions, which contain short snippets of the text,
  for the cache TTL. `CACHE_ENABLED=false` switches that off.

## Development

| Command                            | What it runs                                                     |
| ---------------------------------- | ---------------------------------------------------------------- |
| `pnpm check`                       | Everything below except the end-to-end tests                     |
| `pnpm lint`                        | ESLint and Prettier                                              |
| `pnpm typecheck`                   | `tsc` in strict mode                                             |
| `pnpm test`                        | vitest: offsets, DOM ranges, paragraph diffing, sessions, popup  |
| `pnpm api:lint`                    | ruff and mypy (strict)                                           |
| `pnpm api:test`                    | pytest: offsets, validation, merge, cache, rate limit, endpoints |
| `pnpm eval:lint`, `pnpm eval:test` | the same for the eval script                                     |
| `pnpm e2e`                         | Builds the extension and runs Playwright against a stub API      |
| `pnpm format`                      | Prettier, writing changes                                        |

The end-to-end tests load the built extension into Chromium. Install that browser once
with `pnpm --filter @quill/extension exec playwright install chromium`. They use a stub
API, so they need neither Docker nor a key.

To run the API outside Docker (LanguageTool and Redis still come from compose):

```sh
docker compose stop api     # frees port 8000
cd apps/api
uv run uvicorn quill_api.main:app --reload --port 8000
```

### Layout

```
apps/api/src/quill_api/
  routers/      health, check, tone, rewrite
  pipeline/     offsets, validate, merge, check, tone, rewrite
  services/     languagetool, cache, ratelimit, llm/ (provider interface, gemini)
  prompts/      check, tone_detect, rewrite/<tone>
apps/extension/
  entrypoints/  background.ts, content.ts, popup/
  src/detectors/  which fields to attach to, and which never to read
  src/editors/    text and geometry for textarea, input and contenteditable
  src/core/       session (debounce, paragraphs, offsets), controller, diff, assistant
  src/overlay/    Shadow DOM host, underlines, card, badge, panel
  src/api/        messages between content script and service worker, backend calls
  src/storage/    settings in chrome.storage.sync
  e2e/            Playwright tests, stub API, test page
packages/shared/  TypeScript types generated from the OpenAPI schema
eval/             scoring script and seed data
```

## Evaluation

`eval/run_eval.py` sends each `input` of a JSONL file to `/v1/check`, applies the
suggestions, and compares the result with `expected_corrected` as word-level edits. It
reports precision, recall and F0.5. See [eval/README.md](eval/README.md) for the method.

```sh
docker compose up -d
pnpm eval --verbose
```

On the 30 seed sentences in `eval/data/seed.jsonl`:

| Configuration      | Precision | Recall | F0.5  | Notes                              |
| ------------------ | --------- | ------ | ----- | ---------------------------------- |
| Rules only         | 0.846     | 0.759  | 0.827 | all 6 correct sentences left alone |
| Rules and LLM pass | –         | –      | –     | not measured, see limitations      |

Thirty sentences are a smoke test, not a benchmark: one sentence moves the score by
several points.

### Running the standard benchmarks

Not included in the repository, because the data needs a licence and the scorer adds
spaCy. The outline:

- **BEA-2019** (W&I+LOCNESS). The development set comes as an M2 file and is scored
  locally with [ERRANT](https://github.com/chrisjbryant/errant); the test set is scored
  only by submitting to the shared task's server. The metric is ERRANT F0.5.
- **CoNLL-2014** (NUCLE test set, 1,312 sentences, two annotators). The official metric
  is F0.5 from the M2 scorer (MaxMatch). ERRANT can score it as well, but the two scorers
  give different numbers, so say which one was used.

Steps:

1. Take the source sentences from the `S` lines of the M2 file. They are tokenized
   (`I do n't know .`). Detokenize them before sending them to Quill, because LanguageTool
   reads the spaces before punctuation as errors.
2. Send each sentence to `/v1/check`, apply all suggestions, and write one corrected
   sentence per line. `apply_suggestions` in `eval/run_eval.py` does the applying.
   Set `RATE_LIMIT_PER_MINUTE=0` for the run.
3. Tokenize the output the same way as the source, then build and compare the edits:

   ```sh
   errant_parallel -orig source.tok.txt -cor quill.tok.txt -out quill.m2
   errant_compare -hyp quill.m2 -ref gold.m2
   ```

Things that affect the result:

- Scores vary a little between ERRANT versions. Quote the version with the number.
- Detokenizing and tokenizing again is not lossless. Every mismatch becomes a spurious
  edit, so check a sample of sentences that Quill left unchanged.
- The references include fluency edits that a precision-first tool leaves alone on
  purpose. Expect recall well below systems trained on this data, and judge on F0.5.

## Known limitations

**The LLM pass is not verified against the live model.** It is covered by unit tests with
a fake provider and by tests of the real SDK against a local stub. On the free-tier
Gemini key used during development, the fast model took 10 to 55 seconds to answer even
a one-word prompt, so every call through the API timed out, and the rewrite model had no
free quota at all. Tone detection and rewrite therefore answered 503 in live use. The
model IDs in `.env.example` were taken from Google's model list on 2026-12-13.

**A check waits for the LLM.** `/v1/check` returns one response, so a slow LLM delays the
rules result by up to `LLM_TIMEOUT_SECONDS`. Returning rules first and LLM results in a
second step would fix this, at the cost of a different API contract.

**Editors**

- Google Docs, Sheets and Slides draw their text on a canvas and are not supported. The
  popup says so.
- Code editors that are not `contenteditable` (Monaco, CodeMirror) are not detected.
- Rich editors that keep their own document model (Slate, Draft.js, ProseMirror) may
  refuse or undo an edit made from outside. Applying fixes there is untested.
- Fields inside closed shadow roots cannot be seen.
- The automated browser tests use a local test page in Chromium. Real sites such as
  Gmail and LinkedIn have not been tested systematically.
- The Firefox and Edge builds compile, but have not been run.

**Language**

- The extension does not send a language, so checks run as `en-US`.
- LanguageTool has rules only for the languages it supports. For others, Sinhala for
  example, the rules pass is skipped and only the LLM pass runs.

**Extension behaviour**

- "Ignore" lasts until the page is reloaded.
- The personal dictionary hides spelling suggestions only, and is applied in the
  extension: the API still returns them. It lives in one `chrome.storage.sync` item,
  which the browser caps at about 8 KB, so a very large dictionary may fail to save.
- A rewrite covers the whole field, not a selection.
- Paragraphs longer than 20,000 characters are not checked.

**API**

- There is no authentication. The API is meant to run on localhost.
- Rate limiting trusts the `X-Client-Id` header, falling back to the IP address. It keeps
  clients fair to each other; it is not a security control.
- The evaluation is the 30-sentence seed set. No benchmark number has been measured.
