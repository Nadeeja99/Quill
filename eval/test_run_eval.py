import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from run_eval import (
    DEFAULT_DATA,
    ApiClient,
    Counts,
    EvalError,
    Example,
    Suggestion,
    apply_suggestions,
    evaluate,
    extract_edits,
    format_report,
    load_examples,
    main,
    score_example,
    tokenize,
)


def suggestion(text: str, original: str, replacement: str, source: str = "rules") -> Suggestion:
    """A suggestion for the first `original` in `text`, with UTF-16 offsets."""
    start = len(text[: text.index(original)].encode("utf-16-le")) // 2
    end = start + len(original.encode("utf-16-le")) // 2
    return {
        "start": start,
        "end": end,
        "original": original,
        "replacement": replacement,
        "source": source,
    }


def edits(source: str, target: str) -> set[tuple[int, int, tuple[str, ...]]]:
    return extract_edits(tokenize(source), tokenize(target))


class TestTokenize:
    def test_words_and_punctuation(self) -> None:
        assert tokenize("However, I agree.") == ["However", ",", "I", "agree", "."]

    def test_contractions_stay_whole(self) -> None:
        assert tokenize("She doesn't know it\u2019s late") == [
            "She",
            "doesn't",
            "know",
            "it\u2019s",
            "late",
        ]

    def test_quotes_around_a_word_are_separate(self) -> None:
        assert tokenize("the 'best' dogs' bowl") == ["the", "'", "best", "'", "dogs", "'", "bowl"]

    def test_other_scripts_and_emoji(self) -> None:
        assert tokenize("මම ගෙදර යනවා 🎉!") == ["මම", "ගෙදර", "යනවා", "🎉", "!"]


class TestExtractEdits:
    def test_no_edits_for_equal_text(self) -> None:
        assert edits("All good here.", "All  good here.") == set()

    def test_replacement(self) -> None:
        assert edits("He have two", "He has two") == {(1, 2, ("has",))}

    def test_neighbouring_replacements_are_separate_edits(self) -> None:
        assert edits("your mesage recieved today", "your message received today") == {
            (1, 2, ("message",)),
            (2, 3, ("received",)),
        }

    def test_deletion_and_insertion(self) -> None:
        assert edits("I am agree", "I agree") == {(1, 2, ())}
        assert edits("However I think", "However, I think") == {(1, 1, (",",))}

    def test_uneven_replacement_is_one_edit(self) -> None:
        assert edits("I should of called", "I should have really called") == {
            (2, 3, ("have", "really"))
        }


class TestApplySuggestions:
    def test_applies_all_from_the_end(self) -> None:
        text = "teh cat was wrng"
        fixed, invalid = apply_suggestions(
            text, [suggestion(text, "teh", "the"), suggestion(text, "wrng", "wrong")]
        )
        assert (fixed, invalid) == ("the cat was wrong", 0)

    def test_offsets_are_utf16(self) -> None:
        text = "😀 මම teh 🎉 wrng"
        wrng = suggestion(text, "wrng", "wrong")
        # Past two emoji, the UTF-16 offset is two more than the Python index.
        assert wrng["start"] == text.index("wrng") + 2
        fixed, invalid = apply_suggestions(text, [suggestion(text, "teh", "the"), wrng])
        assert (fixed, invalid) == ("😀 මම the 🎉 wrong", 0)

    def test_skips_a_suggestion_whose_offsets_do_not_hold_its_original(self) -> None:
        text = "teh cat"
        bad = {**suggestion(text, "teh", "the"), "start": 1, "end": 4}
        assert apply_suggestions(text, [bad]) == ("teh cat", 1)

    def test_skips_overlapping_and_out_of_range_suggestions(self) -> None:
        text = "me and him was late"
        wide = suggestion(text, "him was", "he was")
        narrow = suggestion(text, "was", "were")
        beyond = {"start": 90, "end": 95, "original": "", "replacement": "x", "source": "llm"}
        fixed, invalid = apply_suggestions(text, [wide, narrow, beyond])
        assert (fixed, invalid) == ("me and him were late", 2)

    def test_deletion(self) -> None:
        text = "The the report"
        assert apply_suggestions(text, [suggestion(text, "The the", "The")]) == ("The report", 0)


class TestCounts:
    def test_scores(self) -> None:
        counts = Counts(tp=6, fp=2, fn=4)
        assert counts.precision == pytest.approx(0.75)
        assert counts.recall == pytest.approx(0.6)
        # (1 + 0.25) * 0.75 * 0.6 / (0.25 * 0.75 + 0.6)
        assert counts.f_beta() == pytest.approx(0.714285714)

    def test_f05_rewards_precision_over_recall(self) -> None:
        precise = Counts(tp=5, fp=0, fn=5)
        eager = Counts(tp=5, fp=5, fn=0)
        assert precise.f_beta() > eager.f_beta()
        assert precise.f_beta(beta=2) < eager.f_beta(beta=2)

    def test_nothing_proposed_and_nothing_expected_is_a_perfect_score(self) -> None:
        assert Counts().f_beta() == 1.0

    def test_nothing_right(self) -> None:
        assert Counts(fp=3, fn=2).f_beta() == 0.0


class TestScoring:
    def test_a_full_fix_is_all_true_positives(self) -> None:
        example = Example("I recieved your mesage.", "I received your message.")
        result = score_example(
            example,
            [
                suggestion(example.input, "recieved", "received"),
                suggestion(example.input, "mesage", "message", "llm"),
            ],
        )
        assert (result.counts.tp, result.counts.fp, result.counts.fn) == (2, 0, 0)
        assert result.by_source == {"rules": 1, "llm": 1}
        assert result.output == example.expected

    def test_a_partial_fix_scores_what_it_fixed(self) -> None:
        example = Example("I recieved your mesage.", "I received your message.")
        result = score_example(example, [suggestion(example.input, "mesage", "message")])
        assert (result.counts.tp, result.counts.fp, result.counts.fn) == (1, 0, 1)
        assert result.missed == [(1, 2, ("received",))]

    def test_a_change_to_a_correct_sentence_is_a_false_positive(self) -> None:
        example = Example("Kubernetes is running.", "Kubernetes is running.")
        result = score_example(example, [suggestion(example.input, "Kubernetes", "Cubernetes")])
        assert (result.counts.tp, result.counts.fp, result.counts.fn) == (0, 1, 0)

    def test_a_wrong_fix_is_both_a_false_positive_and_a_miss(self) -> None:
        example = Example("Their going home.", "They're going home.")
        result = score_example(example, [suggestion(example.input, "Their", "There")])
        assert (result.counts.tp, result.counts.fp, result.counts.fn) == (0, 1, 1)

    def test_evaluate_sums_counts_and_filters_by_source(self) -> None:
        examples = [
            Example("teh cat", "the cat"),
            Example("a example", "an example"),
            Example("All fine.", "All fine."),
        ]

        def fetch(text: str) -> list[Suggestion]:
            if text == "teh cat":
                return [suggestion(text, "teh", "the")]
            if text == "a example":
                return [suggestion(text, "a", "an", "llm")]
            return [suggestion(text, "fine", "good", "llm")]

        everything = evaluate(examples, fetch)
        assert (everything.counts.tp, everything.counts.fp, everything.counts.fn) == (2, 1, 0)
        assert everything.exact == 2
        assert (len(everything.clean), everything.clean_untouched) == (1, 0)
        assert everything.source_totals() == {"rules": 1, "llm": 2}

        rules_only = evaluate(examples, fetch, "rules")
        assert (rules_only.counts.tp, rules_only.counts.fp, rules_only.counts.fn) == (1, 0, 1)
        assert rules_only.clean_untouched == 1

    def test_the_report_names_the_numbers_and_the_misses(self) -> None:
        report = evaluate([Example("a example of teh", "an example of the")], lambda _text: [])
        text = format_report(report, verbose=True)
        assert "0.000" in text  # recall
        assert "missed:   a -> an" in text
        assert "missed:   teh -> the" in text


class TestData:
    def test_the_seed_file_has_thirty_usable_examples(self) -> None:
        examples = load_examples(DEFAULT_DATA)
        assert len(examples) == 30
        assert len({example.input for example in examples}) == 30
        clean = [e for e in examples if e.input == e.expected]
        assert 4 <= len(clean) <= 10
        # Every other example really asks for a change.
        assert all(
            extract_edits(tokenize(e.input), tokenize(e.expected))
            for e in examples
            if e not in clean
        )

    @pytest.mark.parametrize(
        "content",
        ["", "not json\n", '{"input": "x"}\n', '{"input": 5, "expected_corrected": "x"}\n', "[]\n"],
    )
    def test_bad_files_are_reported_with_their_line(self, tmp_path: Path, content: str) -> None:
        path = tmp_path / "data.jsonl"
        path.write_text(content, encoding="utf-8")
        with pytest.raises(EvalError):
            load_examples(path)

    def test_a_missing_file_is_reported(self, tmp_path: Path) -> None:
        with pytest.raises(EvalError, match="cannot read"):
            load_examples(tmp_path / "nope.jsonl")


class _Stub(BaseHTTPRequestHandler):
    server: "_StubServer"

    def _send(self, status: int, payload: Any, headers: dict[str, str] | None = None) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self._send(200, self.server.health)

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append((self.headers.get("X-Client-Id"), body))
        if self.server.rate_limited > 0:
            self.server.rate_limited -= 1
            self._send(429, {"detail": "slow down"}, {"Retry-After": "7"})
            return
        if self.server.status != 200:
            self._send(self.server.status, {"detail": "no"})
            return
        text = body["text"]
        found = [suggestion(text, "teh", "the")] if "teh" in text else []
        self._send(200, {"suggestions": found})

    def log_message(self, format: str, *args: Any) -> None:
        pass


class _StubServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), _Stub)
        self.health: dict[str, Any] = {"languagetool": True, "redis": True, "llm_configured": False}
        self.requests: list[tuple[str | None, dict[str, Any]]] = []
        self.rate_limited = 0
        self.status = 200

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server_port}"


@pytest.fixture
def api() -> Iterator[_StubServer]:
    server = _StubServer()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


class TestApiClient:
    def test_check_sends_the_text_the_language_and_one_client_id(self, api: _StubServer) -> None:
        client = ApiClient(api.url, language="en-GB")
        assert client.check("teh cat")[0]["replacement"] == "the"
        assert client.check("fine") == []

        (first_id, first_body), (second_id, _) = api.requests
        assert first_body == {"text": "teh cat", "language": "en-GB"}
        assert first_id is not None
        assert first_id.startswith("quill-eval-")
        assert first_id == second_id

    def test_waits_and_retries_once_when_rate_limited(self, api: _StubServer) -> None:
        naps: list[float] = []
        api.rate_limited = 1
        client = ApiClient(api.url, sleep=naps.append)

        assert len(client.check("teh cat")) == 1
        assert naps == [7.0]

        api.rate_limited = 2
        with pytest.raises(EvalError, match="HTTP 429"):
            client.check("teh cat")

    def test_http_errors_and_an_unreachable_api_are_reported(self, api: _StubServer) -> None:
        api.status = 500
        with pytest.raises(EvalError, match="HTTP 500"):
            ApiClient(api.url).check("x")
        with pytest.raises(EvalError, match="Is the stack running"):
            ApiClient("http://127.0.0.1:9").health()


class TestMain:
    def write(self, tmp_path: Path) -> Path:
        path = tmp_path / "data.jsonl"
        rows = [
            {"input": "I saw teh cat.", "expected_corrected": "I saw the cat."},
            {"input": "A example.", "expected_corrected": "An example."},
            {"input": "All fine.", "expected_corrected": "All fine."},
        ]
        path.write_text("\n".join(json.dumps(row) for row in rows) + "\n", encoding="utf-8")
        return path

    def test_prints_the_scores(
        self, api: _StubServer, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        code = main(["--api", api.url, "--data", str(self.write(tmp_path)), "--verbose"])

        out = capsys.readouterr().out
        assert code == 0
        assert "3 examples" in out
        assert "LLM pass off" in out
        # TP 1, FP 0, FN 1: precision 1, recall 0.5, F0.5 = 1.25 * 0.5 / (0.25 + 0.5)
        assert "    1     0     1       1.000   0.500   0.833" in out
        assert "Sentences corrected exactly as expected: 2 of 3" in out
        assert "Correct sentences left untouched: 1 of 1" in out
        assert "missed:   A -> An" in out

    def test_says_when_the_llm_is_on_but_silent(
        self, api: _StubServer, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        api.health["llm_configured"] = True
        assert main(["--api", api.url, "--data", str(self.write(tmp_path))]) == 0
        assert "returned no suggestions" in capsys.readouterr().out

    def test_fails_clearly_without_an_api_or_languagetool(
        self, api: _StubServer, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        data = str(self.write(tmp_path))
        assert main(["--api", "http://127.0.0.1:9", "--data", data]) == 1
        assert "docker compose up" in capsys.readouterr().err

        api.health["languagetool"] = False
        assert main(["--api", api.url, "--data", data]) == 1
        assert "LanguageTool" in capsys.readouterr().err
