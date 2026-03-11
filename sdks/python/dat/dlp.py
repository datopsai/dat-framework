"""
DLP Lite — SDK-Side PII Scanner

Detects and redacts PII before data leaves the developer's infrastructure.
Ported from the platform's dlpFilter.ts with the 5 default categories.
Email and phone excluded from defaults (developer contact info false positives).
"""

import re
from dataclasses import dataclass, field
from typing import List, Optional, Callable, Set


# ─── Types ───────────────────────────────────────────────────────────────────

DlpCategory = str  # 'ssn' | 'creditCard' | 'apiKey' | 'ipAddress' | 'passport'

ALL_DEFAULT_CATEGORIES: List[str] = [
    "ssn",
    "creditCard",
    "apiKey",
    "ipAddress",
    "passport",
]


@dataclass
class DlpFinding:
    category: str
    original_length: int
    position: int


@dataclass
class DlpScanResult:
    redacted_text: str
    findings: List[DlpFinding] = field(default_factory=list)


# ─── Luhn Checksum (ISO/IEC 7812-1) ─────────────────────────────────────────


def luhn_check(digits_str: str) -> bool:
    """Validate a digit string using the Luhn algorithm."""
    digits = re.sub(r"\D", "", digits_str)
    if len(digits) < 13 or len(digits) > 19:
        return False

    total = 0
    alternate = False

    for i in range(len(digits) - 1, -1, -1):
        n = int(digits[i])
        if alternate:
            n *= 2
            if n > 9:
                n -= 9
        total += n
        alternate = not alternate

    return total % 10 == 0


# ─── Validators ──────────────────────────────────────────────────────────────


def _validate_ssn(match_text: str) -> bool:
    """Reject structurally impossible SSNs."""
    area = int(match_text[:3])
    if area == 0:
        return False
    group = int(match_text[4:6])
    serial = int(match_text[7:])
    return group != 0 and serial != 0


def _validate_ip(match_text: str) -> bool:
    """Skip private/internal IP ranges."""
    parts = [int(p) for p in match_text.split(".")]
    if parts[0] == 10:
        return False
    if parts[0] == 172 and 16 <= parts[1] <= 31:
        return False
    if parts[0] == 192 and parts[1] == 168:
        return False
    if parts[0] == 127:
        return False
    return all(0 <= p <= 255 for p in parts)


# ─── Compiled Patterns ──────────────────────────────────────────────────────


@dataclass
class PiiPattern:
    category: str
    regex: "re.Pattern[str]"
    redaction_token: str
    validate: Optional[Callable[[str], bool]] = None


PII_PATTERNS: List[PiiPattern] = [
    # SSN: 123-45-6789 (dashes required to reduce false positives)
    PiiPattern(
        category="ssn",
        regex=re.compile(r"\b\d{3}-\d{2}-\d{4}\b"),
        redaction_token="[SSN_REDACTED]",
        validate=_validate_ssn,
    ),
    # Credit Card: 13-19 digit sequences with Luhn checksum
    PiiPattern(
        category="creditCard",
        regex=re.compile(r"\b(?:\d[ -]*?){13,19}\b"),
        redaction_token="[CC_REDACTED]",
        validate=luhn_check,
    ),
    # API Keys: sk-xxx, pk_live_xxx, api_key_xxx, bearer_xxx, token-xxx, secret_xxx
    PiiPattern(
        category="apiKey",
        regex=re.compile(
            r"\b(?:sk|pk|api|key|token|secret|bearer)[-_][A-Za-z0-9][-A-Za-z0-9_]{18,}\b",
            re.IGNORECASE,
        ),
        redaction_token="[API_KEY_REDACTED]",
    ),
    # Public IP Addresses (skip private ranges)
    PiiPattern(
        category="ipAddress",
        regex=re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b"),
        redaction_token="[IP_REDACTED]",
        validate=_validate_ip,
    ),
    # Passport: 1-2 uppercase letters followed by 6-9 digits
    PiiPattern(
        category="passport",
        regex=re.compile(r"\b[A-Z]{1,2}\d{6,9}\b"),
        redaction_token="[PASSPORT_REDACTED]",
    ),
]


# ─── Scanner ─────────────────────────────────────────────────────────────────


def scan_for_pii(
    text: str,
    categories: Optional[List[str]] = None,
) -> DlpScanResult:
    """
    Scan text for PII and redact matches.

    Args:
        text: Text to scan
        categories: Categories to scan for (defaults to all 5)

    Returns:
        DlpScanResult with redacted text and findings list

    Example::

        result = scan_for_pii("SSN is 123-45-6789")
        print(result.redacted_text)  # "SSN is [SSN_REDACTED]"
        print(result.findings)       # [DlpFinding(category='ssn', ...)]
    """
    if not text:
        return DlpScanResult(redacted_text=text)

    active_categories: Set[str] = set(categories or ALL_DEFAULT_CATEGORIES)
    findings: List[DlpFinding] = []
    all_matches: List[dict] = []

    for pattern in PII_PATTERNS:
        if pattern.category not in active_categories:
            continue

        for match in pattern.regex.finditer(text):
            matched_text = match.group(0)

            if pattern.validate and not pattern.validate(matched_text):
                continue

            findings.append(
                DlpFinding(
                    category=pattern.category,
                    original_length=len(matched_text),
                    position=match.start(),
                )
            )

            all_matches.append(
                {
                    "start": match.start(),
                    "end": match.end(),
                    "category": pattern.category,
                    "token": pattern.redaction_token,
                }
            )

    if not findings:
        return DlpScanResult(redacted_text=text)

    # Sort descending by position, then by length (for overlaps)
    all_matches.sort(key=lambda m: (-m["start"], -(m["end"] - m["start"])))

    # Remove overlapping matches
    deduped = []
    last_start = float("inf")
    for m in all_matches:
        if m["end"] <= last_start:
            deduped.append(m)
            last_start = m["start"]

    # Apply redactions in reverse order
    redacted = text
    for m in deduped:
        redacted = redacted[: m["start"]] + m["token"] + redacted[m["end"] :]

    return DlpScanResult(redacted_text=redacted, findings=findings)
