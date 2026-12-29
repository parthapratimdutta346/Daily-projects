#!/usr/bin/env python3
"""Unit and CLI tests for sql_engine.py."""

import json
import subprocess
import sys
import unittest
from pathlib import Path

from sql_engine import (
    DatabaseEngine,
    FilterPlan,
    JoinPlan,
    LiteralExpr,
    Parser,
    SeqScanPlan,
    SqlError,
    fold_constants,
    tokenize,
)

PROJECT_DIR = Path(__file__).resolve().parent


class SqlEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.db = DatabaseEngine()
        self.db.execute_script(
            """
            CREATE TABLE users (id INT, name TEXT, dept TEXT, salary INT);
            INSERT INTO users VALUES
              (1, 'Alice', 'eng', 150),
              (2, 'Bob', 'eng', 120),
              (3, 'Clara', 'sales', 110),
              (4, 'Devon', 'ops', NULL);

            CREATE TABLE tasks (tid INT, user_id INT, title TEXT, points INT);
            INSERT INTO tasks VALUES
              (10, 1, 'Build parser', 5),
              (11, 1, 'Add optimizer', 8),
              (12, 2, 'Write docs', 3),
              (13, 99, 'Orphan task', 2);
            """
        )

    def test_constant_folding_and_boolean_simplification(self) -> None:
        tokens = tokenize("SELECT 1 + 2 * 3 AS val WHERE TRUE AND (10 > 2)")
        stmt = Parser(tokens).parse_select()
        folded_item = fold_constants(stmt.items[0].expr)
        folded_where = fold_constants(stmt.where)
        self.assertEqual(folded_item, LiteralExpr(7))
        self.assertEqual(folded_where, LiteralExpr(True))

        res = self.db.execute("SELECT 1 + 2 * 3 AS val, COALESCE(NULL, 'ok') AS fallback")
        self.assertEqual(res["rows"], [[7, "ok"]])

    def test_where_predicates_and_three_valued_nulls(self) -> None:
        res = self.db.execute(
            """
            SELECT name FROM users
            WHERE salary BETWEEN 115 AND 160
              AND dept IN ('eng', 'ops')
              AND name LIKE 'A%'
            """
        )
        self.assertEqual(res["rows"], [["Alice"]])

        null_eq = self.db.execute("SELECT name FROM users WHERE salary = NULL")
        self.assertEqual(null_eq["rows"], [])

        is_null = self.db.execute("SELECT name FROM users WHERE salary IS NULL")
        self.assertEqual(is_null["rows"], [["Devon"]])

        or_null = self.db.execute(
            "SELECT name FROM users WHERE name = 'Devon' OR salary > 140 ORDER BY name ASC"
        )
        self.assertEqual(or_null["rows"], [["Alice"], ["Devon"]])

    def test_inner_and_left_hash_joins(self) -> None:
        inner = self.db.execute(
            """
            SELECT u.name, t.title
            FROM users u
            INNER JOIN tasks t ON u.id = t.user_id
            ORDER BY t.tid ASC
            """
        )
        self.assertEqual(
            inner["rows"],
            [
                ["Alice", "Build parser"],
                ["Alice", "Add optimizer"],
                ["Bob", "Write docs"],
            ],
        )

        left = self.db.execute(
            """
            SELECT u.name, COUNT(t.tid) AS task_count, COALESCE(SUM(t.points), 0) AS total_pts
            FROM users u
            LEFT JOIN tasks t ON u.id = t.user_id
            GROUP BY u.name
            ORDER BY total_pts DESC, u.name ASC
            """
        )
        self.assertEqual(
            left["rows"],
            [
                ["Alice", 2, 13],
                ["Bob", 1, 3],
                ["Clara", 0, 0],
                ["Devon", 0, 0],
            ],
        )

    def test_predicate_pushdown_respects_join_semantics(self) -> None:
        stmt_inner = Parser(
            tokenize(
                """
                SELECT u.name, t.title
                FROM users u
                INNER JOIN tasks t ON u.id = t.user_id
                WHERE u.dept = 'eng' AND t.points >= 5
                """
            )
        ).parse_select()
        plan_inner = self.db.build_plan(stmt_inner)
        join_node = plan_inner.child
        self.assertIsInstance(join_node, JoinPlan)
        self.assertEqual(join_node.strategy, "HashJoin")
        self.assertIsInstance(join_node.left, SeqScanPlan)
        self.assertIsInstance(join_node.right, SeqScanPlan)
        self.assertIsNotNone(join_node.left.pushed_predicate)
        self.assertIsNotNone(join_node.right.pushed_predicate)

        stmt_left = Parser(
            tokenize(
                """
                SELECT u.name, t.title
                FROM users u
                LEFT JOIN tasks t ON u.id = t.user_id
                WHERE u.dept = 'eng' AND t.points IS NULL
                """
            )
        ).parse_select()
        plan_left = self.db.build_plan(stmt_left)
        self.assertIsInstance(plan_left.child, FilterPlan)
        left_join = plan_left.child.child
        self.assertIsInstance(left_join, JoinPlan)
        self.assertIsNotNone(left_join.left.pushed_predicate)
        self.assertIsNone(left_join.right.pushed_predicate)

        res_left = self.db.execute_statement(stmt_left)
        self.assertEqual(res_left["rows"], [])

    def test_nested_loop_join_for_non_equi_condition(self) -> None:
        res = self.db.execute(
            """
            SELECT u.name, t.title
            FROM users u
            INNER JOIN tasks t ON u.id < t.user_id AND t.tid = 13
            WHERE u.id <= 2
            ORDER BY u.id ASC
            """
        )
        self.assertEqual(res["rows"], [["Alice", "Orphan task"], ["Bob", "Orphan task"]])

    def test_group_by_having_distinct_limit_offset(self) -> None:
        res = self.db.execute(
            """
            SELECT dept, COUNT(*) AS headcount, ROUND(AVG(salary), 1) AS avg_sal
            FROM users
            GROUP BY dept
            HAVING COUNT(*) >= 1
            ORDER BY avg_sal DESC
            LIMIT 2 OFFSET 1
            """
        )
        self.assertEqual(res["rows"], [["sales", 1, 110.0], ["ops", 1, None]])

        distinct_res = self.db.execute(
            "SELECT DISTINCT dept FROM users ORDER BY dept ASC"
        )
        self.assertEqual(distinct_res["rows"], [["eng"], ["ops"], ["sales"]])

    def test_explain_and_errors(self) -> None:
        explain = self.db.execute(
            "EXPLAIN SELECT u.name FROM users u WHERE u.id = 1"
        )
        plan_text = "\n".join(r[0] for r in explain["rows"])
        self.assertIn("SeqScan(users AS u)", plan_text)
        self.assertIn("filter=[(u.id = 1)]", plan_text)

        with self.assertRaises(SqlError):
            self.db.execute("SELECT * FROM nonexistent")
        with self.assertRaises(SqlError):
            self.db.execute("SELECT 1 / 0")
        with self.assertRaises(SqlError):
            self.db.execute("SELECT id FROM users u1 JOIN users u2 ON u1.id = u2.id")

    def test_cli_demo_and_sample_script(self) -> None:
        demo_proc = subprocess.run(
            [sys.executable, str(PROJECT_DIR / "sql_engine.py"), "demo", "--json"],
            capture_output=True,
            text=True,
            check=True,
        )
        demo_payload = json.loads(demo_proc.stdout)
        self.assertEqual(demo_payload[-1]["type"], "SELECT")
        self.assertEqual(
            demo_payload[-1]["rows"],
            [
                ["Devon", 1, 500.0],
                ["Clara", 2, 305.5],
                ["Alice", 2, 165.5],
            ],
        )

        run_proc = subprocess.run(
            [
                sys.executable,
                str(PROJECT_DIR / "sql_engine.py"),
                "run",
                str(PROJECT_DIR / "sample_queries.sql"),
                "--json",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        run_payload = json.loads(run_proc.stdout)
        self.assertEqual(run_payload[-1]["columns"], ["team", "owned_services"])
        self.assertEqual(run_payload[-1]["rows"][-1], ["Security", 0])


if __name__ == "__main__":
    unittest.main()
