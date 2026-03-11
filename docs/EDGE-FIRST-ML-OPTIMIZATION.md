# Edge-First ML Pipeline Optimization Strategy

**Author:** DAT Engineering Team
**Created:** February 4, 2026
**Status:** Planned
**Priority:** High (Critical for Production Scaling)

---

## Executive Summary

The most significant "hidden" cost in the DAT Platform is the ML Pipeline. While the current anomaly detection implementation is functionally complete, running ML-driven inference in real-time on every API request will drive up compute costs significantly at scale.

This document outlines a tiered evaluation architecture that moves OPA policy evaluation to the edge, reserving expensive ML inference for only flagged requests and high-risk operations.

**Target Outcome:** 10x cost reduction at scale while maintaining security posture.

---

## The Problem: ML Inference on Every Request

### Current Architecture (Expensive)

```
┌─────────────┐     ┌──────────────┐     ┌─────────────────┐     ┌────────────┐
│   Request   │────▶│  OPA Policy  │────▶│  ML Inference   │────▶│  Decision  │
│             │     │  (Fast ~5ms) │     │  (Slow ~50-200ms)│     │            │
└─────────────┘     └──────────────┘     └─────────────────┘     └────────────┘
                                                 │
                                         💰 Expensive at scale
                                         ⏱️  Adds latency
                                         🔥 GPU/CPU intensive
```

### Cost Analysis at Scale

| Scale | Requests/sec | ML Inference Cost | Latency Impact | Monthly Compute |
|-------|--------------|-------------------|----------------|-----------------|
| Dev | 10 | Negligible | +50-200ms | ~$50 |
| Startup | 100 | Moderate | +50-200ms | ~$500 |
| Growth | 1,000 | Significant | +50-200ms | ~$2,000 |
| Enterprise | 10,000 | **Critical** | +50-200ms | **$3,000-5,000** |
| Scale | 100,000 | Prohibitive | +50-200ms | **$30,000-50,000** |

### The Hidden Costs

1. **Compute Resources**
   - ML inference requires GPU instances or high-CPU machines
   - Each request triggers full feature extraction + model ensemble
   - 3-model ensemble (Isolation Forest + Autoencoder + LSTM) = 3x inference cost

2. **Latency Penalty**
   - 50-200ms added to every request
   - Compounds in multi-agent workflows (Agent A → Agent B → Agent C)
   - Poor user experience for real-time applications

3. **Scaling Challenges**
   - Linear cost growth with traffic
   - Requires ML serving infrastructure (TensorFlow Serving, TorchServe, etc.)
   - Cold start issues with serverless ML

---

## The Solution: Tiered Evaluation Architecture

### Optimized Architecture

```
                                    ┌─────────────────────────────┐
                                    │      EDGE LAYER             │
┌─────────────┐     ┌──────────────┐│  (Cloudflare Workers/       │
│   Request   │────▶│  OPA @ Edge  ││   Lambda@Edge)              │
│             │     │              ││                             │
└─────────────┘     └──────┬───────┘│  • 95% of requests handled  │
                           │        │  • <5ms latency             │
                           │        │  • $0.0001 per request      │
                           │        └─────────────────────────────┘
                           │
            ┌──────────────┴──────────────┐
            │                             │
            ▼                             ▼
    ┌───────────────┐            ┌────────────────┐
    │ ALLOW (Fast)  │            │ FLAG for ML    │
    │ Trust > 80%   │            │ Trust 40-80%   │
    │ Known Agent   │            │ New Agent      │
    │ Normal Pattern│            │ Unusual Pattern│
    └───────────────┘            └───────┬────────┘
                                         │
                                         ▼
                              ┌─────────────────────┐
                              │   ML INFERENCE      │
                              │   (Background)      │
                              │                     │
                              │  • 5% of requests   │
                              │  • Async when safe  │
                              │  • Batch processing │
                              └─────────────────────┘
```

### Three-Tier Evaluation Model

#### Tier 1: Edge OPA (Handle 95% of Traffic)

**Location:** Cloudflare Workers / AWS Lambda@Edge / Fastly Compute@Edge

**Latency:** <5ms

**Cost:** ~$0.0001 per request

**Handles:**
- High-trust verified agents (trust score ≥ 80%)
- Known agents with normal velocity patterns
- Read-only operations
- Low-risk actions (search, browse, read)

```rego
# Edge Policy - Fast Path (No ML Required)
package dat.edge

import future.keywords.if
import future.keywords.in

default decision := "allow"

# Immediate allow for high-trust, known agents
decision := "allow" if {
    input.agent.trust_score >= 80
    input.agent.verification_status == "verified"
    is_normal_velocity(input.agent.did)
}

# Immediate deny for blacklisted/killed agents
decision := "deny" if {
    input.agent.status == "killed"
}

decision := "deny" if {
    input.agent.did in data.blacklist
}

# Flag for ML review - don't block, but log
decision := "allow_with_review" if {
    input.agent.trust_score >= 40
    input.agent.trust_score < 80
}

# Block and require ML for low-trust or suspicious
decision := "require_ml" if {
    input.agent.trust_score < 40
}

decision := "require_ml" if {
    is_high_risk_action(input.action)
    input.agent.trust_score < 90
}

# Helper: Check if velocity is within normal range
is_normal_velocity(agent_did) if {
    velocity := data.velocity_cache[agent_did]
    velocity.requests_per_minute <= velocity.baseline * 2
}

# Helper: High-risk actions always need extra scrutiny
is_high_risk_action(action) if {
    high_risk := {"payment", "delete", "transfer", "admin", "export_data"}
    action.type in high_risk
}

is_high_risk_action(action) if {
    action.amount > 10000
}
```

#### Tier 2: Async ML Pipeline (Background Processing)

**Location:** Central ML cluster / Batch processing

**Latency:** N/A (async)

**Cost:** ~$0.001 per request (batched)

**Handles:**
- Flagged requests from Tier 1
- Trust score updates
- Behavioral baseline recalculation
- Anomaly pattern detection (non-blocking)

```typescript
// Async ML Processing Service
interface FlaggedRequest {
  requestId: string;
  agentDid: string;
  action: Action;
  context: Context;
  flagReason: 'medium_trust' | 'new_agent' | 'unusual_pattern';
  timestamp: Date;
}

class AsyncMLProcessor {
  private batchQueue: FlaggedRequest[] = [];
  private batchSize = 100;
  private batchInterval = 5000; // 5 seconds

  async processBatch() {
    if (this.batchQueue.length === 0) return;

    const batch = this.batchQueue.splice(0, this.batchSize);

    // Extract features for entire batch (efficient)
    const features = await this.extractFeaturesBatch(batch);

    // Run ML ensemble on batch
    const predictions = await this.mlEnsemble.predictBatch(features);

    // Update trust scores asynchronously
    for (let i = 0; i < batch.length; i++) {
      const request = batch[i];
      const prediction = predictions[i];

      if (prediction.risk_score > 0.7) {
        // High risk detected - trigger alert
        await this.alertService.triggerAlert(request, prediction);
      }

      // Update agent's trust score based on behavior
      await this.reputationService.updateTrustSignal(
        request.agentDid,
        prediction
      );
    }
  }

  queueForReview(request: FlaggedRequest) {
    this.batchQueue.push(request);
  }
}
```

#### Tier 3: Real-Time ML (Critical Paths Only)

**Location:** ML serving infrastructure (origin)

**Latency:** 50-200ms

**Cost:** ~$0.01 per request

**Handles (5% of traffic):**
- Large financial transactions (>$10K)
- Admin/privileged operations
- Data deletion requests
- First-time agent interactions
- Agents with trust score <40%
- Explicitly flagged high-risk actions

```typescript
// Real-Time ML Decision Service
class RealTimeMLDecision {

  async evaluate(request: AgentRequest): Promise<MLDecision> {
    // Only called for high-risk operations

    // 1. Extract features in real-time
    const features = await this.featureExtractor.extract({
      agent: request.agent,
      action: request.action,
      context: request.context,
      history: await this.getRecentHistory(request.agent.did)
    });

    // 2. Run ML ensemble
    const isolationForestScore = await this.isolationForest.predict(features);
    const autoencoderScore = await this.autoencoder.predict(features);
    const lstmScore = await this.lstmPredictor.predict(features);

    // 3. Weighted ensemble
    const ensembleScore =
      isolationForestScore * 0.4 +
      autoencoderScore * 0.35 +
      lstmScore * 0.25;

    // 4. Decision
    if (ensembleScore > 0.9) {
      return { decision: 'deny', reason: 'high_risk_anomaly', score: ensembleScore };
    } else if (ensembleScore > 0.7) {
      return { decision: 'step_up_auth', reason: 'elevated_risk', score: ensembleScore };
    } else if (ensembleScore > 0.5) {
      return { decision: 'allow_monitored', reason: 'moderate_risk', score: ensembleScore };
    } else {
      return { decision: 'allow', reason: 'normal', score: ensembleScore };
    }
  }
}
```

---

## Cost Comparison

### Before vs After Optimization

| Metric | Before (ML on Every Request) | After (Tiered Architecture) |
|--------|------------------------------|----------------------------|
| **Requests/sec** | 10,000 | 10,000 |
| **Avg Latency** | 50-200ms | 2-5ms (95%), 50-200ms (5%) |
| **Monthly Compute** | $3,000-5,000 | $200-500 |
| **ML Inference Calls** | 10,000/sec | 500/sec |
| **Edge Compute** | N/A | $100-200/month |
| **Total Cost** | $3,000-5,000 | **$300-700** |
| **Cost Reduction** | Baseline | **~10x savings** |

### Scaling Projections

| Traffic Level | ML-Every-Request | Tiered Architecture | Savings |
|--------------|------------------|---------------------|---------|
| 1K req/sec | $500/mo | $50/mo | 90% |
| 10K req/sec | $5,000/mo | $500/mo | 90% |
| 100K req/sec | $50,000/mo | $5,000/mo | 90% |
| 1M req/sec | $500,000/mo | $50,000/mo | 90% |

---

## Implementation Phases

### Phase 1: Edge OPA Deployment (Week 1-2)

1. **Deploy OPA to Edge**
   - Package OPA policies for Cloudflare Workers
   - Implement edge policy bundle (fast-path rules)
   - Set up policy sync from central OPA

2. **Implement Velocity Cache at Edge**
   - Use Cloudflare KV or Durable Objects
   - Store per-agent velocity baselines
   - 5-minute TTL with background refresh

3. **Create Decision Routing Logic**
   - Route "allow" decisions directly
   - Route "require_ml" to origin
   - Log "allow_with_review" for async processing

### Phase 2: Async ML Pipeline (Week 3-4)

1. **Implement Batch Queue**
   - Redis-based queue for flagged requests
   - Configurable batch size (100-1000)
   - Configurable batch interval (5-30 seconds)

2. **Batch ML Processing**
   - Optimize feature extraction for batches
   - Implement batch prediction API
   - Update trust scores asynchronously

3. **Alert Integration**
   - Real-time alerts for high-risk detections
   - Async notifications for trust score changes

### Phase 3: Selective Real-Time ML (Week 5-6)

1. **Define High-Risk Triggers**
   - Transaction amount thresholds
   - Action type classifications
   - Agent trust score thresholds

2. **Optimize ML Serving**
   - Deploy TensorFlow Serving or TorchServe
   - Implement model caching
   - Set up autoscaling for ML instances

3. **Implement Circuit Breakers**
   - Fallback to OPA-only if ML is unavailable
   - Graceful degradation under load

---

## Monitoring & Metrics

### Key Performance Indicators

| Metric | Target | Alert Threshold |
|--------|--------|-----------------|
| Edge decision latency (p99) | <10ms | >50ms |
| ML inference latency (p99) | <200ms | >500ms |
| Edge hit rate | >95% | <90% |
| ML queue depth | <1000 | >5000 |
| False positive rate | <1% | >5% |
| False negative rate | <0.1% | >1% |

### Dashboard Panels

1. **Traffic Distribution**
   - Requests by tier (Edge vs ML)
   - Decision breakdown (allow/deny/step-up)

2. **Cost Metrics**
   - Edge compute cost
   - ML inference cost
   - Cost per 1000 requests

3. **Security Metrics**
   - Anomalies detected
   - Trust score changes
   - High-risk action blocks

---

## Edge Deployment Options

### Option 1: Cloudflare Workers (Recommended)

**Pros:**
- Native OPA/WASM support
- Global edge network (300+ locations)
- Cloudflare KV for velocity cache
- Already using Cloudflare for tunnel

**Cons:**
- 50ms CPU limit per request
- 128MB memory limit

**Implementation:**
```javascript
// Cloudflare Worker - Edge OPA Evaluation
import { evaluate } from '@open-policy-agent/opa-wasm';

export default {
  async fetch(request, env) {
    const agentDid = request.headers.get('X-DAT-Agent-DID');
    const action = await request.json();

    // Get cached agent data from KV
    const agentData = await env.AGENT_CACHE.get(agentDid, 'json');

    // Evaluate edge policy
    const decision = await evaluate(env.OPA_POLICY, {
      agent: agentData,
      action: action,
      velocity_cache: await env.VELOCITY_CACHE.get(agentDid, 'json')
    });

    if (decision.result === 'allow') {
      // Fast path - forward to origin
      return fetch(request);
    } else if (decision.result === 'require_ml') {
      // Add header for origin ML processing
      request.headers.set('X-DAT-Require-ML', 'true');
      return fetch(request);
    } else {
      return new Response('Denied', { status: 403 });
    }
  }
};
```

### Option 2: AWS Lambda@Edge

**Pros:**
- Deep AWS integration
- CloudFront global network
- DynamoDB for edge cache

**Cons:**
- Higher latency than Cloudflare
- More complex deployment

### Option 3: Fastly Compute@Edge

**Pros:**
- Excellent WASM support
- Very low latency
- Strong edge computing features

**Cons:**
- Smaller network than Cloudflare
- Higher learning curve

---

## Security Considerations

### Maintaining Security with Edge Evaluation

1. **Policy Integrity**
   - Sign policy bundles cryptographically
   - Verify signatures at edge before loading
   - Alert on policy tampering attempts

2. **Cache Poisoning Prevention**
   - Short TTLs on agent data (5 min)
   - Cryptographic verification of cache entries
   - Immediate cache invalidation on agent status change

3. **Fallback Security**
   - If edge evaluation fails, deny by default
   - Log all edge failures for investigation
   - Automatic failover to origin evaluation

4. **Data Minimization at Edge**
   - Only cache necessary agent attributes
   - No PII in edge cache
   - Encrypted cache entries

---

## References

- [OPA WASM for Edge Computing](https://www.openpolicyagent.org/docs/latest/wasm/)
- [Cloudflare Workers Documentation](https://developers.cloudflare.com/workers/)
- [ML at the Edge: Best Practices](https://aws.amazon.com/blogs/machine-learning/ml-at-the-edge/)
- [Cost Optimization for ML Inference](https://cloud.google.com/architecture/ml-inference-cost-optimization)

---

## Appendix: Quick Reference

### Decision Matrix

| Trust Score | Action Risk | Velocity | Decision | Tier |
|-------------|-------------|----------|----------|------|
| ≥80% | Low | Normal | Allow | Edge |
| ≥80% | High | Normal | Allow + Monitor | Edge |
| ≥80% | High | Elevated | Real-time ML | ML |
| 40-80% | Low | Normal | Allow + Async Review | Edge |
| 40-80% | High | Any | Real-time ML | ML |
| <40% | Any | Any | Real-time ML | ML |
| Killed | Any | Any | Deny | Edge |

### Cost Per Request by Tier

| Tier | Compute | Latency | % of Traffic |
|------|---------|---------|--------------|
| Edge (Allow) | $0.0001 | <5ms | ~70% |
| Edge (Async) | $0.0002 | <5ms | ~25% |
| Real-time ML | $0.01 | 50-200ms | ~5% |

---

*Document maintained for DAT Platform architecture decisions*
*Last Updated: February 4, 2026*
