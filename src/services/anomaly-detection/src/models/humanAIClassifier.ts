// ============================================================================
// DAT Human vs AI Activity Classifier
// ML model to detect whether activity is from a human or AI agent
// ============================================================================

// ============================================================================
// Types
// ============================================================================

export interface ActivityFeatures {
  // Timing patterns
  avgTimeBetweenActions: number;      // Humans: variable, AI: consistent
  timingVariance: number;              // Humans: high variance, AI: low variance
  burstiness: number;                  // Humans: bursty, AI: steady

  // Action patterns
  actionsPerMinute: number;            // AI typically faster
  sequenceRepetition: number;          // AI may repeat patterns exactly
  actionDiversity: number;             // Humans more varied

  // Error patterns
  errorRate: number;                   // Humans make more random errors
  errorRecoveryTime: number;           // AI recovers faster
  typoPatterns: number;                // Humans have typos, AI doesn't

  // Session patterns
  sessionLength: number;               // AI can run longer without breaks
  breakFrequency: number;              // Humans need breaks
  activeHoursSpread: number;           // Humans have circadian patterns

  // Response patterns
  avgResponseTime: number;             // AI typically faster/consistent
  responseTimeVariance: number;        // Humans: high, AI: low

  // Navigation patterns
  linearNavigation: number;            // AI more linear, humans explore
  backtrackFrequency: number;          // Humans backtrack more

  // Input patterns
  inputSpeed: number;                  // Characters/words per minute
  inputSpeedVariance: number;          // Humans vary, AI consistent
  pausePatterns: number;               // Humans pause to think
}

export interface ClassificationResult {
  prediction: 'human' | 'ai' | 'uncertain';
  confidence: number;                   // 0-1
  humanProbability: number;             // 0-1
  aiProbability: number;                // 0-1
  features: Partial<ActivityFeatures>;
  signals: ClassificationSignal[];
}

export interface ClassificationSignal {
  feature: string;
  value: number;
  indicator: 'human' | 'ai';
  strength: 'weak' | 'moderate' | 'strong';
  description: string;
}

interface ClassifierConfig {
  humanThreshold: number;       // Above this = human
  aiThreshold: number;          // Below this = AI
  featureWeights: Record<string, number>;
}

// ============================================================================
// Human vs AI Classifier
// ============================================================================

export class HumanAIClassifier {
  private config: ClassifierConfig;
  private trained: boolean = false;
  private featureMeans: Record<string, number> = {};
  private featureStds: Record<string, number> = {};
  private humanProfiles: number[][] = [];
  private aiProfiles: number[][] = [];

  constructor(config: Partial<ClassifierConfig> = {}) {
    this.config = {
      humanThreshold: 0.6,
      aiThreshold: 0.4,
      featureWeights: config.featureWeights || this.getDefaultWeights(),
    };
  }

  private getDefaultWeights(): Record<string, number> {
    return {
      timingVariance: 0.15,
      responseTimeVariance: 0.12,
      inputSpeedVariance: 0.12,
      burstiness: 0.10,
      sequenceRepetition: 0.10,
      breakFrequency: 0.08,
      errorRate: 0.08,
      backtrackFrequency: 0.07,
      pausePatterns: 0.07,
      activeHoursSpread: 0.06,
      actionDiversity: 0.05,
    };
  }

  // ==========================================================================
  // Feature Extraction
  // ==========================================================================

  extractFeatures(events: ActivityEvent[]): ActivityFeatures {
    if (events.length < 2) {
      return this.getEmptyFeatures();
    }

    // Sort by timestamp
    const sorted = [...events].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );

    // Calculate time deltas
    const timeDeltas: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const delta = new Date(sorted[i].timestamp).getTime() -
                   new Date(sorted[i-1].timestamp).getTime();
      timeDeltas.push(delta);
    }

    // Timing features
    const avgTimeBetweenActions = this.mean(timeDeltas);
    const timingVariance = this.variance(timeDeltas) / (avgTimeBetweenActions || 1);
    const burstiness = this.calculateBurstiness(timeDeltas);

    // Action features
    const actionsPerMinute = this.calculateActionsPerMinute(sorted);
    const sequenceRepetition = this.calculateSequenceRepetition(sorted);
    const actionDiversity = this.calculateActionDiversity(sorted);

    // Error features
    const errorRate = sorted.filter(e => e.status === 'failure').length / sorted.length;
    const errorRecoveryTime = this.calculateErrorRecoveryTime(sorted);
    const typoPatterns = events.some(e => e.hasTypo) ? 1 : 0;

    // Session features
    const sessionLength = this.calculateSessionLength(sorted);
    const breakFrequency = this.calculateBreakFrequency(timeDeltas);
    const activeHoursSpread = this.calculateActiveHoursSpread(sorted);

    // Response features
    const responseTimes = sorted.filter(e => e.responseTime).map(e => e.responseTime!);
    const avgResponseTime = this.mean(responseTimes) || 0;
    const responseTimeVariance = responseTimes.length > 1
      ? this.variance(responseTimes) / (avgResponseTime || 1)
      : 0;

    // Navigation features
    const linearNavigation = this.calculateLinearNavigation(sorted);
    const backtrackFrequency = this.calculateBacktrackFrequency(sorted);

    // Input features
    const inputSpeed = this.calculateInputSpeed(sorted);
    const inputSpeedVariance = this.calculateInputSpeedVariance(sorted);
    const pausePatterns = this.calculatePausePatterns(timeDeltas);

    return {
      avgTimeBetweenActions,
      timingVariance,
      burstiness,
      actionsPerMinute,
      sequenceRepetition,
      actionDiversity,
      errorRate,
      errorRecoveryTime,
      typoPatterns,
      sessionLength,
      breakFrequency,
      activeHoursSpread,
      avgResponseTime,
      responseTimeVariance,
      linearNavigation,
      backtrackFrequency,
      inputSpeed,
      inputSpeedVariance,
      pausePatterns,
    };
  }

  private getEmptyFeatures(): ActivityFeatures {
    return {
      avgTimeBetweenActions: 0,
      timingVariance: 0,
      burstiness: 0,
      actionsPerMinute: 0,
      sequenceRepetition: 0,
      actionDiversity: 0,
      errorRate: 0,
      errorRecoveryTime: 0,
      typoPatterns: 0,
      sessionLength: 0,
      breakFrequency: 0,
      activeHoursSpread: 0,
      avgResponseTime: 0,
      responseTimeVariance: 0,
      linearNavigation: 0,
      backtrackFrequency: 0,
      inputSpeed: 0,
      inputSpeedVariance: 0,
      pausePatterns: 0,
    };
  }

  // ==========================================================================
  // Feature Calculation Helpers
  // ==========================================================================

  private calculateBurstiness(timeDeltas: number[]): number {
    if (timeDeltas.length < 2) return 0;

    // Burstiness = (std - mean) / (std + mean)
    const mean = this.mean(timeDeltas);
    const std = Math.sqrt(this.variance(timeDeltas));

    if (std + mean === 0) return 0;
    return (std - mean) / (std + mean);
  }

  private calculateActionsPerMinute(events: ActivityEvent[]): number {
    if (events.length < 2) return 0;

    const start = new Date(events[0].timestamp).getTime();
    const end = new Date(events[events.length - 1].timestamp).getTime();
    const minutes = (end - start) / 60000;

    return minutes > 0 ? events.length / minutes : 0;
  }

  private calculateSequenceRepetition(events: ActivityEvent[]): number {
    if (events.length < 4) return 0;

    // Look for repeated action sequences
    const actionSeq = events.map(e => e.actionName).join(',');
    const patterns = new Map<string, number>();

    // Check for 2-3 action patterns
    for (let len = 2; len <= 3; len++) {
      for (let i = 0; i <= events.length - len; i++) {
        const pattern = events.slice(i, i + len).map(e => e.actionName).join(',');
        patterns.set(pattern, (patterns.get(pattern) || 0) + 1);
      }
    }

    // Count patterns that repeat
    let repeats = 0;
    patterns.forEach(count => {
      if (count > 1) repeats += count - 1;
    });

    return Math.min(1, repeats / events.length);
  }

  private calculateActionDiversity(events: ActivityEvent[]): number {
    const uniqueActions = new Set(events.map(e => e.actionName)).size;
    return uniqueActions / Math.max(1, events.length);
  }

  private calculateErrorRecoveryTime(events: ActivityEvent[]): number {
    const recoveryTimes: number[] = [];

    for (let i = 0; i < events.length - 1; i++) {
      if (events[i].status === 'failure' && events[i + 1].status === 'success') {
        const recovery = new Date(events[i + 1].timestamp).getTime() -
                        new Date(events[i].timestamp).getTime();
        recoveryTimes.push(recovery);
      }
    }

    return recoveryTimes.length > 0 ? this.mean(recoveryTimes) : 0;
  }

  private calculateSessionLength(events: ActivityEvent[]): number {
    if (events.length < 2) return 0;

    const start = new Date(events[0].timestamp).getTime();
    const end = new Date(events[events.length - 1].timestamp).getTime();

    return (end - start) / 60000; // in minutes
  }

  private calculateBreakFrequency(timeDeltas: number[]): number {
    if (timeDeltas.length === 0) return 0;

    // Count gaps > 5 minutes as breaks
    const breakThreshold = 5 * 60 * 1000;
    const breaks = timeDeltas.filter(d => d > breakThreshold).length;

    return breaks / timeDeltas.length;
  }

  private calculateActiveHoursSpread(events: ActivityEvent[]): number {
    const hours = new Set(events.map(e => new Date(e.timestamp).getHours()));
    return hours.size / 24;
  }

  private calculateLinearNavigation(events: ActivityEvent[]): number {
    if (events.length < 3) return 0;

    // Check if targets follow a predictable sequence
    let linearMoves = 0;

    for (let i = 2; i < events.length; i++) {
      const prevTarget = events[i - 1].target;
      const currTarget = events[i].target;
      const prevPrevTarget = events[i - 2].target;

      // If current target is "next" in sequence (simple heuristic)
      if (prevTarget && currTarget && prevTarget !== currTarget &&
          currTarget !== prevPrevTarget) {
        linearMoves++;
      }
    }

    return linearMoves / (events.length - 2);
  }

  private calculateBacktrackFrequency(events: ActivityEvent[]): number {
    if (events.length < 3) return 0;

    let backtracks = 0;
    const recentTargets: string[] = [];

    for (const event of events) {
      if (event.target) {
        if (recentTargets.slice(0, -1).includes(event.target)) {
          backtracks++;
        }
        recentTargets.push(event.target);
        if (recentTargets.length > 5) recentTargets.shift();
      }
    }

    return backtracks / events.length;
  }

  private calculateInputSpeed(events: ActivityEvent[]): number {
    const inputEvents = events.filter(e => e.inputLength && e.inputDuration);
    if (inputEvents.length === 0) return 0;

    const speeds = inputEvents.map(e =>
      (e.inputLength! / (e.inputDuration! / 1000)) // chars per second
    );

    return this.mean(speeds);
  }

  private calculateInputSpeedVariance(events: ActivityEvent[]): number {
    const inputEvents = events.filter(e => e.inputLength && e.inputDuration);
    if (inputEvents.length < 2) return 0;

    const speeds = inputEvents.map(e =>
      e.inputLength! / (e.inputDuration! / 1000)
    );

    const mean = this.mean(speeds);
    return mean > 0 ? this.variance(speeds) / mean : 0;
  }

  private calculatePausePatterns(timeDeltas: number[]): number {
    if (timeDeltas.length < 5) return 0;

    // Look for "thinking pauses" - moderate delays (2-10 seconds)
    const thinkingPauses = timeDeltas.filter(d => d >= 2000 && d <= 10000);
    return thinkingPauses.length / timeDeltas.length;
  }

  // ==========================================================================
  // Classification
  // ==========================================================================

  classify(events: ActivityEvent[]): ClassificationResult {
    const features = this.extractFeatures(events);
    const signals = this.analyzeSignals(features);

    // Calculate weighted score
    let humanScore = 0;
    let totalWeight = 0;

    for (const signal of signals) {
      const weight = this.config.featureWeights[signal.feature] || 0.05;
      const strengthMultiplier = signal.strength === 'strong' ? 1.0 :
                                signal.strength === 'moderate' ? 0.7 : 0.4;

      if (signal.indicator === 'human') {
        humanScore += weight * strengthMultiplier;
      } else {
        humanScore -= weight * strengthMultiplier;
      }
      totalWeight += weight;
    }

    // Normalize to 0-1
    const humanProbability = Math.max(0, Math.min(1, 0.5 + humanScore / 2));
    const aiProbability = 1 - humanProbability;

    // Determine prediction
    let prediction: 'human' | 'ai' | 'uncertain';
    let confidence: number;

    if (humanProbability >= this.config.humanThreshold) {
      prediction = 'human';
      confidence = humanProbability;
    } else if (humanProbability <= this.config.aiThreshold) {
      prediction = 'ai';
      confidence = aiProbability;
    } else {
      prediction = 'uncertain';
      confidence = 1 - Math.abs(humanProbability - 0.5) * 2;
    }

    return {
      prediction,
      confidence,
      humanProbability,
      aiProbability,
      features,
      signals,
    };
  }

  private analyzeSignals(features: ActivityFeatures): ClassificationSignal[] {
    const signals: ClassificationSignal[] = [];

    // Timing variance - high variance suggests human
    if (features.timingVariance > 2) {
      signals.push({
        feature: 'timingVariance',
        value: features.timingVariance,
        indicator: 'human',
        strength: features.timingVariance > 5 ? 'strong' : 'moderate',
        description: 'High timing variance suggests human behavior',
      });
    } else if (features.timingVariance < 0.5) {
      signals.push({
        feature: 'timingVariance',
        value: features.timingVariance,
        indicator: 'ai',
        strength: features.timingVariance < 0.2 ? 'strong' : 'moderate',
        description: 'Consistent timing suggests automated behavior',
      });
    }

    // Response time variance
    if (features.responseTimeVariance > 1) {
      signals.push({
        feature: 'responseTimeVariance',
        value: features.responseTimeVariance,
        indicator: 'human',
        strength: features.responseTimeVariance > 3 ? 'strong' : 'moderate',
        description: 'Variable response times suggest human interaction',
      });
    } else if (features.responseTimeVariance < 0.3) {
      signals.push({
        feature: 'responseTimeVariance',
        value: features.responseTimeVariance,
        indicator: 'ai',
        strength: features.responseTimeVariance < 0.1 ? 'strong' : 'moderate',
        description: 'Consistent response times suggest automation',
      });
    }

    // Burstiness - humans are bursty
    if (features.burstiness > 0.3) {
      signals.push({
        feature: 'burstiness',
        value: features.burstiness,
        indicator: 'human',
        strength: features.burstiness > 0.6 ? 'strong' : 'moderate',
        description: 'Bursty activity pattern suggests human behavior',
      });
    } else if (features.burstiness < -0.2) {
      signals.push({
        feature: 'burstiness',
        value: features.burstiness,
        indicator: 'ai',
        strength: features.burstiness < -0.5 ? 'strong' : 'moderate',
        description: 'Steady activity pattern suggests automation',
      });
    }

    // Sequence repetition - high repetition suggests AI
    if (features.sequenceRepetition > 0.3) {
      signals.push({
        feature: 'sequenceRepetition',
        value: features.sequenceRepetition,
        indicator: 'ai',
        strength: features.sequenceRepetition > 0.5 ? 'strong' : 'moderate',
        description: 'Repeated action sequences suggest automation',
      });
    }

    // Break frequency - humans take breaks
    if (features.breakFrequency > 0.1) {
      signals.push({
        feature: 'breakFrequency',
        value: features.breakFrequency,
        indicator: 'human',
        strength: features.breakFrequency > 0.2 ? 'strong' : 'moderate',
        description: 'Taking breaks suggests human behavior',
      });
    } else if (features.sessionLength > 60 && features.breakFrequency < 0.05) {
      signals.push({
        feature: 'breakFrequency',
        value: features.breakFrequency,
        indicator: 'ai',
        strength: 'moderate',
        description: 'Long session without breaks suggests automation',
      });
    }

    // Pause patterns - humans pause to think
    if (features.pausePatterns > 0.15) {
      signals.push({
        feature: 'pausePatterns',
        value: features.pausePatterns,
        indicator: 'human',
        strength: features.pausePatterns > 0.25 ? 'strong' : 'moderate',
        description: 'Thinking pauses suggest human behavior',
      });
    }

    // Backtrack frequency - humans backtrack more
    if (features.backtrackFrequency > 0.1) {
      signals.push({
        feature: 'backtrackFrequency',
        value: features.backtrackFrequency,
        indicator: 'human',
        strength: features.backtrackFrequency > 0.2 ? 'strong' : 'moderate',
        description: 'Backtracking suggests human exploration',
      });
    }

    // Active hours spread
    if (features.activeHoursSpread < 0.3) {
      signals.push({
        feature: 'activeHoursSpread',
        value: features.activeHoursSpread,
        indicator: 'human',
        strength: 'weak',
        description: 'Activity concentrated in specific hours (circadian pattern)',
      });
    } else if (features.activeHoursSpread > 0.7) {
      signals.push({
        feature: 'activeHoursSpread',
        value: features.activeHoursSpread,
        indicator: 'ai',
        strength: 'moderate',
        description: 'Activity spread across all hours suggests automation',
      });
    }

    // Input speed variance
    if (features.inputSpeedVariance > 0.5) {
      signals.push({
        feature: 'inputSpeedVariance',
        value: features.inputSpeedVariance,
        indicator: 'human',
        strength: features.inputSpeedVariance > 1 ? 'strong' : 'moderate',
        description: 'Variable input speed suggests human typing',
      });
    } else if (features.inputSpeedVariance < 0.1 && features.inputSpeed > 0) {
      signals.push({
        feature: 'inputSpeedVariance',
        value: features.inputSpeedVariance,
        indicator: 'ai',
        strength: 'strong',
        description: 'Consistent input speed suggests automated input',
      });
    }

    // Typo patterns - only humans make typos
    if (features.typoPatterns > 0) {
      signals.push({
        feature: 'typoPatterns',
        value: features.typoPatterns,
        indicator: 'human',
        strength: 'strong',
        description: 'Typos detected - strong indicator of human activity',
      });
    }

    // Actions per minute - very high suggests AI
    if (features.actionsPerMinute > 60) {
      signals.push({
        feature: 'actionsPerMinute',
        value: features.actionsPerMinute,
        indicator: 'ai',
        strength: features.actionsPerMinute > 100 ? 'strong' : 'moderate',
        description: 'Very high action rate suggests automation',
      });
    }

    return signals;
  }

  // ==========================================================================
  // Training (for supervised learning enhancement)
  // ==========================================================================

  trainWithLabels(
    humanEvents: ActivityEvent[][],
    aiEvents: ActivityEvent[][]
  ): void {
    this.humanProfiles = humanEvents.map(events =>
      Object.values(this.extractFeatures(events))
    );
    this.aiProfiles = aiEvents.map(events =>
      Object.values(this.extractFeatures(events))
    );

    // Calculate feature statistics
    const allFeatures = [...this.humanProfiles, ...this.aiProfiles];
    const numFeatures = allFeatures[0]?.length || 0;

    for (let i = 0; i < numFeatures; i++) {
      const values = allFeatures.map(f => f[i]);
      const featureName = Object.keys(this.getEmptyFeatures())[i];
      this.featureMeans[featureName] = this.mean(values);
      this.featureStds[featureName] = Math.sqrt(this.variance(values));
    }

    this.trained = true;
  }

  // ==========================================================================
  // Utilities
  // ==========================================================================

  private mean(arr: number[]): number {
    if (arr.length === 0) return 0;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
  }

  private variance(arr: number[]): number {
    if (arr.length < 2) return 0;
    const m = this.mean(arr);
    return arr.reduce((sum, val) => sum + Math.pow(val - m, 2), 0) / arr.length;
  }

  // ==========================================================================
  // Serialization
  // ==========================================================================

  toJSON(): string {
    return JSON.stringify({
      config: this.config,
      trained: this.trained,
      featureMeans: this.featureMeans,
      featureStds: this.featureStds,
    });
  }

  static fromJSON(json: string): HumanAIClassifier {
    const data = JSON.parse(json);
    const classifier = new HumanAIClassifier(data.config);
    classifier.trained = data.trained;
    classifier.featureMeans = data.featureMeans;
    classifier.featureStds = data.featureStds;
    return classifier;
  }
}

// ============================================================================
// Activity Event Type
// ============================================================================

export interface ActivityEvent {
  eventId: string;
  timestamp: Date | string;
  actionType: string;
  actionName: string;
  target?: string;
  status: 'success' | 'failure' | 'blocked';
  responseTime?: number;
  inputLength?: number;      // For text input events
  inputDuration?: number;    // Time taken for input (ms)
  hasTypo?: boolean;         // Did the input contain corrections
  metadata?: Record<string, any>;
}
