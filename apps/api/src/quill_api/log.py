"""Logging helpers.

Privacy rule: user text is never logged. `log_metrics` only accepts numeric and
boolean values, so the type checker rejects an attempt to pass text through it.
Log lengths, latencies and counts only.
"""

import logging
from collections.abc import Mapping

Metric = int | float | bool


def configure_logging(level: str) -> None:
    logging.basicConfig(
        level=level.upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        force=True,
    )
    # httpx logs full request URLs at INFO; keep third-party noise down.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    # The Gemini SDK logs response fragments at DEBUG. Those can contain user text, so
    # its loggers stay at WARNING whatever LOG_LEVEL says.
    logging.getLogger("google_genai").setLevel(logging.WARNING)


def log_metrics(logger: logging.Logger, event: str, metrics: Mapping[str, Metric]) -> None:
    """Log a fixed event name with numeric/boolean fields only."""
    fields = " ".join(f"{key}={value}" for key, value in metrics.items())
    logger.info("%s %s", event, fields)
