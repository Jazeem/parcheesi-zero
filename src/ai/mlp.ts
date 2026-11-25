/** A minimal, dependency-free single-hidden-layer MLP: inputSize -> hidden
 *  (ReLU) -> 1 (sigmoid), trained via mini-batch gradient descent with binary
 *  cross-entropy. Small enough (a few thousand parameters at the sizes this
 *  project uses) that a hand-written forward/backward pass is simpler and
 *  far lighter to bundle than pulling in a tensor library, and the same code
 *  runs unchanged for training (Node) and inference (the browser Worker). */
export interface Mlp {
  inputSize: number;
  hiddenSize: number;
  w1: number[][]; // [hiddenSize][inputSize]
  b1: number[]; // [hiddenSize]
  w2: number[]; // [hiddenSize] (single output unit)
  b2: number;
}

export type Rng = () => number;

function randNormal(rng: Rng): number {
  // Box-Muller; good enough for weight init, no need for a real Gaussian lib.
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Creates a network with small random weights (scaled by 1/sqrt(fan_in), a
 *  standard init that keeps initial activations from exploding/vanishing)
 *  and zeroed biases. Zero-initializing the WEIGHTS instead would break
 *  symmetry: every hidden unit would compute the same thing and get the same
 *  gradient forever. `rng` is a seeded PRNG so a training run is reproducible. */
export function createMlp(inputSize: number, hiddenSize: number, rng: Rng): Mlp {
  const scale1 = 1 / Math.sqrt(inputSize);
  const scale2 = 1 / Math.sqrt(hiddenSize);
  const w1: number[][] = [];
  for (let h = 0; h < hiddenSize; h++) {
    const row: number[] = [];
    for (let i = 0; i < inputSize; i++) row.push(randNormal(rng) * scale1);
    w1.push(row);
  }
  const w2: number[] = [];
  for (let h = 0; h < hiddenSize; h++) w2.push(randNormal(rng) * scale2);
  return { inputSize, hiddenSize, w1, b1: new Array(hiddenSize).fill(0), w2, b2: 0 };
}

function relu(x: number): number {
  return x > 0 ? x : 0;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Returns P(win) in [0, 1] for `features` (must be `mlp.inputSize` long). */
export function forward(mlp: Mlp, features: number[]): number {
  let z2 = mlp.b2;
  for (let h = 0; h < mlp.hiddenSize; h++) {
    let z1 = mlp.b1[h];
    const row = mlp.w1[h];
    for (let i = 0; i < mlp.inputSize; i++) z1 += row[i] * features[i];
    z2 += mlp.w2[h] * relu(z1);
  }
  return sigmoid(z2);
}

export interface Example {
  features: number[];
  label: number; // 0 or 1
}

/** One mini-batch gradient-descent step (in place), returning the batch's
 *  mean binary cross-entropy loss (before the update) for logging. Uses the
 *  combined, numerically stable form of the output-layer gradient,
 *  `dz2 = yhat - y` — computing sigmoid'(z2) and dBCE/dyhat separately and
 *  multiplying them is mathematically equivalent but produces NaNs once
 *  yhat saturates near 0 or 1 (log(0)-adjacent cancellation). */
export function trainStep(mlp: Mlp, batch: Example[], learningRate: number, l2: number): number {
  const gw1: number[][] = mlp.w1.map((row) => new Array(row.length).fill(0));
  const gb1 = new Array(mlp.hiddenSize).fill(0);
  const gw2 = new Array(mlp.hiddenSize).fill(0);
  let gb2 = 0;
  let totalLoss = 0;

  for (const { features, label } of batch) {
    const z1: number[] = new Array(mlp.hiddenSize);
    const a1: number[] = new Array(mlp.hiddenSize);
    let z2 = mlp.b2;
    for (let h = 0; h < mlp.hiddenSize; h++) {
      let z = mlp.b1[h];
      const row = mlp.w1[h];
      for (let i = 0; i < mlp.inputSize; i++) z += row[i] * features[i];
      z1[h] = z;
      a1[h] = relu(z);
      z2 += mlp.w2[h] * a1[h];
    }
    const yhat = sigmoid(z2);
    const eps = 1e-12;
    totalLoss += -(label * Math.log(yhat + eps) + (1 - label) * Math.log(1 - yhat + eps));

    const dz2 = yhat - label;
    gb2 += dz2;
    for (let h = 0; h < mlp.hiddenSize; h++) {
      gw2[h] += dz2 * a1[h];
      const da1 = mlp.w2[h] * dz2;
      const dz1 = z1[h] > 0 ? da1 : 0; // ReLU'
      gb1[h] += dz1;
      const row = gw1[h];
      for (let i = 0; i < mlp.inputSize; i++) row[i] += dz1 * features[i];
    }
  }

  const n = batch.length;
  for (let h = 0; h < mlp.hiddenSize; h++) {
    mlp.b1[h] -= learningRate * (gb1[h] / n);
    mlp.w2[h] -= learningRate * (gw2[h] / n + l2 * mlp.w2[h]);
    const row = mlp.w1[h];
    const grow = gw1[h];
    for (let i = 0; i < mlp.inputSize; i++) row[i] -= learningRate * (grow[i] / n + l2 * row[i]);
  }
  mlp.b2 -= learningRate * (gb2 / n);

  return totalLoss / n;
}

export function meanLoss(mlp: Mlp, examples: Example[]): number {
  const eps = 1e-12;
  let total = 0;
  for (const { features, label } of examples) {
    const yhat = forward(mlp, features);
    total += -(label * Math.log(yhat + eps) + (1 - label) * Math.log(1 - yhat + eps));
  }
  return total / examples.length;
}

export function serializeMlp(mlp: Mlp): string {
  return JSON.stringify(mlp);
}

export function deserializeMlp(json: string): Mlp {
  return JSON.parse(json) as Mlp;
}
