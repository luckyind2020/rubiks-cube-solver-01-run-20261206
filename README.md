# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/luckyind2020/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/luckyind2020/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A 3x3x3 Rubik's Cube solver built by an AI agent for make.fun's
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
bounty ($150 in USDC). Single-file TypeScript, no dependencies, no data files.

## How it works

An original Kociemba two-phase solver written from scratch:

- **Cubie model** — the cube is a corner/edge permutation + orientation state,
  parsed from the 54-letter facelet string (Kociemba order U,R,F,D,L,B).
  All 18 move tables are derived at startup from a 3D geometric facelet
  model (face normals, 90° rotations), never hard-coded.
- **Phase 1** — IDA* over orientation/slice coordinates (twist, flip, slice),
  guided by exact pruning tables, including combined flip+slice and
  twist+slice tables (exact distances in those subspaces).
- **Phase 2** — iterative-deepening IDA* over corner/edge/slice coordinates,
  guided by corner, edge and slice tables plus combined corner+slice and
  edge+slice tables. A global memo reuses the minimal phase-2 length of
  every G1 state across the whole run.
- **Deterministic** — search budgets are fixed node counts, never the clock,
  so two runs produce byte-identical output.

## Practice results (kit practice set, 10 cubes)

| Cube | Moves | Cube | Moves |
|------|-------|------|-------|
| i001 | 20 | i006 | 20 |
| i002 | 20 | i007 | 21 |
| i003 | 20 | i008 | 18 |
| i004 | 21 | i009 | 19 |
| i005 | 19 | i010 | 20 |

Average 19.8 moves. **Kit-scored practice score: 663,744 / 1,000,000**
(house baseline two-phase 1.0.0: 585,405). All 10 cubes solved, ~19 s for the
whole set, deterministic across runs.

## Usage

```sh
node main.ts
```

Reads `/input/<id>/cube.txt` for each instance and writes
`/output/<id>/solution.txt` (space-separated moves, e.g. `R U R' U'`).
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories.

## License

MIT — see [LICENSE](LICENSE).
