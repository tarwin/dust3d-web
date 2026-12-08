// Chess rules and a small alpha-beta engine. Squares are 0..63, sq = rank * 8 + file,
// rank 0 is White's (light's) back rank. Pieces: { t: 'p'|'n'|'b'|'r'|'q'|'k', c: 'w'|'b' }.

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

export const fileOf = (sq) => sq & 7;
export const rankOf = (sq) => sq >> 3;
const at = (f, r) => (f < 0 || f > 7 || r < 0 || r > 7 ? -1 : r * 8 + f);
export const other = (c) => (c === 'w' ? 'b' : 'w');
export const squareName = (sq) => 'abcdefgh'[fileOf(sq)] + (rankOf(sq) + 1);

export function newGame() {
  const board = new Array(64).fill(null);
  const back = ['r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'];
  for (let f = 0; f < 8; f++) {
    board[f] = { t: back[f], c: 'w' };
    board[8 + f] = { t: 'p', c: 'w' };
    board[48 + f] = { t: 'p', c: 'b' };
    board[56 + f] = { t: back[f], c: 'b' };
  }
  const s = { board, turn: 'w', castling: { wK: true, wQ: true, bK: true, bQ: true }, ep: -1, halfmove: 0, history: [], keys: [] };
  s.keys.push(positionKey(s));
  return s;
}

export function positionKey(s) {
  let k = '';
  for (const p of s.board) k += p ? (p.c === 'w' ? p.t.toUpperCase() : p.t) : '.';
  const c = s.castling;
  return `${k}${s.turn}${c.wK ? 'K' : ''}${c.wQ ? 'Q' : ''}${c.bK ? 'k' : ''}${c.bQ ? 'q' : ''}${s.ep}`;
}

export function isAttacked(s, sq, by) {
  const b = s.board;
  const f = fileOf(sq), r = rankOf(sq);
  // pawns
  const pr = by === 'w' ? r - 1 : r + 1;
  for (const df of [-1, 1]) {
    const t = at(f + df, pr);
    if (t >= 0 && b[t] && b[t].c === by && b[t].t === 'p') return true;
  }
  for (const [df, dr] of KNIGHT) {
    const t = at(f + df, r + dr);
    if (t >= 0 && b[t] && b[t].c === by && b[t].t === 'n') return true;
  }
  for (const [df, dr] of KING) {
    const t = at(f + df, r + dr);
    if (t >= 0 && b[t] && b[t].c === by && b[t].t === 'k') return true;
  }
  for (const [dirs, kinds] of [[ROOK_DIRS, 'rq'], [BISHOP_DIRS, 'bq']]) {
    for (const [df, dr] of dirs) {
      let nf = f + df, nr = r + dr;
      for (let t = at(nf, nr); t >= 0; nf += df, nr += dr, t = at(nf, nr)) {
        const p = b[t];
        if (!p) continue;
        if (p.c === by && kinds.includes(p.t)) return true;
        break;
      }
    }
  }
  return false;
}

export function kingSquare(s, c) {
  for (let i = 0; i < 64; i++) if (s.board[i] && s.board[i].t === 'k' && s.board[i].c === c) return i;
  return -1;
}

export const inCheck = (s, c) => isAttacked(s, kingSquare(s, c), other(c));

function pseudoMoves(s, c, capturesOnly = false) {
  const b = s.board;
  const moves = [];
  const push = (from, to, extra) => moves.push({ from, to, piece: b[from], captured: b[to], ...extra });
  for (let from = 0; from < 64; from++) {
    const p = b[from];
    if (!p || p.c !== c) continue;
    const f = fileOf(from), r = rankOf(from);
    if (p.t === 'p') {
      const dir = c === 'w' ? 1 : -1;
      const last = c === 'w' ? 7 : 0;
      const addPawn = (to, extra = {}) => {
        if (rankOf(to) === last) for (const promo of ['q', 'n', 'r', 'b']) push(from, to, { ...extra, promo });
        else push(from, to, extra);
      };
      const one = at(f, r + dir);
      if (!capturesOnly && one >= 0 && !b[one]) {
        addPawn(one);
        const start = c === 'w' ? 1 : 6;
        const two = at(f, r + 2 * dir);
        if (r === start && !b[two]) push(from, two, { double: true });
      }
      for (const df of [-1, 1]) {
        const t = at(f + df, r + dir);
        if (t < 0) continue;
        if (b[t] && b[t].c !== c) addPawn(t);
        else if (t === s.ep) push(from, t, { ep: true, captured: b[at(f + df, r)] });
      }
    } else if (p.t === 'n' || p.t === 'k') {
      for (const [df, dr] of p.t === 'n' ? KNIGHT : KING) {
        const t = at(f + df, r + dr);
        if (t < 0 || (b[t] && b[t].c === c)) continue;
        if (capturesOnly && !b[t]) continue;
        push(from, t);
      }
      if (p.t === 'k' && !capturesOnly) {
        const home = c === 'w' ? 4 : 60;
        const opp = other(c);
        if (from === home && !isAttacked(s, home, opp)) {
          if (s.castling[c + 'K'] && !b[home + 1] && !b[home + 2] && b[home + 3]?.t === 'r' && b[home + 3]?.c === c &&
              !isAttacked(s, home + 1, opp) && !isAttacked(s, home + 2, opp)) push(from, home + 2, { castle: 'K' });
          if (s.castling[c + 'Q'] && !b[home - 1] && !b[home - 2] && !b[home - 3] && b[home - 4]?.t === 'r' && b[home - 4]?.c === c &&
              !isAttacked(s, home - 1, opp) && !isAttacked(s, home - 2, opp)) push(from, home - 2, { castle: 'Q' });
        }
      }
    } else {
      const dirs = p.t === 'r' ? ROOK_DIRS : p.t === 'b' ? BISHOP_DIRS : [...ROOK_DIRS, ...BISHOP_DIRS];
      for (const [df, dr] of dirs) {
        let nf = f + df, nr = r + dr;
        for (let t = at(nf, nr); t >= 0; nf += df, nr += dr, t = at(nf, nr)) {
          if (b[t]) {
            if (b[t].c !== c) push(from, t);
            break;
          }
          if (!capturesOnly) push(from, t);
        }
      }
    }
  }
  return moves;
}

export function makeMove(s, m) {
  const b = s.board;
  const c = m.piece.c;
  s.history.push({ m, castling: { ...s.castling }, ep: s.ep, halfmove: s.halfmove });
  if (m.ep) b[m.to + (c === 'w' ? -8 : 8)] = null;
  b[m.to] = m.promo ? { t: m.promo, c } : m.piece;
  b[m.from] = null;
  if (m.castle === 'K') { b[m.to - 1] = b[m.to + 1]; b[m.to + 1] = null; }
  if (m.castle === 'Q') { b[m.to + 1] = b[m.to - 2]; b[m.to - 2] = null; }
  if (m.piece.t === 'k') { s.castling[c + 'K'] = false; s.castling[c + 'Q'] = false; }
  for (const [sq, right] of [[0, 'wQ'], [7, 'wK'], [56, 'bQ'], [63, 'bK']]) if (m.from === sq || m.to === sq) s.castling[right] = false;
  s.ep = m.double ? (m.from + m.to) / 2 : -1;
  s.halfmove = m.piece.t === 'p' || m.captured ? 0 : s.halfmove + 1;
  s.turn = other(c);
}

export function unmakeMove(s) {
  const h = s.history.pop();
  const { m } = h;
  const b = s.board;
  const c = m.piece.c;
  b[m.from] = m.piece;
  b[m.to] = m.ep ? null : m.captured || null;
  if (m.ep) b[m.to + (c === 'w' ? -8 : 8)] = m.captured;
  if (m.castle === 'K') { b[m.to + 1] = b[m.to - 1]; b[m.to - 1] = null; }
  if (m.castle === 'Q') { b[m.to - 2] = b[m.to + 1]; b[m.to + 1] = null; }
  s.castling = h.castling;
  s.ep = h.ep;
  s.halfmove = h.halfmove;
  s.turn = c;
}

export function legalMoves(s, c = s.turn, capturesOnly = false) {
  const out = [];
  for (const m of pseudoMoves(s, c, capturesOnly)) {
    makeMove(s, m);
    if (!inCheck(s, c)) out.push(m);
    unmakeMove(s);
  }
  return out;
}

/** Plays a move in the real game (keeps the repetition record). */
export function play(s, m) {
  makeMove(s, m);
  s.keys.push(positionKey(s));
}

export function undoPlay(s) {
  if (!s.history.length) return false;
  unmakeMove(s);
  s.keys.pop();
  return true;
}

function insufficient(s) {
  const minors = [];
  for (const p of s.board) {
    if (!p || p.t === 'k') continue;
    if (p.t === 'p' || p.t === 'r' || p.t === 'q') return false;
    minors.push(p);
  }
  return minors.length <= 1;
}

/** { over, result: 'checkmate'|'stalemate'|'fifty'|'repetition'|'material', winner, check } */
export function status(s) {
  const moves = legalMoves(s);
  const check = inCheck(s, s.turn);
  if (!moves.length) return check ? { over: true, result: 'checkmate', winner: other(s.turn), check } : { over: true, result: 'stalemate', check };
  if (s.halfmove >= 100) return { over: true, result: 'fifty', check };
  const key = s.keys[s.keys.length - 1];
  if (s.keys.filter((k) => k === key).length >= 3) return { over: true, result: 'repetition', check };
  if (insufficient(s)) return { over: true, result: 'material', check };
  return { over: false, check, moves };
}

// ---- engine -------------------------------------------------------------------------

const VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
// piece-square tables from White's side, index by rank * 8 + file (rank 0 = White's back rank)
const PST = {
  p: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, -20, -20, 10, 10, 5, 5, -5, -10, 0, 0, -10, -5, 5, 0, 0, 0, 20, 20, 0, 0, 0,
    5, 5, 10, 25, 25, 10, 5, 5, 10, 10, 20, 30, 30, 20, 10, 10, 50, 50, 50, 50, 50, 50, 50, 50, 0, 0, 0, 0, 0, 0, 0, 0],
  n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 5, 5, 0, -20, -40, -30, 5, 10, 15, 15, 10, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 10, 15, 15, 10, 0, -30, -40, -20, 0, 0, 0, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
  b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 5, 0, 0, 0, 0, 5, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 0, 0, 0, 0, 0, 0, -10, -20, -10, -10, -10, -10, -10, -10, -20],
  r: [0, 0, 0, 5, 5, 0, 0, 0, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 5, 10, 10, 10, 10, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
  q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 5, 0, 0, 0, 0, -10, -10, 5, 5, 5, 5, 5, 0, -10, 0, 0, 5, 5, 5, 5, 0, -5,
    -5, 0, 5, 5, 5, 5, 0, -5, -10, 0, 5, 5, 5, 5, 0, -10, -10, 0, 0, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
  k: [20, 30, 10, 0, 0, 10, 30, 20, 20, 20, 0, 0, 0, 0, 20, 20, -10, -20, -20, -20, -20, -20, -20, -10, -20, -30, -30, -40, -40, -30, -30, -20,
    -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30],
};

function evaluate(s) {
  let score = 0;
  for (let i = 0; i < 64; i++) {
    const p = s.board[i];
    if (!p) continue;
    const idx = p.c === 'w' ? i : (7 - rankOf(i)) * 8 + fileOf(i);
    const v = VALUE[p.t] + PST[p.t][idx];
    score += p.c === 'w' ? v : -v;
  }
  return s.turn === 'w' ? score : -score;
}

const order = (moves) => moves.sort((a, b) =>
  ((b.captured ? 10 * VALUE[b.captured.t] - VALUE[b.piece.t] : 0) + (b.promo ? 800 : 0)) -
  ((a.captured ? 10 * VALUE[a.captured.t] - VALUE[a.piece.t] : 0) + (a.promo ? 800 : 0)));

function quiesce(s, alpha, beta, depth) {
  const stand = evaluate(s);
  if (stand >= beta) return beta;
  if (alpha < stand) alpha = stand;
  if (depth <= 0) return alpha;
  for (const m of order(legalMoves(s, s.turn, true))) {
    makeMove(s, m);
    const score = -quiesce(s, -beta, -alpha, depth - 1);
    unmakeMove(s);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function search(s, depth, alpha, beta, ply) {
  if (depth === 0) return quiesce(s, alpha, beta, 4);
  const moves = legalMoves(s);
  if (!moves.length) return inCheck(s, s.turn) ? -100000 + ply : 0;
  for (const m of order(moves)) {
    makeMove(s, m);
    const score = -search(s, depth - 1, -beta, -alpha, ply + 1);
    unmakeMove(s);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

/** The engine's move for the side to move. depth 1..4. A little randomness among equal moves. */
export function bestMove(s, depth = 3) {
  const work = { ...s, board: s.board.slice(), castling: { ...s.castling }, history: [], keys: [] };
  let best = null, bestScore = -Infinity;
  // shuffle first: the sort is stable, so equal moves come in a random order
  const moves = order(legalMoves(work).map((m) => [Math.random(), m]).sort((a, b) => a[0] - b[0]).map(([, m]) => m));
  for (const m of moves) {
    makeMove(work, m);
    const score = -search(work, depth - 1, -Infinity, -bestScore, 1);
    unmakeMove(work);
    if (score > bestScore) { bestScore = score; best = m; }
  }
  return best && s.board[best.from] ? legalMoves(s).find((m) => m.from === best.from && m.to === best.to && m.promo === best.promo) : null;
}
