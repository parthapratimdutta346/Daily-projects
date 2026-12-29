# SQL Query Planner & Execution Engine (Python)

Zero-dependency Python 3 implementation of an in-memory **SQL Lexer, Recursive-Descent Parser, Rule-Based Query Optimizer, and Physical Execution Engine**.

## Features

- **SQL Dialect Support**: `CREATE TABLE`, `DROP TABLE`, `INSERT INTO ... VALUES`, `SELECT [DISTINCT]`, `FROM`, `INNER JOIN` / `LEFT JOIN ... ON`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY [ASC|DESC]`, `LIMIT`, `OFFSET`, and `EXPLAIN`.
- **Rich Expression & Predicate Evaluation**: Arithmetic (`+`, `-`, `*`, `/`, `%`), comparisons (`=`, `!=`, `<>`, `<`, `<=`, `>`, `>=`), SQL three-valued logic (`AND`, `OR`, `NOT` with `NULL`), `IS [NOT] NULL`, `[NOT] IN (...)`, `[NOT] BETWEEN ... AND ...`, `[NOT] LIKE` (`%`, `_`), and scalar functions (`UPPER`, `LOWER`, `LENGTH`, `ABS`, `ROUND`, `COALESCE`).
- **Rule-Based Query Optimizer**:
  - **Constant Folding & Simplification**: Evaluates pure literal sub-expressions and strips redundant boolean identities (`TRUE AND ...`) at plan time.
  - **Predicate Pushdown**: Splits `WHERE` conjuncts and pushes single-table filters directly into `SeqScan` nodes—while preserving `LEFT JOIN` semantics by never pushing right-table `WHERE` filters below a `LEFT JOIN`.
  - **Join Strategy Selection**: Automatically picks `HashJoin` for equijoins and falls back to `NestedLoopJoin` for non-equi conditions.
  - **Projection Pruning**: Annotates `SeqScan` operators with the minimal set of columns needed by the query.
- **Aggregations & Sorting**: `HashAggregate` supporting `COUNT(*)`, `COUNT(col)`, `SUM`, `AVG`, `MIN`, `MAX`, `HAVING`, multi-key `ORDER BY` with `NULL`-last ordering, and `SELECT` alias resolution in `ORDER BY`.

## Project Structure

- `sql_engine.py` — Lexer, parser, AST, optimizer, physical operators, ASCII table formatter, and CLI
- `sample_queries.sql` — Sample schema, seed data, `EXPLAIN` plan inspection, and analytical queries
- `test_sql_engine.py` — `unittest` suite covering parsing, three-valued `NULL` logic, joins, optimizer pushdown invariants, aggregates, sorting, and CLI execution

## Usage

Run commands inside `2026-12-29-sql-query-engine`:

```bash
# Run built-in analytics demo (prints EXPLAIN plan + query results)
python sql_engine.py demo

# Run the sample SQL script
python sql_engine.py run sample_queries.sql

# Execute inline SQL with JSON output
python sql_engine.py exec "SELECT 1 + 2 * 3 AS math, UPPER('sql') AS tag" --json
```

## Run Tests

```bash
python -m unittest test_sql_engine.py -v
```
