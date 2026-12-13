# Smart Log Analyzer

A lightweight, zero-dependency Python CLI tool that parses timestamped application logs, summarizes log levels and service counts, calculates error rates, and surfaces the most frequent errors in plain text or JSON.

## Usage

```bash
python analyzer.py path/to/app.log
python analyzer.py path/to/app.log --top 10 --json
```

## Run Tests

```bash
python -m unittest discover -s . -v
```
