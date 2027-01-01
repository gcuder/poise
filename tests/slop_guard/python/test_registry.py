"""Coverage for the rule registry and rule selection."""

from __future__ import annotations

import unittest
from slop_guard import check_source, rule_names, selected_rules
from slop_guard.source import SourceFile

SLOP = "from typing import Any\n\n\ndef load(user: Any) -> Any:\n    return user\n"


class TestRegistry(unittest.TestCase):
    def test_every_rule_is_registered_once(self) -> None:
        names = rule_names()
        self.assertEqual(len(names), len(set(names)))
        self.assertIn("no-any-parameters", names)

    def test_unknown_rule_is_rejected(self) -> None:
        with self.assertRaises(KeyError):
            selected_rules(["no-such-rule"], None)

    def test_ignore_removes_a_rule(self) -> None:
        rules = selected_rules(None, ["no-any-parameters"])
        self.assertNotIn("no-any-parameters", [rule.name for rule in rules])

    def test_findings_are_sorted_by_position(self) -> None:
        findings = check_source(SourceFile.parse(SLOP))
        self.assertTrue(findings)
        positions = [(finding.line, finding.column) for finding in findings]
        self.assertEqual(positions, sorted(positions))


if __name__ == "__main__":
    unittest.main()
