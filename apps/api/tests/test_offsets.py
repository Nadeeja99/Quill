import pytest

from quill_api.pipeline.offsets import OffsetMap, utf16_len
from tests.helpers import js_index, js_length

SINHALA = "මම පාසල් යනවා"  # "I go to school"
SRI = "ශ්‍රී"  # one visible cluster: 5 code points including a zero-width joiner
FLAG = "🇱🇰"  # two regional indicators = 2 code points = 4 UTF-16 units
FAMILY = "👨‍👩‍👧"  # 3 emoji joined by 2 ZWJ = 5 code points = 8 UTF-16 units


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("", 0),
        ("hello", 5),
        ("naïve café", 10),
        ("😀", 2),
        ("a😀b", 4),
        (SINHALA, 13),
        (SRI, 5),
        (FLAG, 4),
        (FAMILY, 8),
        ("日本語", 3),
        ("𠮷野家", 4),  # 𠮷 is outside the BMP
    ],
)
def test_utf16_len_matches_javascript_length(text: str, expected: int) -> None:
    assert utf16_len(text) == expected
    assert utf16_len(text) == js_length(text)


def test_ascii_and_bmp_text_is_identity() -> None:
    for text in ("plain ascii", SINHALA, "日本語 text"):
        offsets = OffsetMap(text)
        for index in range(len(text) + 1):
            assert offsets.to_utf16(index) == index
            assert offsets.to_codepoint(index) == index


def test_offsets_shift_after_an_emoji() -> None:
    text = "😀 I has a apple"
    offsets = OffsetMap(text)
    cp_index = text.index("has")
    assert cp_index == 4
    assert offsets.to_utf16(cp_index) == 5
    assert offsets.to_codepoint(5) == 4
    assert offsets.span_to_codepoints(5, 8) == (4, 7)
    assert text[4:7] == "has"


def test_offset_inside_a_surrogate_pair_is_rejected() -> None:
    offsets = OffsetMap("a😀b")
    assert offsets.to_codepoint(1) == 1  # start of the emoji
    assert offsets.to_codepoint(2) is None  # between its two halves
    assert offsets.to_codepoint(3) == 2  # "b"
    assert offsets.span_to_codepoints(1, 2) is None


@pytest.mark.parametrize("offset", [-1, 5, 100])
def test_out_of_range_offsets_are_rejected(offset: int) -> None:
    assert OffsetMap("a😀b").to_codepoint(offset) is None  # utf16 length is 4
    assert OffsetMap("abcd").to_codepoint(offset) is None


def test_reversed_span_is_rejected() -> None:
    assert OffsetMap("hello").span_to_codepoints(4, 2) is None


def test_to_utf16_rejects_out_of_range_index() -> None:
    with pytest.raises(IndexError):
        OffsetMap("abc").to_utf16(4)


@pytest.mark.parametrize(
    "text",
    [
        f"{SINHALA} 😀 {SRI} ලංකාව {FLAG} is beautifull",
        f"{FAMILY} went to the the park 🎉🎉 yesterday",
        "𠮷野家 で 食べる 😋 and teh end",
        f"{SRI}{FLAG}{FAMILY}",
    ],
)
def test_round_trip_at_every_code_point_boundary(text: str) -> None:
    offsets = OffsetMap(text)
    for index in range(len(text) + 1):
        utf16 = offsets.to_utf16(index)
        assert utf16 == js_length(text[:index])
        assert offsets.to_codepoint(utf16) == index
    assert offsets.to_utf16(len(text)) == js_length(text)


def test_sinhala_word_after_emoji_slices_correctly() -> None:
    text = f"😀😀 {SINHALA} wrng {FLAG}"
    offsets = OffsetMap(text)
    start = js_index(text, "පාසල්")
    end = start + js_length("පාසල්")
    span = offsets.span_to_codepoints(start, end)
    assert span is not None
    assert text[span[0] : span[1]] == "පාසල්"
