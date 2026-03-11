// ============================================================================
// DAT Anomaly Detection - ML Pipeline
// Ensemble model combining Isolation Forest, Autoencoder, and LSTM
// ============================================================================

import { IsolationForest, extractFeatures } from '../models/isolationForest';
import { SimpleAutoencoder } from '../models/autoencoder';
import { LSTMPredictor } from '../models/lstmPredictor';
import Redis from 'ioredis';

// ============================================================================
// Types
// ============================================================================

export interface AnomalyDetectionResult {
  agentDid: string;
  timestamp: Date;
  overallScore: number;
  modelScores: {
    isolationForest: number;
    autoencoder: number;
    lstm: number;
  };
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  anomalies: AnomalyDetail[];
  recommendation: 'allow' | 'monitor' | 'stepup' | 'block';
}

export interface AnomalyDetail {
  type: string;
  score: number;
  description: string;
  feature?: string;
  value?: number;
  threshold?: number;
}

export interface AgentEvent {
  eventId: string;
  agentDid: string;
  timestamp: Date;
  actionType: string;
  actionName: string;
  target?: string;
  responseTime?: number;
  status: 'success' | 'failure' | 'blocked';
  amount?: number;
  ipAddress?: string;
  geolocation?: {
    latitude: number;
    longitude: number;
    country?: string;
  };
}

export interface PipelineConfig {
  isolationForestWeight: number;
  autoencoderWeight: number;
  lstmWeight: number;
  riskThresholds: {
    low: number;
    medium: number;
    high: number;
    critical: number;
  };
  sequenceLength: number;
  minEventsForTraining: number;
  retrainInterval: number; // hours
}

// ============================================================================
// Default Configuration
// ============================================================================

const DEFAULT_CONFIG: PipelineConfig = {
  isolationForestWeight: 0.4,
  autoencoderWeight: 0.35,
  lstmWeight: 0.25,
  riskThresholds: {
    low: 0.3,
    medium: 0.5,
    high: 0.7,
    critical: 0.9,
  },
  sequenceLength: 10,
  minEventsForTraining: 100,
  retrainInterval: 24,
};

// ============================================================================
// Anomaly Detection Pipeline
// ============================================================================

export class AnomalyDetectionPipeline {
  private isolationForest: IsolationForest;
  private autoencoder: SimpleAutoencoder;
  private lstmPredictor: LSTMPredictor;
  private config: PipelineConfig;
  private redis: Redis;
  private modelPrefix = 'dat:models:';
  private modelVersion = 2; // Bump when feature vector changes (v1=11 features, v2=14 features)
  private trained: boolean = false;
  private lastTrainedAt: Date | null = null;

  constructor(redis: Redis, config: Partial<PipelineConfig> = {}) {
    this.redis = redis;
    this.config = { ...DEFAULT_CONFIG, ...config };

    this.isolationForest = new IsolationForest({
      numTrees: 100,
      sampleSize: 256,
    });

    this.autoencoder = new SimpleAutoencoder({
      inputDim: 14,
      encoderLayers: [10, 6, 3],
      epochs: 50,
    });

    this.lstmPredictor = new LSTMPredictor({
      inputSize: 14,
      hiddenSize: 32,
      sequenceLength: this.config.sequenceLength,
      epochs: 30,
    });
  }

  // ==========================================================================
  // Training
  // ==========================================================================

  async train(events: AgentEvent[]): Promise<void> {
    if (events.length < this.config.minEventsForTraining) {
      console.log(
        `Not enough events for training (${events.length}/${this.config.minEventsForTraining})`
      );
      return;
    }

    console.log(`Training anomaly detection models with ${events.length} events...`);

    // Extract features
    const features = this.extractBatchFeatures(events);

    // Train Isolation Forest
    console.log('Training Isolation Forest...');
    this.isolationForest.fit(features);

    // Train Autoencoder
    console.log('Training Autoencoder...');
    this.autoencoder.fit(features);

    // Train LSTM with sequences
    console.log('Training LSTM...');
    const sequences = this.createSequences(features, this.config.sequenceLength);
    if (sequences.length > 0) {
      this.lstmPredictor.fit(sequences);
    }

    this.trained = true;
    this.lastTrainedAt = new Date();

    // Cache models
    await this.saveModels();

    console.log('Training complete!');
  }

  async loadModels(): Promise<boolean> {
    try {
      // Check model version — skip loading stale models with wrong feature dimensions
      const savedVersion = await this.redis.get(`${this.modelPrefix}version`);
      if (savedVersion && parseInt(savedVersion, 10) !== this.modelVersion) {
        console.log(`Model version mismatch (saved: ${savedVersion}, current: ${this.modelVersion}). Clearing stale models.`);
        await this.redis.del(`${this.modelPrefix}isolationForest`, `${this.modelPrefix}autoencoder`, `${this.modelPrefix}lstm`, `${this.modelPrefix}version`, `${this.modelPrefix}lastTrained`);
        return false;
      }

      const ifModel = await this.redis.get(`${this.modelPrefix}isolationForest`);
      const aeModel = await this.redis.get(`${this.modelPrefix}autoencoder`);
      const lstmModel = await this.redis.get(`${this.modelPrefix}lstm`);

      if (ifModel && aeModel && lstmModel) {
        this.isolationForest = IsolationForest.fromJSON(ifModel);
        this.autoencoder = SimpleAutoencoder.fromJSON(aeModel);
        this.lstmPredictor = LSTMPredictor.fromJSON(lstmModel);
        this.trained = true;

        const lastTrained = await this.redis.get(`${this.modelPrefix}lastTrained`);
        if (lastTrained) {
          this.lastTrainedAt = new Date(lastTrained);
        }

        return true;
      }
    } catch (error) {
      console.error('Failed to load models:', error);
    }
    return false;
  }

  async saveModels(): Promise<void> {
    await this.redis.set(
      `${this.modelPrefix}isolationForest`,
      this.isolationForest.toJSON()
    );
    await this.redis.set(`${this.modelPrefix}autoencoder`, this.autoencoder.toJSON());
    await this.redis.set(`${this.modelPrefix}lstm`, this.lstmPredictor.toJSON());
    await this.redis.set(
      `${this.modelPrefix}lastTrained`,
      new Date().toISOString()
    );
    await this.redis.set(`${this.modelPrefix}version`, String(this.modelVersion));
  }

  // ==========================================================================
  // Prediction
  // ==========================================================================

  async detectAnomalies(
    agentDid: string,
    recentEvents: AgentEvent[]
  ): Promise<AnomalyDetectionResult> {
    if (!this.trained) {
      // Try to load models
      const loaded = await this.loadModels();
      if (!loaded) {
        // Return default low-risk result if no models available
        return this.createDefaultResult(agentDid);
      }
    }

    // Check if retraining is needed
    if (this.needsRetraining()) {
      // Trigger background retraining (don't await)
      this.triggerRetraining(agentDid);
    }

    // Extract features from recent events
    const features = this.extractBatchFeatures(recentEvents);
    if (features.length === 0) {
      return this.createDefaultResult(agentDid);
    }

    const latestFeatures = features[features.length - 1];

    // Get scores from each model
    const ifScore = this.isolationForest.anomalyScore(latestFeatures);
    const aeScore = this.autoencoder.anomalyScore(latestFeatures);

    let lstmScore = 0;
    if (features.length >= this.config.sequenceLength) {
      const sequence = features.slice(-this.config.sequenceLength);
      lstmScore = this.lstmPredictor.anomalyScore(sequence);
    }

    // Calculate ensemble score
    const overallScore =
      ifScore * this.config.isolationForestWeight +
      aeScore * this.config.autoencoderWeight +
      lstmScore * this.config.lstmWeight;

    // Determine risk level
    const riskLevel = this.determineRiskLevel(overallScore);

    // Identify specific anomalies
    const anomalies = this.identifyAnomalies(latestFeatures, {
      ifScore,
      aeScore,
      lstmScore,
    });

    // Determine recommendation
    const recommendation = this.getRecommendation(riskLevel, anomalies);

    return {
      agentDid,
      timestamp: new Date(),
      overallScore,
      modelScores: {
        isolationForest: ifScore,
        autoencoder: aeScore,
        lstm: lstmScore,
      },
      riskLevel,
      anomalies,
      recommendation,
    };
  }

  // ==========================================================================
  // Feature Extraction
  // ==========================================================================

  private extractBatchFeatures(events: AgentEvent[]): number[][] {
    const features: number[][] = [];

    // Group events by time windows (1 minute)
    const windowMs = 60000;
    const sortedEvents = [...events].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );

    if (sortedEvents.length === 0) return features;

    let windowStart = new Date(sortedEvents[0].timestamp).getTime();
    let windowEvents: AgentEvent[] = [];
    let prevLastEventTime: number | null = null;

    for (const event of sortedEvents) {
      const eventTime = new Date(event.timestamp).getTime();

      if (eventTime - windowStart > windowMs) {
        // Process previous window
        if (windowEvents.length > 0) {
          features.push(this.extractWindowFeatures(windowEvents, prevLastEventTime));
          prevLastEventTime = new Date(windowEvents[windowEvents.length - 1].timestamp).getTime();
        }

        windowStart = eventTime;
        windowEvents = [event];
      } else {
        windowEvents.push(event);
      }
    }

    // Process last window
    if (windowEvents.length > 0) {
      features.push(this.extractWindowFeatures(windowEvents, prevLastEventTime));
    }

    return features;
  }

  private extractWindowFeatures(events: AgentEvent[], prevLastEventTime: number | null = null): number[] {
    const actionsPerMinute = events.length;

    const responseTimes = events
      .filter((e) => e.responseTime !== undefined)
      .map((e) => e.responseTime!);
    const avgResponseTime =
      responseTimes.length > 0
        ? responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length
        : 0;

    const errorRate =
      events.filter((e) => e.status === 'failure').length / events.length;
    const blockRate =
      events.filter((e) => e.status === 'blocked').length / events.length;

    const uniqueActions = new Set(events.map((e) => e.actionName)).size;
    const uniqueTargets = new Set(events.map((e) => e.target).filter(Boolean)).size;

    const amounts = events.filter((e) => e.amount).map((e) => e.amount!);
    const totalAmount = amounts.reduce((a, b) => a + b, 0);
    const maxAmount = amounts.length > 0 ? Math.max(...amounts) : 0;

    const firstEvent = events[0];
    const hour = new Date(firstEvent.timestamp).getHours() / 24;
    const dayOfWeek = new Date(firstEvent.timestamp).getDay() / 7;

    // Geographic spread
    const geoEvents = events.filter((e) => e.geolocation);
    const geoSpread = this.calculateGeoSpread(geoEvents);

    // Phase 3: Activity watchdog ML features
    // Time since last event — gap from previous window's last event to this window's first (hours)
    const firstEventTime = new Date(firstEvent.timestamp).getTime();
    const timeSinceLastEvent = prevLastEventTime !== null
      ? (firstEventTime - prevLastEventTime) / 3600000 // ms → hours
      : 0;

    // Event frequency per hour — events in this 1-min window scaled to hourly rate
    const eventFrequencyPerHour = events.length * 60;

    // Latency deviation — std dev of response times (detects "latency spiking but no failures")
    let latencyDeviation = 0;
    if (responseTimes.length > 1) {
      const mean = avgResponseTime;
      const variance = responseTimes.reduce((sum, rt) => sum + (rt - mean) ** 2, 0) / responseTimes.length;
      latencyDeviation = Math.sqrt(variance);
    }

    return [
      actionsPerMinute / 100, // Normalize
      avgResponseTime / 1000, // Normalize to seconds
      errorRate,
      blockRate,
      uniqueActions / 10,
      uniqueTargets / 10,
      totalAmount / 10000, // Normalize
      maxAmount / 1000,
      hour,
      dayOfWeek,
      geoSpread / 1000, // Normalize to km
      timeSinceLastEvent, // Already in hours, 0-1 = 0-1 hour gap
      eventFrequencyPerHour / 600, // Normalize (600 events/hr max)
      latencyDeviation / 1000, // Normalize to seconds
    ].map((v) => Math.min(1, Math.max(0, v))); // Clamp to [0, 1]
  }

  private calculateGeoSpread(events: AgentEvent[]): number {
    if (events.length < 2) return 0;

    const coords = events
      .filter((e) => e.geolocation)
      .map((e) => ({
        lat: e.geolocation!.latitude,
        lon: e.geolocation!.longitude,
      }));

    if (coords.length < 2) return 0;

    // Calculate max distance between any two points
    let maxDistance = 0;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const distance = this.haversineDistance(
          coords[i].lat,
          coords[i].lon,
          coords[j].lat,
          coords[j].lon
        );
        maxDistance = Math.max(maxDistance, distance);
      }
    }

    return maxDistance;
  }

  private haversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number
  ): number {
    const R = 6371;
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

  private createSequences(features: number[][], length: number): number[][][] {
    const sequences: number[][][] = [];

    for (let i = 0; i <= features.length - length; i++) {
      sequences.push(features.slice(i, i + length));
    }

    return sequences;
  }

  // ==========================================================================
  // Analysis
  // ==========================================================================

  private determineRiskLevel(
    score: number
  ): 'low' | 'medium' | 'high' | 'critical' {
    const { riskThresholds } = this.config;

    if (score >= riskThresholds.critical) return 'critical';
    if (score >= riskThresholds.high) return 'high';
    if (score >= riskThresholds.medium) return 'medium';
    return 'low';
  }

  private identifyAnomalies(
    features: number[],
    scores: { ifScore: number; aeScore: number; lstmScore: number }
  ): AnomalyDetail[] {
    const anomalies: AnomalyDetail[] = [];

    const featureNames = [
      'actionsPerMinute',
      'avgResponseTime',
      'errorRate',
      'blockRate',
      'uniqueActions',
      'uniqueTargets',
      'totalAmount',
      'maxAmount',
      'hourOfDay',
      'dayOfWeek',
      'geoSpread',
      'timeSinceLastEvent',
      'eventFrequencyPerHour',
      'latencyDeviation',
    ];

    // Check for high-level anomalies from models
    if (scores.ifScore > 0.7) {
      anomalies.push({
        type: 'isolation_anomaly',
        score: scores.ifScore,
        description: 'Unusual pattern detected by Isolation Forest model',
      });
    }

    if (scores.aeScore > 0.7) {
      anomalies.push({
        type: 'reconstruction_anomaly',
        score: scores.aeScore,
        description: 'High reconstruction error indicates abnormal behavior',
      });
    }

    if (scores.lstmScore > 0.7) {
      anomalies.push({
        type: 'sequence_anomaly',
        score: scores.lstmScore,
        description: 'Unexpected deviation from predicted behavior pattern',
      });
    }

    // Check for specific feature anomalies
    if (features[0] > 0.8) {
      // actionsPerMinute
      anomalies.push({
        type: 'velocity_anomaly',
        score: features[0],
        description: 'Unusually high action rate',
        feature: 'actionsPerMinute',
        value: features[0] * 100,
        threshold: 80,
      });
    }

    if (features[2] > 0.3) {
      // errorRate
      anomalies.push({
        type: 'error_rate_anomaly',
        score: features[2],
        description: 'High error rate detected',
        feature: 'errorRate',
        value: features[2] * 100,
        threshold: 30,
      });
    }

    if (features[3] > 0.1) {
      // blockRate
      anomalies.push({
        type: 'block_rate_anomaly',
        score: features[3],
        description: 'Actions being blocked frequently',
        feature: 'blockRate',
        value: features[3] * 100,
        threshold: 10,
      });
    }

    if (features[10] > 0.5) {
      // geoSpread
      anomalies.push({
        type: 'geo_anomaly',
        score: features[10],
        description: 'Unusual geographic spread of activity',
        feature: 'geoSpread',
        value: features[10] * 1000,
        threshold: 500,
      });
    }

    if (features[11] > 0.5) {
      // timeSinceLastEvent — 30+ min gap between windows
      anomalies.push({
        type: 'silence_gap_anomaly',
        score: features[11],
        description: 'Large gap between events — possible reporting silence',
        feature: 'timeSinceLastEvent',
        value: features[11] * 60, // minutes
        threshold: 30,
      });
    }

    if (features[13] > 0.5) {
      // latencyDeviation — 500ms+ std dev with no failures suggests selective reporting
      anomalies.push({
        type: 'latency_deviation_anomaly',
        score: features[13],
        description: 'High latency variance without failures — possible selective reporting',
        feature: 'latencyDeviation',
        value: features[13] * 1000, // ms
        threshold: 500,
      });
    }

    return anomalies;
  }

  private getRecommendation(
    riskLevel: 'low' | 'medium' | 'high' | 'critical',
    anomalies: AnomalyDetail[]
  ): 'allow' | 'monitor' | 'stepup' | 'block' {
    switch (riskLevel) {
      case 'critical':
        return 'block';
      case 'high':
        // Check for specific severe anomalies
        const hasSevereAnomaly = anomalies.some(
          (a) =>
            a.type === 'block_rate_anomaly' ||
            (a.type === 'velocity_anomaly' && a.score > 0.9)
        );
        return hasSevereAnomaly ? 'block' : 'stepup';
      case 'medium':
        return 'stepup';
      default:
        return anomalies.length > 0 ? 'monitor' : 'allow';
    }
  }

  // ==========================================================================
  // Utilities
  // ==========================================================================

  private createDefaultResult(agentDid: string): AnomalyDetectionResult {
    return {
      agentDid,
      timestamp: new Date(),
      overallScore: 0,
      modelScores: {
        isolationForest: 0,
        autoencoder: 0,
        lstm: 0,
      },
      riskLevel: 'low',
      anomalies: [],
      recommendation: 'allow',
    };
  }

  private needsRetraining(): boolean {
    if (!this.lastTrainedAt) return true;

    const hoursSinceTrained =
      (Date.now() - this.lastTrainedAt.getTime()) / (1000 * 60 * 60);
    return hoursSinceTrained >= this.config.retrainInterval;
  }

  private async triggerRetraining(agentDid: string): Promise<void> {
    // In production, this would trigger a background job
    console.log(`Retraining triggered for agent ${agentDid}`);
  }

  isModelTrained(): boolean {
    return this.trained;
  }

  getLastTrainedAt(): Date | null {
    return this.lastTrainedAt;
  }

  // ==========================================================================
  // AutoTune Override Support
  // ==========================================================================

  /**
   * Load parameter overrides from Redis (written by autotune-service).
   * Falls back to current config values if no override exists.
   * Redis keys: dat:autotune:override:anomaly:{paramName}
   */
  async loadOverrideConfig(): Promise<void> {
    const OVERRIDE_PREFIX = 'dat:autotune:override:anomaly:';

    try {
      const keys = await this.redis.keys(`${OVERRIDE_PREFIX}*`);
      if (keys.length === 0) return;

      const values = await this.redis.mget(...keys);

      for (let i = 0; i < keys.length; i++) {
        const paramName = keys[i].replace(OVERRIDE_PREFIX, '');
        const rawValue = values[i];
        if (rawValue === null) continue;

        const value = parseFloat(rawValue);
        if (isNaN(value)) continue;

        switch (paramName) {
          case 'isolationForestWeight':
            this.config.isolationForestWeight = value;
            break;
          case 'autoencoderWeight':
            this.config.autoencoderWeight = value;
            break;
          case 'lstmWeight':
            this.config.lstmWeight = value;
            break;
          case 'risk.low':
            this.config.riskThresholds.low = value;
            break;
          case 'risk.medium':
            this.config.riskThresholds.medium = value;
            break;
          case 'risk.high':
            this.config.riskThresholds.high = value;
            break;
          case 'risk.critical':
            this.config.riskThresholds.critical = value;
            break;
          case 'sequenceLength':
            this.config.sequenceLength = Math.round(value);
            break;
          case 'minEventsForTraining':
            this.config.minEventsForTraining = Math.round(value);
            break;
          case 'retrainInterval':
            this.config.retrainInterval = value;
            break;
          default:
            // Unknown parameter — skip
            break;
        }
      }
    } catch (error) {
      // Graceful degradation — continue with current config
      console.error('Failed to load autotune overrides:', error);
    }
  }

  /**
   * Returns the current active configuration (including any overrides).
   * Used by autotune-service GET /api/v1/anomaly/config endpoint.
   */
  getActiveConfig(): PipelineConfig & { overrideCount: number } {
    return {
      ...this.config,
      overrideCount: 0, // Will be populated by the caller after checking Redis
    };
  }

  /**
   * Compute proxy metrics for autotune evaluation.
   * Returns metrics the autotune service uses to judge parameter quality.
   */
  async getProxyMetrics(): Promise<{
    falsePositiveRate: number;
    detectionRate: number;
    alertFatigue: number;
    modelAgreement: number;
    totalDetections: number;
    highCriticalAlerts24h: number;
  }> {
    try {
      // Count high/critical alerts in last 24h
      const alertKeys = await this.redis.keys('dat:anomaly:alert:*');
      let highCriticalAlerts24h = 0;
      let totalDetections = 0;

      const now = Date.now();
      const oneDayAgo = now - 86400000;

      for (const key of alertKeys) {
        const alert = await this.redis.get(key);
        if (!alert) continue;

        try {
          const parsed = JSON.parse(alert) as AnomalyDetectionResult;
          const alertTime = new Date(parsed.timestamp).getTime();
          if (alertTime >= oneDayAgo) {
            highCriticalAlerts24h++;
          }
          totalDetections++;
        } catch {
          // Skip unparseable
        }
      }

      // Collect recent detection results to compute metrics
      const resultKeys = await this.redis.keys('dat:anomaly:result:*');
      let totalResults = 0;
      let lowRiskCount = 0;
      let highTrustFlaggedCount = 0;
      let modelAgreementCount = 0;

      for (const key of resultKeys) {
        const raw = await this.redis.get(key);
        if (!raw) continue;

        try {
          const result = JSON.parse(raw) as AnomalyDetectionResult;
          totalResults++;

          // False positive proxy: count of agents flagged high/critical
          // We can't check trust scores here (different service), so we count overall rates
          if (result.riskLevel === 'low') {
            lowRiskCount++;
          }
          if (result.riskLevel === 'high' || result.riskLevel === 'critical') {
            highTrustFlaggedCount++;
          }

          // Model agreement: all 3 models agree on direction (all > 0.5 or all <= 0.5)
          const { isolationForest, autoencoder, lstm } = result.modelScores;
          const ifHigh = isolationForest > 0.5;
          const aeHigh = autoencoder > 0.5;
          const lstmHigh = lstm > 0.5;
          if ((ifHigh && aeHigh && lstmHigh) || (!ifHigh && !aeHigh && !lstmHigh)) {
            modelAgreementCount++;
          }
        } catch {
          // Skip
        }
      }

      // Compute rates
      const falsePositiveRate = totalResults > 0
        ? highTrustFlaggedCount / totalResults
        : 0;

      const detectionRate = totalDetections > 0
        ? Math.min(1.0, highCriticalAlerts24h / Math.max(1, totalDetections * 0.1))
        : 0;

      const alertFatigue = highCriticalAlerts24h; // Raw count — target < 20

      const modelAgreement = totalResults > 0
        ? modelAgreementCount / totalResults
        : 1.0; // Default to perfect agreement when no data

      return {
        falsePositiveRate,
        detectionRate,
        alertFatigue,
        modelAgreement,
        totalDetections,
        highCriticalAlerts24h,
      };
    } catch (error) {
      console.error('Failed to compute proxy metrics:', error);
      return {
        falsePositiveRate: 0,
        detectionRate: 0,
        alertFatigue: 0,
        modelAgreement: 1.0,
        totalDetections: 0,
        highCriticalAlerts24h: 0,
      };
    }
  }
}
