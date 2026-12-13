"""Suggestion ids."""

import hashlib


def suggestion_id(source: str, rule: str, start: int, end: int, replacement: str) -> str:
    """Deterministic id: the same finding on the same text always gets the same id."""
    digest = hashlib.sha256(f"{source}|{rule}|{start}|{end}|{replacement}".encode())
    return digest.hexdigest()[:16]
