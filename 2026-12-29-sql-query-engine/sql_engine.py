#!/usr/bin/env python3
"""Zero-dependency SQL parser, rule-based optimizer, and execution engine."""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable


class SqlError(Exception):
    """Base error raised for SQL lexing, parsing, planning, or execution issues."""


KEYWORDS = {
    "SELECT",
    "FROM",
    "WHERE",
    "AS",
    "JOIN",
    "INNER",
    "LEFT",
    "ON",
    "GROUP",
    "BY",
    "HAVING",
    "ORDER",
    "ASC",
    "DESC",
    "LIMIT",
    "OFFSET",
    "AND",
    "OR",
    "NOT",
    "IS",
    "NULL",
    "TRUE",
    "FALSE",
    "IN",
    "BETWEEN",
    "LIKE",
    "CREATE",
    "TABLE",
    "DROP",
    "INSERT",
    "INTO",
    "VALUES",
    "EXPLAIN",
    "DISTINCT",
}

MULTI_CHAR_OPS = {"!=", "<>", "<=", ">="}
SINGLE_CHAR_TOKENS = set("(),.;*+-/%=<>")


@dataclass(frozen=True)
class Token:
    kind: str  # KEYWORD, IDENT, NUMBER, STRING, OP, PUNCT, EOF
    value: str
    pos: int


def tokenize(sql: str) -> list[Token]:
    """Tokenize SQL text into a flat list of Tokens ending with EOF."""
    tokens: list[Token] = []
    i = 0
    n = len(sql)

    while i < n:
        ch = sql[i]

        if ch.isspace():
            i += 1
            continue

        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            newline = sql.find("\n", i + 2)
            i = n if newline == -1 else newline + 1
            continue

        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            if end == -1:
                raise SqlError(f"Unterminated block comment at position {i}")
            i = end + 2
            continue

        if ch == "'":
            start = i
            i += 1
            chars: list[str] = []
            closed = False
            while i < n:
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        chars.append("'")
                        i += 2
                    else:
                        i += 1
                        closed = True
                        break
                else:
                    chars.append(sql[i])
                    i += 1
            if not closed:
                raise SqlError(f"Unterminated string literal at position {start}")
            tokens.append(Token("STRING", "".join(chars), start))
            continue

        if ch == '"':
            start = i
            i += 1
            chars = []
            closed = False
            while i < n:
                if sql[i] == '"':
                    if i + 1 < n and sql[i + 1] == '"':
                        chars.append('"')
                        i += 2
                    else:
                        i += 1
                        closed = True
                        break
                else:
                    chars.append(sql[i])
                    i += 1
            if not closed:
                raise SqlError(f"Unterminated quoted identifier at position {start}")
            tokens.append(Token("IDENT", "".join(chars), start))
            continue

        if ch.isdigit():
            start = i
            has_dot = False
            while i < n and (sql[i].isdigit() or (sql[i] == "." and not has_dot)):
                if sql[i] == ".":
                    if i + 1 >= n or not sql[i + 1].isdigit():
                        break
                    has_dot = True
                i += 1
            tokens.append(Token("NUMBER", sql[start:i], start))
            continue

        if i + 1 < n and sql[i : i + 2] in MULTI_CHAR_OPS:
            op = sql[i : i + 2]
            if op == "<>":
                op = "!="
            tokens.append(Token("OP", op, i))
            i += 2
            continue

        if ch in SINGLE_CHAR_TOKENS:
            kind = "PUNCT" if ch in "(),.;" else "OP"
            tokens.append(Token(kind, ch, i))
            i += 1
            continue

        if ch.isalpha() or ch == "_":
            start = i
            while i < n and (sql[i].isalnum() or sql[i] == "_"):
                i += 1
            word = sql[start:i]
            upper = word.upper()
            if upper in KEYWORDS:
                tokens.append(Token("KEYWORD", upper, start))
            else:
                tokens.append(Token("IDENT", word, start))
            continue

        raise SqlError(f"Unexpected character {ch!r} at position {i}")

    tokens.append(Token("EOF", "", n))
    return tokens


@dataclass(frozen=True)
class LiteralExpr:
    value: Any


@dataclass(frozen=True)
class ColumnRefExpr:
    name: str
    table: str | None = None


@dataclass(frozen=True)
class UnaryOpExpr:
    op: str
    operand: Any


@dataclass(frozen=True)
class BinaryOpExpr:
    op: str
    left: Any
    right: Any


@dataclass(frozen=True)
class IsNullExpr:
    expr: Any
    negated: bool = False


@dataclass(frozen=True)
class InListExpr:
    expr: Any
    items: tuple[Any, ...]
    negated: bool = False


@dataclass(frozen=True)
class BetweenExpr:
    expr: Any
    low: Any
    high: Any
    negated: bool = False


@dataclass(frozen=True)
class FuncCallExpr:
    name: str
    args: tuple[Any, ...]
    star: bool = False


@dataclass(frozen=True)
class SelectItem:
    expr: Any
    alias: str | None = None
    star: bool = False
    star_table: str | None = None


@dataclass(frozen=True)
class TableRef:
    name: str
    alias: str | None = None

    @property
    def exposed_name(self) -> str:
        return self.alias or self.name


@dataclass(frozen=True)
class JoinClause:
    join_type: str
    table: TableRef
    condition: Any


@dataclass(frozen=True)
class OrderItem:
    expr: Any
    descending: bool = False


@dataclass(frozen=True)
class SelectStmt:
    items: tuple[SelectItem, ...]
    from_table: TableRef | None
    joins: tuple[JoinClause, ...] = ()
    where: Any = None
    group_by: tuple[Any, ...] = ()
    having: Any = None
    order_by: tuple[OrderItem, ...] = ()
    limit: int | None = None
    offset: int = 0
    distinct: bool = False


@dataclass(frozen=True)
class CreateTableStmt:
    name: str
    columns: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class DropTableStmt:
    name: str


@dataclass(frozen=True)
class InsertStmt:
    table: str
    columns: tuple[str, ...] | None
    rows: tuple[tuple[Any, ...], ...]


@dataclass(frozen=True)
class ExplainStmt:
    inner: SelectStmt


class Parser:
    """Recursive-descent SQL parser supporting DDL, DML, and analytical SELECT."""

    def __init__(self, tokens: list[Token]) -> None:
        self.tokens = tokens
        self.pos = 0

    def current(self) -> Token:
        return self.tokens[self.pos]

    def peek(self, offset: int = 1) -> Token:
        idx = min(self.pos + offset, len(self.tokens) - 1)
        return self.tokens[idx]

    def match(self, kind: str, value: str | None = None) -> Token | None:
        tok = self.current()
        if tok.kind == kind and (value is None or tok.value == value):
            self.pos += 1
            return tok
        return None

    def expect(self, kind: str, value: str | None = None) -> Token:
        tok = self.match(kind, value)
        if tok is None:
            expected = f"{kind} {value}" if value else kind
            got = f"{self.current().kind}({self.current().value!r})"
            raise SqlError(f"Expected {expected}, got {got} at position {self.current().pos}")
        return tok

    def parse_script(self) -> list[Any]:
        stmts: list[Any] = []
        while self.current().kind != "EOF":
            while self.match("PUNCT", ";"):
                pass
            if self.current().kind == "EOF":
                break
            stmts.append(self.parse_statement())
            self.match("PUNCT", ";")
        return stmts

    def parse_statement(self) -> Any:
        tok = self.current()
        if tok.kind != "KEYWORD":
            raise SqlError(f"Unexpected token {tok.value!r} at position {tok.pos}")
        if tok.value == "EXPLAIN":
            self.pos += 1
            return ExplainStmt(self.parse_select())
        if tok.value == "SELECT":
            return self.parse_select()
        if tok.value == "CREATE":
            return self.parse_create_table()
        if tok.value == "DROP":
            return self.parse_drop_table()
        if tok.value == "INSERT":
            return self.parse_insert()
        raise SqlError(f"Unsupported statement starting with {tok.value!r} at position {tok.pos}")

    def _parse_ident(self) -> str:
        tok = self.current()
        if tok.kind == "IDENT":
            self.pos += 1
            return tok.value
        raise SqlError(f"Expected identifier, got {tok.kind}({tok.value!r}) at position {tok.pos}")

    def parse_create_table(self) -> CreateTableStmt:
        self.expect("KEYWORD", "CREATE")
        self.expect("KEYWORD", "TABLE")
        name = self._parse_ident()
        self.expect("PUNCT", "(")
        cols: list[tuple[str, str]] = []
        while True:
            col_name = self._parse_ident()
            col_type = self._parse_ident().upper()
            cols.append((col_name, col_type))
            if not self.match("PUNCT", ","):
                break
        self.expect("PUNCT", ")")
        return CreateTableStmt(name, tuple(cols))

    def parse_drop_table(self) -> DropTableStmt:
        self.expect("KEYWORD", "DROP")
        self.expect("KEYWORD", "TABLE")
        return DropTableStmt(self._parse_ident())

    def parse_insert(self) -> InsertStmt:
        self.expect("KEYWORD", "INSERT")
        self.expect("KEYWORD", "INTO")
        table = self._parse_ident()
        columns: tuple[str, ...] | None = None
        if self.match("PUNCT", "("):
            col_list: list[str] = []
            while True:
                col_list.append(self._parse_ident())
                if not self.match("PUNCT", ","):
                    break
            self.expect("PUNCT", ")")
            columns = tuple(col_list)
        self.expect("KEYWORD", "VALUES")
        rows: list[tuple[Any, ...]] = []
        while True:
            self.expect("PUNCT", "(")
            vals: list[Any] = []
            while True:
                vals.append(self.parse_expr())
                if not self.match("PUNCT", ","):
                    break
            self.expect("PUNCT", ")")
            rows.append(tuple(vals))
            if not self.match("PUNCT", ","):
                break
        return InsertStmt(table, columns, tuple(rows))

    def parse_select(self) -> SelectStmt:
        self.expect("KEYWORD", "SELECT")
        distinct = bool(self.match("KEYWORD", "DISTINCT"))
        items = self._parse_select_items()

        from_table: TableRef | None = None
        joins: list[JoinClause] = []
        if self.match("KEYWORD", "FROM"):
            from_table = self._parse_table_ref()
            while True:
                join_type: str | None = None
                if self.match("KEYWORD", "INNER"):
                    self.expect("KEYWORD", "JOIN")
                    join_type = "INNER"
                elif self.match("KEYWORD", "LEFT"):
                    self.expect("KEYWORD", "JOIN")
                    join_type = "LEFT"
                elif self.match("KEYWORD", "JOIN"):
                    join_type = "INNER"
                if join_type is None:
                    break
                right_table = self._parse_table_ref()
                self.expect("KEYWORD", "ON")
                cond = self.parse_expr()
                joins.append(JoinClause(join_type, right_table, cond))

        where = self.parse_expr() if self.match("KEYWORD", "WHERE") else None

        group_by: list[Any] = []
        if self.match("KEYWORD", "GROUP"):
            self.expect("KEYWORD", "BY")
            while True:
                group_by.append(self.parse_expr())
                if not self.match("PUNCT", ","):
                    break

        having = self.parse_expr() if self.match("KEYWORD", "HAVING") else None

        order_by: list[OrderItem] = []
        if self.match("KEYWORD", "ORDER"):
            self.expect("KEYWORD", "BY")
            while True:
                expr = self.parse_expr()
                descending = False
                if self.match("KEYWORD", "DESC"):
                    descending = True
                else:
                    self.match("KEYWORD", "ASC")
                order_by.append(OrderItem(expr, descending))
                if not self.match("PUNCT", ","):
                    break

        limit: int | None = None
        if self.match("KEYWORD", "LIMIT"):
            tok = self.expect("NUMBER")
            limit = int(float(tok.value))

        offset = 0
        if self.match("KEYWORD", "OFFSET"):
            tok = self.expect("NUMBER")
            offset = int(float(tok.value))

        return SelectStmt(
            items=tuple(items),
            from_table=from_table,
            joins=tuple(joins),
            where=where,
            group_by=tuple(group_by),
            having=having,
            order_by=tuple(order_by),
            limit=limit,
            offset=offset,
            distinct=distinct,
        )

    def _parse_select_items(self) -> list[SelectItem]:
        items: list[SelectItem] = []
        while True:
            if self.match("OP", "*"):
                items.append(SelectItem(expr=None, star=True))
            elif (
                self.current().kind == "IDENT"
                and self.peek(1).kind == "PUNCT"
                and self.peek(1).value == "."
                and self.peek(2).kind == "OP"
                and self.peek(2).value == "*"
            ):
                table_name = self._parse_ident()
                self.expect("PUNCT", ".")
                self.expect("OP", "*")
                items.append(SelectItem(expr=None, star=True, star_table=table_name))
            else:
                expr = self.parse_expr()
                alias: str | None = None
                if self.match("KEYWORD", "AS"):
                    alias = self._parse_ident()
                elif self.current().kind == "IDENT":
                    alias = self._parse_ident()
                items.append(SelectItem(expr=expr, alias=alias))

            if not self.match("PUNCT", ","):
                break
        return items

    def _parse_table_ref(self) -> TableRef:
        name = self._parse_ident()
        alias: str | None = None
        if self.match("KEYWORD", "AS"):
            alias = self._parse_ident()
        elif self.current().kind == "IDENT":
            alias = self._parse_ident()
        return TableRef(name, alias)

    def parse_expr(self) -> Any:
        return self._parse_or()

    def _parse_or(self) -> Any:
        left = self._parse_and()
        while self.match("KEYWORD", "OR"):
            right = self._parse_and()
            left = BinaryOpExpr("OR", left, right)
        return left

    def _parse_and(self) -> Any:
        left = self._parse_not()
        while self.match("KEYWORD", "AND"):
            right = self._parse_not()
            left = BinaryOpExpr("AND", left, right)
        return left

    def _parse_not(self) -> Any:
        if self.match("KEYWORD", "NOT"):
            return UnaryOpExpr("NOT", self._parse_not())
        return self._parse_comparison()

    def _parse_comparison(self) -> Any:
        left = self._parse_additive()

        if self.match("KEYWORD", "IS"):
            negated = bool(self.match("KEYWORD", "NOT"))
            self.expect("KEYWORD", "NULL")
            return IsNullExpr(left, negated=negated)

        negated = bool(self.match("KEYWORD", "NOT"))
        if self.match("KEYWORD", "IN"):
            self.expect("PUNCT", "(")
            items: list[Any] = []
            while True:
                items.append(self.parse_expr())
                if not self.match("PUNCT", ","):
                    break
            self.expect("PUNCT", ")")
            return InListExpr(left, tuple(items), negated=negated)

        if self.match("KEYWORD", "BETWEEN"):
            low = self._parse_additive()
            self.expect("KEYWORD", "AND")
            high = self._parse_additive()
            return BetweenExpr(left, low, high, negated=negated)

        if self.match("KEYWORD", "LIKE"):
            pattern = self._parse_additive()
            return BinaryOpExpr("NOT LIKE" if negated else "LIKE", left, pattern)

        if negated:
            raise SqlError(f"Unexpected NOT at position {self.current().pos}")

        tok = self.current()
        if tok.kind == "OP" and tok.value in {"=", "!=", "<", "<=", ">", ">="}:
            self.pos += 1
            right = self._parse_additive()
            return BinaryOpExpr(tok.value, left, right)

        return left

    def _parse_additive(self) -> Any:
        left = self._parse_multiplicative()
        while self.current().kind == "OP" and self.current().value in {"+", "-"}:
            op = self.current().value
            self.pos += 1
            right = self._parse_multiplicative()
            left = BinaryOpExpr(op, left, right)
        return left

    def _parse_multiplicative(self) -> Any:
        left = self._parse_unary()
        while self.current().kind == "OP" and self.current().value in {"*", "/", "%"}:
            op = self.current().value
            self.pos += 1
            right = self._parse_unary()
            left = BinaryOpExpr(op, left, right)
        return left

    def _parse_unary(self) -> Any:
        if self.current().kind == "OP" and self.current().value in {"+", "-"}:
            op = self.current().value
            self.pos += 1
            return UnaryOpExpr(op, self._parse_unary())
        return self._parse_primary()

    def _parse_primary(self) -> Any:
        tok = self.current()

        if self.match("PUNCT", "("):
            expr = self.parse_expr()
            self.expect("PUNCT", ")")
            return expr

        if self.match("NUMBER"):
            val = float(tok.value) if "." in tok.value else int(tok.value)
            return LiteralExpr(val)

        if self.match("STRING"):
            return LiteralExpr(tok.value)

        if self.match("KEYWORD", "NULL"):
            return LiteralExpr(None)

        if self.match("KEYWORD", "TRUE"):
            return LiteralExpr(True)

        if self.match("KEYWORD", "FALSE"):
            return LiteralExpr(False)

        if tok.kind == "IDENT":
            self.pos += 1
            if self.match("PUNCT", "("):
                if self.match("OP", "*"):
                    self.expect("PUNCT", ")")
                    return FuncCallExpr(tok.value.upper(), (), star=True)
                args: list[Any] = []
                if not self.match("PUNCT", ")"):
                    while True:
                        args.append(self.parse_expr())
                        if not self.match("PUNCT", ","):
                            break
                    self.expect("PUNCT", ")")
                return FuncCallExpr(tok.value.upper(), tuple(args))

            if self.match("PUNCT", "."):
                col_name = self._parse_ident()
                return ColumnRefExpr(col_name, table=tok.value)

            return ColumnRefExpr(tok.value)

        raise SqlError(f"Unexpected token {tok.kind}({tok.value!r}) at position {tok.pos}")


AGGREGATE_FUNCS = {"COUNT", "SUM", "AVG", "MIN", "MAX"}


def format_expr(expr: Any) -> str:
    """Render an expression AST back to readable SQL text."""
    if isinstance(expr, LiteralExpr):
        if expr.value is None:
            return "NULL"
        if isinstance(expr.value, bool):
            return "TRUE" if expr.value else "FALSE"
        if isinstance(expr.value, str):
            return "'" + expr.value.replace("'", "''") + "'"
        return repr(expr.value)
    if isinstance(expr, ColumnRefExpr):
        return f"{expr.table}.{expr.name}" if expr.table else expr.name
    if isinstance(expr, UnaryOpExpr):
        inner = format_expr(expr.operand)
        return f"NOT {inner}" if expr.op == "NOT" else f"{expr.op}{inner}"
    if isinstance(expr, BinaryOpExpr):
        return f"({format_expr(expr.left)} {expr.op} {format_expr(expr.right)})"
    if isinstance(expr, IsNullExpr):
        suffix = "IS NOT NULL" if expr.negated else "IS NULL"
        return f"{format_expr(expr.expr)} {suffix}"
    if isinstance(expr, InListExpr):
        neg = "NOT " if expr.negated else ""
        items = ", ".join(format_expr(x) for x in expr.items)
        return f"{format_expr(expr.expr)} {neg}IN ({items})"
    if isinstance(expr, BetweenExpr):
        neg = "NOT " if expr.negated else ""
        return f"{format_expr(expr.expr)} {neg}BETWEEN {format_expr(expr.low)} AND {format_expr(expr.high)}"
    if isinstance(expr, FuncCallExpr):
        args = "*" if expr.star else ", ".join(format_expr(a) for a in expr.args)
        return f"{expr.name}({args})"
    return str(expr)


def collect_columns(expr: Any) -> set[tuple[str | None, str]]:
    """Return all (table_or_none, col_name) references appearing in an expression."""
    if isinstance(expr, ColumnRefExpr):
        return {(expr.table, expr.name)}
    if isinstance(expr, UnaryOpExpr):
        return collect_columns(expr.operand)
    if isinstance(expr, BinaryOpExpr):
        return collect_columns(expr.left) | collect_columns(expr.right)
    if isinstance(expr, IsNullExpr):
        return collect_columns(expr.expr)
    if isinstance(expr, InListExpr):
        cols = collect_columns(expr.expr)
        for item in expr.items:
            cols |= collect_columns(item)
        return cols
    if isinstance(expr, BetweenExpr):
        return collect_columns(expr.expr) | collect_columns(expr.low) | collect_columns(expr.high)
    if isinstance(expr, FuncCallExpr):
        cols: set[tuple[str | None, str]] = set()
        for arg in expr.args:
            cols |= collect_columns(arg)
        return cols
    return set()


def _like_to_regex(pattern: str) -> re.Pattern[str]:
    parts = ["^"]
    for ch in pattern:
        if ch == "%":
            parts.append(".*")
        elif ch == "_":
            parts.append(".")
        else:
            parts.append(re.escape(ch))
    parts.append("$")
    return re.compile("".join(parts), re.DOTALL)


def _sql_and(a: Any, b: Any) -> Any:
    if a is False or b is False:
        return False
    if a is True and b is True:
        return True
    return None


def _sql_or(a: Any, b: Any) -> Any:
    if a is True or b is True:
        return True
    if a is False and b is False:
        return False
    return None


def _compare_values(op: str, lv: Any, rv: Any) -> Any:
    if lv is None or rv is None:
        return None
    if op == "=":
        return lv == rv
    if op == "!=":
        return lv != rv
    if op == "<":
        return lv < rv
    if op == "<=":
        return lv <= rv
    if op == ">":
        return lv > rv
    if op == ">=":
        return lv >= rv
    raise SqlError(f"Unknown comparison operator: {op}")


def _arith_values(op: str, lv: Any, rv: Any) -> Any:
    if lv is None or rv is None:
        return None
    if op == "+":
        return lv + rv
    if op == "-":
        return lv - rv
    if op == "*":
        return lv * rv
    if op == "/":
        if rv == 0:
            raise SqlError("Division by zero")
        return lv / rv
    if op == "%":
        if rv == 0:
            raise SqlError("Modulo by zero")
        return lv % rv
    raise SqlError(f"Unknown arithmetic operator: {op}")


SCALAR_FUNCS: dict[str, Callable[..., Any]] = {
    "UPPER": lambda x: None if x is None else str(x).upper(),
    "LOWER": lambda x: None if x is None else str(x).lower(),
    "LENGTH": lambda x: None if x is None else len(str(x)),
    "ABS": lambda x: None if x is None else abs(x),
    "ROUND": lambda x, n=0: None if x is None else round(x, int(n)),
    "COALESCE": lambda *args: next((a for a in args if a is not None), None),
}


def fold_constants(expr: Any) -> Any:
    """Fold pure literal sub-expressions and simplify boolean identities."""
    if expr is None or isinstance(expr, (LiteralExpr, ColumnRefExpr)):
        return expr

    if isinstance(expr, UnaryOpExpr):
        operand = fold_constants(expr.operand)
        if isinstance(operand, LiteralExpr):
            if expr.op == "NOT":
                val = None if operand.value is None else (not bool(operand.value))
                return LiteralExpr(val)
            if expr.op == "-":
                return LiteralExpr(None if operand.value is None else -operand.value)
            if expr.op == "+":
                return LiteralExpr(None if operand.value is None else +operand.value)
        return UnaryOpExpr(expr.op, operand)

    if isinstance(expr, BinaryOpExpr):
        left = fold_constants(expr.left)
        right = fold_constants(expr.right)
        if expr.op == "AND":
            if isinstance(left, LiteralExpr):
                if left.value is False:
                    return LiteralExpr(False)
                if left.value is True:
                    return right
            if isinstance(right, LiteralExpr):
                if right.value is False:
                    return LiteralExpr(False)
                if right.value is True:
                    return left
        elif expr.op == "OR":
            if isinstance(left, LiteralExpr):
                if left.value is True:
                    return LiteralExpr(True)
                if left.value is False:
                    return right
            if isinstance(right, LiteralExpr):
                if right.value is True:
                    return LiteralExpr(True)
                if right.value is False:
                    return left

        if isinstance(left, LiteralExpr) and isinstance(right, LiteralExpr):
            if expr.op in {"=", "!=", "<", "<=", ">", ">="}:
                return LiteralExpr(_compare_values(expr.op, left.value, right.value))
            if expr.op in {"+", "-", "*", "/", "%"}:
                return LiteralExpr(_arith_values(expr.op, left.value, right.value))
            if expr.op in {"LIKE", "NOT LIKE"}:
                if left.value is None or right.value is None:
                    return LiteralExpr(None)
                matched = bool(_like_to_regex(str(right.value)).match(str(left.value)))
                return LiteralExpr(not matched if expr.op == "NOT LIKE" else matched)
        return BinaryOpExpr(expr.op, left, right)

    if isinstance(expr, IsNullExpr):
        inner = fold_constants(expr.expr)
        if isinstance(inner, LiteralExpr):
            res = inner.value is None
            return LiteralExpr(not res if expr.negated else res)
        return IsNullExpr(inner, expr.negated)

    if isinstance(expr, InListExpr):
        inner = fold_constants(expr.expr)
        items = tuple(fold_constants(i) for i in expr.items)
        return InListExpr(inner, items, expr.negated)

    if isinstance(expr, BetweenExpr):
        inner = fold_constants(expr.expr)
        low = fold_constants(expr.low)
        high = fold_constants(expr.high)
        if (
            isinstance(inner, LiteralExpr)
            and isinstance(low, LiteralExpr)
            and isinstance(high, LiteralExpr)
        ):
            if inner.value is None or low.value is None or high.value is None:
                return LiteralExpr(None)
            inside = low.value <= inner.value <= high.value
            return LiteralExpr(not inside if expr.negated else inside)
        return BetweenExpr(inner, low, high, expr.negated)

    if isinstance(expr, FuncCallExpr):
        args = tuple(fold_constants(a) for a in expr.args)
        if (
            not expr.star
            and expr.name in SCALAR_FUNCS
            and all(isinstance(a, LiteralExpr) for a in args)
        ):
            return LiteralExpr(SCALAR_FUNCS[expr.name](*(a.value for a in args)))
        return FuncCallExpr(expr.name, args, expr.star)

    return expr


@dataclass
class RowScope:
    """Binds column values for a row, supporting both qualified and unqualified lookup."""

    columns: list[tuple[str | None, str]]
    values: list[Any]
    agg_values: dict[str, Any] = field(default_factory=dict)

    def resolve(self, table: str | None, name: str) -> Any:
        if table is not None:
            matches = [
                self.values[idx]
                for idx, (tbl, col) in enumerate(self.columns)
                if tbl == table and col == name
            ]
            if not matches:
                raise SqlError(f"Unknown column: {table}.{name}")
            return matches[0]

        matches = [
            self.values[idx]
            for idx, (_, col) in enumerate(self.columns)
            if col == name
        ]
        if not matches:
            raise SqlError(f"Unknown column: {name}")
        if len(matches) > 1:
            raise SqlError(f"Ambiguous column reference: {name}")
        return matches[0]


def eval_expr(expr: Any, scope: RowScope) -> Any:
    """Evaluate a scalar or post-aggregation expression against a RowScope."""
    if isinstance(expr, LiteralExpr):
        return expr.value

    if isinstance(expr, ColumnRefExpr):
        key = format_expr(expr)
        if key in scope.agg_values:
            return scope.agg_values[key]
        return scope.resolve(expr.table, expr.name)

    if isinstance(expr, FuncCallExpr):
        key = format_expr(expr)
        if expr.name in AGGREGATE_FUNCS:
            if key not in scope.agg_values:
                raise SqlError(f"Aggregate {key} evaluated outside aggregation context")
            return scope.agg_values[key]
        if expr.name not in SCALAR_FUNCS:
            raise SqlError(f"Unknown function: {expr.name}")
        arg_vals = [eval_expr(a, scope) for a in expr.args]
        return SCALAR_FUNCS[expr.name](*arg_vals)

    if isinstance(expr, UnaryOpExpr):
        val = eval_expr(expr.operand, scope)
        if expr.op == "NOT":
            return None if val is None else (not bool(val))
        if expr.op == "-":
            return None if val is None else -val
        if expr.op == "+":
            return None if val is None else +val
        raise SqlError(f"Unknown unary operator: {expr.op}")

    if isinstance(expr, BinaryOpExpr):
        if expr.op == "AND":
            return _sql_and(eval_expr(expr.left, scope), eval_expr(expr.right, scope))
        if expr.op == "OR":
            return _sql_or(eval_expr(expr.left, scope), eval_expr(expr.right, scope))

        lv = eval_expr(expr.left, scope)
        rv = eval_expr(expr.right, scope)
        if expr.op in {"=", "!=", "<", "<=", ">", ">="}:
            return _compare_values(expr.op, lv, rv)
        if expr.op in {"+", "-", "*", "/", "%"}:
            return _arith_values(expr.op, lv, rv)
        if expr.op in {"LIKE", "NOT LIKE"}:
            if lv is None or rv is None:
                return None
            matched = bool(_like_to_regex(str(rv)).match(str(lv)))
            return not matched if expr.op == "NOT LIKE" else matched
        raise SqlError(f"Unknown binary operator: {expr.op}")

    if isinstance(expr, IsNullExpr):
        is_null = eval_expr(expr.expr, scope) is None
        return not is_null if expr.negated else is_null

    if isinstance(expr, InListExpr):
        target = eval_expr(expr.expr, scope)
        if target is None:
            return None
        has_null = False
        for item in expr.items:
            iv = eval_expr(item, scope)
            if iv is None:
                has_null = True
            elif target == iv:
                return False if expr.negated else True
        if has_null:
            return None
        return True if expr.negated else False

    if isinstance(expr, BetweenExpr):
        val = eval_expr(expr.expr, scope)
        low = eval_expr(expr.low, scope)
        high = eval_expr(expr.high, scope)
        if val is None or low is None or high is None:
            return None
        inside = low <= val <= high
        return not inside if expr.negated else inside

    raise SqlError(f"Cannot evaluate expression node: {expr!r}")


@dataclass
class PlanNode:
    """Base class for physical relational algebra operators."""

    schema: list[tuple[str | None, str]]

    def explain_lines(self, indent: int = 0) -> list[str]:
        raise NotImplementedError


@dataclass
class ValuesScanPlan(PlanNode):
    def explain_lines(self, indent: int = 0) -> list[str]:
        return ["  " * indent + "ValuesScan (1 dummy row)"]


@dataclass
class SeqScanPlan(PlanNode):
    table_name: str
    exposed_name: str
    pushed_predicate: Any = None
    projected_cols: list[str] | None = None

    def explain_lines(self, indent: int = 0) -> list[str]:
        pad = "  " * indent
        alias_str = f" AS {self.exposed_name}" if self.exposed_name != self.table_name else ""
        parts = [f"SeqScan({self.table_name}{alias_str})"]
        if self.pushed_predicate is not None:
            parts.append(f"filter=[{format_expr(self.pushed_predicate)}]")
        if self.projected_cols is not None:
            parts.append(f"cols=[{', '.join(self.projected_cols)}]")
        return [pad + " ".join(parts)]


@dataclass
class FilterPlan(PlanNode):
    child: PlanNode
    predicate: Any

    def explain_lines(self, indent: int = 0) -> list[str]:
        lines = ["  " * indent + f"Filter({format_expr(self.predicate)})"]
        lines.extend(self.child.explain_lines(indent + 1))
        return lines


@dataclass
class JoinPlan(PlanNode):
    left: PlanNode
    right: PlanNode
    join_type: str
    condition: Any
    strategy: str
    left_key: Any = None
    right_key: Any = None

    def explain_lines(self, indent: int = 0) -> list[str]:
        pad = "  " * indent
        if self.strategy == "HashJoin":
            desc = (
                f"HashJoin({self.join_type}, "
                f"{format_expr(self.left_key)} = {format_expr(self.right_key)})"
            )
        else:
            desc = f"NestedLoopJoin({self.join_type}, {format_expr(self.condition)})"
        lines = [pad + desc]
        lines.extend(self.left.explain_lines(indent + 1))
        lines.extend(self.right.explain_lines(indent + 1))
        return lines


@dataclass
class AggregatePlan(PlanNode):
    child: PlanNode
    group_by: tuple[Any, ...]
    aggregates: tuple[FuncCallExpr, ...]
    having: Any = None

    def explain_lines(self, indent: int = 0) -> list[str]:
        pad = "  " * indent
        groups = ", ".join(format_expr(g) for g in self.group_by) or "()"
        aggs = ", ".join(format_expr(a) for a in self.aggregates)
        desc = f"HashAggregate(group=[{groups}], aggs=[{aggs}]"
        if self.having is not None:
            desc += f", having=[{format_expr(self.having)}]"
        desc += ")"
        lines = [pad + desc]
        lines.extend(self.child.explain_lines(indent + 1))
        return lines


@dataclass
class SortPlan(PlanNode):
    child: PlanNode
    order_by: tuple[OrderItem, ...]

    def explain_lines(self, indent: int = 0) -> list[str]:
        spec = ", ".join(
            f"{format_expr(o.expr)} {'DESC' if o.descending else 'ASC'}" for o in self.order_by
        )
        lines = ["  " * indent + f"Sort({spec})"]
        lines.extend(self.child.explain_lines(indent + 1))
        return lines


@dataclass
class LimitPlan(PlanNode):
    child: PlanNode
    limit: int | None
    offset: int = 0

    def explain_lines(self, indent: int = 0) -> list[str]:
        lines = ["  " * indent + f"Limit(limit={self.limit}, offset={self.offset})"]
        lines.extend(self.child.explain_lines(indent + 1))
        return lines


@dataclass
class ProjectPlan(PlanNode):
    child: PlanNode
    items: tuple[SelectItem, ...]
    output_names: list[str]
    distinct: bool = False

    def explain_lines(self, indent: int = 0) -> list[str]:
        prefix = "Distinct " if self.distinct else ""
        lines = ["  " * indent + f"{prefix}Project([{', '.join(self.output_names)}])"]
        lines.extend(self.child.explain_lines(indent + 1))
        return lines


def _split_conjuncts(expr: Any) -> list[Any]:
    if expr is None:
        return []
    if isinstance(expr, BinaryOpExpr) and expr.op == "AND":
        return _split_conjuncts(expr.left) + _split_conjuncts(expr.right)
    return [expr]


def _join_conjuncts(exprs: list[Any]) -> Any:
    if not exprs:
        return None
    acc = exprs[0]
    for item in exprs[1:]:
        acc = BinaryOpExpr("AND", acc, item)
    return acc


def _can_bind_to_schema(
    cols: set[tuple[str | None, str]], schema: list[tuple[str | None, str]]
) -> bool:
    for tbl, name in cols:
        if tbl is not None:
            if not any(st == tbl and sc == name for st, sc in schema):
                return False
        else:
            matches = [1 for _, sc in schema if sc == name]
            if len(matches) != 1:
                return False
    return True


def _extract_aggregates(expr: Any, out: list[FuncCallExpr]) -> None:
    if isinstance(expr, FuncCallExpr):
        if expr.name in AGGREGATE_FUNCS:
            if expr not in out:
                out.append(expr)
            return
        for a in expr.args:
            _extract_aggregates(a, out)
    elif isinstance(expr, UnaryOpExpr):
        _extract_aggregates(expr.operand, out)
    elif isinstance(expr, BinaryOpExpr):
        _extract_aggregates(expr.left, out)
        _extract_aggregates(expr.right, out)
    elif isinstance(expr, IsNullExpr):
        _extract_aggregates(expr.expr, out)
    elif isinstance(expr, InListExpr):
        _extract_aggregates(expr.expr, out)
        for i in expr.items:
            _extract_aggregates(i, out)
    elif isinstance(expr, BetweenExpr):
        _extract_aggregates(expr.expr, out)
        _extract_aggregates(expr.low, out)
        _extract_aggregates(expr.high, out)


@dataclass
class TableData:
    name: str
    columns: list[tuple[str, str]]
    rows: list[list[Any]] = field(default_factory=list)

    @property
    def column_names(self) -> list[str]:
        return [c[0] for c in self.columns]


class DatabaseEngine:
    """In-memory relational database engine with planner, optimizer, and executor."""

    def __init__(self) -> None:
        self.tables: dict[str, TableData] = {}

    def _get_table(self, name: str) -> TableData:
        if name not in self.tables:
            raise SqlError(f"Table does not exist: {name}")
        return self.tables[name]

    def build_plan(self, stmt: SelectStmt) -> PlanNode:
        """Build and optimize a physical execution plan for a SELECT statement."""
        if stmt.from_table is None:
            base: PlanNode = ValuesScanPlan(schema=[])
        else:
            tbl = self._get_table(stmt.from_table.name)
            exposed = stmt.from_table.exposed_name
            schema = [(exposed, col) for col in tbl.column_names]
            base = SeqScanPlan(schema=schema, table_name=tbl.name, exposed_name=exposed)

            for join in stmt.joins:
                rtbl = self._get_table(join.table.name)
                rexposed = join.table.exposed_name
                rschema = [(rexposed, col) for col in rtbl.column_names]
                right_node: PlanNode = SeqScanPlan(
                    schema=rschema, table_name=rtbl.name, exposed_name=rexposed
                )
                cond = fold_constants(join.condition)
                strategy, lkey, rkey = self._choose_join_strategy(cond, base.schema, rschema)
                base = JoinPlan(
                    schema=base.schema + rschema,
                    left=base,
                    right=right_node,
                    join_type=join.join_type,
                    condition=cond,
                    strategy=strategy,
                    left_key=lkey,
                    right_key=rkey,
                )

        if stmt.where is not None:
            folded_where = fold_constants(stmt.where)
            if not (isinstance(folded_where, LiteralExpr) and folded_where.value is True):
                base = FilterPlan(schema=base.schema, child=base, predicate=folded_where)

        base = self._push_predicates(base)

        aggs: list[FuncCallExpr] = []
        for item in stmt.items:
            if item.expr is not None:
                _extract_aggregates(item.expr, aggs)
        if stmt.having is not None:
            _extract_aggregates(stmt.having, aggs)
        for ord_item in stmt.order_by:
            _extract_aggregates(ord_item.expr, aggs)

        if stmt.group_by or aggs:
            having = fold_constants(stmt.having) if stmt.having is not None else None
            base = AggregatePlan(
                schema=base.schema,
                child=base,
                group_by=stmt.group_by,
                aggregates=tuple(aggs),
                having=having,
            )

        output_names, expanded_items = self._resolve_projection(stmt.items, base.schema)

        if stmt.order_by:
            alias_map = {
                item.alias: item.expr
                for item in expanded_items
                if item.alias and item.expr is not None
            }
            resolved_order = tuple(
                OrderItem(self._substitute_aliases(o.expr, alias_map), o.descending)
                for o in stmt.order_by
            )
            base = SortPlan(schema=base.schema, child=base, order_by=resolved_order)

        base = ProjectPlan(
            schema=base.schema,
            child=base,
            items=tuple(expanded_items),
            output_names=output_names,
            distinct=stmt.distinct,
        )

        if stmt.limit is not None or stmt.offset > 0:
            base = LimitPlan(
                schema=base.schema, child=base, limit=stmt.limit, offset=stmt.offset
            )

        self._annotate_scan_projections(base, stmt)
        return base

    def _choose_join_strategy(
        self,
        cond: Any,
        left_schema: list[tuple[str | None, str]],
        right_schema: list[tuple[str | None, str]],
    ) -> tuple[str, Any, Any]:
        for conj in _split_conjuncts(cond):
            if isinstance(conj, BinaryOpExpr) and conj.op == "=":
                lcols = collect_columns(conj.left)
                rcols = collect_columns(conj.right)
                if lcols and rcols:
                    if _can_bind_to_schema(lcols, left_schema) and _can_bind_to_schema(
                        rcols, right_schema
                    ):
                        return "HashJoin", conj.left, conj.right
                    if _can_bind_to_schema(rcols, left_schema) and _can_bind_to_schema(
                        lcols, right_schema
                    ):
                        return "HashJoin", conj.right, conj.left
        return "NestedLoopJoin", None, None

    def _push_predicates(self, node: PlanNode) -> PlanNode:
        if isinstance(node, FilterPlan):
            child = self._push_predicates(node.child)
            remaining: list[Any] = []
            for pred in _split_conjuncts(node.predicate):
                pushed, new_child = self._try_push_single_predicate(pred, child)
                child = new_child
                if not pushed:
                    remaining.append(pred)
            if not remaining:
                return child
            return FilterPlan(schema=node.schema, child=child, predicate=_join_conjuncts(remaining))

        if isinstance(node, JoinPlan):
            node.left = self._push_predicates(node.left)
            node.right = self._push_predicates(node.right)
            return node

        return node

    def _try_push_single_predicate(self, pred: Any, node: PlanNode) -> tuple[bool, PlanNode]:
        cols = collect_columns(pred)
        if isinstance(node, SeqScanPlan):
            if _can_bind_to_schema(cols, node.schema):
                combined = (
                    pred
                    if node.pushed_predicate is None
                    else BinaryOpExpr("AND", node.pushed_predicate, pred)
                )
                return True, SeqScanPlan(
                    schema=node.schema,
                    table_name=node.table_name,
                    exposed_name=node.exposed_name,
                    pushed_predicate=combined,
                    projected_cols=node.projected_cols,
                )
            return False, node

        if isinstance(node, JoinPlan):
            if _can_bind_to_schema(cols, node.left.schema):
                pushed, new_left = self._try_push_single_predicate(pred, node.left)
                if pushed:
                    node.left = new_left
                    return True, node
            if node.join_type == "INNER" and _can_bind_to_schema(cols, node.right.schema):
                pushed, new_right = self._try_push_single_predicate(pred, node.right)
                if pushed:
                    node.right = new_right
                    return True, node
            return False, node

        return False, node

    def _resolve_projection(
        self, items: tuple[SelectItem, ...], schema: list[tuple[str | None, str]]
    ) -> tuple[list[str], list[SelectItem]]:
        names: list[str] = []
        expanded: list[SelectItem] = []
        for item in items:
            if item.star:
                matched = [
                    (tbl, col)
                    for tbl, col in schema
                    if item.star_table is None or tbl == item.star_table
                ]
                if item.star_table is not None and not matched:
                    raise SqlError(f"Unknown table in {item.star_table}.*")
                for tbl, col in matched:
                    names.append(col)
                    expanded.append(SelectItem(expr=ColumnRefExpr(col, table=tbl)))
            else:
                if item.alias:
                    names.append(item.alias)
                elif isinstance(item.expr, ColumnRefExpr):
                    names.append(item.expr.name)
                else:
                    names.append(format_expr(item.expr))
                expanded.append(item)
        return names, expanded

    def _substitute_aliases(self, expr: Any, alias_map: dict[str, Any]) -> Any:
        if not alias_map:
            return expr
        if isinstance(expr, ColumnRefExpr) and expr.table is None and expr.name in alias_map:
            return alias_map[expr.name]
        if isinstance(expr, UnaryOpExpr):
            return UnaryOpExpr(expr.op, self._substitute_aliases(expr.operand, alias_map))
        if isinstance(expr, BinaryOpExpr):
            return BinaryOpExpr(
                expr.op,
                self._substitute_aliases(expr.left, alias_map),
                self._substitute_aliases(expr.right, alias_map),
            )
        if isinstance(expr, FuncCallExpr):
            return FuncCallExpr(
                expr.name,
                tuple(self._substitute_aliases(a, alias_map) for a in expr.args),
                expr.star,
            )
        return expr

    def _annotate_scan_projections(self, plan: PlanNode, stmt: SelectStmt) -> None:
        if any(item.star for item in stmt.items):
            return
        referenced: set[tuple[str | None, str]] = set()
        for item in stmt.items:
            if item.expr is not None:
                referenced |= collect_columns(item.expr)
        for expr in [stmt.where, stmt.having, *stmt.group_by]:
            if expr is not None:
                referenced |= collect_columns(expr)
        for join in stmt.joins:
            referenced |= collect_columns(join.condition)
        for ord_item in stmt.order_by:
            referenced |= collect_columns(ord_item.expr)

        def walk(node: PlanNode) -> None:
            if isinstance(node, SeqScanPlan):
                needed = []
                for tbl, col in node.schema:
                    if (tbl, col) in referenced or (None, col) in referenced:
                        needed.append(col)
                node.projected_cols = needed or [node.schema[0][1]]
            elif isinstance(node, (FilterPlan, AggregatePlan, SortPlan, LimitPlan, ProjectPlan)):
                walk(node.child)
            elif isinstance(node, JoinPlan):
                walk(node.left)
                walk(node.right)

        walk(plan)

    def execute_script(self, sql: str) -> list[dict[str, Any]]:
        """Parse and execute one or more semicolon-separated SQL statements."""
        tokens = tokenize(sql)
        stmts = Parser(tokens).parse_script()
        return [self.execute_statement(s) for s in stmts]

    def execute(self, sql: str) -> dict[str, Any]:
        """Execute a single SQL statement and return its structured result."""
        results = self.execute_script(sql)
        if not results:
            raise SqlError("No SQL statement provided")
        return results[-1]

    def execute_statement(self, stmt: Any) -> dict[str, Any]:
        if isinstance(stmt, CreateTableStmt):
            if stmt.name in self.tables:
                raise SqlError(f"Table already exists: {stmt.name}")
            self.tables[stmt.name] = TableData(stmt.name, list(stmt.columns))
            return {"type": "CREATE_TABLE", "table": stmt.name, "columns": stmt.columns}

        if isinstance(stmt, DropTableStmt):
            self._get_table(stmt.name)
            del self.tables[stmt.name]
            return {"type": "DROP_TABLE", "table": stmt.name}

        if isinstance(stmt, InsertStmt):
            tbl = self._get_table(stmt.table)
            empty_scope = RowScope([], [])
            target_cols = list(stmt.columns) if stmt.columns is not None else tbl.column_names
            for c in target_cols:
                if c not in tbl.column_names:
                    raise SqlError(f"Unknown column {c} in table {tbl.name}")
            inserted = 0
            for raw_row in stmt.rows:
                if len(raw_row) != len(target_cols):
                    raise SqlError(
                        f"INSERT expected {len(target_cols)} values, got {len(raw_row)}"
                    )
                val_map = {
                    col: eval_expr(fold_constants(expr), empty_scope)
                    for col, expr in zip(target_cols, raw_row)
                }
                row = [val_map.get(col) for col in tbl.column_names]
                tbl.rows.append(row)
                inserted += 1
            return {"type": "INSERT", "table": tbl.name, "rows_inserted": inserted}

        if isinstance(stmt, ExplainStmt):
            plan = self.build_plan(stmt.inner)
            return {
                "type": "EXPLAIN",
                "plan_lines": plan.explain_lines(),
                "columns": ["QUERY PLAN"],
                "rows": [[line] for line in plan.explain_lines()],
            }

        if isinstance(stmt, SelectStmt):
            plan = self.build_plan(stmt)
            scopes = self._exec_plan(plan)
            proj = self._find_project(plan)
            return {
                "type": "SELECT",
                "columns": proj.output_names,
                "rows": [s.values for s in scopes],
            }

        raise SqlError(f"Unsupported statement: {stmt!r}")

    def _find_project(self, node: PlanNode) -> ProjectPlan:
        while not isinstance(node, ProjectPlan):
            node = getattr(node, "child")
        return node

    def _exec_plan(self, node: PlanNode) -> list[RowScope]:
        if isinstance(node, ValuesScanPlan):
            return [RowScope([], [])]

        if isinstance(node, SeqScanPlan):
            tbl = self._get_table(node.table_name)
            scopes: list[RowScope] = []
            for row in tbl.rows:
                scope = RowScope(node.schema, list(row))
                if node.pushed_predicate is None or eval_expr(node.pushed_predicate, scope) is True:
                    scopes.append(scope)
            return scopes

        if isinstance(node, FilterPlan):
            return [
                s
                for s in self._exec_plan(node.child)
                if eval_expr(node.predicate, s) is True
            ]

        if isinstance(node, JoinPlan):
            return self._exec_join(node)

        if isinstance(node, AggregatePlan):
            return self._exec_aggregate(node)

        if isinstance(node, SortPlan):
            return self._exec_sort(node)

        if isinstance(node, ProjectPlan):
            return self._exec_project(node)

        if isinstance(node, LimitPlan):
            rows = self._exec_plan(node.child)
            start = node.offset
            end = None if node.limit is None else start + node.limit
            return rows[start:end]

        raise SqlError(f"Unknown plan node: {node!r}")

    def _exec_join(self, node: JoinPlan) -> list[RowScope]:
        left_rows = self._exec_plan(node.left)
        right_rows = self._exec_plan(node.right)
        null_right = [None] * len(node.right.schema)
        out: list[RowScope] = []

        if node.strategy == "HashJoin":
            hash_table: dict[Any, list[RowScope]] = {}
            for r in right_rows:
                k = eval_expr(node.right_key, r)
                if k is not None:
                    hash_table.setdefault(k, []).append(r)

            for l in left_rows:
                lk = eval_expr(node.left_key, l)
                matched = False
                if lk is not None and lk in hash_table:
                    for r in hash_table[lk]:
                        combined = RowScope(node.schema, l.values + r.values)
                        if eval_expr(node.condition, combined) is True:
                            out.append(combined)
                            matched = True
                if not matched and node.join_type == "LEFT":
                    out.append(RowScope(node.schema, l.values + null_right))
            return out

        for l in left_rows:
            matched = False
            for r in right_rows:
                combined = RowScope(node.schema, l.values + r.values)
                if eval_expr(node.condition, combined) is True:
                    out.append(combined)
                    matched = True
            if not matched and node.join_type == "LEFT":
                out.append(RowScope(node.schema, l.values + null_right))
        return out

    def _exec_aggregate(self, node: AggregatePlan) -> list[RowScope]:
        child_rows = self._exec_plan(node.child)
        groups: dict[tuple[Any, ...], list[RowScope]] = {}

        if node.group_by:
            for row in child_rows:
                key = tuple(eval_expr(g, row) for g in node.group_by)
                groups.setdefault(key, []).append(row)
        else:
            groups[()] = child_rows

        out: list[RowScope] = []
        for key, bucket in groups.items():
            agg_map: dict[str, Any] = {}
            for g_expr, g_val in zip(node.group_by, key):
                agg_map[format_expr(g_expr)] = g_val

            for agg in node.aggregates:
                agg_map[format_expr(agg)] = self._compute_aggregate(agg, bucket)

            base_vals = bucket[0].values if bucket else [None] * len(node.schema)
            rep_scope = RowScope(node.schema, list(base_vals), agg_values=agg_map)

            if node.having is None or eval_expr(node.having, rep_scope) is True:
                out.append(rep_scope)
        return out

    def _compute_aggregate(self, agg: FuncCallExpr, bucket: list[RowScope]) -> Any:
        if agg.name == "COUNT":
            if agg.star:
                return len(bucket)
            if len(agg.args) != 1:
                raise SqlError("COUNT expects 1 argument")
            return sum(1 for r in bucket if eval_expr(agg.args[0], r) is not None)

        if len(agg.args) != 1:
            raise SqlError(f"{agg.name} expects 1 argument")

        vals = [
            v
            for v in (eval_expr(agg.args[0], r) for r in bucket)
            if v is not None
        ]
        if not vals:
            return None
        if agg.name == "SUM":
            return sum(vals)
        if agg.name == "AVG":
            return sum(vals) / len(vals)
        if agg.name == "MIN":
            return min(vals)
        if agg.name == "MAX":
            return max(vals)
        raise SqlError(f"Unsupported aggregate: {agg.name}")

    def _exec_sort(self, node: SortPlan) -> list[RowScope]:
        rows = self._exec_plan(node.child)
        result = list(rows)
        for item in reversed(node.order_by):
            non_null = []
            nulls = []
            for r in result:
                v = eval_expr(item.expr, r)
                if v is None:
                    nulls.append(r)
                else:
                    non_null.append((v, r))
            non_null.sort(key=lambda pair: pair[0], reverse=item.descending)
            result = [pair[1] for pair in non_null] + nulls
        return result

    def _exec_project(self, node: ProjectPlan) -> list[RowScope]:
        child_rows = self._exec_plan(node.child)
        proj_schema = [(None, name) for name in node.output_names]
        out: list[RowScope] = []
        seen: set[tuple[Any, ...]] = set()
        for r in child_rows:
            vals = [eval_expr(item.expr, r) for item in node.items]
            if node.distinct:
                key = tuple(vals)
                if key in seen:
                    continue
                seen.add(key)
            out.append(RowScope(proj_schema, vals))
        return out


def format_ascii_table(columns: list[str], rows: list[list[Any]]) -> str:
    """Format query results as an aligned ASCII table."""
    if not columns:
        return "(empty schema)"
    str_rows = [[("NULL" if v is None else str(v)) for v in r] for r in rows]
    widths = [len(c) for c in columns]
    for r in str_rows:
        for idx, cell in enumerate(r):
            widths[idx] = max(widths[idx], len(cell))

    sep = "+-" + "-+-".join("-" * w for w in widths) + "-+"
    header = "| " + " | ".join(c.ljust(w) for c, w in zip(columns, widths)) + " |"
    lines = [sep, header, sep]
    for r in str_rows:
        lines.append("| " + " | ".join(cell.ljust(w) for cell, w in zip(r, widths)) + " |")
    lines.append(sep)
    lines.append(f"({len(rows)} row{'s' if len(rows) != 1 else ''})")
    return "\n".join(lines)


DEMO_SQL = """
CREATE TABLE customers (id INT, name TEXT, tier TEXT);
INSERT INTO customers VALUES
  (1, 'Alice', 'pro'),
  (2, 'Bob', 'free'),
  (3, 'Clara', 'pro'),
  (4, 'Devon', 'enterprise');

CREATE TABLE orders (order_id INT, customer_id INT, category TEXT, amount FLOAT, status TEXT);
INSERT INTO orders VALUES
  (101, 1, 'compute', 120.50, 'paid'),
  (102, 1, 'storage', 45.00, 'paid'),
  (103, 2, 'compute', 30.00, 'refunded'),
  (104, 3, 'compute', 210.00, 'paid'),
  (105, 3, 'ai', 95.50, 'paid'),
  (106, 4, 'ai', 500.00, 'paid');

EXPLAIN
SELECT c.name, COUNT(*) AS paid_orders, ROUND(SUM(o.amount), 2) AS total_spend
FROM customers c
INNER JOIN orders o ON c.id = o.customer_id
WHERE o.status = 'paid' AND c.tier IN ('pro', 'enterprise')
GROUP BY c.name
HAVING SUM(o.amount) > 100
ORDER BY total_spend DESC;

SELECT c.name, COUNT(*) AS paid_orders, ROUND(SUM(o.amount), 2) AS total_spend
FROM customers c
INNER JOIN orders o ON c.id = o.customer_id
WHERE o.status = 'paid' AND c.tier IN ('pro', 'enterprise')
GROUP BY c.name
HAVING SUM(o.amount) > 100
ORDER BY total_spend DESC;
"""


def _render_result(res: dict[str, Any]) -> str:
    kind = res["type"]
    if kind in {"SELECT", "EXPLAIN"}:
        return format_ascii_table(res["columns"], res["rows"])
    if kind == "CREATE_TABLE":
        return f"CREATE TABLE {res['table']}"
    if kind == "DROP_TABLE":
        return f"DROP TABLE {res['table']}"
    if kind == "INSERT":
        return f"INSERT {res['table']}: {res['rows_inserted']} row(s)"
    return json.dumps(res)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Zero-dependency SQL Parser, Optimizer, and Execution Engine"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_demo = sub.add_parser("demo", help="Run built-in relational analytics demo")
    p_demo.add_argument("--json", action="store_true", help="Output JSON instead of ASCII tables")

    p_run = sub.add_parser("run", help="Execute a .sql script file")
    p_run.add_argument("file", help="Path to SQL file")
    p_run.add_argument("--json", action="store_true", help="Output JSON instead of ASCII tables")

    p_exec = sub.add_parser("exec", help="Execute inline SQL statements")
    p_exec.add_argument("sql", help="SQL string")
    p_exec.add_argument("--json", action="store_true", help="Output JSON instead of ASCII tables")

    args = parser.parse_args(argv)
    engine = DatabaseEngine()

    if args.command == "demo":
        sql_text = DEMO_SQL
    elif args.command == "run":
        sql_text = Path(args.file).read_text(encoding="utf-8")
    elif args.command == "exec":
        sql_text = args.sql
    else:
        parser.print_help()
        return 1

    try:
        results = engine.execute_script(sql_text)
    except SqlError as exc:
        print(f"SQL Error: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(results, indent=2))
    else:
        for res in results:
            print(_render_result(res))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
