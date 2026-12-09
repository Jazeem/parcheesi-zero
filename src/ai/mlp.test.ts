import { describe, expect, it } from 'vitest';
import type { Example } from './mlp';
import { createDeepMlp, createMlp, deserializeMlp, forward, meanLoss, serializeMlp, trainStep } from './mlp';

function seededRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function bceLoss(yhat: number, label: number): number {
  const eps = 1e-12;
  return -(label * Math.log(yhat + eps) + (1 - label) * Math.log(1 - yhat + eps));
}

describe('mlp forward/backward', () => {
  it('numeric gradient check: trainStep moves every weight in the direction analytic backprop predicts', () => {
    const mlp = createMlp(5, 4, seededRng(1));
    const batch: Example[] = [
      { features: [0.1, 0.9, 0.2, 0.4, 0.0], label: 1 },
      { features: [0.8, 0.1, 0.3, 0.9, 0.5], label: 0 },
      { features: [0.4, 0.4, 0.4, 0.4, 0.4], label: 1 },
    ];

    function totalLossOver(m: typeof mlp): number {
      let total = 0;
      for (const ex of batch) total += bceLoss(forward(m, ex.features), ex.label);
      return total;
    }

    const eps = 1e-5;

    // Snapshot weights, run one analytic step, and compare the realized
    // change in a sample of weights against a symmetric finite-difference
    // estimate of dLoss/dWeight computed from the ORIGINAL weights — if
    // backprop is correct, the analytic step should move each weight
    // opposite the sign of its numeric gradient (gradient DEscent).
    const before = JSON.parse(JSON.stringify(mlp)) as typeof mlp;
    const lr = 0.01;
    trainStep(mlp, batch, lr, 0);

    const checks: Array<{ get: (m: typeof mlp) => number; set: (m: typeof mlp, v: number) => void }> = [
      { get: (m) => m.w1[0][0], set: (m, v) => (m.w1[0][0] = v) },
      { get: (m) => m.w1[2][3], set: (m, v) => (m.w1[2][3] = v) },
      { get: (m) => m.b1[1], set: (m, v) => (m.b1[1] = v) },
      { get: (m) => m.w2[3], set: (m, v) => (m.w2[3] = v) },
      { get: (m) => m.b2, set: (m, v) => (m.b2 = v) },
    ];

    for (const { get, set } of checks) {
      const orig = get(before);
      const plus = JSON.parse(JSON.stringify(before)) as typeof before;
      set(plus, orig + eps);
      const minus = JSON.parse(JSON.stringify(before)) as typeof before;
      set(minus, orig - eps);
      const numericGradient = (totalLossOver(plus) - totalLossOver(minus)) / (2 * eps);

      const actualDelta = get(mlp) - orig;
      if (Math.abs(numericGradient) > 1e-6) {
        // Gradient descent moves the weight opposite its gradient's sign.
        expect(Math.sign(actualDelta)).toBe(-Math.sign(numericGradient));
      }
    }
  });

  it('can overfit a tiny hand-built dataset to near-zero loss', () => {
    const rng = seededRng(42);
    const mlp = createMlp(4, 8, rng);
    // Two clearly-separable clusters: label 1 when features sum high, 0 when low.
    const examples: Example[] = [];
    for (let i = 0; i < 10; i++) {
      examples.push({ features: [0.9, 0.9, 0.9, 0.9], label: 1 });
      examples.push({ features: [0.1, 0.1, 0.1, 0.1], label: 0 });
      examples.push({ features: [0.8, 0.95, 0.85, 0.9], label: 1 });
      examples.push({ features: [0.05, 0.2, 0.1, 0.0], label: 0 });
    }

    let loss = meanLoss(mlp, examples);
    for (let epoch = 0; epoch < 300; epoch++) {
      loss = trainStep(mlp, examples, 0.3, 0);
    }
    expect(loss).toBeLessThan(0.05);

    expect(forward(mlp, [0.9, 0.9, 0.9, 0.9])).toBeGreaterThan(0.9);
    expect(forward(mlp, [0.1, 0.1, 0.1, 0.1])).toBeLessThan(0.1);
  });

  it('round-trips through serialize/deserialize with identical forward output', () => {
    const rng = seededRng(7);
    const mlp = createMlp(6, 4, rng);
    const features = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
    const before = forward(mlp, features);
    const restored = deserializeMlp(serializeMlp(mlp));
    const after = forward(restored, features);
    expect(after).toBeCloseTo(before, 12);
  });
});

describe('two-hidden-layer mlp forward/backward', () => {
  it('numeric gradient check: trainStep moves every weight (across both hidden layers) in the direction analytic backprop predicts', () => {
    const mlp = createDeepMlp(5, 4, 3, seededRng(1));
    const batch: Example[] = [
      { features: [0.1, 0.9, 0.2, 0.4, 0.0], label: 1 },
      { features: [0.8, 0.1, 0.3, 0.9, 0.5], label: 0 },
      { features: [0.4, 0.4, 0.4, 0.4, 0.4], label: 1 },
    ];

    function totalLossOver(m: typeof mlp): number {
      let total = 0;
      for (const ex of batch) total += bceLoss(forward(m, ex.features), ex.label);
      return total;
    }

    const eps = 1e-5;
    const before = JSON.parse(JSON.stringify(mlp)) as typeof mlp;
    const lr = 0.01;
    trainStep(mlp, batch, lr, 0);

    const checks: Array<{ get: (m: typeof mlp) => number; set: (m: typeof mlp, v: number) => void }> = [
      { get: (m) => m.w1[0][0], set: (m, v) => (m.w1[0][0] = v) },
      { get: (m) => m.b1[1], set: (m, v) => (m.b1[1] = v) },
      { get: (m) => m.w2b![2][1], set: (m, v) => (m.w2b![2][1] = v) },
      { get: (m) => m.b2b![0], set: (m, v) => (m.b2b![0] = v) },
      { get: (m) => m.w2[2], set: (m, v) => (m.w2[2] = v) },
      { get: (m) => m.b2, set: (m, v) => (m.b2 = v) },
    ];

    for (const { get, set } of checks) {
      const orig = get(before);
      const plus = JSON.parse(JSON.stringify(before)) as typeof before;
      set(plus, orig + eps);
      const minus = JSON.parse(JSON.stringify(before)) as typeof before;
      set(minus, orig - eps);
      const numericGradient = (totalLossOver(plus) - totalLossOver(minus)) / (2 * eps);

      const actualDelta = get(mlp) - orig;
      if (Math.abs(numericGradient) > 1e-6) {
        expect(Math.sign(actualDelta)).toBe(-Math.sign(numericGradient));
      }
    }
  });

  it('can overfit a tiny hand-built dataset to near-zero loss', () => {
    const rng = seededRng(42);
    const mlp = createDeepMlp(4, 8, 6, rng);
    const examples: Example[] = [];
    for (let i = 0; i < 10; i++) {
      examples.push({ features: [0.9, 0.9, 0.9, 0.9], label: 1 });
      examples.push({ features: [0.1, 0.1, 0.1, 0.1], label: 0 });
      examples.push({ features: [0.8, 0.95, 0.85, 0.9], label: 1 });
      examples.push({ features: [0.05, 0.2, 0.1, 0.0], label: 0 });
    }

    let loss = meanLoss(mlp, examples);
    for (let epoch = 0; epoch < 300; epoch++) {
      loss = trainStep(mlp, examples, 0.3, 0);
    }
    expect(loss).toBeLessThan(0.05);

    expect(forward(mlp, [0.9, 0.9, 0.9, 0.9])).toBeGreaterThan(0.9);
    expect(forward(mlp, [0.1, 0.1, 0.1, 0.1])).toBeLessThan(0.1);
  });

  it('round-trips through serialize/deserialize with identical forward output', () => {
    const rng = seededRng(7);
    const mlp = createDeepMlp(6, 5, 4, rng);
    const features = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6];
    const before = forward(mlp, features);
    const restored = deserializeMlp(serializeMlp(mlp));
    const after = forward(restored, features);
    expect(after).toBeCloseTo(before, 12);
  });
});
