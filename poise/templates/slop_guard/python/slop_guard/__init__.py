"""slop-guard: rules that reject low-evidence code and code smells.

The Python rules live here and read files with `ast`. `runner` runs them, and the Oxlint plugin
in `oxlint/` for TypeScript and JavaScript. Managed by poise: scripts/check_slop.py is the way in.
"""

from __future__ import annotations

from .diagnostics import Diagnostic
from .registry import RULES, check_file, check_source, rule_names, selected_rules
from .rule import Rule
from .source import SourceFile

__all__ = [
    "Diagnostic",
    "RULES",
    "Rule",
    "SourceFile",
    "check_file",
    "check_source",
    "rule_names",
    "selected_rules",
]
