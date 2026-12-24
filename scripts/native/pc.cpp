// Native self-play, training and head-to-head tools.
//   pc h2h <botA> <botB> <maxPairs> <seed>        sequential test, same table, seats swapped, same dice
//       bot = net.json[:beam=6,n=42,steps=4,eps=0.01,canon=0]   (n=0: no rollouts); a.json+b.json averages nets
//   pc gen <bot> <games> <seed> <out.bin> [epsRandom]
//   pc train <out.json> <init.json|new> <h> <h2> <epochs> <lr> <lambda> <data.bin>...   (env F=1|2 inputs for "new", SEED)
#include "engine.hpp"
#include <atomic>
#include <chrono>
#include <cstdarg>
#include <mutex>
#include <thread>
using std::string; using std::vector;
static const int NT = getenv("THREADS") ? atoi(getenv("THREADS")) : 8;
static double now() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
struct Bot { Net net; Cfg cfg; vector<Net> more; void join(Search& s) const { for (auto& m : more) s.more.push_back(&m); } };
static Bot parseBot(const string& a) { Bot b; size_t c = a.find(':'); { std::stringstream fs(a.substr(0, c)); string p; bool f = true; while (std::getline(fs, p, '+')) { if (f) b.net = loadNet(p); else b.more.push_back(loadNet(p)); f = false; } for (auto& m : b.more) if (m.in != b.net.in) { fprintf(stderr, "ensemble nets need the same inputs\n"); exit(1); } } if (c == string::npos) return b; std::stringstream ss(a.substr(c + 1)); string kv;
  while (std::getline(ss, kv, ',')) { size_t e = kv.find('='); string k = kv.substr(0, e); double v = atof(kv.c_str() + e + 1); if (k == "beam") b.cfg.beam = v; else if (k == "n") b.cfg.n = v; else if (k == "steps") b.cfg.steps = v; else if (k == "eps") b.cfg.eps = v; else if (k == "canon") b.cfg.canon = v; else { fprintf(stderr, "bad option %s\n", k.c_str()); exit(1); } } return b; }
template <class F> static void parallel(F f) { vector<std::thread> t; for (int i = 0; i < NT; i++) t.emplace_back(f, i); for (auto& x : t) x.join(); }

static int h2h(int c, char** v) {
  Bot A = parseBot(v[2]), B = parseBot(v[3]); long maxP = atol(v[4]); uint32_t seed = strtoul(v[5], 0, 10);
  double p1 = getenv("P1") ? atof(getenv("P1")) : 0.51; bool fixed = getenv("FIXED"); // SPRT: p = 0.50 vs p1, bounds +-2.944
  std::atomic<long> next{0}; std::atomic<bool> stop{false}; std::mutex mu; long n[3] = {}; double t0 = now(); string verdict = "CAP"; 
  auto stats = [&](double& p, double& se, double& llr) { double N = n[0] + n[1] + n[2]; p = (n[1] * 0.5 + n[2]) / N; double var = (n[0] * p * p + n[1] * (0.5 - p) * (0.5 - p) + n[2] * (1 - p) * (1 - p)) / N; var = std::max(var, 1e-6); se = sqrt(var / N); llr = N * (p1 - 0.5) * (2 * p - 0.5 - p1) / (2 * var); };
  parallel([&](int) { Search a(&A.net, A.cfg), b(&B.net, B.cfg); A.join(a); B.join(b); while (!stop) { long i = next++; if (i >= maxP) break; int w = 0;
      for (int sw = 0; sw < 2; sw++) { Mulberry dice(seed + (uint32_t)i); State s = newGame(dice); int k = 0; while (s.winner < 0 && k++ < 8000) { Moves o; options(s, o); bool isA = (s.turn & 1) == sw; s = applyMove(s, (isA ? a : b).choose(s, o)); if (s.winner < 0) settleRoll(s, dice); } if (s.winner >= 0 && (s.winner & 1) == sw) w++; }
      std::lock_guard<std::mutex> l(mu); if (stop) break; n[w]++; long N = n[0] + n[1] + n[2]; if (!fixed && N >= 200) { double p, se, L; stats(p, se, L); if (L >= 2.944) { verdict = "GAIN"; stop = true; } else if (L <= -2.944) { verdict = "NOGAIN"; stop = true; } } } });
  double p, se, L; stats(p, se, L); printf("H2H %s games=%ld p=%.2f%% +-%.2f LLR=%.2f (%.0fs)\n", verdict.c_str(), 2 * (n[0] + n[1] + n[2]), 100 * p, 196 * se, L, now() - t0); return 0; }

// One pre-roll position. v = each colour's one-roll look-ahead value; q = moves left is implied by order in file (games are contiguous, last row flagged).
#pragma pack(push, 1)
struct Row { int8_t p[4][4]; uint8_t turnDbl; int8_t winner; uint8_t last; uint8_t pad; uint16_t v[4]; };
#pragma pack(pop)
static int gen(int c, char** v) {
  Bot b = parseBot(v[2]); long games = atol(v[3]); uint32_t seed = strtoul(v[4], 0, 10); string out = v[5]; double er = c > 6 ? atof(v[6]) : 0;
  FILE* f = fopen((out + ".tmp").c_str(), "wb"); std::mutex mu; std::atomic<long> next{0}, rows{0}; double t0 = now(); long wins[4] = {};
  parallel([&](int) { Search se(&b.net, b.cfg); b.join(se); vector<Row> g; while (true) { long i = next++; if (i >= games) break; g.clear(); Mulberry dice(seed + (uint32_t)i), dec((seed + (uint32_t)i) * 7919u + 1000003u); State s = newGame(dice); int k = 0;
      while (s.winner < 0 && k++ < 8000) { Moves o; options(s, o); Move m = (er > 0 && dec() < er) ? o.m[(int)(dec() * o.n)] : se.choose(s, o); s = applyMove(s, m); if (s.winner >= 0) break;
        while (settle(s)) { Row r; memcpy(r.p, s.p, 16); r.turnDbl = s.turn | s.dbl << 2; r.last = 0; r.pad = 0; float q[4]; se.lookahead(s, q); for (int j = 0; j < 4; j++) r.v[j] = (uint16_t)std::lround(std::min(1.f, std::max(0.f, q[j])) * 65535); g.push_back(r); rollRng(s, dice); } }
      if (s.winner < 0 || g.empty()) continue; g.back().last = 1; for (auto& r : g) r.winner = s.winner; std::lock_guard<std::mutex> l(mu); fwrite(g.data(), sizeof(Row), g.size(), f); rows += g.size(); wins[s.winner]++; } });
  fclose(f); rename((out + ".tmp").c_str(), out.c_str()); printf("GEN games=%ld rows=%ld wins=%ld/%ld/%ld/%ld (%.0fs)\n", games, rows.load(), wins[0], wins[1], wins[2], wins[3], now() - t0); return 0; }

struct Grad { vector<float> w1, b1, w2b, b2b, w2; float b2; double loss; };
static int train(int c, char** v) {
  string out = v[2], init = v[3]; int H = atoi(v[4]), H2 = atoi(v[5]); double epochs = atof(v[6]), lr0 = atof(v[7]), lam = atof(v[8]);
  vector<Row> rows; for (int i = 9; i < c; i++) { FILE* f = fopen(v[i], "rb"); if (!f) { perror(v[i]); return 1; } fseek(f, 0, SEEK_END); size_t n = ftell(f) / sizeof(Row); rewind(f); size_t o = rows.size(); rows.resize(o + n); if (fread(&rows[o], sizeof(Row), n, f) != n) return 1; fclose(f); }
  // Targets: lambda-return over the game's look-ahead values, ending in the real result (lambda 1 = outcome only, 0 = look-ahead only).
  { float G[4]; for (long i = (long)rows.size() - 1; i >= 0; i--) { Row& r = rows[i]; if (r.last) for (int j = 0; j < 4; j++) G[j] = j == r.winner; for (int j = 0; j < 4; j++) { G[j] = (1 - lam) * (r.v[j] / 65535.f) + lam * G[j]; r.v[j] = (uint16_t)std::lround(G[j] * 65535); } } }
  size_t N = rows.size(), nVal = std::min<size_t>(N / 20, 400000); while (nVal < N && !rows[N - nVal - 1].last) nVal++; size_t nTr = N - nVal; // whole games held out
  Mulberry rng(getenv("SEED") ? atoi(getenv("SEED")) : 1); auto gs = [&] { double a = std::max(rng(), 1e-12), b = rng(); return sqrt(-2 * log(a)) * cos(2 * M_PI * b); };
  Net n; if (init == "new") { int F = getenv("F") && atoi(getenv("F")) == 1 ? F1 : F2; n.in = F; n.h = H; n.h2 = H2; n.w1.resize((size_t)F * H); for (auto& x : n.w1) x = gs() * 0.1; n.b1.assign(H, 0.05f); n.b2 = -1.1f;
    if (H2) { n.w2b.resize((size_t)H2 * H); for (auto& x : n.w2b) x = gs() * sqrt(2.0 / H); n.b2b.assign(H2, 0.05f); } n.w2.resize(H2 ? H2 : H); for (auto& x : n.w2) x = gs() / sqrt(n.w2.size()); }
  else { n = loadNet(init); if (n.in == F1 && !(getenv("F") && atoi(getenv("F")) == 1)) { n.in = F2; n.w1.resize((size_t)F2 * n.h, 0.f); } } // new inputs start at zero weight: same function
  H = n.h; H2 = n.h2; const bool ext = n.ext(); vector<vector<float>*> P = {&n.w1, &n.b1, &n.w2b, &n.b2b, &n.w2}; vector<vector<float>> m1, m2; for (auto p : P) { m1.emplace_back(p->size()); m2.emplace_back(p->size()); } double mb = 0, vb = 0;
  vector<Grad> G(NT); for (auto& g : G) { g.w1.resize(n.w1.size()); g.b1.resize(H); g.w2b.resize(n.w2b.size()); g.b2b.resize(H2); g.w2.resize(n.w2.size()); }
  auto toState = [&](const Row& r) { State s; memcpy(s.p, r.p, 16); s.turn = r.turnDbl & 3; s.dbl = r.turnDbl >> 2; return s; };
  auto run = [&](const Row& r, Grad* g) -> double { State s = toState(r); Shared h(s, ext); Feat f; double loss = 0;
    for (int me = 0; me < 4; me++) { encode(s, me, h, f); float y = r.v[me] / 65535.f; float z[512], t[256], dz[512];
      memcpy(z, n.b1.data(), H * 4); for (int k = 0; k < f.n; k++) { const float* w = &n.w1[(size_t)f.idx[k] * H]; float x = f.val[k]; for (int i = 0; i < H; i++) z[i] += x * w[i]; } for (int i = 0; i < H; i++) z[i] = z[i] > 0 ? z[i] : 0; float o = n.b2;
      if (!H2) for (int i = 0; i < H; i++) o += z[i] * n.w2[i]; else for (int j = 0; j < H2; j++) { float a = n.b2b[j]; const float* w = &n.w2b[(size_t)j * H]; for (int i = 0; i < H; i++) a += w[i] * z[i]; t[j] = a > 0 ? a : 0; o += t[j] * n.w2[j]; }
      float ph = 1 / (1 + std::exp(-o)); loss -= y * std::log(ph + 1e-9) + (1 - y) * std::log(1 - ph + 1e-9); if (!g) continue; float d = ph - y; g->b2 += d;
      if (!H2) for (int i = 0; i < H; i++) { g->w2[i] += d * z[i]; dz[i] = z[i] > 0 ? d * n.w2[i] : 0; }
      else { memset(dz, 0, H * 4); for (int j = 0; j < H2; j++) if (t[j] > 0) { g->w2[j] += d * t[j]; float e = d * n.w2[j]; g->b2b[j] += e; const float* w = &n.w2b[(size_t)j * H]; float* gw = &g->w2b[(size_t)j * H]; for (int i = 0; i < H; i++) { gw[i] += e * z[i]; dz[i] += e * w[i]; } } for (int i = 0; i < H; i++) dz[i] = z[i] > 0 ? dz[i] : 0; }
      for (int i = 0; i < H; i++) g->b1[i] += dz[i]; for (int k = 0; k < f.n; k++) { float* gw = &g->w1[(size_t)f.idx[k] * H]; float x = f.val[k]; for (int i = 0; i < H; i++) gw[i] += x * dz[i]; } }
    return loss / 4; };
  auto valLoss = [&] { vector<double> L(NT); parallel([&](int t) { for (size_t i = nTr + t; i < N; i += NT) L[t] += run(rows[i], nullptr); }); double s = 0; for (double x : L) s += x; return s / nVal; };
  const size_t B = 2048; size_t steps = epochs * nTr / B; printf("rows=%zu val=%zu in=%d h=%d h2=%d steps=%zu val0=%.5f\n", nTr, nVal, n.in, H, H2, steps, valLoss()); fflush(stdout); double t0 = now(), tl = 0; size_t rep = std::max<size_t>(1, steps / 10);
  std::atomic<int> phase{0}, done{0}; std::atomic<bool> quit{false}; size_t step = 0; // persistent workers, spinning between batches
  auto work = [&](int t) { Grad& g = G[t]; g.loss = 0; g.b2 = 0; for (auto p : {&g.w1, &g.b1, &g.w2b, &g.b2b, &g.w2}) std::fill(p->begin(), p->end(), 0.f); Mulberry r((uint32_t)(step * 131 + t) * 2654435761u); for (size_t k = 0; k < B / NT; k++) { size_t i = std::min<size_t>(nTr - 1, (size_t)(r() * nTr)); g.loss += run(rows[i], &g); } };
  vector<std::thread> th; for (int t = 1; t < NT; t++) th.emplace_back([&, t] { int seenP = 0; while (true) { while (phase.load() == seenP) { if (quit) return; std::this_thread::yield(); } seenP++; work(t); done++; } });
  for (step = 1; step <= steps; step++) { done = 0; phase++; work(0); while (done.load() < NT - 1) std::this_thread::yield(); double lr = lr0 * (0.02 + 0.98 * 0.5 * (1 + cos(M_PI * step / steps))) * std::min(1.0, step / 500.0), c1 = 1 - pow(0.9, step), c2 = 1 - pow(0.999, step); const float inv = 1.0 / (B * 4);
    for (size_t q = 0; q < P.size(); q++) { vector<float>& p = *P[q]; float *a = m1[q].data(), *b = m2[q].data(); auto gp = [&](Grad& g) { return (q == 0 ? g.w1 : q == 1 ? g.b1 : q == 2 ? g.w2b : q == 3 ? g.b2b : g.w2).data(); }; float* g0 = gp(G[0]); for (int t = 1; t < NT; t++) { float* gt = gp(G[t]); for (size_t i = 0; i < p.size(); i++) g0[i] += gt[i]; }
      const float A = lr / c1, C = 1 / c2; for (size_t i = 0; i < p.size(); i++) { float g = g0[i] * inv; a[i] = 0.9f * a[i] + 0.1f * g; b[i] = 0.999f * b[i] + 0.001f * g * g; p[i] -= A * a[i] / (std::sqrt(b[i] * C) + 1e-8f); } }
    double gb = 0, L = 0; for (auto& g : G) { gb += g.b2; L += g.loss; } gb *= inv; mb = .9 * mb + .1 * gb; vb = .999 * vb + .001 * gb * gb; n.b2 -= lr / c1 * mb / (sqrt(vb / c2) + 1e-8); tl += L / (B / NT * NT);
    if (step % rep == 0 || step == steps) { printf("step %zu train=%.5f val=%.5f (%.0fs)\n", step, tl / rep, valLoss(), now() - t0); fflush(stdout); tl = 0; saveNet(n, out + ".part"); } }
  quit = true; for (auto& t : th) t.join(); rename((out + ".part").c_str(), out.c_str()); return 0; }

int main(int c, char** v) { string m = c > 1 ? v[1] : ""; if (m == "h2h" && c >= 6) return h2h(c, v); if (m == "gen" && c >= 6) return gen(c, v); if (m == "train" && c >= 10) return train(c, v); fprintf(stderr, "see header of pc.cpp\n"); return 1; }
