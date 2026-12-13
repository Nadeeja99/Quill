"""Offset conversion between Python strings and JavaScript strings.

The API contract uses UTF-16 code-unit offsets, because that is how JavaScript indexes
strings (`"😀".length === 2`). Python indexes strings by code point (`len("😀") == 1`).
Characters outside the Basic Multilingual Plane (most emoji, some CJK) take two UTF-16
units, so the two index spaces drift apart after the first such character. Sinhala and
other BMP scripts take one unit per code point, including their combining marks.
"""

from bisect import bisect_left

_BMP_MAX = 0xFFFF


def utf16_len(text: str) -> int:
    """Length of `text` in UTF-16 code units (JavaScript's `text.length`)."""
    return len(text) + sum(1 for ch in text if ord(ch) > _BMP_MAX)


class OffsetMap:
    """Converts offsets for one text. Build once, convert many times."""

    def __init__(self, text: str) -> None:
        self._length = len(text)
        # None when every character is one UTF-16 unit: both index spaces are identical.
        self._starts: list[int] | None = None
        if any(ord(ch) > _BMP_MAX for ch in text):
            starts: list[int] = []
            position = 0
            for ch in text:
                starts.append(position)
                position += 2 if ord(ch) > _BMP_MAX else 1
            starts.append(position)  # end-of-text sentinel
            self._starts = starts

    def to_utf16(self, index: int) -> int:
        """Code-point index -> UTF-16 offset."""
        if not 0 <= index <= self._length:
            raise IndexError(f"code-point index {index} is outside 0..{self._length}")
        return index if self._starts is None else self._starts[index]

    def to_codepoint(self, offset: int) -> int | None:
        """UTF-16 offset -> code-point index.

        Returns None when the offset is out of range or falls between the two halves of
        a surrogate pair: such an offset cannot be a valid character boundary.
        """
        if self._starts is None:
            return offset if 0 <= offset <= self._length else None
        position = bisect_left(self._starts, offset)
        if position < len(self._starts) and self._starts[position] == offset:
            return position
        return None

    def span_to_codepoints(self, start: int, end: int) -> tuple[int, int] | None:
        """UTF-16 [start, end) -> code-point [start, end), or None if invalid."""
        cp_start = self.to_codepoint(start)
        cp_end = self.to_codepoint(end)
        if cp_start is None or cp_end is None or cp_start > cp_end:
            return None
        return cp_start, cp_end
