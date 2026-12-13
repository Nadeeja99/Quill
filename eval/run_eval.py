"""Scores POST /v1/check against pairs of (input, expected_corrected).

For every example the script asks the running API for suggestions, applies all of them
to the input, and compares two sets of word-level edits:

    gold edits   = diff(input, expected_corrected)
    system edits = diff(input, input with the suggestions applied)

A system edit that is also a gold edit is a true positive, any other system edit is a
false positive, and a gold edit the system did not make is a false negative. The counts
are summed over all examples before precision, recall and F0.5 are computed.

Standard library only, so it runs with any Python 3.12+:

    python3 eval/run_eval.py --verbose
"""

import argparse
import json
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Literal

DEFAULT_API = "http://localhost:8000"
DEFAULT_DATA = Path(__file__).parent / "data" / "seed.jsonl"
SOURCES = ("all", "rules", "llm")

Source = Literal["all", "rules", "llm"]
# (first token replaced, one past the last token replaced, replacement tokens).
# An insertion has first == one-past-last.
Edit = tuple[int, int, tuple[str, ...]]
Suggestion = dict[str, Any]
Fetch = Callable[[str], list[Suggestion]]

_APOSTROPHES = frozenset("'\u2019")
# Zero-width joiner and non-joiner: part of a word in Sinhala and other Indic scripts.
_JOINERS = frozenset("\u200c\u200d")


def _is_word_char(char: str) -> bool:
    # Letters, combining marks (vowel signs: `\w` in `re` leaves these out) and digits.
    return char == "_" or char in _JOINERS or unicodedata.category(char)[0] in "LMN"


class EvalError(Exception):
    """Something that stops the run: unreadable data, or an API that cannot be used."""


@dataclass(frozen=True)
class Example:
    input: str
    expected: str


@dataclass
class Counts:
    tp: int = 0
    fp: int = 0
    fn: int = 0

    def add(self, other: "Counts") -> None:
        self.tp += other.tp
        self.fp += other.fp
        self.fn += other.fn

    @property
    def precision(self) -> float:
        # With nothing proposed, nothing proposed was wrong (the ERRANT convention).
        return self.tp / (self.tp + self.fp) if self.fp else 1.0

    @property
    def recall(self) -> float:
        return self.tp / (self.tp + self.fn) if self.fn else 1.0

    def f_beta(self, beta: float = 0.5) -> float:
        """F0.5 by default: precision counts twice as much as recall."""
        p, r = self.precision, self.recall
        if p + r == 0:
            return 0.0
        return (1 + beta**2) * p * r / (beta**2 * p + r)


@dataclass
class ExampleResult:
    example: Example
    output: str
    counts: Counts
    missed: list[Edit]
    wrong: list[Edit]
    suggestions: int
    by_source: dict[str, int]
    # Suggestions whose offsets did not match the text, or that overlapped another.
    invalid: int


@dataclass
class Report:
    results: list[ExampleResult] = field(default_factory=list)

    @property
    def counts(self) -> Counts:
        total = Counts()
        for result in self.results:
            total.add(result.counts)
        return total

    @property
    def exact(self) -> int:
        return sum(tokenize(r.output) == tokenize(r.example.expected) for r in self.results)

    @property
    def clean(self) -> list[ExampleResult]:
        """Examples that need no correction."""
        return [
            r for r in self.results if tokenize(r.example.input) == tokenize(r.example.expected)
        ]

    @property
    def clean_untouched(self) -> int:
        return sum(not r.wrong for r in self.clean)

    def source_totals(self) -> dict[str, int]:
        totals: dict[str, int] = {}
        for result in self.results:
            for source, count in result.by_source.items():
                totals[source] = totals.get(source, 0) + count
        return totals


def tokenize(text: str) -> list[str]:
    """Words and single other visible characters. Whitespace only separates tokens.

    An apostrophe between two word characters stays inside the word, so "doesn't" is
    one token.
    """
    tokens: list[str] = []
    word = ""
    for index, char in enumerate(text):
        inner_apostrophe = (
            char in _APOSTROPHES
            and word != ""
            and index + 1 < len(text)
            and _is_word_char(text[index + 1])
        )
        if _is_word_char(char) or inner_apostrophe:
            word += char
            continue
        if word:
            tokens.append(word)
            word = ""
        if not char.isspace():
            tokens.append(char)
    if word:
        tokens.append(word)
    return tokens


def extract_edits(source: Sequence[str], target: Sequence[str]) -> set[Edit]:
    """Word-level edits that turn `source` into `target`.

    A run of n changed tokens replaced by n tokens is split into n one-token edits, so
    that fixing one of two neighbouring mistakes still earns credit for that one.
    """
    edits: set[Edit] = set()
    matcher = SequenceMatcher(a=source, b=target, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if tag == "replace" and i2 - i1 == j2 - j1:
            for offset in range(i2 - i1):
                edits.add((i1 + offset, i1 + offset + 1, (target[j1 + offset],)))
        else:
            edits.add((i1, i2, tuple(target[j1:j2])))
    return edits


def apply_suggestions(text: str, suggestions: Sequence[Suggestion]) -> tuple[str, int]:
    """Apply every suggestion. Returns the new text and how many could not be applied.

    Offsets are UTF-16 code units (as in the API contract), so the text is edited as
    UTF-16. A suggestion is skipped when its offsets do not hold its `original`, or
    when it overlaps one already applied; either would be a bug in the API.
    """
    units = text.encode("utf-16-le")
    invalid = 0
    limit = len(units)
    for suggestion in sorted(suggestions, key=lambda s: int(s["start"]), reverse=True):
        start, end = int(suggestion["start"]) * 2, int(suggestion["end"]) * 2
        found = units[start:end].decode("utf-16-le", errors="replace")
        if not 0 <= start <= end <= limit or found != suggestion["original"]:
            invalid += 1
            continue
        units = units[:start] + str(suggestion["replacement"]).encode("utf-16-le") + units[end:]
        limit = start
    return units.decode("utf-16-le", errors="replace"), invalid


def score_example(example: Example, suggestions: Sequence[Suggestion]) -> ExampleResult:
    output, invalid = apply_suggestions(example.input, suggestions)
    source = tokenize(example.input)
    gold = extract_edits(source, tokenize(example.expected))
    system = extract_edits(source, tokenize(output))
    by_source: dict[str, int] = {}
    for suggestion in suggestions:
        name = str(suggestion.get("source", "unknown"))
        by_source[name] = by_source.get(name, 0) + 1
    return ExampleResult(
        example=example,
        output=output,
        counts=Counts(tp=len(system & gold), fp=len(system - gold), fn=len(gold - system)),
        missed=sorted(gold - system),
        wrong=sorted(system - gold),
        suggestions=len(suggestions),
        by_source=by_source,
        invalid=invalid,
    )


def evaluate(examples: Sequence[Example], fetch: Fetch, source: Source = "all") -> Report:
    report = Report()
    for example in examples:
        suggestions = fetch(example.input)
        if source != "all":
            suggestions = [s for s in suggestions if s.get("source") == source]
        report.results.append(score_example(example, suggestions))
    return report


def load_examples(path: Path) -> list[Example]:
    examples: list[Example] = []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as exc:
        raise EvalError(f"cannot read {path}: {exc.strerror}") from exc
    for number, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
            text, expected = record["input"], record["expected_corrected"]
        except (json.JSONDecodeError, KeyError, TypeError) as exc:
            raise EvalError(
                f'{path}:{number}: expected a JSON object with "input" and "expected_corrected"'
            ) from exc
        if not isinstance(text, str) or not isinstance(expected, str) or not text.strip():
            raise EvalError(
                f"{path}:{number}: both values must be strings, and the input not empty"
            )
        examples.append(Example(input=text, expected=expected))
    if not examples:
        raise EvalError(f"{path} has no examples")
    return examples


class ApiClient:
    """The two API calls the eval needs, with one retry when rate limited."""

    def __init__(
        self,
        base_url: str,
        *,
        language: str | None = None,
        timeout_seconds: float = 60.0,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._language = language
        self._timeout = timeout_seconds
        self._sleep = sleep
        # One id for the run: the API rate-limits per client id.
        self._client_id = f"quill-eval-{uuid.uuid4().hex[:12]}"

    def _request(self, path: str, body: dict[str, Any] | None = None) -> Any:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"X-Client-Id": self._client_id}
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self._base_url + path, data=data, headers=headers)
        for attempt in (1, 2):
            try:
                with urllib.request.urlopen(request, timeout=self._timeout) as response:
                    return json.loads(response.read())
            except urllib.error.HTTPError as exc:
                if exc.code == 429 and attempt == 1:
                    self._sleep(float(exc.headers.get("Retry-After") or 60))
                    continue
                raise EvalError(f"{path} answered HTTP {exc.code}") from exc
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
                raise EvalError(
                    f"cannot use the API at {self._base_url} ({type(exc).__name__}). "
                    "Is the stack running? Try: docker compose up -d"
                ) from exc
        raise AssertionError("unreachable")

    def health(self) -> dict[str, Any]:
        result = self._request("/health")
        return result if isinstance(result, dict) else {}

    def check(self, text: str) -> list[Suggestion]:
        body: dict[str, Any] = {"text": text}
        if self._language:
            body["language"] = self._language
        result = self._request("/v1/check", body)
        suggestions = result.get("suggestions") if isinstance(result, dict) else None
        if not isinstance(suggestions, list):
            raise EvalError("/v1/check did not return a list of suggestions")
        return suggestions


def _describe(edit: Edit, source: Sequence[str]) -> str:
    start, end, replacement = edit
    before = " ".join(source[start:end]) or "(nothing)"
    after = " ".join(replacement) or "(nothing)"
    return f"{before} -> {after}"


def format_report(report: Report, *, verbose: bool = False) -> str:
    counts = report.counts
    totals = report.source_totals()
    by_source = ", ".join(f"{name} {count}" for name, count in sorted(totals.items())) or "none"
    lines = [
        f"{'TP':>5} {'FP':>5} {'FN':>5}   {'precision':>9} {'recall':>7} {'F0.5':>7}",
        f"{counts.tp:>5} {counts.fp:>5} {counts.fn:>5}   "
        f"{counts.precision:>9.3f} {counts.recall:>7.3f} {counts.f_beta():>7.3f}",
        "",
        f"Suggestions used: {sum(totals.values())} ({by_source})",
        f"Sentences corrected exactly as expected: {report.exact} of {len(report.results)}",
    ]
    if report.clean:
        lines.append(
            f"Correct sentences left untouched: {report.clean_untouched} of {len(report.clean)}"
        )
    invalid = sum(result.invalid for result in report.results)
    if invalid:
        lines.append(f"WARNING: {invalid} suggestion(s) had offsets that did not match the text")

    if verbose:
        for number, result in enumerate(report.results, start=1):
            if not result.missed and not result.wrong:
                continue
            source = tokenize(result.example.input)
            lines += ["", f"#{number}  input:    {result.example.input}"]
            lines.append(f"     output:   {result.output}")
            lines.append(f"     expected: {result.example.expected}")
            lines += [f"     missed:   {_describe(edit, source)}" for edit in result.missed]
            lines += [f"     wrong:    {_describe(edit, source)}" for edit in result.wrong]
    return "\n".join(lines)


def _display(path: Path) -> str:
    """The path relative to the working directory when it is inside it."""
    try:
        return str(path.resolve().relative_to(Path.cwd()))
    except ValueError:
        return str(path)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Score Quill's /v1/check on a JSONL file.")
    parser.add_argument("--api", default=DEFAULT_API, help=f"API base URL (default {DEFAULT_API})")
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA, help="JSONL file to score")
    parser.add_argument(
        "--source",
        choices=SOURCES,
        default="all",
        help="score only the suggestions from this source (default: all)",
    )
    parser.add_argument("--language", default=None, help='language code, e.g. "en-GB"')
    parser.add_argument("--timeout", type=float, default=60.0, help="seconds per request")
    parser.add_argument("--verbose", action="store_true", help="list every missed and wrong edit")
    args = parser.parse_args(argv)

    try:
        examples = load_examples(args.data)
        client = ApiClient(args.api, language=args.language, timeout_seconds=args.timeout)
        health = client.health()
        if not health.get("languagetool"):
            raise EvalError("the API reports that LanguageTool is not reachable")
        llm = bool(health.get("llm_configured"))
        print(f"{len(examples)} examples from {_display(args.data)}")
        print(
            f"API {args.api} (LLM pass {'on' if llm else 'off: no key'}), source: {args.source}\n"
        )
        report = evaluate(examples, client.check, args.source)
    except EvalError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(format_report(report, verbose=args.verbose))
    if llm and args.source != "rules" and not report.source_totals().get("llm"):
        print(
            "\nNote: the LLM pass is on but returned no suggestions. If that is unexpected, "
            "look for 'llm check failed' in the API log (docker compose logs api)."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
