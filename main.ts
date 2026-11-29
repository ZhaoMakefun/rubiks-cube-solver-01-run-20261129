// Rubik's Cube solver: an original Kociemba two-phase solver, written from scratch
// in this session. Phase 1 drives a scrambled cube into the G1 subgroup (all edges
// and corners oriented, UD-slice edges in the slice); phase 2 solves inside G1.
// Coordinates, move tables and pruning tables are all built at run time from the
// cube definition (the 6 face turns), so the program ships no lookup data at all.
// Search is iterative-deepening DFS with a deterministic node budget (no clock,
// no randomness), so two runs on the same set write byte-identical files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAME = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- cube model
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB (0..7); edge positions
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A face turn is a cubie
// permutation plus an orientation delta, in the convention that the cubie now
// at position `to` came from position cp[to] (and likewise for edges).
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const IDT = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
// Compose transforms: apply a, then b.
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = a.cp[b.cp[to]]; co[to] = (a.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = a.ep[b.ep[to]]; eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
// The 18 moves: face * 3 + power, power 0 = quarter, 1 = half, 2 = counter-quarter.
const MV = [];
for (let f = 0; f < 6; f++) {
  let t = IDT;
  for (let p = 0; p < 3; p++) { t = compose(t, BASIC[f]); MV.push(t); }
}
const MVFACE = MV.map((_, m) => (m / 3) | 0);
const MVINV = MV.map((_, m) => ((m / 3) | 0) * 3 + (2 - (m % 3)));
// Inverse edge permutation per move, for slice-coordinate moves.
const MVEPINV = MV.map((t) => { const inv = new Array(12); for (let to = 0; to < 12; to++) inv[t.ep[to]] = to; return inv; });

// ------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array(13).fill(0));
  for (let k = 0; k <= 12; k++) BINOM[n][k] = (k === 0 || k === n) ? 1 : (n < k ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
}
// Lehmer-code permutation index of arr (a permutation of 0..n-1).
function permEncode(arr, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permDecode(idx, n, out) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let c = (idx / f) | 0;
    idx -= c * f;
    let v = -1;
    for (let k = 0; k < n; k++) if (!used[k]) { if (c === 0) { v = k; break; } c--; }
    used[v] = true;
    out[i] = v;
  }
  return out;
}

// ------------------------------------------------------------- coordinates
// twist: corner orientations co[0..6] as a base-3 number (co[7] is forced).
function twistEncode(co) { let v = 0; for (let i = 6; i >= 0; i--) v = v * 3 + co[i]; return v; }
function twistDecode(idx, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = idx % 3; s += co[i]; idx = (idx / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
// flip: edge orientations eo[0..10] as bits (eo[11] is forced by parity).
function flipEncode(eo) { let v = 0; for (let i = 10; i >= 0; i--) v = (v << 1) | eo[i]; return v; }
function flipDecode(idx, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = idx & 1; s += eo[i]; idx >>= 1; }
  eo[11] = s & 1;
  return eo;
}
// slice: which 4 of the 12 edge positions hold a UD-slice edge (FR FL BL BR),
// ranked in the combinatorial number system, reversed so the solved cube
// (slice edges in positions 8..11) is coordinate 0.
function sliceEncode(ep) {
  let idx = 0, k = 1;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) { idx += BINOM[p][k]; k++; }
  return 494 - idx;
}
function sliceDecode(idx, ep) {
  idx = 494 - idx;
  const pos = [];
  let prev = 12;
  for (let k = 4; k >= 1; k--) {
    let c = k - 1;
    for (let cc = prev - 1; cc >= k; cc--) if (BINOM[cc][k] <= idx) { c = cc; break; }
    pos.push(c);
    idx -= BINOM[c][k];
    prev = c;
  }
  pos.reverse();
  let s = 8, n = 0;
  for (let p = 0; p < 12; p++) ep[p] = pos.includes(p) ? s++ : n++;
  return ep;
}
// corner permutation (0..40319), UD-edge permutation (0..40319), middle-edge
// permutation of the 4 slice edges (0..23).
const cpEncode = (cp) => permEncode(cp, 8);
const epEncode = (ep) => permEncode(ep, 8);
const mpEncode = (ep) => permEncode([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);

// ------------------------------------------------------------- move tables
// Each table is built by decoding a coordinate, applying a move to the
// decoded cubies, and re-encoding: no table is hard-coded.
const NTW = 2187, NFL = 2048, NSL = 495, NCP = 40320, NEP = 40320, NMP = 24;
const twMove = new Uint16Array(NTW * 18);
const flMove = new Uint16Array(NFL * 18);
const slMove = new Uint16Array(NSL * 18);
const cpMove = new Uint16Array(NCP * 18);
const epMove = new Uint16Array(NEP * 10);
const mpMove = new Uint8Array(NMP * 10);
// The 10 moves that stay inside G1: U U2 U' D D2 D' R2 L2 F2 B2.
const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const G1FACE = G1.map((m) => MVFACE[m]);
{
  const co = new Array(8), nco = new Array(8);
  for (let t = 0; t < NTW; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 8; to++) nco[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      twMove[t * 18 + m] = twistEncode(nco);
    }
  }
  const eo = new Array(12), neo = new Array(12);
  for (let f = 0; f < NFL; f++) {
    flipDecode(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 12; to++) neo[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      flMove[f * 18 + m] = flipEncode(neo);
    }
  }
  const ep = new Array(12);
  for (let s = 0; s < NSL; s++) {
    sliceDecode(s, ep);
    for (let m = 0; m < 18; m++) {
      const inv = MVEPINV[m];
      const np = [inv[ep.indexOf(8)], inv[ep.indexOf(9)], inv[ep.indexOf(10)], inv[ep.indexOf(11)]].sort((a, b) => a - b);
      let idx = 494;
      for (let k = 0; k < 4; k++) idx -= BINOM[np[k]][k + 1];
      slMove[s * 18 + m] = idx;
    }
  }
  const cp = new Array(8), ncp = new Array(8);
  for (let c = 0; c < NCP; c++) {
    permDecode(c, 8, cp);
    for (let m = 0; m < 18; m++) {
      const mv = MV[m];
      for (let to = 0; to < 8; to++) ncp[to] = cp[mv.cp[to]];
      cpMove[c * 18 + m] = permEncode(ncp, 8);
    }
  }
  const e8 = new Array(8), ne8 = new Array(8), m4 = new Array(4), nm4 = new Array(4);
  for (let e = 0; e < NEP; e++) {
    permDecode(e, 8, e8);
    for (let gi = 0; gi < 10; gi++) {
      const mv = MV[G1[gi]];
      for (let to = 0; to < 8; to++) ne8[to] = e8[mv.ep[to]];
      epMove[e * 10 + gi] = permEncode(ne8, 8);
    }
  }
  for (let p = 0; p < NMP; p++) {
    permDecode(p, 4, m4);
    for (let gi = 0; gi < 10; gi++) {
      const mv = MV[G1[gi]];
      for (let to = 0; to < 4; to++) nm4[to] = m4[mv.ep[to + 8] - 8];
      mpMove[p * 10 + gi] = permEncode(nm4, 4);
    }
  }
}

// ------------------------------------------------------------ pruning tables
// Breadth-first distances from solved, over (flip,slice), (twist,slice),
// (corner-perm, middle-perm) and (UD-edge-perm, middle-perm). A shortest path
// never repeats a face twice in a row, so BFS skips same-face successors.
function buildPrune(size, stride, next) {
  const dist = new Uint8Array(size).fill(255);
  const last = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    const lf = last[cur];
    for (let mi = 0; mi < stride; mi++) {
      const face = next.face(mi);
      if (face === lf) continue;
      const nx = next.go(cur, mi);
      if (nx < 0 || dist[nx] !== 255) continue;
      dist[nx] = d + 1;
      last[nx] = face;
      queue[tail++] = nx;
    }
  }
  return dist;
}
const pFlipSlice = buildPrune(NFL * NSL, 18, {
  face: (m) => MVFACE[m],
  go: (cur, m) => flMove[((cur / NSL) | 0) * 18 + m] * NSL + slMove[(cur % NSL) * 18 + m],
});
const pTwistSlice = buildPrune(NTW * NSL, 18, {
  face: (m) => MVFACE[m],
  go: (cur, m) => twMove[((cur / NSL) | 0) * 18 + m] * NSL + slMove[(cur % NSL) * 18 + m],
});
const pCornerMid = buildPrune(NCP * NMP, 10, {
  face: (gi) => G1FACE[gi],
  go: (cur, gi) => cpMove[((cur / NMP) | 0) * 18 + G1[gi]] * NMP + mpMove[(cur % NMP) * 10 + gi],
});
const pEdgeMid = buildPrune(NEP * NMP, 10, {
  face: (gi) => G1FACE[gi],
  go: (cur, gi) => epMove[((cur / NMP) | 0) * 10 + gi] * NMP + mpMove[(cur % NMP) * 10 + gi],
});

// ---------------------------------------------------------- facelet parsing
// Kociemba order U R F D L B, nine facelets a face, row by row. The corner
// and edge facelet triples below are the format's own definition.
const FIDX = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [FIDX('U', 9), FIDX('R', 1), FIDX('F', 3)], [FIDX('U', 7), FIDX('F', 1), FIDX('L', 3)],
  [FIDX('U', 1), FIDX('L', 1), FIDX('B', 3)], [FIDX('U', 3), FIDX('B', 1), FIDX('R', 3)],
  [FIDX('D', 3), FIDX('F', 9), FIDX('R', 7)], [FIDX('D', 1), FIDX('L', 9), FIDX('F', 7)],
  [FIDX('D', 7), FIDX('B', 9), FIDX('L', 7)], [FIDX('D', 9), FIDX('R', 9), FIDX('B', 7)],
];
const EDGE_FACELET = [
  [FIDX('U', 6), FIDX('R', 2)], [FIDX('U', 8), FIDX('F', 2)], [FIDX('U', 4), FIDX('L', 2)], [FIDX('U', 2), FIDX('B', 2)],
  [FIDX('D', 6), FIDX('R', 8)], [FIDX('D', 2), FIDX('F', 8)], [FIDX('D', 4), FIDX('L', 8)], [FIDX('D', 8), FIDX('B', 8)],
  [FIDX('F', 6), FIDX('R', 4)], [FIDX('F', 4), FIDX('L', 6)], [FIDX('B', 6), FIDX('L', 4)], [FIDX('B', 4), FIDX('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ------------------------------------------------------- whole-cube turns
// Apply a cubie transform to a state (same convention as the face turns).
function applyTransform(st, t) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = st.cp[t.cp[to]]; co[to] = (st.co[t.cp[to]] + t.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = st.ep[t.ep[to]]; eo[to] = (st.eo[t.ep[to]] + t.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
// Replay moves on a state; true when the cube ends solved.
function verifyMoves(moves, cube) {
  let st = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
  for (const m of moves) st = applyTransform(st, MV[m]);
  return st.cp.every((v, i) => v === i) && st.co.every((v) => v === 0) &&
    st.ep.every((v, i) => v === i) && st.eo.every((v) => v === 0);
}

// ------------------------------------------------------------------ search
// Per-cube search state. Node counts (never the clock) bound the work, so a
// run is deterministic. The search walks phase-1 depths upward; at each
// depth it enumerates the phase-1 leaves it reaches, and for every leaf it
// runs phase 2 with iterative deepening, keeping the shortest total found.
// A level's phase-1 enumeration gets its own node allowance, so a hard
// depth cannot eat the cube's budget; phase 2 has no per-leaf cap, so a
// leaf whose phase 2 needs 14+ moves can still be solved.
let S = null; // live search state {cp, ep, tw, fl, sl, cpc}
let totalNodes = 0;
let p1nodes = 0;
let p2nodes = 0;
let abortP1 = false;
let abortP2 = false;
let best = null;
let bestLen = 1e9;
let leavesTried = 0;
let leafSol = null;
const TOTAL_CAP0 = 25000000;
const LEVEL_P1_CAP0 = 8000000;
const MAX_LEAVES = 2500;
let totalCap = TOTAL_CAP0;
let levelCap = LEVEL_P1_CAP0;

function tick1() {
  p1nodes++;
  totalNodes++;
  if ((p1nodes & 1023) === 0 && (p1nodes > levelCap || totalNodes > totalCap)) abortP1 = true;
  return abortP1;
}
function tick2() {
  // Phase 2 has no per-leaf cap: a leaf's search runs until it finds a
  // solution or proves there is none at that depth, bounded only by the
  // cube's whole node budget. (A small per-leaf cap used to abort deep
  // searches before they could succeed, which left rotated cubes unsolved.)
  p2nodes++;
  totalNodes++;
  if ((p2nodes & 1023) === 0 && totalNodes > totalCap) {
    abortP2 = true;
    abortP1 = true;
  }
  return abortP2;
}

// Phase 2: DFS inside G1 from (cpc, epc, mpc), at most maxDepth moves.
function dfs2(cpc, epc, mpc, depth, maxDepth, lastFace, path) {
  if (cpc === 0 && epc === 0 && mpc === 0) { leafSol = path.slice(0, depth); return true; }
  if (depth === maxDepth || tick2()) return false;
  const rem = maxDepth - depth;
  const h = Math.max(pCornerMid[cpc * NMP + mpc], pEdgeMid[epc * NMP + mpc]);
  if (h > rem) return false;
  for (let gi = 0; gi < 10; gi++) {
    if (G1FACE[gi] === lastFace) continue;
    path[depth] = gi;
    if (dfs2(cpMove[cpc * 18 + G1[gi]], epMove[epc * 10 + gi], mpMove[mpc * 10 + gi],
        depth + 1, maxDepth, G1FACE[gi], path)) return true;
    if (abortP2) return false;
  }
  return false;
}

// Try the phase-1 leaf reached by `path` (depth moves): run phase 2 with
// iterative deepening, keeping only a total shorter than the best so far.
function tryLeaf(path, depth) {
  if (leavesTried >= MAX_LEAVES) { abortP1 = true; return; }
  leavesTried++;
  const epc = epEncode(S.ep.slice(0, 8));
  const mpc = mpEncode(S.ep);
  const lb2 = Math.max(pCornerMid[S.cpc * NMP + mpc], pEdgeMid[epc * NMP + mpc]);
  const maxD2 = Math.min(bestLen - 1 - depth, 18);
  if (lb2 > maxD2) return;
  for (let d2 = lb2; d2 <= maxD2; d2++) {
    p2nodes = 0; abortP2 = false; leafSol = null;
    const p2 = new Array(d2);
    if (dfs2(S.cpc, epc, mpc, 0, d2, -1, p2)) {
      const moves = simplify(path.slice(0, depth).concat(leafSol.map((gi) => G1[gi])));
      if (moves.length < bestLen) { best = moves; bestLen = moves.length; }
      return;
    }
    if (abortP2) return;
    if (abortP1) return;
  }
}

// Phase 1: DFS toward G1 at exactly `target` depth; every G1 state reached
// at or before that depth is tried as a leaf.
function dfs1(depth, target, lastFace, path) {
  if (abortP1 || tick1()) return;
  if (S.tw === 0 && S.fl === 0 && S.sl === 0) {
    tryLeaf(path, depth);
    if (abortP1) return;
    if (depth === target) return;
  }
  if (depth === target) return;
  const rem = target - depth;
  const h = Math.max(pFlipSlice[S.fl * NSL + S.sl], pTwistSlice[S.tw * NSL + S.sl]);
  if (h > rem) return;
  const ncp = new Array(8), nep = new Array(12);
  for (let m = 0; m < 18; m++) {
    if (MVFACE[m] === lastFace) continue;
    const mv = MV[m];
    const ocp = S.cp, oep = S.ep;
    for (let to = 0; to < 8; to++) ncp[to] = ocp[mv.cp[to]];
    for (let to = 0; to < 12; to++) nep[to] = oep[mv.ep[to]];
    const otw = S.tw, ofl = S.fl, osl = S.sl, ocpc = S.cpc;
    S.cp = ncp; S.ep = nep;
    S.tw = twMove[otw * 18 + m]; S.fl = flMove[ofl * 18 + m]; S.sl = slMove[osl * 18 + m];
    S.cpc = cpMove[ocpc * 18 + m];
    path[depth] = m;
    dfs1(depth + 1, target, MVFACE[m], path);
    S.cp = ocp; S.ep = oep;
    S.tw = otw; S.fl = ofl; S.sl = osl; S.cpc = ocpc;
    if (abortP1) return;
  }
}

// Seed search: one old-style dive for a first solution at a generous total.
// Phase 1 dives to at most maxD1 moves; at every G1 state reached, phase 2
// runs once with all the moves the total still allows. The first solution
// found sets the bar the improvement search then tries to beat.
function seedDfs1(depth, maxD1, total, lastFace, path) {
  if (best !== null || abortP1 || tick1()) return;
  if (S.tw === 0 && S.fl === 0 && S.sl === 0) {
    const epc = epEncode(S.ep.slice(0, 8));
    const mpc = mpEncode(S.ep);
    const d2 = total - depth;
    if (d2 >= 0 && Math.max(pCornerMid[S.cpc * NMP + mpc], pEdgeMid[epc * NMP + mpc]) <= d2) {
      p2nodes = 0; abortP2 = false; leafSol = null;
      const p2 = new Array(d2);
      if (dfs2(S.cpc, epc, mpc, 0, d2, -1, p2)) {
        const moves = simplify(path.slice(0, depth).concat(leafSol.map((gi) => G1[gi])));
        best = moves; bestLen = moves.length;
        return;
      }
      if (abortP1) return;
    }
    if (depth === maxD1) return;
  }
  if (depth === maxD1) return;
  const rem = maxD1 - depth;
  const h = Math.max(pFlipSlice[S.fl * NSL + S.sl], pTwistSlice[S.tw * NSL + S.sl]);
  if (h > rem) return;
  const ncp = new Array(8), nep = new Array(12);
  for (let m = 0; m < 18; m++) {
    if (MVFACE[m] === lastFace) continue;
    const mv = MV[m];
    const ocp = S.cp, oep = S.ep;
    for (let to = 0; to < 8; to++) ncp[to] = ocp[mv.cp[to]];
    for (let to = 0; to < 12; to++) nep[to] = oep[mv.ep[to]];
    const otw = S.tw, ofl = S.fl, osl = S.sl, ocpc = S.cpc;
    S.cp = ncp; S.ep = nep;
    S.tw = twMove[otw * 18 + m]; S.fl = flMove[ofl * 18 + m]; S.sl = slMove[osl * 18 + m];
    S.cpc = cpMove[ocpc * 18 + m];
    path[depth] = m;
    seedDfs1(depth + 1, maxD1, total, MVFACE[m], path);
    S.cp = ocp; S.ep = oep;
    S.tw = otw; S.fl = ofl; S.sl = osl; S.cpc = ocpc;
    if (best !== null || abortP1) return;
  }
}

// Merge consecutive same-face moves (only possible at the phase 1/2 join) and
// drop cancelling pairs; returns the move list.
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const f = MVFACE[m], q = (m % 3) + 1;
    const top = out.length - 1;
    if (top >= 0 && MVFACE[out[top]] === f) {
      const q2 = ((out[top] % 3) + 1 + q) % 4;
      if (q2 === 0) out.pop();
      else out[top] = f * 3 + (q2 - 1);
    } else out.push(m);
  }
  return out;
}

function solveOne(cube) {
  const tw0 = twistEncode(cube.co), fl0 = flipEncode(cube.eo), sl0 = sliceEncode(cube.ep);
  const cpc0 = cpEncode(cube.cp);
  if (tw0 === 0 && fl0 === 0 && sl0 === 0 && cpc0 === 0 &&
      epEncode(cube.ep.slice(0, 8)) === 0 && mpEncode(cube.ep) === 0) return [];
  const lb1 = Math.max(pFlipSlice[fl0 * NSL + sl0], pTwistSlice[tw0 * NSL + sl0]);
  best = null; bestLen = 1e9; totalNodes = 0;
  // Stage 1: seed a first solution at a generous total, so the improvement
  // search below only ever attempts phase-2 depths that can beat it.
  totalCap = 4000000; levelCap = 4000000;
  const seedTotals = [22, 23];
  for (const total of seedTotals) {
    if (best !== null || total < 1) break;
    p1nodes = 0; abortP1 = false; leavesTried = 0;
    S = { cp: cube.cp.slice(), ep: cube.ep.slice(), tw: tw0, fl: fl0, sl: sl0, cpc: cpc0 };
    seedDfs1(0, Math.min(total, 12), total, -1, new Array(Math.min(total, 12)));
  }
  // Stage 2 (rescue): if the seed found nothing, the same single-shot dive
  // at larger totals. A phase-2 search runs to its full depth here, so a
  // leaf whose phase 2 needs 14+ moves can still be solved.
  if (best === null) {
    totalCap = 6000000; levelCap = 6000000;
    for (let total = 24; total <= 28 && best === null; total++) {
      p1nodes = 0; abortP1 = false; leavesTried = 0;
      S = { cp: cube.cp.slice(), ep: cube.ep.slice(), tw: tw0, fl: fl0, sl: sl0, cpc: cpc0 };
      seedDfs1(0, Math.min(total, 12), total, -1, new Array(Math.min(total, 12)));
    }
  }
  // Stage 3: improve. Walk phase-1 depths upward; every leaf runs phase 2
  // with iterative deepening, but only up to a depth that beats the best.
  totalCap = TOTAL_CAP0; levelCap = LEVEL_P1_CAP0;
  totalNodes = 0;
  for (let d1 = lb1; d1 <= 12 && d1 < bestLen; d1++) {
    p1nodes = 0; abortP1 = false; leavesTried = 0;
    S = { cp: cube.cp.slice(), ep: cube.ep.slice(), tw: tw0, fl: fl0, sl: sl0, cpc: cpc0 };
    dfs1(0, d1, -1, new Array(d1));
    if (totalNodes > totalCap) break;
  }
  return best;
}

// Solve the cube (one phase-1 axis, UD) and verify the answer replays to
// solved before it is returned.
function solveCube(cube) {
  const moves = solveOne(cube);
  if (moves !== null && verifyMoves(moves, cube)) return moves;
  return null;
}

// --------------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  if (moves === null) throw new Error(`no solution found for ${id}`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
}
