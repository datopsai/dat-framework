// ============================================================================
// DAT Anomaly Detection - LSTM-based Sequence Predictor
// Detects anomalies in time-series behavioral patterns
// ============================================================================

// ============================================================================
// Types
// ============================================================================

interface LSTMConfig {
  inputSize: number;
  hiddenSize: number;
  sequenceLength: number;
  learningRate: number;
  epochs: number;
}

interface LSTMState {
  h: number[]; // Hidden state
  c: number[]; // Cell state
}

interface LSTMWeights {
  Wf: number[][]; // Forget gate weights
  Wi: number[][]; // Input gate weights
  Wc: number[][]; // Cell gate weights
  Wo: number[][]; // Output gate weights
  bf: number[]; // Forget gate bias
  bi: number[]; // Input gate bias
  bc: number[]; // Cell gate bias
  bo: number[]; // Output gate bias
  Wy: number[][]; // Output weights
  by: number[]; // Output bias
}

// ============================================================================
// Simplified LSTM Implementation
// ============================================================================

export class LSTMPredictor {
  private config: LSTMConfig;
  private weights: LSTMWeights | null = null;
  private trained: boolean = false;
  private baselineMeanError: number = 0;
  private baselineStdError: number = 1;

  constructor(config: Partial<LSTMConfig> = {}) {
    this.config = {
      inputSize: config.inputSize || 10,
      hiddenSize: config.hiddenSize || 32,
      sequenceLength: config.sequenceLength || 10,
      learningRate: config.learningRate || 0.001,
      epochs: config.epochs || 50,
    };
  }

  // ==========================================================================
  // Initialization
  // ==========================================================================

  private initializeWeights(): void {
    const { inputSize, hiddenSize } = this.config;
    const combinedSize = inputSize + hiddenSize;

    this.weights = {
      Wf: this.randomMatrix(hiddenSize, combinedSize),
      Wi: this.randomMatrix(hiddenSize, combinedSize),
      Wc: this.randomMatrix(hiddenSize, combinedSize),
      Wo: this.randomMatrix(hiddenSize, combinedSize),
      bf: new Array(hiddenSize).fill(1), // Initialize forget bias to 1
      bi: new Array(hiddenSize).fill(0),
      bc: new Array(hiddenSize).fill(0),
      bo: new Array(hiddenSize).fill(0),
      Wy: this.randomMatrix(inputSize, hiddenSize),
      by: new Array(inputSize).fill(0),
    };
  }

  private randomMatrix(rows: number, cols: number): number[][] {
    const scale = Math.sqrt(2 / (rows + cols));
    const matrix: number[][] = [];

    for (let i = 0; i < rows; i++) {
      const row: number[] = [];
      for (let j = 0; j < cols; j++) {
        row.push((Math.random() * 2 - 1) * scale);
      }
      matrix.push(row);
    }

    return matrix;
  }

  // ==========================================================================
  // Activation Functions
  // ==========================================================================

  private sigmoid(x: number): number {
    return 1 / (1 + Math.exp(-Math.min(Math.max(x, -500), 500)));
  }

  private tanh(x: number): number {
    const exp2x = Math.exp(2 * Math.min(Math.max(x, -500), 500));
    return (exp2x - 1) / (exp2x + 1);
  }

  // ==========================================================================
  // Forward Pass
  // ==========================================================================

  private lstmCell(
    x: number[],
    prevState: LSTMState
  ): { state: LSTMState; output: number[] } {
    if (!this.weights) throw new Error('Weights not initialized');

    const { h, c } = prevState;
    const combined = [...x, ...h];

    // Forget gate
    const f = this.matVecMul(this.weights.Wf, combined).map((v, i) =>
      this.sigmoid(v + this.weights!.bf[i])
    );

    // Input gate
    const i = this.matVecMul(this.weights.Wi, combined).map((v, idx) =>
      this.sigmoid(v + this.weights!.bi[idx])
    );

    // Cell candidate
    const cCandidate = this.matVecMul(this.weights.Wc, combined).map((v, idx) =>
      this.tanh(v + this.weights!.bc[idx])
    );

    // New cell state
    const newC = c.map((cv, idx) => f[idx] * cv + i[idx] * cCandidate[idx]);

    // Output gate
    const o = this.matVecMul(this.weights.Wo, combined).map((v, idx) =>
      this.sigmoid(v + this.weights!.bo[idx])
    );

    // New hidden state
    const newH = newC.map((cv, idx) => o[idx] * this.tanh(cv));

    // Output prediction
    const output = this.matVecMul(this.weights.Wy, newH).map(
      (v, idx) => v + this.weights!.by[idx]
    );

    return {
      state: { h: newH, c: newC },
      output,
    };
  }

  private matVecMul(matrix: number[][], vector: number[]): number[] {
    return matrix.map((row) =>
      row.reduce((sum, val, i) => sum + val * vector[i], 0)
    );
  }

  private forward(sequence: number[][]): {
    outputs: number[][];
    states: LSTMState[];
  } {
    const outputs: number[][] = [];
    const states: LSTMState[] = [];

    let state: LSTMState = {
      h: new Array(this.config.hiddenSize).fill(0),
      c: new Array(this.config.hiddenSize).fill(0),
    };

    for (const x of sequence) {
      const result = this.lstmCell(x, state);
      state = result.state;
      outputs.push(result.output);
      states.push(state);
    }

    return { outputs, states };
  }

  // ==========================================================================
  // Training
  // ==========================================================================

  fit(sequences: number[][][]): void {
    this.initializeWeights();

    const trainingLoss: number[] = [];

    for (let epoch = 0; epoch < this.config.epochs; epoch++) {
      let epochLoss = 0;

      for (const sequence of sequences) {
        if (sequence.length < 2) continue;

        // Use sequence[:-1] to predict sequence[1:]
        const inputs = sequence.slice(0, -1);
        const targets = sequence.slice(1);

        const { outputs } = this.forward(inputs);

        // Calculate loss (MSE)
        let loss = 0;
        for (let t = 0; t < outputs.length; t++) {
          for (let i = 0; i < outputs[t].length; i++) {
            loss += Math.pow(outputs[t][i] - targets[t][i], 2);
          }
        }
        loss /= outputs.length * this.config.inputSize;
        epochLoss += loss;

        // Simplified gradient descent (update output weights only for stability)
        this.updateOutputWeights(outputs, targets, inputs);
      }

      epochLoss /= sequences.length;
      trainingLoss.push(epochLoss);

      if (epoch % 10 === 0) {
        console.log(`LSTM Epoch ${epoch}: Loss = ${epochLoss.toFixed(6)}`);
      }
    }

    // Calculate baseline error statistics
    this.calculateBaselineStats(sequences);
    this.trained = true;
  }

  private updateOutputWeights(
    outputs: number[][],
    targets: number[][],
    inputs: number[][]
  ): void {
    if (!this.weights) return;

    const lr = this.config.learningRate;

    // Run forward pass to get hidden states
    const { states } = this.forward(inputs);

    // Update Wy and by based on prediction errors
    for (let t = 0; t < outputs.length; t++) {
      const h = states[t].h;
      for (let i = 0; i < this.config.inputSize; i++) {
        const error = outputs[t][i] - targets[t][i];
        this.weights.by[i] -= lr * error;
        for (let j = 0; j < this.config.hiddenSize; j++) {
          this.weights.Wy[i][j] -= lr * error * h[j];
        }
      }
    }
  }

  private calculateBaselineStats(sequences: number[][][]): void {
    const errors: number[] = [];

    for (const sequence of sequences) {
      if (sequence.length < 2) continue;

      const inputs = sequence.slice(0, -1);
      const targets = sequence.slice(1);
      const { outputs } = this.forward(inputs);

      for (let t = 0; t < outputs.length; t++) {
        let error = 0;
        for (let i = 0; i < outputs[t].length; i++) {
          error += Math.pow(outputs[t][i] - targets[t][i], 2);
        }
        errors.push(Math.sqrt(error / this.config.inputSize));
      }
    }

    if (errors.length > 0) {
      this.baselineMeanError = errors.reduce((a, b) => a + b, 0) / errors.length;
      const variance =
        errors.reduce((sum, e) => sum + Math.pow(e - this.baselineMeanError, 2), 0) /
        errors.length;
      this.baselineStdError = Math.sqrt(variance);
    }
  }

  // ==========================================================================
  // Prediction
  // ==========================================================================

  predictNext(sequence: number[][]): number[] {
    if (!this.trained) {
      throw new Error('Model must be trained before prediction');
    }

    const { outputs } = this.forward(sequence);
    return outputs[outputs.length - 1];
  }

  predictionError(sequence: number[][], actual: number[]): number {
    const predicted = this.predictNext(sequence.slice(0, -1));
    let error = 0;
    for (let i = 0; i < predicted.length; i++) {
      error += Math.pow(predicted[i] - actual[i], 2);
    }
    return Math.sqrt(error / predicted.length);
  }

  anomalyScore(sequence: number[][]): number {
    if (!this.trained || sequence.length < 2) {
      return 0;
    }

    const error = this.predictionError(sequence, sequence[sequence.length - 1]);

    // Z-score based anomaly scoring
    const zScore = (error - this.baselineMeanError) / (this.baselineStdError || 1);

    // Convert to 0-1 score using sigmoid
    return 1 / (1 + Math.exp(-zScore));
  }

  // ==========================================================================
  // Serialization
  // ==========================================================================

  toJSON(): string {
    return JSON.stringify({
      config: this.config,
      weights: this.weights,
      trained: this.trained,
      baselineMeanError: this.baselineMeanError,
      baselineStdError: this.baselineStdError,
    });
  }

  static fromJSON(json: string): LSTMPredictor {
    const data = JSON.parse(json);
    const lstm = new LSTMPredictor(data.config);
    lstm.weights = data.weights;
    lstm.trained = data.trained;
    lstm.baselineMeanError = data.baselineMeanError;
    lstm.baselineStdError = data.baselineStdError;
    return lstm;
  }
}
