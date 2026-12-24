// Prints game traces to compare with parity.ts. usage: parity random|bot <seed0> <n> [net] [rollouts 0/1]
#include "engine.hpp"
int main(int c, char** v) { bool bot = !strcmp(v[1], "bot"); uint32_t s0 = atoll(v[2]); int n = atoi(v[3]); Net net = loadNet(v[4]); Cfg cfg; if (bot && !atoi(v[5])) cfg.n = 0; Search se(&net, cfg);
  for (int g = 0; g < n; g++) { Mulberry dice(s0 + g), dec((s0 + g) * 7919u + 1000003u); State s = newGame(dice); uint64_t h = 1469598103934665603ull; int k = 0; double sum = 0;
    while (s.winner < 0 && k < 8000) { k++; Moves o; options(s, o); Move m = bot ? se.choose(s, o) : o.m[(int)(dec() * o.n)]; for (int x : {o.n, (int)m.i, (int)m.to, (int)m.die, (int)m.sum, (int)s.turn}) { h ^= (uint32_t)(x + 1000); h *= 1099511628211ull; }
      s = applyMove(s, m); if (s.winner >= 0) break; if (settle(s)) { for (int q = 0; q < 4; q++) sum += (q + 1) * se.raw(s, q); do rollRng(s, dice); while (settle(s)); } }
    printf("%u w=%d k=%d h=%016llx v=%.3f\n", s0 + g, s.winner, k, (unsigned long long)h, sum); } }
