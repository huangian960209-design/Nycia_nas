"""Bounded reference-based metrics; never invent translation quality scores."""

import re
import unicodedata


def normalize_text(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text))


def character_error_rate(reference, hypothesis):
    return _error_rate(normalize_text(reference), normalize_text(hypothesis))


def word_error_rate(reference, hypothesis):
    """Word edit distance for space-delimited speech, keeping contractions."""

    def words(text):
        text = unicodedata.normalize("NFKC", text).casefold().replace("’", "'")
        return re.findall(r"[^\W_]+(?:'[^\W_]+)*", text)

    return _error_rate(words(reference), words(hypothesis))


def _error_rate(reference, hypothesis):
    if not reference:
        return 0.0 if not hypothesis else None
    if len(reference) * len(hypothesis) > 25_000_000:
        return None
    row = list(range(len(hypothesis) + 1))
    for index, left in enumerate(reference, 1):
        current = [index]
        for position, right in enumerate(hypothesis, 1):
            current.append(
                min(
                    current[-1] + 1,
                    row[position] + 1,
                    row[position - 1] + (left != right),
                )
            )
        row = current
    return row[-1] / len(reference)


def timing_error(reference, observed):
    """Assign each cue to the utterance with greatest positive time overlap."""
    bounds = {}
    unmatched = 0
    for start, end in observed:
        overlaps = [min(end, right) - max(start, left) for left, right in reference]
        if not overlaps or max(overlaps) <= 0:
            unmatched += 1
            continue
        index = overlaps.index(max(overlaps))
        left, right = bounds.get(index, (start, end))
        bounds[index] = (min(start, left), max(end, right))
    errors = [
        abs(actual - expected)
        for index, pair in bounds.items()
        for actual, expected in zip(pair, reference[index], strict=True)
    ]
    return {
        "matched": len(bounds),
        "reference_count": len(reference),
        "unmatched_cues": unmatched,
        "mae_ms": round(1000 * sum(errors) / len(errors), 2) if errors else None,
    }
