// Native copy of src/engine + src/ai (features, net, expectimax) for training.
// Must stay move-for-move identical to the TypeScript version: see parity.sh.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

// Colour index = turn order: red 0, green 1, yellow 2, blue 3.
constexpr int START[4] = {17, 34, 51, 0};
constexpr int RING = 68, LAST_R = 63, HOME_R = 71, YARD_R = -1;

inline int absSq(int c, int r) { int a = START[c] + r; return a >= RING ? a - RING : a; }
struct SafeTab { bool s[RING] = {}; SafeTab() { for (int c = 0; c < 4; c++) for (int o : {0, 7, 63}) s[(START[c] + o) % RING] = true; } };
inline const SafeTab SAFE;

struct Mulberry { // same stream as src/engine/rng.ts
  uint32_t a; explicit Mulberry(uint32_t s) : a(s) {}
  double operator()() {
    a += 0x6d2b79f5u; uint32_t t = (a ^ (a >> 15)) * (1u | a);
    t = (t + (t ^ (t >> 7)) * (61u | t)) ^ t;
    return (t ^ (t >> 14)) / 4294967296.0;
  }
};

struct State {
  int8_t p[4][4];
  int8_t turn = 0, dbl = 0, nd = 0, d[2] = {0, 0};
  int8_t nb = 0, b[10];
  int8_t lastBreak = -2; // -2 = none
  int8_t rollDouble = 0, winner = -1;
};
struct Move { int8_t i, from, to, die; bool sum, leaves; };
struct Moves { int n = 0; Move m[24]; void add(const Move& x) { m[n++] = x; } };

// Bit r set = a blockade (any colour) stands on colour c's ring step r.
inline uint64_t blockMask(const State& s, int c) {
  uint64_t m = 0;
  for (int o = 0; o < 4; o++) for (int i = 0; i < 4; i++) {
    int r = s.p[o][i]; if (r < 0 || r > LAST_R) continue;
    for (int j = i + 1; j < 4; j++) if (s.p[o][j] == r) {
      int rr = (absSq(o, r) - START[c] + RING) % RING; if (rr <= LAST_R) m |= 1ull << rr; break; }
  }
  return m;
}
inline bool pathClear(uint64_t blk, int from, int to) {
  int a = std::max(from + 1, 0), b = std::min(to, LAST_R); if (a > b) return true;
  uint64_t hi = b == 63 ? ~0ull : (1ull << (b + 1)) - 1; return !(blk & hi & ~((1ull << a) - 1));
}
inline bool oppAt(const State& s, int c, int abs) {
  for (int o = 0; o < 4; o++) if (o != c) for (int j = 0; j < 4; j++) { int r = s.p[o][j]; if (r >= 0 && r <= LAST_R && absSq(o, r) == abs) return true; }
  return false;
}
inline int ownAt(const State& s, int c, int r, int ex) { int n = 0; for (int j = 0; j < 4; j++) if (j != ex && s.p[c][j] == r) n++; return n; }

inline bool legalOne(const State& s, int c, int i, int die, uint64_t blk, Move& out) {
  int r = s.p[c][i];
  if (r == YARD_R) {
    if (die != 5 || (blk & 1) || ownAt(s, c, 0, i) >= 2) return false;
    out = {(int8_t)i, -1, 0, (int8_t)die, false, true}; return true;
  }
  if (r == HOME_R) return false;
  int to = r + die; if (to > HOME_R || !pathClear(blk, r, to)) return false;
  if (to <= LAST_R) {
    if (ownAt(s, c, to, i) >= 2) return false;
    int a = absSq(c, to); if (SAFE.s[a] && oppAt(s, c, a)) return false;
  }
  out = {(int8_t)i, (int8_t)r, (int8_t)to, (int8_t)die, false, false}; return true;
}
inline void legal(const State& s, int c, int die, uint64_t blk, Moves& ms) { Move m; for (int i = 0; i < 4; i++) if (legalOne(s, c, i, die, blk, m)) ms.add(m); }
inline bool anyLegalDie(const State& s, int c, int die, uint64_t blk) { Move m; for (int i = 0; i < 4; i++) if (legalOne(s, c, i, die, blk, m)) return true; return false; }
inline bool canExit(const State& s, int c, uint64_t blk) { if (blk & 1) return false; for (int i = 0; i < 4; i++) if (s.p[c][i] == YARD_R) return ownAt(s, c, 0, i) < 2; return false; }
inline bool inBlockade(const State& s, int c, int i) { int r = s.p[c][i]; return r >= 0 && r <= LAST_R && ownAt(s, c, r, i) >= 1; }

inline void options(const State& s, Moves& out) {
  out.n = 0; int c = s.turn; uint64_t blk = blockMask(s, c);
  if (s.nb > 0) { legal(s, c, s.b[0], blk, out); return; }
  int nd = (s.nd == 2 && s.d[0] == s.d[1]) ? 1 : s.nd;
  Moves all; for (int k = 0; k < nd; k++) legal(s, c, s.d[k], blk, all);
  for (int k = 0; k < all.n; k++) if (all.m[k].leaves) out.add(all.m[k]);
  if (s.nd == 2 && s.d[0] + s.d[1] == 5) { Moves e; legal(s, c, 5, blk, e); for (int k = 0; k < e.n; k++) if (e.m[k].leaves) { e.m[k].sum = true; out.add(e.m[k]); } }
  if (out.n) return;
  if (s.nd == 2 && s.d[0] == s.d[1]) {
    for (int k = 0; k < all.n; k++) if (inBlockade(s, c, all.m[k].i)) out.add(all.m[k]);
    if (out.n) return;
  }
  if (s.lastBreak != -2) {
    for (int k = 0; k < all.n; k++) if (all.m[k].to != s.lastBreak) out.add(all.m[k]);
    if (out.n) return;
  }
  out = all;
}

inline State applyMove(const State& s0, const Move& m) { // applyPlacementBookkeeping
  State s = s0; int c = s.turn; bool bonus = s.nb > 0;
  bool brk = !bonus && s.rollDouble && inBlockade(s0, c, m.i);
  s.p[c][m.i] = m.to; bool cap = false;
  if (m.to <= LAST_R) { int a = absSq(c, m.to);
    for (int o = 0; o < 4; o++) if (o != c) for (int j = 0; j < 4; j++) { int r = s.p[o][j]; if (r >= 0 && r <= LAST_R && absSq(o, r) == a) { s.p[o][j] = YARD_R; cap = true; } } }
  if (s.p[c][0] == HOME_R && s.p[c][1] == HOME_R && s.p[c][2] == HOME_R && s.p[c][3] == HOME_R) s.winner = c;
  s.lastBreak = brk ? m.to : -2;
  if (bonus) { for (int k = 1; k < s.nb; k++) s.b[k - 1] = s.b[k]; s.nb--; }
  else if (m.sum) s.nd = 0;
  else { if (s.d[0] == m.die && s.nd > 0) { s.d[0] = s.d[1]; } s.nd--; }
  if (cap) s.b[s.nb++] = 20;
  if (m.to == HOME_R) s.b[s.nb++] = 10;
  return s;
}

// Drains forced no-ops. Returns true if a fresh roll is needed (turn already advanced).
inline bool settle(State& s) {
  while (true) {
    if (s.winner >= 0) return false;
    int c = s.turn; uint64_t blk = (s.nb || s.nd) ? blockMask(s, c) : 0;
    if (s.nb > 0) { if (anyLegalDie(s, c, s.b[0], blk)) return false; for (int k = 1; k < s.nb; k++) s.b[k - 1] = s.b[k]; s.nb--; continue; }
    if (s.nd > 0) {
      bool any = false; for (int k = 0; k < s.nd && !any; k++) any = anyLegalDie(s, c, s.d[k], blk);
      if (!any && s.nd == 2 && s.d[0] + s.d[1] == 5) any = canExit(s, c, blk);
      if (any) return false; s.nd = 0; continue;
    }
    if (s.dbl == 0) { s.turn = (s.turn + 1) & 3; s.nb = 0; }
    return true;
  }
}
inline void roll(State& s, int a, int b) { // performRoll with streakBase = s.dbl
  bool dd = a == b; int streak = dd ? s.dbl + 1 : 0; s.rollDouble = dd; s.lastBreak = -2;
  if (dd && streak >= 3) {
    int best = -1, br = -1; for (int i = 0; i < 4; i++) { int r = s.p[s.turn][i]; if (r > -1 && r <= LAST_R && r > br) { br = r; best = i; } }
    if (best >= 0) s.p[s.turn][best] = YARD_R; s.dbl = 0; s.nb = 0; s.nd = 0; return;
  }
  s.dbl = streak; s.nd = 2; s.d[0] = a; s.d[1] = b;
}
template <class R> inline void rollRng(State& s, R& rng) { int a = 1 + (int)(rng() * 6), b = 1 + (int)(rng() * 6); roll(s, a, b); }
template <class R> inline void settleRoll(State& s, R& rng) { while (settle(s)) rollRng(s, rng); }
template <class R> inline State newGame(R& rng) { State s; memset(s.p, -1, 16); rollRng(s, rng); settleRoll(s, rng); return s; }

// ---------- features ----------
constexpr int F1 = 326;                       // td1/td2 inputs (src/ai/features.ts)
constexpr int X = 48;                         // dense extras of F2
constexpr int F2 = F1 + 272 + X;              // + "blockade on this square" planes + extras
struct Feat { int n = 0; int16_t idx[160]; float val[160]; void add(int i, float v) { if (v != 0) { idx[n] = i; val[n++] = v; } } };

struct HitTab { uint64_t direct[13], sum[13], exit = 0; HitTab() { memset(direct, 0, sizeof direct); memset(sum, 0, sizeof sum);
  for (int a = 1; a <= 6; a++) for (int b = 1; b <= 6; b++) { uint64_t bit = 1ull << ((a - 1) * 6 + b - 1); direct[a] |= bit; direct[b] |= bit; sum[a + b] |= bit; if (a == 5 || b == 5 || a + b == 5) exit |= bit; } } };
inline const HitTab HIT;

// Perspective-independent part of the inputs, shared by the four colours' evaluations.
struct Shared {
  uint64_t blk[4]; int exposed[4], blockSq[4], yard[4], fin[4]; float prog[4]; int ringPawns; bool ext = false;
  float loss[4][4], prob[4][4], worst[4], ahead6[4], ahead12[4], startBlocked[4], usable[4];
  Shared(const State& s, bool extra) : ext(extra) {
    ringPawns = 0;
    for (int c = 0; c < 4; c++) { blk[c] = blockMask(s, c); exposed[c] = blockSq[c] = yard[c] = fin[c] = 0; int t = 0;
      for (int i = 0; i < 4; i++) { int r = s.p[c][i]; t += r + 1; if (r < 0) yard[c]++; else if (r == HOME_R) fin[c]++; else if (r <= LAST_R) { ringPawns++; bool first = true, dup = false; for (int j = 0; j < 4; j++) if (j != i && s.p[c][j] == r) { dup = true; if (j < i) first = false; } if (dup && first) blockSq[c]++; } }
      prog[c] = t / 72.0f; }
    if (ext) { memset(loss, 0, sizeof loss); memset(prob, 0, sizeof prob); memset(worst, 0, sizeof worst); }
    for (int c = 0; c < 4; c++) for (int i = 0; i < 4; i++) {
      int r = s.p[c][i]; if (r < 0 || r > LAST_R || ownAt(s, c, r, i)) continue;
      int a = absSq(c, r); bool safe = SAFE.s[a]; if (safe && !ext) continue; bool thr = false; float tot = 0;
      for (int o = 0; o < 4; o++) { if (o == c) continue; uint64_t hit = 0;
        if (safe) { if (a == START[o] && yard[o] && !(blk[o] & 1)) hit = HIT.exit; }
        else for (int j = 0; j < 4; j++) { int q = s.p[o][j]; if (q < 0 || q > LAST_R) continue; int dist = a - absSq(o, q); if (dist < 0) dist += RING;
          if (dist < 1 || dist > 12 || q + dist > LAST_R || !pathClear(blk[o], q, q + dist)) continue;
          if (dist <= 6) { thr = true; hit |= HIT.direct[dist]; } hit |= HIT.sum[dist]; }
        if (ext && hit) { float pr = __builtin_popcountll(hit) / 36.0f; prob[c][o] += pr; loss[c][o] += pr * (r + 1) / 72.0f; tot += pr * (r + 1) / 72.0f; } }
      if (thr) exposed[c]++; if (ext) worst[c] = std::max(worst[c], tot);
    }
    if (ext) for (int c = 0; c < 4; c++) { int a6 = 0, a12 = 0, us = 0;
      for (int i = 0; i < 4; i++) { int r = s.p[c][i]; if (r < 0 || r > LAST_R) continue; if (!pathClear(blk[c], r, std::min(r + 6, 63))) a6++; else if (!pathClear(blk[c], r, std::min(r + 12, 63))) a12++; }
      for (int d = 1; d <= 6; d++) if (anyLegalDie(s, c, d, blk[c])) us++;
      ahead6[c] = a6 / 4.0f; ahead12[c] = a12 / 4.0f; startBlocked[c] = blk[c] & 1; usable[c] = us / 6.0f; }
  }
};
inline void encode(const State& s, int me, const Shared& h, Feat& f) {
  f.n = 0;
  for (int k = 0; k < 4; k++) { int c = (me + k) & 3; const int8_t* p = s.p[c];
    for (int i = 0; i < 4; i++) { int r = p[i]; if (r < 0 || r >= HOME_R) continue; bool first = true; int cnt = 1; for (int j = 0; j < 4; j++) if (j != i && p[j] == r) { cnt++; if (j < i) first = false; } if (!first) continue;
      if (r <= LAST_R) { int sq = (17 * k + r) % RING; f.add(sq * 4 + k, std::min(cnt / 2.0f, 1.0f)); if (h.ext && cnt >= 2) f.add(F1 + sq * 4 + k, 1); }
      else f.add(272 + (r - 64) * 4 + k, cnt / 4.0f); }
    f.add(300 + k, h.yard[c] / 4.0f); f.add(304 + k, h.fin[c] / 4.0f);
    f.add(313 + k, h.exposed[c] / 4.0f); f.add(317 + k, h.blockSq[c] / 2.0f); f.add(321 + k, h.prog[c] / 4.0f); }
  int nm = s.dbl > 0 ? s.turn : (s.turn + 1) & 3; // matches features.ts (which points one seat too far)
  f.add(308 + ((nm - me + 4) & 3), 1); f.add(312, s.dbl / 2.0f); f.add(325, h.ringPawns / 16.0f);
  if (!h.ext) return;
  int b = F1 + 272; f.add(b + ((s.turn - me + 4) & 3), 1); b += 4; // who really rolls next
  for (int k = 0; k < 4; k++) { int c = (me + k) & 3; for (int j = 1; j < 4; j++) { int o = (c + j) & 3; f.add(b + k * 3 + j - 1, h.loss[c][o]); f.add(b + 12 + k * 3 + j - 1, h.prob[c][o]); }
    f.add(b + 24 + k, h.worst[c]); f.add(b + 28 + k, h.ahead6[c]); f.add(b + 32 + k, h.ahead12[c]); f.add(b + 36 + k, h.startBlocked[c]); f.add(b + 40 + k, h.usable[c]); }
}

// ---------- net: in -> h (ReLU) [-> h2 (ReLU)] -> 1 (sigmoid) ----------
struct Net { int in = 0, h = 0, h2 = 0; std::vector<float> w1, b1, w2b, b2b, w2; float b2 = 0; // w1 is [in][h]; w2b is [h2][h]
  bool ext() const { return in > F1; } };
inline float evalFeat(const Net& n, const Feat& f) {
#pragma clang fp reassociate(on) contract(fast)
  alignas(64) float z[512]; const int H = n.h; memcpy(z, n.b1.data(), H * 4);
  for (int k = 0; k < f.n; k++) { const float* w = &n.w1[(size_t)f.idx[k] * H]; float v = f.val[k]; for (int i = 0; i < H; i++) z[i] += v * w[i]; }
  for (int i = 0; i < H; i++) z[i] = z[i] > 0 ? z[i] : 0; float o = n.b2;
  if (!n.h2) { for (int i = 0; i < H; i++) o += z[i] * n.w2[i]; }
  else for (int j = 0; j < n.h2; j++) { float t = n.b2b[j]; const float* w = &n.w2b[(size_t)j * H]; for (int i = 0; i < H; i++) t += w[i] * z[i]; if (t > 0) o += t * n.w2[j]; }
  return 1 / (1 + std::exp(-o));
}
inline std::vector<double> numsAfter(const std::string& t, const char* key) { // every number inside "key":[...]
  std::vector<double> v; size_t p = t.find(std::string("\"") + key + "\":"); if (p == std::string::npos) return v; const char* c = t.c_str() + p + strlen(key) + 3; int depth = 0;
  while (*c) { if (*c == '[') { depth++; c++; } else if (*c == ']') { c++; if (--depth <= 0) break; } else if (*c == ',') { if (!depth) break; c++; } else if (*c == '}') break; else { char* e; v.push_back(strtod(c, &e)); if (e == c) { fprintf(stderr, "bad json\n"); exit(1); } c = e; if (!depth) break; } }
  return v; }
inline Net loadNet(const std::string& path) {
  std::ifstream i(path); if (!i) { fprintf(stderr, "cannot open %s\n", path.c_str()); exit(1); } std::stringstream ss; ss << i.rdbuf(); std::string t = ss.str(); Net n;
  n.in = numsAfter(t, "inputSize")[0]; n.h = numsAfter(t, "hiddenSize")[0]; auto h2 = numsAfter(t, "hiddenSize2"); n.h2 = h2.empty() ? 0 : h2[0];
  auto w1 = numsAfter(t, "w1"); if ((int)w1.size() != n.in * n.h || (n.in != F1 && n.in != F2) || n.h > 512) { fprintf(stderr, "bad net %s\n", path.c_str()); exit(1); }
  n.w1.resize(w1.size()); for (int a = 0; a < n.h; a++) for (int b = 0; b < n.in; b++) n.w1[(size_t)b * n.h + a] = w1[(size_t)a * n.in + b];
  auto f = [&](const char* k) { auto d = numsAfter(t, k); return std::vector<float>(d.begin(), d.end()); };
  n.b1 = f("b1"); n.w2 = f("w2"); n.b2 = numsAfter(t, "b2")[0]; if (n.h2) { n.w2b = f("w2b"); n.b2b = f("b2b"); } return n; }
inline void saveNet(const Net& n, const std::string& path) {
  std::ofstream o(path + ".tmp"); o.precision(7); auto arr = [&](const char* k, const std::vector<float>& v) { o << ",\"" << k << "\":["; for (size_t i = 0; i < v.size(); i++) o << (i ? "," : "") << v[i]; o << "]"; };
  o << "{\"inputSize\":" << n.in << ",\"hiddenSize\":" << n.h << ",\"w1\":["; for (int a = 0; a < n.h; a++) { o << (a ? ",[" : "["); for (int b = 0; b < n.in; b++) o << (b ? "," : "") << n.w1[(size_t)b * n.h + a]; o << "]"; } o << "]"; arr("b1", n.b1);
  if (n.h2) { o << ",\"hiddenSize2\":" << n.h2 << ",\"w2b\":["; for (int j = 0; j < n.h2; j++) { o << (j ? ",[" : "["); for (int i = 0; i < n.h; i++) o << (i ? "," : "") << n.w2b[(size_t)j * n.h + i]; o << "]"; } o << "]"; arr("b2b", n.b2b); }
  arr("w2", n.w2); o << ",\"b2\":" << n.b2 << "}"; o.close(); rename((path + ".tmp").c_str(), path.c_str()); }

// ---------- search (src/ai/expectimax.ts) ----------
struct Cfg { int beam = 6, maxLeaves = 2000, n = 42, steps = 4; double eps = 0.01; bool canon = false; }; // n = 0: no rollouts
typedef unsigned __int128 Key;
inline Key keyOf(const State& s, bool canon) { Key k = 0; for (int c = 0; c < 4; c++) { int8_t q[4]; memcpy(q, s.p[c], 4); if (canon) { if (q[0] > q[1]) std::swap(q[0], q[1]); if (q[2] > q[3]) std::swap(q[2], q[3]); if (q[0] > q[2]) std::swap(q[0], q[2]); if (q[1] > q[3]) std::swap(q[1], q[3]); if (q[1] > q[2]) std::swap(q[1], q[2]); } for (int i = 0; i < 4; i++) k = (k << 7) | (uint8_t)(q[i] + 1); } return (k << 4) | (s.turn << 2) | s.dbl; }
inline uint64_t hashKey(Key k) { uint64_t a = (uint64_t)k, b = (uint64_t)(k >> 64); a ^= b * 0x9E3779B97F4A7C15ull; a ^= a >> 32; a *= 0xD6E8FEB86659FD93ull; a ^= a >> 32; return a; }

struct Leaf { Move first; State s; };
struct LeafVec { std::vector<Leaf> v; };
struct Search {
  const Net* net; Cfg cfg; uint64_t evals = 0; std::vector<const Net*> more; // more: ensemble partners (same inputs), values averaged
  static constexpr int MS = 1 << 16, SS = 1 << 13;
  struct ME { Key k; uint32_t gen; uint8_t have; float v[4]; }; std::vector<ME> memo; uint32_t gen = 0;
  struct SE { Key k; uint32_t gen; }; std::vector<SE> seen; uint32_t sgen = 0; std::vector<Leaf> tmp;
  Search(const Net* n, Cfg c) : net(n), cfg(c), memo(MS), seen(SS) { memset((void*)memo.data(), 0, MS * sizeof(ME)); memset((void*)seen.data(), 0, SS * sizeof(SE)); }
  void newDecision() { gen++; }
  float raw(const State& s, int c) { evals++; Shared h(s, net->ext()); Feat f; encode(s, c, h, f); float v = evalFeat(*net, f); for (const Net* m : more) v += evalFeat(*m, f); return v / (1 + more.size()); }
  float value(const State& s, int c) { if (s.winner >= 0) return s.winner == c; Key k = keyOf(s, true); ME& e = memo[hashKey(k) & (MS - 1)];
    if (e.gen != gen || e.k != k) { e.gen = gen; e.k = k; e.have = 0; } if (!(e.have >> c & 1)) { e.v[c] = raw(s, c); e.have |= 1 << c; } return e.v[c]; }
  bool insertSeen(Key k) { uint32_t h = hashKey(k) & (SS - 1); while (seen[h].gen == sgen) { if (seen[h].k == k) return false; h = (h + 1) & (SS - 1); } seen[h] = {k, sgen}; return true; }
  void visit(const State& s, const Move* first, std::vector<Leaf>& out) { Moves ms; options(s, ms);
    for (int i = 0; i < ms.n; i++) { if ((int)out.size() >= cfg.maxLeaves) return; State a = applyMove(s, ms.m[i]); const Move* f = first ? first : &ms.m[i];
      if (a.winner >= 0) { out.push_back({*f, a}); continue; }
      if (settle(a)) { if (insertSeen(keyOf(a, cfg.canon))) out.push_back({*f, a}); } else visit(a, f, out); } }
  void enumerate(const State& s, std::vector<Leaf>& out) { out.clear(); sgen++; visit(s, nullptr, out); }
  // s: pre-roll. Rolls (a,b) and answers net-greedily; result is the next pre-roll position or a win.
  State greedyReply(const State& s0, int a, int b) { State s = s0; roll(s, a, b); if (settle(s) || s.winner >= 0) return s; int m = s.turn; enumerate(s, tmp); float bv = -1e9; int bi = 0;
    for (size_t i = 0; i < tmp.size(); i++) { float v = value(tmp[i].s, m); if (v > bv) { bv = v; bi = i; } } return tmp[bi].s; }
  double chance(const State& s, int me) { double t = 0; for (int a = 1; a <= 6; a++) for (int b = a; b <= 6; b++) t += (a == b ? 1 / 36.0 : 2 / 36.0) * value(greedyReply(s, a, b), me); return t; }
  void lookahead(const State& s, float out[4]) { newDecision(); double t[4] = {}; for (int a = 1; a <= 6; a++) for (int b = a; b <= 6; b++) { State r = greedyReply(s, a, b); for (int c = 0; c < 4; c++) t[c] += (a == b ? 1 / 36.0 : 2 / 36.0) * value(r, c); } for (int c = 0; c < 4; c++) out[c] = t[c]; }
  double rollout(const State& s0, int me, int n, int steps) { double t = 0; for (int i = 0; i < n; i++) { Mulberry rng(1000 + i); State s = s0; for (int k = 0; k < steps && s.winner < 0; k++) { int a = 1 + (int)(rng() * 6), b = 1 + (int)(rng() * 6); s = greedyReply(s, a, b); } t += value(s, me); } return t / n; }
  std::vector<Leaf> root;
  Move choose(const State& s, const Moves& opts) {
    if (opts.n == 1) return opts.m[0]; newDecision(); int me = s.turn; enumerate(s, root); if (root.empty()) return opts.m[0];
    std::vector<std::pair<float, int>> sc(root.size()); for (size_t i = 0; i < root.size(); i++) sc[i] = {value(root[i].s, me), (int)i};
    std::stable_sort(sc.begin(), sc.end(), [](auto& a, auto& b) { return a.first > b.first; });
    if (root[sc[0].second].s.winner == me) return root[sc[0].second].first; int nc = std::min<int>(sc.size(), std::max(1, cfg.beam)); if (nc == 1) return root[sc[0].second].first;
    std::vector<double> v(nc); double bv = -1e9; int bi = 0; for (int i = 0; i < nc; i++) { const State& l = root[sc[i].second].s; v[i] = l.winner >= 0 ? (l.winner == me) : chance(l, me); if (v[i] > bv) { bv = v[i]; bi = i; } }
    if (cfg.n) { int close = 0; for (int i = 0; i < nc; i++) if (root[sc[i].second].s.winner < 0 && bv - v[i] <= cfg.eps) close++;
      if (close > 1) { double br = -1e9; for (int i = 0; i < nc; i++) { const State& l = root[sc[i].second].s; if (l.winner >= 0 || bv - v[i] > cfg.eps) continue; double r = rollout(l, me, cfg.n, cfg.steps); if (r > br) { br = r; bi = i; } } } }
    return root[sc[bi].second].first; }
};
