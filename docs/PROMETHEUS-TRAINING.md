# Prometheus Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic understanding of metrics and HTTP

---

## Table of Contents

1. [What is Prometheus?](#1-what-is-prometheus)
2. [Why Prometheus?](#2-why-prometheus)
3. [Core Concepts](#3-core-concepts)
4. [Architecture](#4-architecture)
5. [Metric Types](#5-metric-types)
6. [PromQL Query Language](#6-promql-query-language)
7. [Instrumentation](#7-instrumentation)
8. [Alerting](#8-alerting)
9. [Prometheus in DAT Platform](#9-prometheus-in-dat-platform)
10. [Best Practices](#10-best-practices)
11. [Hands-On Exercises](#11-hands-on-exercises)

---

## 1. What is Prometheus?

Prometheus is an **open-source monitoring and alerting system** that collects and stores metrics as time-series data.

### Simple Analogy

```
┌─────────────────────────────────────────────────────────────────┐
│             PROMETHEUS = YOUR HEALTH TRACKER                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Think of it like a fitness tracker:                            │
│                                                                  │
│   🏃 Fitness Tracker                    🖥️ Prometheus            │
│   ─────────────────                    ─────────────             │
│   Checks heart rate every minute       Scrapes metrics every 15s │
│   Stores historical data               Stores time-series data   │
│   Shows trends over time               Graphs metrics over time  │
│   Alerts if heart rate too high        Alerts if CPU too high    │
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │               PROMETHEUS FLOW                            │   │
│   │                                                          │   │
│   │   ┌─────────┐    scrape     ┌────────────┐              │   │
│   │   │ Service │  ◄────────    │ Prometheus │              │   │
│   │   │/metrics │    every 15s  │            │              │   │
│   │   └─────────┘               │  Store     │              │   │
│   │                             │  Query     │              │   │
│   │   ┌─────────┐               │  Alert     │              │   │
│   │   │ Service │  ◄────────    │            │              │   │
│   │   │/metrics │               └────────────┘              │   │
│   │   └─────────┘                                           │   │
│   └─────────────────────────────────────────────────────────┘   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Characteristics

| Feature | Description |
|---------|-------------|
| **Pull-Based** | Prometheus scrapes (pulls) metrics from targets |
| **Multi-Dimensional** | Metrics have labels for filtering |
| **Powerful Queries** | PromQL for complex analysis |
| **No Dependencies** | Single binary, no external database needed |
| **Built-in Alerting** | Alertmanager integration |

---

## 2. Why Prometheus?

### The Monitoring Problem

```
┌─────────────────────────────────────────────────────────────────┐
│                  WITHOUT MONITORING                              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   3 AM: Service dies                                             │
│                                                                  │
│   ┌─────────┐                                                    │
│   │ Service │ ──── 💀 ────►  Nobody knows                       │
│   └─────────┘                                                    │
│                                                                  │
│   6 AM: Users complain                                           │
│   7 AM: Team wakes up, starts debugging                          │
│   9 AM: Finally found the issue                                  │
│                                                                  │
│   Result: 6 hours of downtime 😰                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│                   WITH PROMETHEUS                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   2:55 AM: Memory starts increasing                              │
│                                                                  │
│   ┌─────────┐     ┌────────────┐     ┌─────────────┐            │
│   │ Service │ ──► │ Prometheus │ ──► │ Alert:      │            │
│   │ /metrics│     │  scraping  │     │ Memory 90%! │            │
│   └─────────┘     └────────────┘     └──────┬──────┘            │
│                                             │                    │
│   3:00 AM: On-call engineer gets paged      ▼                    │
│   3:05 AM: Engineer restarts service  ┌──────────┐              │
│   3:10 AM: Service healthy again      │ PagerDuty│              │
│                                       └──────────┘              │
│   Result: 10 minutes impact 🎉                                   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Pull vs Push Model

```
┌─────────────────────────────────────────────────────────────────┐
│                  PULL vs PUSH                                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   PUSH MODEL (e.g., StatsD)          PULL MODEL (Prometheus)    │
│   ─────────────────────────          ──────────────────────     │
│                                                                  │
│   ┌─────────┐                        ┌─────────┐                │
│   │ Service │ ──push──►              │ Service │                │
│   └─────────┘          │             │/metrics │ ◄──scrape──    │
│                        ▼             └─────────┘           │    │
│   ┌─────────┐   ┌──────────┐                               │    │
│   │ Service │ ─►│Monitoring│         ┌──────────┐          │    │
│   └─────────┘   └──────────┘         │Prometheus│ ─────────┘    │
│                        ▲             └──────────┘               │
│   ┌─────────┐          │                                        │
│   │ Service │ ─────────┘             Benefits:                  │
│   └─────────┘                        ✓ Easy to monitor what's up│
│                                      ✓ No push config needed    │
│   Problems:                          ✓ Service discovery        │
│   ✗ Need push config everywhere      ✓ Simpler debugging        │
│   ✗ Can't tell if service is dead                               │
│   ✗ Network/firewall issues                                     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Concepts

### 3.1 Time Series Data

Every metric in Prometheus is a time series:

```
┌─────────────────────────────────────────────────────────────────┐
│                    TIME SERIES                                   │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Metric name + Labels = Unique time series                      │
│                                                                  │
│   http_requests_total{method="GET", status="200", path="/api"}   │
│   ├── metric name: http_requests_total                           │
│   └── labels: method="GET", status="200", path="/api"            │
│                                                                  │
│   Data points over time:                                         │
│   ┌────────────────────────────────────────────────────────────┐│
│   │ Timestamp              │ Value                              ││
│   ├────────────────────────┼────────────────────────────────────┤│
│   │ 2026-02-05T10:00:00Z   │ 1000                               ││
│   │ 2026-02-05T10:00:15Z   │ 1005                               ││
│   │ 2026-02-05T10:00:30Z   │ 1012                               ││
│   │ 2026-02-05T10:00:45Z   │ 1020                               ││
│   │ ...                    │ ...                                ││
│   └────────────────────────┴────────────────────────────────────┘│
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 Labels

Labels make metrics multi-dimensional:

```
# Without labels - just one number
http_requests_total = 50000

# With labels - rich, filterable data
http_requests_total{method="GET", status="200"}  = 40000
http_requests_total{method="GET", status="404"}  = 5000
http_requests_total{method="POST", status="200"} = 4000
http_requests_total{method="POST", status="500"} = 1000

# Query examples
http_requests_total{method="GET"}           # All GET requests
http_requests_total{status=~"5.."}          # All 5xx errors
http_requests_total{status!="200"}          # All non-200 responses
```

### 3.3 Scraping

Prometheus "scrapes" metrics by making HTTP requests:

```
┌─────────────────────────────────────────────────────────────────┐
│                    SCRAPING                                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Every 15 seconds (configurable):                               │
│                                                                  │
│   Prometheus ───HTTP GET───► http://service:8080/metrics         │
│                                                                  │
│   Response (text format):                                        │
│   ┌────────────────────────────────────────────────────────────┐│
│   │ # HELP http_requests_total Total HTTP requests              ││
│   │ # TYPE http_requests_total counter                          ││
│   │ http_requests_total{method="GET",status="200"} 40000        ││
│   │ http_requests_total{method="POST",status="200"} 4000        ││
│   │                                                             ││
│   │ # HELP http_request_duration_seconds Request latency        ││
│   │ # TYPE http_request_duration_seconds histogram              ││
│   │ http_request_duration_seconds_bucket{le="0.01"} 5000        ││
│   │ http_request_duration_seconds_bucket{le="0.1"} 8000         ││
│   │ http_request_duration_seconds_bucket{le="1"} 9500           ││
│   │ http_request_duration_seconds_bucket{le="+Inf"} 10000       ││
│   └────────────────────────────────────────────────────────────┘│
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 4. Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                PROMETHEUS ARCHITECTURE                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   TARGETS (Services exposing metrics)                            │
│   ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌─────────┐           │
│   │Service A│  │Service B│  │Service C│  │Service D│           │
│   │ :8080   │  │ :8081   │  │ :8082   │  │ :8083   │           │
│   │/metrics │  │/metrics │  │/metrics │  │/metrics │           │
│   └────┬────┘  └────┬────┘  └────┬────┘  └────┬────┘           │
│        │            │            │            │                  │
│        └────────────┼────────────┼────────────┘                  │
│                     │            │                               │
│                     ▼ Scrape     ▼                               │
│              ┌─────────────────────────────┐                     │
│              │        PROMETHEUS           │                     │
│              │  ┌───────────────────────┐  │                     │
│              │  │   Service Discovery   │  │ ◄── Find targets   │
│              │  └───────────────────────┘  │                     │
│              │  ┌───────────────────────┐  │                     │
│              │  │    Scrape Manager     │  │ ◄── Pull metrics   │
│              │  └───────────────────────┘  │                     │
│              │  ┌───────────────────────┐  │                     │
│              │  │    TSDB (Storage)     │  │ ◄── Store data     │
│              │  └───────────────────────┘  │                     │
│              │  ┌───────────────────────┐  │                     │
│              │  │    Rule Manager       │  │ ◄── Evaluate rules │
│              │  └───────────────────────┘  │                     │
│              │  ┌───────────────────────┐  │                     │
│              │  │    HTTP Server        │  │ ◄── PromQL API     │
│              │  └───────────────────────┘  │                     │
│              └──────────────┬──────────────┘                     │
│                             │                                    │
│              ┌──────────────┼──────────────┐                     │
│              │              │              │                     │
│              ▼              ▼              ▼                     │
│      ┌────────────┐  ┌────────────┐  ┌────────────┐             │
│      │  Grafana   │  │Alertmanager│  │  API/CLI   │             │
│      │(Visualize) │  │  (Alerts)  │  │ (Queries)  │             │
│      └────────────┘  └────────────┘  └────────────┘             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Service Discovery

Prometheus can automatically find targets:

```yaml
# prometheus.yml
scrape_configs:
  # Static targets
  - job_name: 'static-services'
    static_configs:
      - targets: ['service-a:8080', 'service-b:8080']

  # Docker service discovery
  - job_name: 'docker'
    docker_sd_configs:
      - host: unix:///var/run/docker.sock

  # Kubernetes service discovery
  - job_name: 'kubernetes-pods'
    kubernetes_sd_configs:
      - role: pod
```

---

## 5. Metric Types

### 5.1 Counter

A value that only goes up (or resets to 0):

```
┌─────────────────────────────────────────────────────────────────┐
│                      COUNTER                                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Use for: Things you count (requests, errors, bytes)            │
│   Can only: Increase or reset to 0                               │
│                                                                  │
│   Value ▲                                                        │
│    1000 │                                    ╭────              │
│     800 │                              ╭─────╯                   │
│     600 │                        ╭─────╯                         │
│     400 │                  ╭─────╯                               │
│     200 │            ╭─────╯                                     │
│       0 │──────╭─────╯                                           │
│         └──────┴──────────────────────────────────► Time         │
│              restart                                             │
│              (reset)                                             │
│                                                                  │
│   Examples:                                                      │
│   • http_requests_total                                          │
│   • http_errors_total                                            │
│   • process_cpu_seconds_total                                    │
│                                                                  │
│   Query with rate():                                             │
│   rate(http_requests_total[5m])  → requests per second          │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.2 Gauge

A value that can go up and down:

```
┌─────────────────────────────────────────────────────────────────┐
│                       GAUGE                                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Use for: Current state (temperature, queue size, memory)       │
│   Can: Increase, decrease, or stay same                          │
│                                                                  │
│   Value ▲                                                        │
│      80 │      ╭─╮         ╭──╮                                  │
│      60 │    ╭─╯ ╰─╮    ╭──╯  ╰─╮    ╭─╮                        │
│      40 │  ╭─╯     ╰────╯       ╰────╯ ╰──                      │
│      20 │──╯                                                     │
│       0 │                                                        │
│         └─────────────────────────────────────────► Time         │
│                                                                  │
│   Examples:                                                      │
│   • temperature_celsius                                          │
│   • memory_usage_bytes                                           │
│   • queue_size                                                   │
│   • active_connections                                           │
│                                                                  │
│   Query directly (no rate needed):                               │
│   memory_usage_bytes                                             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.3 Histogram

Distribution of values (like latencies):

```
┌─────────────────────────────────────────────────────────────────┐
│                     HISTOGRAM                                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Use for: Measuring distributions (latency, size)               │
│   Creates: Multiple time series (_bucket, _sum, _count)          │
│                                                                  │
│   Request Latency Distribution:                                  │
│                                                                  │
│   Count ▲                                                        │
│    5000 │  ████                                                  │
│    4000 │  ████ ████                                             │
│    3000 │  ████ ████ ████                                        │
│    2000 │  ████ ████ ████ ████                                   │
│    1000 │  ████ ████ ████ ████ ████                              │
│       0 │  ████ ████ ████ ████ ████ ████                         │
│         └───────────────────────────────────► Latency            │
│          10ms 50ms 100ms 200ms 500ms  1s                         │
│                                                                  │
│   Actual metrics:                                                │
│   http_request_duration_seconds_bucket{le="0.01"}  5000          │
│   http_request_duration_seconds_bucket{le="0.05"}  8000          │
│   http_request_duration_seconds_bucket{le="0.1"}   9000          │
│   http_request_duration_seconds_bucket{le="0.5"}   9800          │
│   http_request_duration_seconds_bucket{le="1"}     9950          │
│   http_request_duration_seconds_bucket{le="+Inf"}  10000         │
│   http_request_duration_seconds_sum                45.5          │
│   http_request_duration_seconds_count              10000         │
│                                                                  │
│   Query percentiles:                                             │
│   histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))│
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.4 Summary

Similar to histogram but calculates quantiles client-side:

```
┌─────────────────────────────────────────────────────────────────┐
│                      SUMMARY                                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Use for: Pre-calculated percentiles                            │
│   Creates: _sum, _count, and quantile metrics                    │
│                                                                  │
│   Metrics:                                                       │
│   http_request_duration_seconds{quantile="0.5"}  0.042           │
│   http_request_duration_seconds{quantile="0.9"}  0.087           │
│   http_request_duration_seconds{quantile="0.99"} 0.145           │
│   http_request_duration_seconds_sum              45.5            │
│   http_request_duration_seconds_count            10000           │
│                                                                  │
│   Histogram vs Summary:                                          │
│   ┌─────────────┬──────────────────┬──────────────────┐         │
│   │             │ Histogram        │ Summary          │         │
│   ├─────────────┼──────────────────┼──────────────────┤         │
│   │ Aggregation │ ✓ Server-side    │ ✗ Can't aggregate│         │
│   │ Accuracy    │ Bucket-dependent │ Configurable     │         │
│   │ Performance │ Less client CPU  │ More client CPU  │         │
│   └─────────────┴──────────────────┴──────────────────┘         │
│                                                                  │
│   Recommendation: Use Histogram for most cases                   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 6. PromQL Query Language

### 6.1 Basic Queries

```promql
# Instant vector - current value
http_requests_total

# Range vector - values over time
http_requests_total[5m]

# With label filter
http_requests_total{method="GET"}
http_requests_total{status=~"5.."}           # Regex match
http_requests_total{status!="200"}           # Not equal
http_requests_total{method="GET", status="200"}  # Multiple labels
```

### 6.2 Functions

```promql
# Rate - per-second rate of increase (for counters)
rate(http_requests_total[5m])

# Increase - total increase over time range
increase(http_requests_total[1h])

# Sum - aggregate all series
sum(http_requests_total)

# Sum by label - aggregate by specific label
sum by (method) (rate(http_requests_total[5m]))
sum by (status) (rate(http_requests_total[5m]))

# Average, max, min
avg(http_request_duration_seconds)
max(memory_usage_bytes)
min(temperature_celsius)

# Count number of series
count(up)

# Top/bottom K
topk(5, rate(http_requests_total[5m]))
bottomk(3, rate(http_requests_total[5m]))
```

### 6.3 Operators

```promql
# Arithmetic
rate(http_requests_total[5m]) * 100
memory_usage_bytes / 1024 / 1024  # Convert to MB

# Comparison (returns only matching series)
http_request_duration_seconds > 0.5
rate(http_errors_total[5m]) > 0

# Percentage calculation
rate(http_errors_total[5m]) / rate(http_requests_total[5m]) * 100

# Binary operators on vectors
http_requests_total{method="GET"} / http_requests_total
```

### 6.4 Common Patterns

```promql
# Request rate per second
rate(http_requests_total[5m])

# Error rate percentage
100 * rate(http_requests_total{status=~"5.."}[5m])
    / rate(http_requests_total[5m])

# P95 latency
histogram_quantile(0.95,
  rate(http_request_duration_seconds_bucket[5m]))

# Memory usage percentage
100 * process_resident_memory_bytes
    / machine_memory_bytes

# Availability (% of time up)
avg_over_time(up[24h]) * 100

# Requests per minute
rate(http_requests_total[5m]) * 60
```

### 6.5 Cheat Sheet

```
┌─────────────────────────────────────────────────────────────────┐
│                  PROMQL CHEAT SHEET                              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  SELECTORS                                                       │
│  metric{label="value"}         Exact match                       │
│  metric{label=~"regex"}        Regex match                       │
│  metric{label!="value"}        Not equal                         │
│  metric{label!~"regex"}        Not regex match                   │
│                                                                  │
│  RATE FUNCTIONS (for counters)                                   │
│  rate(metric[5m])              Per-second rate                   │
│  irate(metric[5m])             Instant rate (last 2 points)      │
│  increase(metric[1h])          Total increase                    │
│                                                                  │
│  AGGREGATION                                                     │
│  sum(metric)                   Total                             │
│  avg(metric)                   Average                           │
│  max(metric)                   Maximum                           │
│  min(metric)                   Minimum                           │
│  count(metric)                 Count series                      │
│                                                                  │
│  GROUPING                                                        │
│  sum by (label) (metric)       Sum grouped by label              │
│  sum without (label) (metric)  Sum excluding label               │
│                                                                  │
│  HISTOGRAM                                                       │
│  histogram_quantile(0.95, rate(metric_bucket[5m]))              │
│                                                                  │
│  TIME FUNCTIONS                                                  │
│  time()                        Current Unix timestamp            │
│  timestamp(metric)             Timestamp of sample               │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 7. Instrumentation

### 7.1 Exposing Metrics (Node.js)

```javascript
const express = require('express');
const client = require('prom-client');

const app = express();

// Create metrics
const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'path', 'status']
});

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'path'],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 5]
});

// Middleware to track requests
app.use((req, res, next) => {
  const start = Date.now();

  res.on('finish', () => {
    const duration = (Date.now() - start) / 1000;

    httpRequestsTotal.inc({
      method: req.method,
      path: req.path,
      status: res.statusCode
    });

    httpRequestDuration.observe({
      method: req.method,
      path: req.path
    }, duration);
  });

  next();
});

// Metrics endpoint
app.get('/metrics', async (req, res) => {
  res.set('Content-Type', client.register.contentType);
  res.end(await client.register.metrics());
});

app.listen(8080);
```

### 7.2 Exposing Metrics (Python)

```python
from flask import Flask
from prometheus_client import Counter, Histogram, generate_latest
import time

app = Flask(__name__)

# Create metrics
REQUEST_COUNT = Counter(
    'http_requests_total',
    'Total HTTP requests',
    ['method', 'path', 'status']
)

REQUEST_LATENCY = Histogram(
    'http_request_duration_seconds',
    'HTTP request duration',
    ['method', 'path'],
    buckets=[0.01, 0.05, 0.1, 0.5, 1, 5]
)

@app.before_request
def before_request():
    request.start_time = time.time()

@app.after_request
def after_request(response):
    latency = time.time() - request.start_time

    REQUEST_COUNT.labels(
        method=request.method,
        path=request.path,
        status=response.status_code
    ).inc()

    REQUEST_LATENCY.labels(
        method=request.method,
        path=request.path
    ).observe(latency)

    return response

@app.route('/metrics')
def metrics():
    return generate_latest()
```

### 7.3 Metric Naming Conventions

```
┌─────────────────────────────────────────────────────────────────┐
│               METRIC NAMING CONVENTIONS                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Format: namespace_subsystem_name_unit                          │
│                                                                  │
│   Examples:                                                      │
│   http_requests_total              ✓ Good                        │
│   http_request_duration_seconds    ✓ Good (unit in name)         │
│   process_cpu_seconds_total        ✓ Good                        │
│   node_memory_bytes                ✓ Good                        │
│                                                                  │
│   Rules:                                                         │
│   • Use snake_case                                               │
│   • Include unit in name (seconds, bytes, total)                 │
│   • Counters should end in _total                                │
│   • Use base units (seconds not milliseconds, bytes not KB)      │
│                                                                  │
│   Bad examples:                                                  │
│   httpRequestsTotal                ✗ CamelCase                   │
│   request_latency_ms               ✗ Use seconds instead         │
│   requests                         ✗ Not descriptive enough      │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. Alerting

### 8.1 Alert Rules

```yaml
# alert-rules.yml
groups:
  - name: service-alerts
    rules:
      - alert: HighErrorRate
        expr: |
          rate(http_requests_total{status=~"5.."}[5m])
          / rate(http_requests_total[5m]) > 0.05
        for: 5m
        labels:
          severity: critical
        annotations:
          summary: "High error rate detected"
          description: "Error rate is {{ $value | humanizePercentage }}"

      - alert: ServiceDown
        expr: up == 0
        for: 1m
        labels:
          severity: critical
        annotations:
          summary: "Service {{ $labels.job }} is down"

      - alert: HighMemoryUsage
        expr: |
          process_resident_memory_bytes /
          process_virtual_memory_max_bytes > 0.9
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "High memory usage on {{ $labels.instance }}"
```

### 8.2 Alertmanager

Routes and deduplicates alerts:

```yaml
# alertmanager.yml
route:
  receiver: 'default'
  group_by: ['alertname', 'service']
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h

  routes:
    - match:
        severity: critical
      receiver: 'pagerduty'

    - match:
        severity: warning
      receiver: 'email'

receivers:
  - name: 'default'
    email_configs:
      - to: 'alerts@datops.ai'

  - name: 'pagerduty'
    pagerduty_configs:
      - service_key: '<key>'

  - name: 'email'
    email_configs:
      - to: 'warnings@datops.ai'
```

---

## 9. Prometheus in DAT Platform

### 9.1 Configuration

```yaml
# prometheus.yml for DAT
global:
  scrape_interval: 15s
  evaluation_interval: 15s

scrape_configs:
  - job_name: 'identity-service'
    static_configs:
      - targets: ['dat-identity-service:8080']

  - job_name: 'authorization-service'
    static_configs:
      - targets: ['dat-authorization-service:8080']

  - job_name: 'reputation-service'
    static_configs:
      - targets: ['dat-reputation-service:8080']

  - job_name: 'audit-service'
    static_configs:
      - targets: ['dat-audit-storage-service:8080']

  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:9090']
```

### 9.2 DAT Metrics

```promql
# Agent verifications per second
rate(dat_agent_verifications_total[5m])

# Trust score calculation latency (p99)
histogram_quantile(0.99,
  rate(dat_trust_score_calculation_seconds_bucket[5m]))

# Authorization decisions by type
sum by (decision) (rate(dat_authorization_decisions_total[5m]))

# Active agents
dat_active_agents_count

# Audit logs ingestion rate
rate(dat_audit_logs_ingested_total[5m])
```

### 9.3 Accessing Prometheus

```bash
# Web UI
http://localhost:9090

# API endpoints
curl http://localhost:9090/api/v1/query?query=up
curl http://localhost:9090/api/v1/targets

# In Docker
docker exec -it dat-prometheus promtool check config /etc/prometheus/prometheus.yml
```

---

## 10. Best Practices

### 10.1 Cardinality

```
┌─────────────────────────────────────────────────────────────────┐
│                  CARDINALITY WARNING                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Cardinality = Number of unique time series                     │
│                                                                  │
│   ❌ BAD - High cardinality labels:                              │
│   http_requests_total{user_id="..."}     # Millions of users!    │
│   http_requests_total{request_id="..."}  # Every request!        │
│   http_requests_total{timestamp="..."}   # Every second!         │
│                                                                  │
│   ✅ GOOD - Low cardinality labels:                              │
│   http_requests_total{method="GET"}      # ~5 values             │
│   http_requests_total{status="200"}      # ~10 values            │
│   http_requests_total{service="api"}     # ~20 values            │
│                                                                  │
│   Rule of thumb: < 10 unique values per label                    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 10.2 Metric Design

| Do | Don't |
|----|-------|
| Use counters for totals | Use gauges for things that only increase |
| Include unit in name | Use ambiguous names |
| Use histograms for latency | Store every request's latency |
| Keep cardinality low | Add user IDs as labels |

### 10.3 Query Performance

```promql
# ❌ Slow - queries all series first
sum(http_requests_total)

# ✅ Faster - filter first
sum(http_requests_total{job="api"})

# ❌ Bad - very long range
rate(http_requests_total[30d])

# ✅ Good - reasonable range
rate(http_requests_total[5m])
```

---

## 11. Hands-On Exercises

### Exercise 1: Explore Prometheus UI

```
1. Open http://localhost:9090
2. Go to Status → Targets (see what's being scraped)
3. Go to Graph
4. Enter query: up
5. Click Execute
6. Click Graph tab to see visualization
```

### Exercise 2: Basic Queries

```promql
# In Prometheus UI, try these queries:

# 1. See all services
up

# 2. Filter by job
up{job="dat-identity-service"}

# 3. See request counts
http_requests_total

# 4. Calculate rate
rate(http_requests_total[5m])

# 5. Sum by method
sum by (method) (rate(http_requests_total[5m]))
```

### Exercise 3: Calculate Error Rate

```promql
# Error rate as percentage
100 * sum(rate(http_requests_total{status=~"5.."}[5m]))
    / sum(rate(http_requests_total[5m]))
```

### Exercise 4: Find Slow Endpoints

```promql
# P99 latency by endpoint
histogram_quantile(0.99,
  sum by (path, le) (
    rate(http_request_duration_seconds_bucket[5m])
  )
)
```

---

## Quick Reference

```
┌─────────────────────────────────────────────────────────────────┐
│                PROMETHEUS QUICK REFERENCE                        │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ACCESS                                                          │
│  http://localhost:9090              Web UI                       │
│  http://localhost:9090/api/v1/...   API                          │
│  http://localhost:9090/targets      Scrape targets               │
│                                                                  │
│  METRIC TYPES                                                    │
│  Counter     Only increases (requests, errors)                   │
│  Gauge       Can go up/down (memory, temperature)                │
│  Histogram   Distribution (latencies)                            │
│  Summary     Pre-calculated percentiles                          │
│                                                                  │
│  COMMON QUERIES                                                  │
│  rate(counter[5m])                  Per-second rate              │
│  sum by (label) (metric)            Group and sum                │
│  histogram_quantile(0.95, ...)      95th percentile              │
│  increase(counter[1h])              Total increase               │
│                                                                  │
│  LABELS                                                          │
│  {label="value"}                    Exact match                  │
│  {label=~"regex"}                   Regex match                  │
│  {label!="value"}                   Not equal                    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

*Document maintained by DatOps Engineering Team*
