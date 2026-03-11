// ============================================================================
// DAT Anomaly Detection - Autoencoder Model
// Uses reconstruction error for anomaly detection
// ============================================================================

// ============================================================================
// Types
// ============================================================================

interface AutoencoderConfig {
  inputDim: number;
  encoderLayers: number[];
  learningRate: number;
  epochs: number;
  batchSize: number;
}

interface LayerWeights {
  weights: number[][];
  biases: number[];
}

// ============================================================================
// Simple Autoencoder Implementation
// (For production, use TensorFlow.js or similar)
// ============================================================================

export class SimpleAutoencoder {
  private config: AutoencoderConfig;
  private encoderWeights: LayerWeights[] = [];
  private decoderWeights: LayerWeights[] = [];
  private trained: boolean = false;
  private trainingLoss: number[] = [];

  constructor(config: Partial<AutoencoderConfig> = {}) {
    this.config = {
      inputDim: config.inputDim || 10,
      encoderLayers: config.encoderLayers || [8, 4, 2],
      learningRate: config.learningRate || 0.01,
      epochs: config.epochs || 100,
      batchSize: config.batchSize || 32,
    };
  }

  // ==========================================================================
  // Initialization
  // ==========================================================================

  private initializeWeights(): void {
    const allLayers = [
      this.config.inputDim,
      ...this.config.encoderLayers,
      ...this.config.encoderLayers.slice(0, -1).reverse(),
      this.config.inputDim,
    ];

    this.encoderWeights = [];
    this.decoderWeights = [];

    // Encoder weights
    for (let i = 0; i < this.config.encoderLayers.length; i++) {
      const inputSize = i === 0 ? this.config.inputDim : this.config.encoderLayers[i - 1];
      const outputSize = this.config.encoderLayers[i];
      this.encoderWeights.push(this.createLayerWeights(inputSize, outputSize));
    }

    // Decoder weights (mirror of encoder)
    const decoderLayers = [
      ...this.config.encoderLayers.slice(0, -1).reverse(),
      this.config.inputDim,
    ];
    for (let i = 0; i < decoderLayers.length; i++) {
      const inputSize =
        i === 0
          ? this.config.encoderLayers[this.config.encoderLayers.length - 1]
          : decoderLayers[i - 1];
      const outputSize = decoderLayers[i];
      this.decoderWeights.push(this.createLayerWeights(inputSize, outputSize));
    }
  }

  private createLayerWeights(inputSize: number, outputSize: number): LayerWeights {
    // Xavier initialization
    const scale = Math.sqrt(2 / (inputSize + outputSize));
    const weights: number[][] = [];

    for (let i = 0; i < outputSize; i++) {
      const row: number[] = [];
      for (let j = 0; j < inputSize; j++) {
        row.push((Math.random() * 2 - 1) * scale);
      }
      weights.push(row);
    }

    const biases = new Array(outputSize).fill(0);

    return { weights, biases };
  }

  // ==========================================================================
  // Activation Functions
  // ==========================================================================

  private relu(x: number): number {
    return Math.max(0, x);
  }

  private reluDerivative(x: number): number {
    return x > 0 ? 1 : 0;
  }

  private sigmoid(x: number): number {
    return 1 / (1 + Math.exp(-Math.min(Math.max(x, -500), 500)));
  }

  // ==========================================================================
  // Forward Pass
  // ==========================================================================

  private forward(input: number[]): {
    encoded: number[];
    decoded: number[];
    activations: number[][];
  } {
    const activations: number[][] = [input];
    let current = input;

    // Encoder forward pass
    for (const layer of this.encoderWeights) {
      current = this.forwardLayer(current, layer, this.relu.bind(this));
      activations.push(current);
    }

    const encoded = current;

    // Decoder forward pass
    for (let i = 0; i < this.decoderWeights.length; i++) {
      const isLastLayer = i === this.decoderWeights.length - 1;
      const activation = isLastLayer ? this.sigmoid.bind(this) : this.relu.bind(this);
      current = this.forwardLayer(current, this.decoderWeights[i], activation);
      activations.push(current);
    }

    return { encoded, decoded: current, activations };
  }

  private forwardLayer(
    input: number[],
    layer: LayerWeights,
    activation: (x: number) => number
  ): number[] {
    const output: number[] = [];

    for (let i = 0; i < layer.weights.length; i++) {
      let sum = layer.biases[i];
      for (let j = 0; j < input.length; j++) {
        sum += input[j] * layer.weights[i][j];
      }
      output.push(activation(sum));
    }

    return output;
  }

  // ==========================================================================
  // Training
  // ==========================================================================

  fit(data: number[][]): void {
    this.initializeWeights();
    this.trainingLoss = [];

    // Normalize data
    const normalizedData = this.normalizeData(data);

    for (let epoch = 0; epoch < this.config.epochs; epoch++) {
      let epochLoss = 0;

      // Shuffle data
      const shuffled = this.shuffle(normalizedData);

      // Mini-batch training
      for (let i = 0; i < shuffled.length; i += this.config.batchSize) {
        const batch = shuffled.slice(i, i + this.config.batchSize);
        const batchLoss = this.trainBatch(batch);
        epochLoss += batchLoss;
      }

      epochLoss /= Math.ceil(shuffled.length / this.config.batchSize);
      this.trainingLoss.push(epochLoss);

      if (epoch % 10 === 0) {
        console.log(`Epoch ${epoch}: Loss = ${epochLoss.toFixed(6)}`);
      }
    }

    this.trained = true;
  }

  private trainBatch(batch: number[][]): number {
    let totalLoss = 0;
    const gradientAcc = this.initializeGradients();

    for (const sample of batch) {
      const { decoded, activations } = this.forward(sample);

      // Calculate loss (MSE)
      let loss = 0;
      for (let i = 0; i < sample.length; i++) {
        loss += Math.pow(sample[i] - decoded[i], 2);
      }
      loss /= sample.length;
      totalLoss += loss;

      // Backpropagation (simplified)
      this.backpropagate(sample, decoded, activations, gradientAcc);
    }

    // Apply gradients
    this.applyGradients(gradientAcc, batch.length);

    return totalLoss / batch.length;
  }

  private initializeGradients(): {
    encoder: LayerWeights[];
    decoder: LayerWeights[];
  } {
    return {
      encoder: this.encoderWeights.map((layer) => ({
        weights: layer.weights.map((row) => row.map(() => 0)),
        biases: layer.biases.map(() => 0),
      })),
      decoder: this.decoderWeights.map((layer) => ({
        weights: layer.weights.map((row) => row.map(() => 0)),
        biases: layer.biases.map(() => 0),
      })),
    };
  }

  private backpropagate(
    input: number[],
    output: number[],
    activations: number[][],
    gradients: { encoder: LayerWeights[]; decoder: LayerWeights[] }
  ): void {
    // Output error
    let delta = input.map((x, i) => 2 * (output[i] - x) / input.length);

    // Decoder gradients
    const numEncoderLayers = this.encoderWeights.length;
    for (let l = this.decoderWeights.length - 1; l >= 0; l--) {
      const layerInput = activations[numEncoderLayers + l];
      const layer = this.decoderWeights[l];

      // Update gradients
      for (let i = 0; i < delta.length; i++) {
        gradients.decoder[l].biases[i] += delta[i];
        for (let j = 0; j < layerInput.length; j++) {
          gradients.decoder[l].weights[i][j] += delta[i] * layerInput[j];
        }
      }

      // Propagate delta
      if (l > 0) {
        const newDelta: number[] = [];
        for (let j = 0; j < layerInput.length; j++) {
          let sum = 0;
          for (let i = 0; i < delta.length; i++) {
            sum += delta[i] * layer.weights[i][j];
          }
          newDelta.push(sum * this.reluDerivative(layerInput[j]));
        }
        delta = newDelta;
      }
    }

    // Continue with encoder gradients (simplified - just update last encoder layer)
    if (this.encoderWeights.length > 0) {
      const lastEncoderIdx = this.encoderWeights.length - 1;
      const layerInput = activations[lastEncoderIdx];

      // Propagate through first decoder layer
      const newDelta: number[] = [];
      for (let j = 0; j < this.decoderWeights[0].weights[0].length; j++) {
        let sum = 0;
        for (let i = 0; i < delta.length; i++) {
          sum += delta[i] * this.decoderWeights[0].weights[i][j];
        }
        newDelta.push(sum);
      }
      delta = newDelta;

      for (let i = 0; i < delta.length; i++) {
        gradients.encoder[lastEncoderIdx].biases[i] += delta[i];
        for (let j = 0; j < layerInput.length; j++) {
          gradients.encoder[lastEncoderIdx].weights[i][j] += delta[i] * layerInput[j];
        }
      }
    }
  }

  private applyGradients(
    gradients: { encoder: LayerWeights[]; decoder: LayerWeights[] },
    batchSize: number
  ): void {
    const lr = this.config.learningRate / batchSize;

    for (let l = 0; l < this.encoderWeights.length; l++) {
      for (let i = 0; i < this.encoderWeights[l].weights.length; i++) {
        this.encoderWeights[l].biases[i] -= lr * gradients.encoder[l].biases[i];
        for (let j = 0; j < this.encoderWeights[l].weights[i].length; j++) {
          this.encoderWeights[l].weights[i][j] -= lr * gradients.encoder[l].weights[i][j];
        }
      }
    }

    for (let l = 0; l < this.decoderWeights.length; l++) {
      for (let i = 0; i < this.decoderWeights[l].weights.length; i++) {
        this.decoderWeights[l].biases[i] -= lr * gradients.decoder[l].biases[i];
        for (let j = 0; j < this.decoderWeights[l].weights[i].length; j++) {
          this.decoderWeights[l].weights[i][j] -= lr * gradients.decoder[l].weights[i][j];
        }
      }
    }
  }

  // ==========================================================================
  // Prediction
  // ==========================================================================

  reconstructionError(sample: number[]): number {
    if (!this.trained) {
      throw new Error('Model must be trained before prediction');
    }

    const normalized = this.normalizeSample(sample);
    const { decoded } = this.forward(normalized);

    let error = 0;
    for (let i = 0; i < sample.length; i++) {
      error += Math.pow(normalized[i] - decoded[i], 2);
    }

    return error / sample.length;
  }

  anomalyScore(sample: number[]): number {
    const error = this.reconstructionError(sample);
    // Convert error to 0-1 score using sigmoid
    return 1 / (1 + Math.exp(-10 * (error - 0.1)));
  }

  predict(data: number[][]): number[] {
    return data.map((sample) => this.anomalyScore(sample));
  }

  // ==========================================================================
  // Utilities
  // ==========================================================================

  private normalizeData(data: number[][]): number[][] {
    return data.map((sample) => this.normalizeSample(sample));
  }

  private normalizeSample(sample: number[]): number[] {
    const max = Math.max(...sample.map(Math.abs), 1);
    return sample.map((x) => x / max);
  }

  private shuffle<T>(array: T[]): T[] {
    const result = [...array];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  // ==========================================================================
  // Serialization
  // ==========================================================================

  toJSON(): string {
    return JSON.stringify({
      config: this.config,
      encoderWeights: this.encoderWeights,
      decoderWeights: this.decoderWeights,
      trained: this.trained,
      trainingLoss: this.trainingLoss,
    });
  }

  static fromJSON(json: string): SimpleAutoencoder {
    const data = JSON.parse(json);
    const ae = new SimpleAutoencoder(data.config);
    ae.encoderWeights = data.encoderWeights;
    ae.decoderWeights = data.decoderWeights;
    ae.trained = data.trained;
    ae.trainingLoss = data.trainingLoss;
    return ae;
  }

  getTrainingLoss(): number[] {
    return this.trainingLoss;
  }
}
