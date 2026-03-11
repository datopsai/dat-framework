# ML Anomaly Detection System

**Version:** 1.0.0 | **Service:** anomaly-detection-service (port 3008)

## Overview

The DAT platform includes a real-time ML anomaly detection system that monitors agent behavior and flags suspicious patterns. It uses an **ensemble of three models** implemented in TypeScript — no external ML libraries or GPU required.

The system collects events from agent activity (chatbot interactions, API calls, verifications), buffers them in Redis, trains models on accumulated data, and provides real-time anomaly scoring.

## Architecture

```
Agent Activity (chatbot, API calls, verifications)
       │
       ▼
  POST /api/v1/webhook/events
       │
       ▼
  Redis Buffer (dat:anomaly:events_buffer)
       │                    │
       ▼                    ▼
  Real-time Detection    Auto-Training (when buffer ≥ 100 events)
       │                    │
       ▼                    ▼
  Ensemble Scoring       Model Cache (Redis)
       │
       ▼
  Risk Level: low | medium | high | critical
```

## The Three Models

### 1. Isolation Forest (Point Anomaly Detection)

**Purpose:** Detects individual events that are statistical outliers.

**How it works:** Builds 100 random binary trees. Each tree randomly selects a feature and split point to partition data. Anomalies — being rare and different — get isolated in fewer splits than normal points. The anomaly score is the average path length across all trees, normalized against the expected path length.

**Configuration:**
- Trees: 100
- Sample size per tree: 256
- Max depth: 8 (ceil(log₂(256)))
- Features: 10 per event

**Strengths:** Very fast training and inference. O(n × trees × log(sample_size)) training complexity. Handles high-dimensional data well.

### 2. Autoencoder (Pattern Anomaly Detection)

**Purpose:** Detects events that don't fit learned behavior patterns.

**How it works:** A neural network that compresses input features into a small bottleneck (10 → 8 → 4 → 2 → 4 → 8 → 10) then reconstructs the original input. Normal events reconstruct accurately; anomalous events have high reconstruction error because the network hasn't seen similar patterns during training.

**Configuration:**
- Input dimension: 10 features
- Encoder layers: [8, 4, 2] (bottleneck = 2)
- Decoder layers: [4, 8, 10] (mirror)
- Epochs: 100
- Batch size: 32
- Learning rate: 0.001
- Activation: ReLU (hidden), Sigmoid (output)

**Strengths:** Captures complex non-linear patterns. Good at detecting subtle behavioral shifts.

### 3. LSTM Predictor (Sequence Anomaly Detection)

**Purpose:** Detects temporal anomalies — suspicious sequences of events over time.

**How it works:** A recurrent neural network that learns the typical sequence of agent actions. Given a history of 10 events, it predicts what the next event should look like. If the actual event deviates significantly from the prediction, it's flagged as anomalous.

**Configuration:**
- Sequence length: 10 events
- Hidden size: 32 neurons
- Epochs: 50
- Learning rate: 0.01
- Gates: Forget, Input, Cell, Output (standard LSTM cell)

**Strengths:** Captures time-dependent patterns (e.g., an agent that normally calls APIs in order A→B→C suddenly does C→A→B).

## Feature Extraction

Each agent event is transformed into a 10-dimensional feature vector:

| # | Feature | Description |
|---|---------|-------------|
| 1 | Actions per minute | Event frequency in 60-second window |
| 2 | Avg response time | Mean response time (ms) |
| 3 | Error rate | Fraction of failed/blocked events |
| 4 | Unique actions | Distinct action types in window |
| 5 | Unique targets | Distinct target resources |
| 6 | Transaction amount | Average transaction value |
| 7 | Hour of day | 0-23, normalized |
| 8 | Day of week | 0-6, normalized |
| 9 | Geo distance | Max geographic distance between events |
| 10 | Session duration | Time span of events in window |

Events are grouped into 60-second windows before feature extraction.

## Ensemble Scoring

All three models contribute to the final risk assessment:

```
Final Score = (IF_weight × IF_score) + (AE_weight × AE_score) + (LSTM_weight × LSTM_score)
```

Default weights: Isolation Forest 40%, Autoencoder 35%, LSTM 25%

**Risk Levels:**
| Score Range | Risk Level | Action |
|---|---|---|
| 0.0 – 0.3 | Low | No action |
| 0.3 – 0.6 | Medium | Log for review |
| 0.6 – 0.8 | High | Report violation to reputation service |
| 0.8 – 1.0 | Critical | Report fraud to reputation service |

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Service health, model status, buffer count |
| POST | `/api/v1/detect` | Run anomaly detection on agent events |
| POST | `/api/v1/train/auto` | Trigger model training (requires 100+ events) |
| POST | `/api/v1/evaluate` | Quick risk evaluation without full detection |
| GET | `/api/v1/alerts` | Recent high-risk alerts |
| POST | `/api/v1/webhook/events` | Receive events from other services |
| POST | `/api/v1/generate-sample-events` | Generate test events (dev only) |

## Event Flow

**Event Sources → Anomaly Detection:**

| Source | Route | Status |
|---|---|---|
| Chatbot Service | POST /api/v1/webhook/events | Active — sends events on each chat response |
| Monitoring Service | (not connected) | Events stored locally, not forwarded |
| Dashboard "Run Detection" | POST /api/v1/detect | Manual trigger with synthetic events |

## Training Requirements

| Parameter | Value |
|---|---|
| Minimum events to train | 100 (configurable via `AUTO_TRAIN_MIN_EVENTS`) |
| Auto-train check interval | Every 5 minutes |
| Retrain interval | Every 24 hours (if new data available) |
| Buffer max size | 10,000 events (Redis LTRIM) |
| Model cache | Redis (JSON serialized) |

## Current Scalability Profile

### What Works Well (Current Scale: <10K agents)

| Aspect | Performance |
|---|---|
| **Inference speed** | ~7 ms per event (all 3 models combined) |
| **Isolation Forest training** | 2-5 seconds for 10K events |
| **Memory (inference)** | ~25 MB for all 3 trained models |
| **Redis buffer** | 10K events ≈ 5-10 MB |
| **Model serialization** | ~1-5 MB per model in Redis |

### Scalability Limits

The models are implemented as **synchronous JavaScript** running on Node.js single-threaded event loop. This creates hard limits:

| Scale | IF Training | AE Training | LSTM Training | Verdict |
|---|---|---|---|---|
| 100 events | 10-50 ms | ~500 ms | ~2.5 s | Works |
| 1K events | 50-200 ms | 5-10 s | ~25 s | Works |
| 10K events | 200-800 ms | 50-100 s | ~4 min | Marginal (blocks event loop) |
| 100K events | 1-2 s | 8-15 min | ~42 min | Fails (HTTP timeouts) |
| 1M events | 2-5 s | 100-200 min | ~7 hours | Not viable |
| 2M events | 5-10 s | 200-400 min | ~14 hours | Not viable |

**Key Bottleneck:** The Autoencoder (100 epochs) and LSTM (50 epochs) training is synchronous — it blocks the entire HTTP server during training.

### Why 1-2M Agents Won't Work (Current Architecture)

1. **Event Loop Blocking** — Training runs synchronously on Node.js main thread. At 100K+ events, training takes minutes to hours, during which all HTTP requests time out.

2. **Global Model, Not Per-Agent** — One model serves all agents. With 2M agents having diverse behaviors, a single model can't learn meaningful per-agent baselines.

3. **Buffer Overflow** — The 10K event buffer fills in seconds at high volume. At 231 events/sec (2M agents × 10 events/day), 99.99% of events are silently dropped.

4. **Memory** — Training loads all events into memory simultaneously. At 1M events × 10 features × 8 bytes × 3 copies (normalization, gradients) = ~240 MB per model.

5. **No Horizontal Scaling** — Single anomaly-detection instance handles all agents.

## Scaling Roadmap (Future)

To support 1-2M agents, the following architectural changes would be needed:

### Phase 1: Quick Wins (10K → 100K agents)
- **Worker threads** for training (prevent event loop blocking)
- **Reduce epochs**: Autoencoder 100 → 20, LSTM 50 → 15
- **Increase buffer** to 100K events
- **Streaming mini-batch training** (don't load all data at once)

### Phase 2: Horizontal Scale (100K → 500K agents)
- **Agent sharding** — partition agents across multiple anomaly-detection instances by DID hash
- **Per-agent-group models** — cluster similar agents, train one model per cluster
- **Decouple training from inference** — separate worker processes for training, main process only serves inference
- **Replace Redis buffer** with a message queue (Kafka/NATS) for event streaming

### Phase 3: Production Scale (500K → 2M+ agents)
- **TensorFlow.js with WASM/GPU backend** or **ONNX Runtime** for native-speed training
- **Per-agent lightweight profiles** — store statistical baselines per agent (mean, stddev, percentiles) instead of full neural networks
- **Federated model architecture** — global model + per-agent fine-tuning layer
- **Auto-scaling** — Kubernetes HPA based on event throughput and training queue depth
- **Feature store** — pre-compute and cache features in Redis/TimescaleDB instead of extracting on-the-fly

## File Reference

| File | Description |
|---|---|
| `src/services/anomaly-detection/src/index.ts` | Express app, API routes, Redis buffer, auto-training |
| `src/services/anomaly-detection/src/models/isolationForest.ts` | Isolation Forest implementation |
| `src/services/anomaly-detection/src/models/autoencoder.ts` | Autoencoder neural network |
| `src/services/anomaly-detection/src/models/lstmPredictor.ts` | LSTM sequence predictor |
| `src/services/anomaly-detection/src/pipelines/anomalyPipeline.ts` | Ensemble pipeline (train, detect, combine scores) |

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | 3008 | Service port |
| `REDIS_URL` | redis://localhost:6379 | Redis connection |
| `AUTO_TRAIN_MIN_EVENTS` | 100 | Minimum events before training |
| `AUTO_TRAIN_CHECK_INTERVAL` | 300000 (5 min) | How often to check for auto-training |
| `AUTO_RETRAIN_INTERVAL` | 86400000 (24 h) | Minimum time between retrainings |

## Summary

The current ML system is a **fully functional prototype** that demonstrates real anomaly detection with real algorithms — not mocks. It works well for the current scale (<10K agents) and demo purposes.

For production at 1-2M agents, it needs architectural upgrades (worker threads, sharding, streaming training) but the **core algorithms and feature extraction are sound** and would carry forward into a production implementation. The Isolation Forest in particular scales well even at millions of events.
