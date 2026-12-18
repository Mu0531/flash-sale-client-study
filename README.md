# flash-sale-client-study

A measurement and scheduling study of a browser client under flash-sale contention.

**Status: work in progress (phase 1: timing estimators, log replay, cross-validation).**

## Disclaimer

- The code in this repository is a clean re-implementation of the core logic of a retired
  browser userscript. It has never been run in production.
- All measured numbers come from the original script's logs from real sales, exported
  through a whitelist and pseudonymized. They are not results of running the code in
  this repository.
- AI-assisted: the code was written by an AI. The author was responsible for problem
  definition, experiment design, acceptance criteria and checking the results. Defects
  were found by AI code review and graded with an evidence table (static review / test
  reproduction / log measurement).

## Data

See [data/SCHEMA.md](data/SCHEMA.md).
