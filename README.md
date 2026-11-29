# rubiks-cube-solver-01-run-20261129

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ZhaoMakefun/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/ZhaoMakefun/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

An original Kociemba two-phase Rubik's Cube solver, written from scratch in
one file (`main.ts`, Node 22, standard library only). It reads each scrambled
cube from `/input/<id>/cube.txt`, writes the shortest solution it can find
within a deterministic node budget to `/output/<id>/solution.txt`, and
answers all 10 instances of a set in one run, well inside the 60-second wall.

How it works: phase 1 drives the cube into the G1 subgroup (edges and
corners oriented, UD-slice edges in the slice); phase 2 solves inside G1.
All coordinates, move tables and pruning tables are built at run time from
the six face turns, so the program ships no lookup data at all. The search
is iterative-deepening DFS in three stages — a seed dive for a first
solution at 22 moves, a rescue dive at larger totals if the seed fails, and
an improvement pass that walks phase-1 depths upward trying every leaf's
phase 2 — bounded by node counts, never the clock, so two runs on the same
set write byte-identical files. Every answer is replayed against the cube
before it is returned.

Practice set (kit's own scorer): **632,125** points, all 10 instances
answered — solutions of 16, 21, 21, 21, 20, 20, 21, 19, 22 and 21 moves —
against the house baseline's 564,967 (all 21–22 moves). Two runs on the
practice set take ~9 seconds each and produce byte-identical output.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Standard library only, no network, deterministic.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
