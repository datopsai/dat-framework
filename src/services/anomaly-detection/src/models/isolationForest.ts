// ============================================================================
// DAT Anomaly Detection - Isolation Forest Model
// ============================================================================

import * as ss from 'simple-statistics';
import { AgentEvent } from '../pipelines/anomalyPipeline';

// ============================================================================
// Types
// ============================================================================

interface IsolationTree {
  splitFeature?: number;
  splitValue?: number;
  left?: IsolationTree;
  right?: IsolationTree;
  size?: number;
}

interface IsolationForestConfig {
  numTrees: number;
  sampleSize: number;
  maxDepth: number;
}

// ============================================================================
// Isolation Forest Implementation
// ============================================================================

export class IsolationForest {
  private trees: IsolationTree[] = [];
  private config: IsolationForestConfig;
  private numFeatures: number = 0;
  private trained: boolean = false;

  constructor(config: Partial<IsolationForestConfig> = {}) {
    this.config = {
      numTrees: config.numTrees || 100,
      sampleSize: config.sampleSize || 256,
      maxDepth: config.maxDepth || Math.ceil(Math.log2(config.sampleSize || 256)),
    };
  }

  // ==========================================================================
  // Training
  // ==========================================================================

  fit(data: number[][]): void {
    if (data.length === 0) {
      throw new Error('Training data cannot be empty');
    }

    this.numFeatures = data[0].length;
    this.trees = [];

    for (let i = 0; i < this.config.numTrees; i++) {
      const sample = this.subsample(data, this.config.sampleSize);
      const tree = this.buildTree(sample, 0);
      this.trees.push(tree);
    }

    this.trained = true;
  }

  private subsample(data: number[][], size: number): number[][] {
    const sample: number[][] = [];
    const n = data.length;

    for (let i = 0; i < Math.min(size, n); i++) {
      const index = Math.floor(Math.random() * n);
      sample.push(data[index]);
    }

    return sample;
  }

  private buildTree(data: number[][], depth: number): IsolationTree {
    // Base cases
    if (depth >= this.config.maxDepth || data.length <= 1) {
      return { size: data.length };
    }

    // Select random feature and split value
    const splitFeature = Math.floor(Math.random() * this.numFeatures);
    const featureValues = data.map((row) => row[splitFeature]);
    const min = Math.min(...featureValues);
    const max = Math.max(...featureValues);

    if (min === max) {
      return { size: data.length };
    }

    const splitValue = min + Math.random() * (max - min);

    // Partition data
    const leftData = data.filter((row) => row[splitFeature] < splitValue);
    const rightData = data.filter((row) => row[splitFeature] >= splitValue);

    return {
      splitFeature,
      splitValue,
      left: this.buildTree(leftData, depth + 1),
      right: this.buildTree(rightData, depth + 1),
    };
  }

  // ==========================================================================
  // Scoring
  // ==========================================================================

  predict(data: number[][]): number[] {
    if (!this.trained) {
      throw new Error('Model must be trained before prediction');
    }

    return data.map((sample) => this.anomalyScore(sample));
  }

  anomalyScore(sample: number[]): number {
    if (!this.trained) {
      throw new Error('Model must be trained before prediction');
    }

    const avgPathLength = this.averagePathLength(sample);
    const c = this.expectedPathLength(this.config.sampleSize);

    // Anomaly score: closer to 1 means more anomalous
    return Math.pow(2, -avgPathLength / c);
  }

  private averagePathLength(sample: number[]): number {
    let totalPathLength = 0;

    for (const tree of this.trees) {
      totalPathLength += this.pathLength(sample, tree, 0);
    }

    return totalPathLength / this.trees.length;
  }

  private pathLength(sample: number[], tree: IsolationTree, depth: number): number {
    // External node
    if (tree.size !== undefined) {
      return depth + this.expectedPathLength(tree.size);
    }

    // Internal node
    if (
      tree.splitFeature !== undefined &&
      tree.splitValue !== undefined &&
      tree.left &&
      tree.right
    ) {
      if (sample[tree.splitFeature] < tree.splitValue) {
        return this.pathLength(sample, tree.left, depth + 1);
      } else {
        return this.pathLength(sample, tree.right, depth + 1);
      }
    }

    return depth;
  }

  private expectedPathLength(n: number): number {
    if (n <= 1) return 0;
    if (n === 2) return 1;
    // Harmonic number approximation
    const H = Math.log(n - 1) + 0.5772156649;
    return 2 * H - (2 * (n - 1)) / n;
  }

  // ==========================================================================
  // Serialization
  // ==========================================================================

  toJSON(): string {
    return JSON.stringify({
      config: this.config,
      trees: this.trees,
      numFeatures: this.numFeatures,
      trained: this.trained,
    });
  }

  static fromJSON(json: string): IsolationForest {
    const data = JSON.parse(json);
    const forest = new IsolationForest(data.config);
    forest.trees = data.trees;
    forest.numFeatures = data.numFeatures;
    forest.trained = data.trained;
    return forest;
  }
}

// ============================================================================
// Feature Extraction Utilities
// ============================================================================

export interface AgentBehaviorFeatures {
  actionsPerMinute: number;
  avgResponseTime: number;
  errorRate: number;
  uniqueActions: number;
  uniqueTargets: number;
  transactionAmount: number;
  hourOfDay: number;
  dayOfWeek: number;
  geoDistance: number;
  sessionDuration: number;
}

export function extractFeatures(events: AgentEvent[]): number[] {
  if (events.length === 0) {
    return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  const now = new Date();
  const windowMs = 60000; // 1 minute window
  const recentEvents = events.filter(
    (e) => now.getTime() - new Date(e.timestamp).getTime() < windowMs
  );

  const actionsPerMinute = recentEvents.length;
  const avgResponseTime = ss.mean(events.map((e) => e.responseTime || 0));
  const errorRate = events.filter((e) => e.status === 'failure').length / events.length;
  const uniqueActions = new Set(events.map((e) => e.actionName)).size;
  const uniqueTargets = new Set(events.map((e) => e.target).filter(Boolean)).size;
  const transactionAmount = ss.sum(events.map((e) => e.amount || 0));
  const hourOfDay = now.getHours() / 24;
  const dayOfWeek = now.getDay() / 7;
  const geoDistance = calculateGeoDistance(events);
  const sessionDuration = calculateSessionDuration(events);

  return [
    actionsPerMinute,
    avgResponseTime,
    errorRate,
    uniqueActions,
    uniqueTargets,
    transactionAmount,
    hourOfDay,
    dayOfWeek,
    geoDistance,
    sessionDuration,
  ];
}

function calculateGeoDistance(events: AgentEvent[]): number {
  const geoEvents = events.filter((e) => e.geolocation?.latitude && e.geolocation?.longitude);
  if (geoEvents.length < 2) return 0;

  let totalDistance = 0;
  for (let i = 1; i < geoEvents.length; i++) {
    const lat1 = geoEvents[i - 1].geolocation!.latitude;
    const lon1 = geoEvents[i - 1].geolocation!.longitude;
    const lat2 = geoEvents[i].geolocation!.latitude;
    const lon2 = geoEvents[i].geolocation!.longitude;
    totalDistance += haversineDistance(lat1, lon1, lat2, lon2);
  }

  return totalDistance;
}

function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371; // Earth's radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function calculateSessionDuration(events: AgentEvent[]): number {
  if (events.length < 2) return 0;
  const timestamps = events.map((e) => new Date(e.timestamp).getTime());
  return (Math.max(...timestamps) - Math.min(...timestamps)) / 60000; // in minutes
}

// AgentEvent is imported from anomalyPipeline.ts (canonical definition)
