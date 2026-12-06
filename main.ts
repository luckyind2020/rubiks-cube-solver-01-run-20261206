// Rubik's Cube solver for make.fun — "Build the best Rubik's Cube solver, 6 December 2026".
// Own implementation, written from scratch in this session: a Kociemba two-phase
// solver (IDA* over phase-1 orientation/slice coordinates, then phase-2 permutation
// coordinates), with every move table derived at startup from a 3D geometric model
// of the cube. No clock, no randomness: the search is budgeted purely by node
// counts, so two runs on the same set write byte-identical output.
//
// Interface: reads /input/<id>/cube.txt (54-letter facelet string, Kociemba order
// U,R,F,D,L,B), writes /output/<id>/solution.txt (space-separated moves, half-turn
// metric). MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories, as in
// the kit starter. Node 22 type stripping: erasable TypeScript syntax only.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// 1. Cube geometry: the 54 facelets as points on the cube surface.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// Outward normal of each face (U,R,F,D,L,B).
const NORMALS: number[][] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
// "Right" and "down" directions of each face as seen from outside, following the
// Kociemba net: U up for R, F, L, B; F at the bottom of U's picture and at the
// top of D's picture.
const RIGHT: number[][] = [
  [1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0],
];
const DOWN: number[][] = [
  [0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0],
];

// Facelet i (face i/9, row (i%9)/3, column i%3) has a 3D position and a normal.
const FPOS: number[][] = [];
const FNORM: number[][] = [];
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        p[k] = NORMALS[f][k] + RIGHT[f][k] * (c - 1) + DOWN[f][k] * (r - 1);
      }
      FPOS.push(p);
      FNORM.push(NORMALS[f]);
    }
  }
}

// Rotate a point 90 degrees clockwise as seen looking at face f from outside
// (i.e. -90 degrees about the face's outward axis).
function rot90(p: number[], f: number): number[] {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  if (f === 0) return [-z, y, x]; // U
  if (f === 1) return [x, z, -y]; // R
  if (f === 2) return [y, -x, z]; // F
  if (f === 3) return [z, y, -x]; // D
  if (f === 4) return [x, -z, y]; // L
  return [-y, x, z]; // B
}

const KEY2IDX = new Map<string, number>();
for (let i = 0; i < 54; i++) {
  KEY2IDX.set(FPOS[i].join(',') + '|' + FNORM[i].join(','), i);
}

// FACE_PERM[f][i] = index of the facelet that facelet i's sticker moves to under
// a clockwise quarter turn of face f.
const FACE_PERM: number[][] = [];
for (let f = 0; f < 6; f++) {
  const axis = f === 0 || f === 3 ? 1 : f === 1 || f === 4 ? 0 : 2;
  const side = f === 0 || f === 1 || f === 2 ? 1 : -1;
  const perm = new Array<number>(54);
  for (let i = 0; i < 54; i++) {
    if (FPOS[i][axis] === side) {
      const p2 = rot90(FPOS[i], f);
      const n2 = rot90(FNORM[i], f);
      const j = KEY2IDX.get(p2.join(',') + '|' + n2.join(','));
      perm[i] = j === undefined ? i : j;
    } else {
      perm[i] = i;
    }
  }
  FACE_PERM.push(perm);
}

// Apply a facelet permutation to a 54-letter colour array.
function applyFacePerm(colors: string[], perm: number[]): string[] {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = colors[i];
  return out;
}

// ---------------------------------------------------------------------------
// 2. Cubie model: corners (8) and edges (12), derived from the same geometry.
// ---------------------------------------------------------------------------

// Kociemba corner order URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edge order UR,
// UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR — as 3D positions.
const CORNER_POS: number[][] = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS: number[][] = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

function faceletsAt(pos: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < 54; i++) {
    if (FPOS[i][0] === pos[0] && FPOS[i][1] === pos[1] && FPOS[i][2] === pos[2]) {
      out.push(i);
    }
  }
  return out;
}

// Canonical facelet order of a corner position: the three facelets sorted by
// polar angle around the corner's space diagonal, viewed from outside the
// corner, then rotated so the U/D facelet is first. The angle sort gives every
// corner the same rotational sense, which is what the orientation bookkeeping
// needs — a plain index sort mixes the two senses across corners.
function cornerOrder(pos: number[]): number[] {
  const idx = faceletsAt(pos);
  const d = pos;
  const up = [0, 1, 0];
  const e1 = [
    d[1] * up[2] - d[2] * up[1],
    d[2] * up[0] - d[0] * up[2],
    d[0] * up[1] - d[1] * up[0],
  ];
  const e2 = [
    d[1] * e1[2] - d[2] * e1[1],
    d[2] * e1[0] - d[0] * e1[2],
    d[0] * e1[1] - d[1] * e1[0],
  ];
  const scored = idx.map((i) => {
    const n = FNORM[i];
    const nd = n[0] * d[0] + n[1] * d[1] + n[2] * d[2];
    const v = [n[0] - (nd * d[0]) / 3, n[1] - (nd * d[1]) / 3, n[2] - (nd * d[2]) / 3];
    const a1 = v[0] * e1[0] + v[1] * e1[1] + v[2] * e1[2];
    const a2 = v[0] * e2[0] + v[1] * e2[1] + v[2] * e2[2];
    return { i, ang: Math.atan2(a2, a1) };
  });
  scored.sort((a, b) => a.ang - b.ang);
  const order = scored.map((s) => s.i);
  const primPos = order.findIndex((i) => (i / 9 | 0) === 0 || (i / 9 | 0) === 3);
  return order.slice(primPos).concat(order.slice(0, primPos));
}

const CORNER_FL: number[][] = CORNER_POS.map((p) => cornerOrder(p));

// Canonical facelet order of an edge position: the primary facelet first — the
// U/D facelet for U/D edges, the F/B facelet for E-slice edges — then the other.
const EDGE_FL: number[][] = EDGE_POS.map((p) => {
  const idx = faceletsAt(p);
  const primFace = p[1] !== 0 ? (p[1] > 0 ? 0 : 3) : (p[2] > 0 ? 2 : 5);
  const prim = idx.find((i) => (i / 9 | 0) === primFace);
  const other = idx.find((i) => i !== prim);
  return [prim as number, other as number];
});

// Cubie identity from its sticker colours (solved-state colours of each cubie).
const CORNER_ID = new Map<string, number>();
for (let k = 0; k < 8; k++) {
  const cols = CORNER_FL[k].map((i) => FACES[(i / 9) | 0]).sort().join('');
  CORNER_ID.set(cols, k);
}
const EDGE_ID = new Map<string, number>();
for (let k = 0; k < 12; k++) {
  const cols = EDGE_FL[k].map((i) => FACES[(i / 9) | 0]).sort().join('');
  EDGE_ID.set(cols, k);
}

type CubieState = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// Parse a 54-letter facelet string into cubie coordinates. Returns null when
// the string names no cube (wrong length, unknown colour set, duplicate cubie).
function parseFacelets(s: string): CubieState | null {
  if (s.length !== 54) return null;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  const seenC = new Array<boolean>(8).fill(false);
  const seenE = new Array<boolean>(12).fill(false);
  for (let k = 0; k < 8; k++) {
    const fl = CORNER_FL[k];
    const c0 = s[fl[0]];
    const c1 = s[fl[1]];
    const c2 = s[fl[2]];
    const id = CORNER_ID.get([c0, c1, c2].sort().join(''));
    if (id === undefined || seenC[id]) return null;
    seenC[id] = true;
    cp[k] = id;
    // Orientation: position of the cubie's U/D-coloured sticker in the order.
    co[k] = c0 === 'U' || c0 === 'D' ? 0 : c1 === 'U' || c1 === 'D' ? 1 : 2;
  }
  for (let k = 0; k < 12; k++) {
    const fl = EDGE_FL[k];
    const c0 = s[fl[0]];
    const c1 = s[fl[1]];
    const id = EDGE_ID.get([c0, c1].sort().join(''));
    if (id === undefined || seenE[id]) return null;
    seenE[id] = true;
    ep[k] = id;
    // Orientation: the cubie's primary sticker (its U/D sticker for a U/D
    // cubie, its F/B sticker for an E-slice cubie) sits on the position's
    // primary facelet (EDGE_FL[k][0]) exactly when the edge is oriented.
    // This cubie-based rule is what makes a move's orientation effect a fixed
    // additive constant per position, so the move tables compose.
    const cubieIsUD = id < 8;
    const onPrimary = cubieIsUD
      ? c0 === 'U' || c0 === 'D'
      : c0 === 'F' || c0 === 'B';
    eo[k] = onPrimary ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// Cubie state back to a 54-letter facelet string (used by the test harness).
function toFacelets(st: CubieState): string {
  // Centres never move: seed them from the solved cube first.
  const out = SOLVED_FACELETS.slice();
  for (let k = 0; k < 8; k++) {
    const c = st.cp[k];
    const o = st.co[k];
    const src = CORNER_FL[c];
    const dst = CORNER_FL[k];
    for (let j = 0; j < 3; j++) {
      out[dst[(j + o) % 3]] = FACES[(src[j] / 9) | 0];
    }
  }
  for (let k = 0; k < 12; k++) {
    const e = st.ep[k];
    const o = st.eo[k];
    const src = EDGE_FL[e];
    const dst = EDGE_FL[k];
    for (let j = 0; j < 2; j++) {
      out[dst[(j + o) % 2]] = FACES[(src[j] / 9) | 0];
    }
  }
  return out.join('');
}

function isSolved(st: CubieState): boolean {
  for (let i = 0; i < 8; i++) {
    if (st.cp[i] !== i || st.co[i] !== 0) return false;
  }
  for (let i = 0; i < 12; i++) {
    if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 3. Move tables, derived from the geometry: apply each face turn to the
// solved cube and read off the resulting cubie state.
// Convention (verified against the facelet model in tests): applying move m to
// a state gives newCp[i] = cp[mCp[i]], newCo[i] = (co[mCp[i]] + mCo[i]) % 3,
// and the same shape for edges.
// ---------------------------------------------------------------------------

const SOLVED_FACELETS: string[] = [];
for (let i = 0; i < 54; i++) SOLVED_FACELETS.push(FACES[(i / 9) | 0]);

type MoveTable = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

const BASIC_MOVES: MoveTable[] = [];
for (let f = 0; f < 6; f++) {
  const after = applyFacePerm(SOLVED_FACELETS, FACE_PERM[f]);
  const st = parseFacelets(after.join(''));
  if (st === null) throw new Error('geometry derivation failed for face ' + f);
  BASIC_MOVES.push({ cp: st.cp, co: st.co, ep: st.ep, eo: st.eo });
}

// Compose move tables: apply a first, then b.
function composeMove(a: MoveTable, b: MoveTable): MoveTable {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: index m = face*3 + (power-1), power 1 = quarter turn clockwise,
// 2 = half turn, 3 = quarter turn counter-clockwise.
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'",
  'F', 'F2', "F'", 'D', 'D2', "D'",
  'L', 'L2', "L'", 'B', 'B2', "B'",
];
const M18: MoveTable[] = [];
for (let f = 0; f < 6; f++) {
  M18.push(BASIC_MOVES[f]);
  M18.push(composeMove(BASIC_MOVES[f], BASIC_MOVES[f]));
  M18.push(composeMove(M18[f * 3 + 1], BASIC_MOVES[f]));
}

// Phase-2 moves (the subgroup G1): U, D quarter/half turns and R, L, F, B half
// turns only.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Apply one move to a cubie state (used by the test harness and by replaying
// phase-1 paths).
function applyMoveToState(st: CubieState, m: number): CubieState {
  const mc = M18[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = st.cp[mc.cp[i]];
    co[i] = (st.co[mc.cp[i]] + mc.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = st.ep[mc.ep[i]];
    eo[i] = (st.eo[mc.ep[i]] + mc.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// 4. Coordinates for the two-phase search.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistOf(co: number[]): number {
  // Only the first seven corners: the eighth corner's orientation follows
  // from the others (the orientations sum to 0 mod 3), so it carries no
  // information and the coordinate has 3^7 = 2187 states.
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t: number): number[] {
  const co = new Array<number>(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo: number[]): number {
  // Only the first eleven edges: the twelfth edge's orientation follows from
  // the others (the orientations sum to 0 mod 2), so the coordinate has
  // 2^11 = 2048 states.
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}
function eoFromFlip(t: number): number[] {
  const eo = new Array<number>(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = t % 2;
    sum += eo[i];
    t = (t / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

// Slice coordinate: which 4 of the 12 edge slots hold the E-slice edges
// (FR, FL, BL, BR, ids 8..11), as a 12-bit mask, ranked over all 495 masks.
const SLICE_MASKS: number[] = [];
const SLICE_MASK_TO_IDX = new Map<number, number>();
for (let mask = 0; mask < 4096; mask++) {
  let bits = 0;
  for (let b = 0; b < 12; b++) if (mask & (1 << b)) bits++;
  if (bits === 4) {
    SLICE_MASK_TO_IDX.set(mask, SLICE_MASKS.length);
    SLICE_MASKS.push(mask);
  }
}
function sliceOf(ep: number[]): number {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return SLICE_MASK_TO_IDX.get(mask) as number;
}
const SLICE_SOLVED = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

// Factorial (Lehmer) code of a permutation of 0..n-1.
function lehmerIndex(a: number[]): number {
  let idx = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function lehmerFromIndex(idx: number, n: number): number[] {
  const a = new Array<number>(n);
  const used = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let c = (idx / f) | 0;
    idx -= c * f;
    let v = -1;
    for (let k = 0; k < n; k++) {
      if (!used[k]) {
        if (c === 0) {
          v = k;
          break;
        }
        c--;
      }
    }
    a[i] = v;
    used[v] = true;
  }
  return a;
}

// Phase-2 coordinates, defined only once the cube is in G1: corner permutation
// (8! = 40320), permutation of the 8 U/D edges among the U/D slots (40320),
// permutation of the 4 E-slice edges among the E slots (24).
function cpIndex(cp: number[]): number {
  return lehmerIndex(cp);
}
function epIndexUD(ep: number[]): number {
  const u = new Array<number>(8);
  for (let i = 0; i < 8; i++) u[i] = ep[i];
  return lehmerIndex(u);
}
function slice2Index(ep: number[]): number {
  const s = new Array<number>(4);
  for (let i = 0; i < 4; i++) s[i] = ep[8 + i] - 8;
  return lehmerIndex(s);
}

// ---------------------------------------------------------------------------
// 5. Coordinate move tables (built once at startup by replaying moves).
// ---------------------------------------------------------------------------

let TWIST_MOVE: Int32Array;
let FLIP_MOVE: Int32Array;
let SLICE_MOVE: Int32Array;
let CP_MOVE: Int32Array; // 40320 x 10, phase-2 moves only
let EP_MOVE: Int32Array; // 40320 x 10, phase-2 moves only
let SLICE2_MOVE: Int32Array; // 24 x 10, phase-2 moves only

function buildMoveTables(): void {
  TWIST_MOVE = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const mc = M18[m];
      let nt = 0;
      for (let i = 6; i >= 0; i--) {
        nt = nt * 3 + ((co[mc.cp[i]] + mc.co[i]) % 3);
      }
      TWIST_MOVE[t * 18 + m] = nt;
    }
  }
  FLIP_MOVE = new Int32Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    const eo = eoFromFlip(t);
    for (let m = 0; m < 18; m++) {
      const mc = M18[m];
      let nt = 0;
      for (let i = 10; i >= 0; i--) {
        nt = nt * 2 + ((eo[mc.ep[i]] + mc.eo[i]) % 2);
      }
      FLIP_MOVE[t * 18 + m] = nt;
    }
  }
  SLICE_MOVE = new Int32Array(495 * 18);
  for (let t = 0; t < 495; t++) {
    const mask = SLICE_MASKS[t];
    // A representative edge layout with exactly this slice mask: slice edges
    // 8..11 in the masked slots (in order), U/D edges 0..7 elsewhere.
    const ep = new Array<number>(12);
    let si = 8;
    let ui = 0;
    for (let i = 0; i < 12; i++) {
      if (mask & (1 << i)) ep[i] = si++;
      else ep[i] = ui++;
    }
    for (let m = 0; m < 18; m++) {
      const mc = M18[m];
      let nmask = 0;
      for (let i = 0; i < 12; i++) {
        if (ep[mc.ep[i]] >= 8) nmask |= 1 << i;
      }
      SLICE_MOVE[t * 18 + m] = SLICE_MASK_TO_IDX.get(nmask) as number;
    }
  }
  CP_MOVE = new Int32Array(40320 * 10);
  for (let t = 0; t < 40320; t++) {
    const cp = lehmerFromIndex(t, 8);
    for (let k = 0; k < 10; k++) {
      const mc = M18[P2_MOVES[k]];
      const ncp = new Array<number>(8);
      for (let i = 0; i < 8; i++) ncp[i] = cp[mc.cp[i]];
      CP_MOVE[t * 10 + k] = lehmerIndex(ncp);
    }
  }
  EP_MOVE = new Int32Array(40320 * 10);
  for (let t = 0; t < 40320; t++) {
    const u = lehmerFromIndex(t, 8);
    for (let k = 0; k < 10; k++) {
      const mc = M18[P2_MOVES[k]];
      const nu = new Array<number>(8);
      for (let i = 0; i < 8; i++) nu[i] = u[mc.ep[i]];
      EP_MOVE[t * 10 + k] = lehmerIndex(nu);
    }
  }
  SLICE2_MOVE = new Int32Array(24 * 10);
  for (let t = 0; t < 24; t++) {
    const s = lehmerFromIndex(t, 4);
    for (let k = 0; k < 10; k++) {
      const mc = M18[P2_MOVES[k]];
      const ns = new Array<number>(4);
      for (let i = 0; i < 4; i++) ns[i] = s[mc.ep[8 + i] - 8];
      SLICE2_MOVE[t * 10 + k] = lehmerIndex(ns);
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Pruning tables: breadth-first distances to the solved coordinate.
// ---------------------------------------------------------------------------

let TWIST_P: Int8Array;
let FLIP_P: Int8Array;
let SLICE_P: Int8Array;
let FLIP_SLICE_P: Int8Array;
let TWIST_SLICE_P: Int8Array;
let CORNER_P: Int8Array;
let EDGE_P: Int8Array;
let SLICE2_P: Int8Array;
let CORNER_SLICE2_P: Int8Array;
let EDGE_SLICE2_P: Int8Array;

function bfsPrune(
  size: number,
  moveTable: Int32Array,
  numMoves: number,
  start: number,
): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  dist[start] = 0;
  let frontier: number[] = [start];
  let d = 1;
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const s of frontier) {
      const base = s * numMoves;
      for (let m = 0; m < numMoves; m++) {
        const t = moveTable[base + m];
        if (dist[t] < 0) {
          dist[t] = d;
          next.push(t);
        }
      }
    }
    frontier = next;
    d++;
  }
  return dist;
}

function buildPruneTables(): void {
  TWIST_P = bfsPrune(2187, TWIST_MOVE, 18, 0);
  FLIP_P = bfsPrune(2048, FLIP_MOVE, 18, 0);
  SLICE_P = bfsPrune(495, SLICE_MOVE, 18, SLICE_SOLVED);
  // Combined flip+slice table: exact distance in the (flip, slice) subspace,
  // a much stronger phase-1 heuristic than either table alone.
  const FS_SIZE = 2048 * 495;
  FLIP_SLICE_P = new Int8Array(FS_SIZE).fill(-1);
  const fsStart = SLICE_SOLVED;
  FLIP_SLICE_P[fsStart] = 0;
  let frontier: number[] = [fsStart];
  let dd = 1;
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const s of frontier) {
      const flip = (s / 495) | 0;
      const slice = s % 495;
      const fb = flip * 18;
      const sb = slice * 18;
      for (let m = 0; m < 18; m++) {
        const t = FLIP_MOVE[fb + m] * 495 + SLICE_MOVE[sb + m];
        if (FLIP_SLICE_P[t] < 0) {
          FLIP_SLICE_P[t] = dd;
          next.push(t);
        }
      }
    }
    frontier = next;
    dd++;
  }
  // Combined twist+slice table.
  const TS_SIZE = 2187 * 495;
  TWIST_SLICE_P = new Int8Array(TS_SIZE).fill(-1);
  const tsStart = SLICE_SOLVED;
  TWIST_SLICE_P[tsStart] = 0;
  frontier = [tsStart];
  dd = 1;
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const s of frontier) {
      const twist = (s / 495) | 0;
      const slice = s % 495;
      const tb = twist * 18;
      const sb = slice * 18;
      for (let m = 0; m < 18; m++) {
        const t = TWIST_MOVE[tb + m] * 495 + SLICE_MOVE[sb + m];
        if (TWIST_SLICE_P[t] < 0) {
          TWIST_SLICE_P[t] = dd;
          next.push(t);
        }
      }
    }
    frontier = next;
    dd++;
  }
  CORNER_P = bfsPrune(40320, CP_MOVE, 10, 0);
  EDGE_P = bfsPrune(40320, EP_MOVE, 10, 0);
  SLICE2_P = bfsPrune(24, SLICE2_MOVE, 10, 0);
  // Combined (corner perm, slice perm) and (edge perm, slice perm) tables:
  // exact phase-2 distances in those subspaces, stronger than either alone.
  const CS2_SIZE = 40320 * 24;
  CORNER_SLICE2_P = new Int8Array(CS2_SIZE).fill(-1);
  EDGE_SLICE2_P = new Int8Array(CS2_SIZE).fill(-1);
  CORNER_SLICE2_P[0] = 0;
  EDGE_SLICE2_P[0] = 0;
  let frontier2: number[] = [0];
  let d2 = 1;
  while (frontier2.length > 0) {
    const next: number[] = [];
    for (const s of frontier2) {
      const perm = (s / 24) | 0;
      const sl = s % 24;
      const pb = perm * 10;
      const sb = sl * 10;
      for (let k = 0; k < 10; k++) {
        const tc = CP_MOVE[pb + k] * 24 + SLICE2_MOVE[sb + k];
        if (CORNER_SLICE2_P[tc] < 0) {
          CORNER_SLICE2_P[tc] = d2;
          next.push(tc);
        }
        const te = EP_MOVE[pb + k] * 24 + SLICE2_MOVE[sb + k];
        if (EDGE_SLICE2_P[te] < 0) {
          EDGE_SLICE2_P[te] = d2;
          next.push(te);
        }
      }
    }
    // dedupe frontier (a state can be reached as corner- and edge- target)
    frontier2 = [...new Set(next)];
    d2++;
  }
}

// ---------------------------------------------------------------------------
// 7. Two-phase search. Budgets are node counts only — never the clock — so
// the output is identical on every run.
// ---------------------------------------------------------------------------

// Per-cube node budget (60M nodes ≈ 2-3 s per cube on this machine, so the
// whole set runs in ~20 s). Budgets are node counts only — never the clock —
// so the output is identical on every run.
const NODES_PER_CUBE = 60000000;
// Node cap for one phase-2 call: a G1 state whose phase-2 distance exceeds
// the limit would otherwise burn the whole budget proving it.
const P2_CAP = 1000000;

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let best: number[] | null = null;
let bestLen = Infinity;
let maxTotal = 30;
const p1Path: number[] = new Array<number>(30);
const p2Path: number[] = new Array<number>(30);
let initState: CubieState | null = null;
let cur2Best = Infinity;
let cur2Moves: number[] = [];
let g1Count = 0;
let p2NodeLimit = 0;
let p2Aborted = false;
type Memo = { limit: number; best: number; moves: number[]; done: boolean };
// Global across the whole run: a G1 state's minimal phase-2 length depends
// only on the state, never on the cube being solved.
let p2Memo: Map<string, Memo> = new Map();
// States skipped as too expensive within the current search() call only.
let p2Skip: Set<string> = new Set();

function oppositeFace(f: number): number {
  return (f + 3) % 6;
}

// Phase-2 depth-first search bounded by lim. Returns true as soon as one
// solution is found; the caller iterates lim upward, so the first solution
// found is the shortest phase-2 solution for this G1 state.
function dfs2Limited(
  depth: number,
  lim: number,
  cpI: number,
  epI: number,
  sl2I: number,
  last: number,
  d1: number,
): boolean {
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  if (nodes > p2NodeLimit) {
    p2Aborted = true;
    return false;
  }
  const h2 = Math.max(CORNER_P[cpI], EDGE_P[epI], SLICE2_P[sl2I], CORNER_SLICE2_P[cpI * 24 + sl2I], EDGE_SLICE2_P[epI * 24 + sl2I]);
  if (depth + h2 > lim) return false;
  if (h2 === 0) {
    if (depth < cur2Best) {
      cur2Best = depth;
      cur2Moves = p2Path.slice(0, depth);
    }
    const total = d1 + depth;
    if (total < bestLen) {
      bestLen = total;
      best = p1Path.slice(0, d1).concat(p2Path.slice(0, depth));
    }
    return true;
  }
  if (depth === lim) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    if (last >= 0) {
      const lf = (last / 3) | 0;
      const f = (m / 3) | 0;
      if (f === lf) continue;
      if (f === oppositeFace(lf) && m < last) continue;
    }
    p2Path[depth] = m;
    if (
      dfs2Limited(
        depth + 1,
        lim,
        CP_MOVE[cpI * 10 + k],
        EP_MOVE[epI * 10 + k],
        SLICE2_MOVE[sl2I * 10 + k],
        m,
        d1,
      )
    ) {
      return true;
    }
    if (aborted || p2Aborted) return false;
  }
  return false;
}

// Solve one G1 state with iterative deepening on the phase-2 depth, reusing
// a memoized minimal phase-2 length for states seen before.
function runPhase2(d1: number, cpI: number, epI: number, sl2I: number): void {
  const key = cpI + '|' + epI + '|' + sl2I;
  if (p2Skip.has(key)) return;
  p2NodeLimit = Math.min(nodes + P2_CAP, nodeLimit);
  p2Aborted = false;
  const memo = p2Memo.get(key);
  const h2 = Math.max(CORNER_P[cpI], EDGE_P[epI], SLICE2_P[sl2I], CORNER_SLICE2_P[cpI * 24 + sl2I], EDGE_SLICE2_P[epI * 24 + sl2I]);
  if (memo !== undefined && memo.done && memo.best !== Infinity) {
    const total = d1 + memo.best;
    if (total < bestLen) {
      bestLen = total;
      best = p1Path.slice(0, d1).concat(memo.moves);
    }
    return;
  }
  let startLim = h2;
  let foundBest = Infinity;
  let foundMoves: number[] = [];
  let searchedUpTo = -1;
  if (memo !== undefined && memo.done) {
    foundBest = memo.best;
    foundMoves = memo.moves;
    searchedUpTo = memo.limit;
    if (memo.best === Infinity) startLim = Math.max(h2, memo.limit + 1);
  }
  for (let lim = startLim; ; lim++) {
    const cap = Math.min(maxTotal - d1, bestLen - 1 - d1);
    if (lim > cap) break;
    cur2Best = Infinity;
    cur2Moves = [];
    const found = dfs2Limited(0, lim, cpI, epI, sl2I, -1, d1);
    if (aborted) return;
    if (p2Aborted) {
      // This state is too expensive for this call: do not retry it here.
      p2Skip.add(key);
      return;
    }
    searchedUpTo = lim;
    if (found) {
      foundBest = cur2Best;
      foundMoves = cur2Moves;
      break;
    }
  }
  if (searchedUpTo >= startLim) {
    const prev = p2Memo.get(key);
    let limit = searchedUpTo;
    if (prev !== undefined) limit = Math.max(limit, prev.limit);
    p2Memo.set(key, { limit, best: foundBest, moves: foundMoves, done: true });
  }
}

// Phase-1 depth-first search. At every G1 state reached, run phase 2.
function dfs1(depth: number, maxD1: number, tw: number, fl: number, sl: number, last: number): void {
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return;
  }
  const h = Math.max(TWIST_P[tw], FLIP_P[fl], SLICE_P[sl], FLIP_SLICE_P[fl * 495 + sl], TWIST_SLICE_P[tw * 495 + sl]);
  if (depth + h > maxD1) return;
  if (depth + h >= bestLen) return;
  if (h === 0) {
    // In G1: replay the phase-1 path to get the cubie state, then its
    // phase-2 coordinates.
    let st = initState as CubieState;
    for (let i = 0; i < depth; i++) st = applyMoveToState(st, p1Path[i]);
    g1Count++;
    runPhase2(depth, cpIndex(st.cp), epIndexUD(st.ep), slice2Index(st.ep));
    if (aborted) return;
  }
  if (depth === maxD1) return;
  for (let m = 0; m < 18; m++) {
    if (last >= 0) {
      const lf = (last / 3) | 0;
      const f = (m / 3) | 0;
      if (f === lf) continue;
      if (f === oppositeFace(lf) && m < last) continue;
    }
    p1Path[depth] = m;
    dfs1(
      depth + 1,
      maxD1,
      TWIST_MOVE[tw * 18 + m],
      FLIP_MOVE[fl * 18 + m],
      SLICE_MOVE[sl * 18 + m],
      m,
    );
    if (aborted) return;
  }
}

// One search pass: look for solutions of total length at most `total`,
// spending at most `cap` more nodes. The phase-1 depth limit is iterated
// upward from the root heuristic (iterative deepening): a single pass with a
// large limit would dive into the first branch and burn the whole budget
// before ever trying other first moves. Returns true when the pass ran to
// completion (no shorter solution exists within phase-1 depth 12).
let resumeD1 = 0;
function search(total: number, cap: number, startD1?: number): boolean {
  nodeLimit = nodes + cap;
  aborted = false;
  maxTotal = total;
  p2Skip = new Set();
  const st = initState as CubieState;
  const tw0 = twistOf(st.co);
  const fl0 = flipOf(st.eo);
  const sl0 = sliceOf(st.ep);
  const rootH = Math.max(TWIST_P[tw0], FLIP_P[fl0], SLICE_P[sl0], FLIP_SLICE_P[fl0 * 495 + sl0], TWIST_SLICE_P[tw0 * 495 + sl0]);
  const maxD1 = Math.min(12, total);
  resumeD1 = startD1 !== undefined ? startD1 : rootH;
  for (let d1Limit = resumeD1; d1Limit <= maxD1; d1Limit++) {
    resumeD1 = d1Limit;
    // A solution shorter than best needs phase-1 depth below bestLen, and
    // every smaller limit has already run, so nothing is left to find.
    if (best !== null && d1Limit >= bestLen) break;
    dfs1(0, d1Limit, tw0, fl0, sl0, -1);
    if (aborted) return false;
  }
  resumeD1 = maxD1 + 1;
  return true;
}

// Solve one cube. Returns the move indices of the best solution found.
function solveOne(facelets: string): number[] {
  const st = parseFacelets(facelets);
  if (st === null) return [];
  if (isSolved(st)) return [];
  initState = st;
  best = null;
  bestLen = Infinity;
  nodes = 0;
  // Stage A: find a first solution, then keep improving within budget.
  // Later calls resume the phase-1 passes where the previous call aborted,
  // instead of re-running them from the root heuristic.
  search(24, 25000000);
  // Stage B: keep asking for a shorter solution while node budget remains.
  let guard = 0;
  while (best !== null && bestLen > 16 && nodes < NODES_PER_CUBE && guard++ < 20) {
    const completed = search(bestLen - 1, Math.min(12000000, NODES_PER_CUBE - nodes), resumeD1);
    if (completed) break; // proven optimal within phase-1 depth 12
    if (nodes >= NODES_PER_CUBE) break;
  }
  return best === null ? [] : best;
}

// ---------------------------------------------------------------------------
// 8. Entrypoint.
// ---------------------------------------------------------------------------

let tablesBuilt = false;
function initTables(): void {
  if (tablesBuilt) return;
  buildMoveTables();
  buildPruneTables();
  tablesBuilt = true;
}

function main(): void {
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const moves = solveOne(facelets);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(
      join(O, id, 'solution.txt'),
      moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n',
    );
  }
}

const isMain =
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();

// Exports for the test harness (never used by the entrypoint itself).
export {
  parseFacelets,
  toFacelets,
  isSolved,
  applyMoveToState,
  applyFacePerm,
  FACE_PERM,
  SOLVED_FACELETS,
  MOVE_NAMES,
  M18,
  solveOne,
  initTables,
  twistOf,
  flipOf,
  sliceOf,
  cpIndex,
  epIndexUD,
  slice2Index,
  SLICE_SOLVED,
  TWIST_MOVE,
  FLIP_MOVE,
  SLICE_MOVE,
  CP_MOVE,
  EP_MOVE,
  SLICE2_MOVE,
  TWIST_P,
  FLIP_P,
  SLICE_P,
  CORNER_P,
  EDGE_P,
  SLICE2_P,
};
