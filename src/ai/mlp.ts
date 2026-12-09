/** A minimal, dependency-free MLP, trained via mini-batch gradient descent
 *  with binary cross-entropy. Small enough (a few thousand parameters at the
 *  sizes this project uses) that a hand-written forward/backward pass is
 *  simpler and far lighter to bundle than pulling in a tensor library, and
 *  the same code runs unchanged for training (Node) and inference (the
 *  browser Worker).
 *
 *  Two shapes share this one type: the original inputSize -> hidden (ReLU)
 *  -> 1 (sigmoid), and an optional second hidden layer, inputSize -> hidden
 *  (ReLU) -> hidden2 (ReLU) -> 1 (sigmoid), used when `hiddenSize2`/`w2b`/
 *  `b2b` are present. `forward`/`trainStep` branch on whether `hiddenSize2`
 *  is set, so every existing single-layer weights file (no `hiddenSize2`
 *  field) keeps behaving byte-for-byte as before. */
export interface Mlp {
  inputSize: number;
  hiddenSize: number;
  w1: number[][]; // [hiddenSize][inputSize]
  b1: number[]; // [hiddenSize]
  hiddenSize2?: number;
  w2b?: number[][]; // [hiddenSize2][hiddenSize] — second hidden layer, present only in the two-layer shape
  b2b?: number[]; // [hiddenSize2]
  w2: number[]; // output layer weights: [hiddenSize] in the single-layer shape, [hiddenSize2] in the two-layer shape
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

/** Function-preserving widen: grows `mlp` to `newHiddenSize` (must be >=
 *  mlp.hiddenSize) by appending new hidden units with randomly initialized
 *  input weights but ZERO output weight (w2). Since each new unit's
 *  contribution to z2 is `w2[h] * relu(z1[h])` and w2[h] starts at 0, the
 *  widened net computes an IDENTICAL function to the original at the moment
 *  of widening (same forward() output for every input) — a true warm start,
 *  not a reinit. Training can then move the new units' w2 away from 0 (its
 *  gradient is nonzero from the first step, since a1[h] isn't 0) while the
 *  original units keep adjusting too. Distinct random w1 rows (not zero, not
 *  copies) avoid the symmetry trap where identical units get identical
 *  gradients forever. */
export function widenMlp(mlp: Mlp, newHiddenSize: number, rng: Rng): Mlp {
  if (newHiddenSize < mlp.hiddenSize) {
    throw new Error(`widenMlp: newHiddenSize (${newHiddenSize}) must be >= existing hiddenSize (${mlp.hiddenSize})`);
  }
  const scale1 = 1 / Math.sqrt(mlp.inputSize);
  const w1 = mlp.w1.map((row) => [...row]);
  const b1 = [...mlp.b1];
  const w2 = [...mlp.w2];
  for (let h = mlp.hiddenSize; h < newHiddenSize; h++) {
    const row: number[] = [];
    for (let i = 0; i < mlp.inputSize; i++) row.push(randNormal(rng) * scale1);
    w1.push(row);
    b1.push(0);
    w2.push(0);
  }
  return { inputSize: mlp.inputSize, hiddenSize: newHiddenSize, w1, b1, w2, b2: mlp.b2 };
}

/** Creates a two-hidden-layer net (inputSize -> hiddenSize -> hiddenSize2 ->
 *  1), each layer scaled by 1/sqrt(fan_in), same rationale as `createMlp`. */
export function createDeepMlp(inputSize: number, hiddenSize: number, hiddenSize2: number, rng: Rng): Mlp {
  const base = createMlp(inputSize, hiddenSize, rng);
  const scale2 = 1 / Math.sqrt(hiddenSize);
  const scale3 = 1 / Math.sqrt(hiddenSize2);
  const w2b: number[][] = [];
  for (let h2 = 0; h2 < hiddenSize2; h2++) {
    const row: number[] = [];
    for (let h1 = 0; h1 < hiddenSize; h1++) row.push(randNormal(rng) * scale2);
    w2b.push(row);
  }
  const w2: number[] = [];
  for (let h2 = 0; h2 < hiddenSize2; h2++) w2.push(randNormal(rng) * scale3);
  return { inputSize, hiddenSize, w1: base.w1, b1: base.b1, hiddenSize2, w2b, b2b: new Array(hiddenSize2).fill(0), w2, b2: 0 };
}

function relu(x: number): number {
  return x > 0 ? x : 0;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Returns P(win) in [0, 1] for `features` (must be `mlp.inputSize` long). */
export function forward(mlp: Mlp, features: number[]): number {
  const a1: number[] = new Array(mlp.hiddenSize);
  for (let h = 0; h < mlp.hiddenSize; h++) {
    let z1 = mlp.b1[h];
    const row = mlp.w1[h];
    for (let i = 0; i < mlp.inputSize; i++) z1 += row[i] * features[i];
    a1[h] = relu(z1);
  }
  if (mlp.hiddenSize2 === undefined) {
    let z2 = mlp.b2;
    for (let h = 0; h < mlp.hiddenSize; h++) z2 += mlp.w2[h] * a1[h];
    return sigmoid(z2);
  }
  let z3 = mlp.b2;
  for (let h2 = 0; h2 < mlp.hiddenSize2; h2++) {
    let z2 = mlp.b2b![h2];
    const row = mlp.w2b![h2];
    for (let h1 = 0; h1 < mlp.hiddenSize; h1++) z2 += row[h1] * a1[h1];
    z3 += mlp.w2[h2] * relu(z2);
  }
  return sigmoid(z3);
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
  return mlp.hiddenSize2 === undefined
    ? trainStepShallow(mlp, batch, learningRate, l2)
    : trainStepDeep(mlp, batch, learningRate, l2);
}

function trainStepShallow(mlp: Mlp, batch: Example[], learningRate: number, l2: number): number {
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

/** Same gradient-descent step as `trainStepShallow`, extended one layer
 *  deeper via the chain rule: output <- hiddenSize2 (ReLU) <- hiddenSize
 *  (ReLU) <- input. */
function trainStepDeep(mlp: Mlp, batch: Example[], learningRate: number, l2: number): number {
  const hiddenSize2 = mlp.hiddenSize2!;
  const gw1: number[][] = mlp.w1.map((row) => new Array(row.length).fill(0));
  const gb1 = new Array(mlp.hiddenSize).fill(0);
  const gw2b: number[][] = mlp.w2b!.map((row) => new Array(row.length).fill(0));
  const gb2b = new Array(hiddenSize2).fill(0);
  const gw2 = new Array(hiddenSize2).fill(0);
  let gb2 = 0;
  let totalLoss = 0;

  for (const { features, label } of batch) {
    const z1: number[] = new Array(mlp.hiddenSize);
    const a1: number[] = new Array(mlp.hiddenSize);
    for (let h = 0; h < mlp.hiddenSize; h++) {
      let z = mlp.b1[h];
      const row = mlp.w1[h];
      for (let i = 0; i < mlp.inputSize; i++) z += row[i] * features[i];
      z1[h] = z;
      a1[h] = relu(z);
    }

    const z2: number[] = new Array(hiddenSize2);
    const a2: number[] = new Array(hiddenSize2);
    let z3 = mlp.b2;
    for (let h2 = 0; h2 < hiddenSize2; h2++) {
      let z = mlp.b2b![h2];
      const row = mlp.w2b![h2];
      for (let h1 = 0; h1 < mlp.hiddenSize; h1++) z += row[h1] * a1[h1];
      z2[h2] = z;
      a2[h2] = relu(z);
      z3 += mlp.w2[h2] * a2[h2];
    }

    const yhat = sigmoid(z3);
    const eps = 1e-12;
    totalLoss += -(label * Math.log(yhat + eps) + (1 - label) * Math.log(1 - yhat + eps));

    const dz3 = yhat - label;
    gb2 += dz3;
    const da1 = new Array(mlp.hiddenSize).fill(0);
    for (let h2 = 0; h2 < hiddenSize2; h2++) {
      gw2[h2] += dz3 * a2[h2];
      const da2 = mlp.w2[h2] * dz3;
      const dz2 = z2[h2] > 0 ? da2 : 0; // ReLU'
      gb2b[h2] += dz2;
      const row = mlp.w2b![h2];
      const grow = gw2b[h2];
      for (let h1 = 0; h1 < mlp.hiddenSize; h1++) {
        grow[h1] += dz2 * a1[h1];
        da1[h1] += row[h1] * dz2;
      }
    }
    for (let h1 = 0; h1 < mlp.hiddenSize; h1++) {
      const dz1 = z1[h1] > 0 ? da1[h1] : 0; // ReLU'
      gb1[h1] += dz1;
      const row = gw1[h1];
      for (let i = 0; i < mlp.inputSize; i++) row[i] += dz1 * features[i];
    }
  }

  const n = batch.length;
  for (let h1 = 0; h1 < mlp.hiddenSize; h1++) {
    mlp.b1[h1] -= learningRate * (gb1[h1] / n);
    const row = mlp.w1[h1];
    const grow = gw1[h1];
    for (let i = 0; i < mlp.inputSize; i++) row[i] -= learningRate * (grow[i] / n + l2 * row[i]);
  }
  for (let h2 = 0; h2 < hiddenSize2; h2++) {
    mlp.b2b![h2] -= learningRate * (gb2b[h2] / n);
    mlp.w2[h2] -= learningRate * (gw2[h2] / n + l2 * mlp.w2[h2]);
    const row = mlp.w2b![h2];
    const grow = gw2b[h2];
    for (let h1 = 0; h1 < mlp.hiddenSize; h1++) row[h1] -= learningRate * (grow[h1] / n + l2 * row[h1]);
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
