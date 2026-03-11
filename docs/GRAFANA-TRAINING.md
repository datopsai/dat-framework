# Grafana Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic understanding of metrics, charts, and monitoring concepts

---

## Table of Contents

1. [What is Grafana?](#1-what-is-grafana)
2. [Why Grafana? The Problem It Solves](#2-why-grafana-the-problem-it-solves)
3. [Core Concepts](#3-core-concepts)
4. [Architecture](#4-architecture)
5. [Dashboards](#5-dashboards)
6. [Panels & Visualizations](#6-panels--visualizations)
7. [Queries & Data Sources](#7-queries--data-sources)
8. [Alerting](#8-alerting)
9. [Grafana in DAT Platform](#9-grafana-in-dat-platform)
10. [Best Practices](#10-best-practices)
11. [Hands-On Exercises](#11-hands-on-exercises)

---

## 1. What is Grafana?

Grafana is an **open-source visualization and monitoring platform** that turns your metrics and logs into beautiful, actionable dashboards.

### Simple Analogy

```
┌─────────────────────────────────────────────────────────────────┐
│              GRAFANA = YOUR CAR'S DASHBOARD                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Just like a car dashboard shows:                               │
│   🚗 Speed (current velocity)                                    │
│   ⛽ Fuel level (remaining capacity)                             │
│   🌡️ Engine temperature (health indicator)                       │
│   ⚠️ Warning lights (alerts when something's wrong)              │
│                                                                  │
│   Grafana shows:                                                 │
│   📈 Request rate (current traffic)                              │
│   💾 Memory usage (remaining capacity)                           │
│   🌡️ Response time (health indicator)                            │
│   ⚠️ Alerts (when services are unhealthy)                        │
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │                   GRAFANA DASHBOARD                      │   │
│   │  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌─────────┐  │   │
│   │  │ CPU: 45% │  │ Mem: 2GB │  │Reqs: 150 │  │ Err: 2  │  │   │
│   │  │  [====]  │  │ [======] │  │ /sec     │  │ /min    │  │   │
│   │  └──────────┘  └──────────┘  └──────────┘  └─────────┘  │   │
│   │                                                          │   │
│   │  ┌────────────────────────────────────────────────────┐ │   │
│   │  │     📈 Request Rate Over Time                      │ │   │
│   │  │   200|     ╭──╮                                    │ │   │
│   │  │   150|  ╭──╯  ╰─╮    ╭──╮                          │ │   │
│   │  │   100|──╯        ╰──╮│  │                          │ │   │
│   │  │    50|              ╰╯  ╰──                        │ │   │
│   │  │     0└────────────────────────────────────         │ │   │
│   │  │       00:00    06:00    12:00    18:00            │ │   │
│   │  └────────────────────────────────────────────────────┘ │   │
│   └─────────────────────────────────────────────────────────┘   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Characteristics

| Feature | Description |
|---------|-------------|
| **Multi-Data Source** | Connect to Prometheus, InfluxDB, PostgreSQL, and 100+ sources |
| **Beautiful Dashboards** | Create stunning visualizations |
| **Alerting** | Get notified when metrics cross thresholds |
| **Templating** | Build dynamic, reusable dashboards |
| **Community** | Thousands of pre-built dashboards available |
| **Open Source** | Free to use, AGPLv3 license |

---

## 2. Why Grafana? The Problem It Solves

### The Visibility Problem

```
┌─────────────────────────────────────────────────────────────────┐
│                    WITHOUT MONITORING                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   User: "The app is slow!"                                       │
│   Dev:  "Works fine for me..." 🤷                                │
│                                                                  │
│   Questions you can't answer:                                    │
│   • How slow? 100ms or 10 seconds?                               │
│   • When did it start?                                           │
│   • Which service is the bottleneck?                             │
│   • How many users are affected?                                 │
│   • Is it getting worse or better?                               │
│                                                                  │
│   ────────────────────────────────────────────────────────────   │
│                                                                  │
│                    WITH GRAFANA                                  │
│   ────────────────────────────────────────────────────────────   │
│                                                                  │
│   User: "The app is slow!"                                       │
│   Dev:  *Opens Grafana* "I see! Response time spiked to 5s       │
│          at 14:32 when database connections maxed out.           │
│          Scaling up DB connections now."                         │
│                                                                  │
│   You can see:                                                   │
│   ✓ Exact metrics and trends                                     │
│   ✓ When issues started                                          │
│   ✓ Correlation between services                                 │
│   ✓ Impact scope                                                 │
│   ✓ Whether fixes are working                                    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### The Observability Stack

```
┌─────────────────────────────────────────────────────────────────┐
│                  OBSERVABILITY STACK                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌─────────────┐     ┌─────────────┐     ┌─────────────┐       │
│   │   Metrics   │     │    Logs     │     │   Traces    │       │
│   │ (Prometheus)│     │  (Loki)     │     │  (Tempo)    │       │
│   │             │     │             │     │             │       │
│   │ "How many?" │     │ "What       │     │ "Where did  │       │
│   │ "How fast?" │     │  happened?" │     │  time go?"  │       │
│   └──────┬──────┘     └──────┬──────┘     └──────┬──────┘       │
│          │                   │                   │               │
│          └───────────────────┼───────────────────┘               │
│                              │                                   │
│                              ▼                                   │
│                    ┌─────────────────┐                           │
│                    │     GRAFANA     │                           │
│                    │   (Visualize)   │                           │
│                    │                 │                           │
│                    │  "Show me       │                           │
│                    │   everything!"  │                           │
│                    └─────────────────┘                           │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Concepts

### 3.1 Data Sources

Data sources are where Grafana gets its data:

```
┌─────────────────────────────────────────────────────────────────┐
│                      DATA SOURCES                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   METRICS                                                        │
│   ├── Prometheus (most common)                                   │
│   ├── InfluxDB                                                   │
│   ├── Graphite                                                   │
│   └── CloudWatch, Datadog, etc.                                  │
│                                                                  │
│   LOGS                                                           │
│   ├── Loki (Grafana's log aggregator)                            │
│   ├── Elasticsearch                                              │
│   └── CloudWatch Logs                                            │
│                                                                  │
│   DATABASES                                                      │
│   ├── PostgreSQL                                                 │
│   ├── MySQL                                                      │
│   └── MongoDB                                                    │
│                                                                  │
│   TRACES                                                         │
│   ├── Tempo (Grafana's tracing backend)                          │
│   ├── Jaeger                                                     │
│   └── Zipkin                                                     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 Dashboards

A **dashboard** is a collection of panels organized on a canvas:

```
┌─────────────────────────────────────────────────────────────────┐
│  📊 API Service Dashboard                           ⚙️ 🔄 ⏱️    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌─────────────────────┐  ┌─────────────────────┐  ┌────────┐  │
│   │   Request Rate      │  │   Error Rate        │  │  Stat  │  │
│   │   [Graph Panel]     │  │   [Graph Panel]     │  │ 99.9%  │  │
│   │                     │  │                     │  │ uptime │  │
│   └─────────────────────┘  └─────────────────────┘  └────────┘  │
│                                                                  │
│   ┌────────────────────────────────────────────────────────────┐│
│   │   Response Time Distribution (Heatmap Panel)               ││
│   │                                                            ││
│   └────────────────────────────────────────────────────────────┘│
│                                                                  │
│   ┌─────────────────────────────┐  ┌───────────────────────────┐│
│   │   Top Endpoints (Table)     │  │   Active Connections      ││
│   │                             │  │   (Gauge)                 ││
│   └─────────────────────────────┘  └───────────────────────────┘│
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.3 Panels

A **panel** is a single visualization (chart, graph, table, etc.):

| Panel Type | Use Case |
|------------|----------|
| **Time Series** | Metrics over time (most common) |
| **Stat** | Single value with optional sparkline |
| **Gauge** | Value within a range |
| **Bar Chart** | Compare categories |
| **Table** | Tabular data display |
| **Heatmap** | Distribution over time |
| **Pie Chart** | Proportions |
| **Logs** | Log entries |
| **Alert List** | Active alerts |

### 3.4 Queries

Queries fetch data from data sources:

```
┌─────────────────────────────────────────────────────────────────┐
│                         QUERY FLOW                               │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Panel                Query                        Data Source  │
│   ┌───────┐           ┌────────┐                   ┌──────────┐ │
│   │       │  ──────►  │PromQL  │  ───────────────► │Prometheus│ │
│   │ Graph │           │ query  │                   │          │ │
│   │       │  ◄──────  │        │  ◄─────────────── │  metrics │ │
│   └───────┘   data    └────────┘      results      └──────────┘ │
│                                                                  │
│   Example PromQL query:                                          │
│   rate(http_requests_total{job="api"}[5m])                       │
│                                                                  │
│   This returns: request rate over last 5 minutes                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 4. Architecture

### 4.1 How Grafana Works

```
┌─────────────────────────────────────────────────────────────────┐
│                    GRAFANA ARCHITECTURE                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │                     GRAFANA SERVER                       │   │
│   │                                                          │   │
│   │  ┌────────────┐  ┌────────────┐  ┌────────────────────┐ │   │
│   │  │ Dashboard  │  │  Alerting  │  │   User Management  │ │   │
│   │  │  Engine    │  │  Engine    │  │   & Auth           │ │   │
│   │  └────────────┘  └────────────┘  └────────────────────┘ │   │
│   │                                                          │   │
│   │  ┌────────────────────────────────────────────────────┐ │   │
│   │  │              Data Source Plugins                   │ │   │
│   │  │  Prometheus │ Loki │ PostgreSQL │ InfluxDB │ ...   │ │   │
│   │  └────────────────────────────────────────────────────┘ │   │
│   │                                                          │   │
│   │  ┌────────────────────────────────────────────────────┐ │   │
│   │  │              Storage (SQLite/PostgreSQL)           │ │   │
│   │  │  Dashboards │ Users │ Alerts │ Preferences │ ...   │ │   │
│   │  └────────────────────────────────────────────────────┘ │   │
│   └─────────────────────────────────────────────────────────┘   │
│                              │                                   │
│                              │ :3000                             │
│                              ▼                                   │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │                        BROWSER                           │   │
│   │  React Frontend │ Dashboard Rendering │ Query Editor     │   │
│   └─────────────────────────────────────────────────────────┘   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 4.2 Grafana + Prometheus Stack

```
┌─────────────────────────────────────────────────────────────────┐
│               TYPICAL MONITORING STACK                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   APPLICATIONS                                                   │
│   ┌─────────┐  ┌─────────┐  ┌─────────┐                         │
│   │ Service │  │ Service │  │ Service │                         │
│   │    A    │  │    B    │  │    C    │                         │
│   │ :8080   │  │ :8081   │  │ :8082   │                         │
│   │/metrics │  │/metrics │  │/metrics │  ◄── Expose metrics     │
│   └────┬────┘  └────┬────┘  └────┬────┘                         │
│        │            │            │                               │
│        └────────────┼────────────┘                               │
│                     │                                            │
│                     ▼ Scrape (pull)                              │
│              ┌─────────────┐                                     │
│              │ PROMETHEUS  │                                     │
│              │             │                                     │
│              │ - Collects  │                                     │
│              │ - Stores    │                                     │
│              │ - Queries   │                                     │
│              │   (PromQL)  │                                     │
│              └──────┬──────┘                                     │
│                     │                                            │
│                     ▼ Query                                      │
│              ┌─────────────┐                                     │
│              │   GRAFANA   │                                     │
│              │             │                                     │
│              │ - Visualize │                                     │
│              │ - Alert     │                                     │
│              │ - Dashboard │                                     │
│              └─────────────┘                                     │
│                     │                                            │
│                     ▼ View                                       │
│              ┌─────────────┐                                     │
│              │   BROWSER   │                                     │
│              │   (Users)   │                                     │
│              └─────────────┘                                     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 5. Dashboards

### 5.1 Dashboard Structure

```json
{
  "title": "My Dashboard",
  "uid": "abc123",
  "panels": [
    {
      "id": 1,
      "title": "CPU Usage",
      "type": "timeseries",
      "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
      "targets": [
        {
          "expr": "process_cpu_seconds_total",
          "datasource": "Prometheus"
        }
      ]
    }
  ],
  "time": { "from": "now-6h", "to": "now" },
  "refresh": "30s"
}
```

### 5.2 Creating a Dashboard

```
┌─────────────────────────────────────────────────────────────────┐
│                  CREATING A DASHBOARD                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   1. Click "+" → "New Dashboard"                                 │
│                                                                  │
│   2. Click "Add visualization"                                   │
│                                                                  │
│   3. Select data source (e.g., Prometheus)                       │
│                                                                  │
│   4. Write query:                                                │
│      ┌────────────────────────────────────────────────────────┐ │
│      │ rate(http_requests_total[5m])                          │ │
│      └────────────────────────────────────────────────────────┘ │
│                                                                  │
│   5. Configure visualization:                                    │
│      - Title: "Request Rate"                                     │
│      - Panel type: Time series                                   │
│      - Legend, axes, colors                                      │
│                                                                  │
│   6. Click "Apply"                                               │
│                                                                  │
│   7. Repeat for more panels                                      │
│                                                                  │
│   8. Click "Save" (Ctrl+S)                                       │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.3 Dashboard Variables (Templates)

Variables make dashboards dynamic and reusable:

```
┌─────────────────────────────────────────────────────────────────┐
│                  DASHBOARD VARIABLES                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Dashboard: Service Metrics                                     │
│                                                                  │
│   Variables:                                                     │
│   ┌────────────────────────────────────────────────────────────┐│
│   │ Service: [identity-service ▼]  Environment: [production ▼] ││
│   └────────────────────────────────────────────────────────────┘│
│                                                                  │
│   Query using variable:                                          │
│   rate(http_requests_total{service="$service", env="$env"}[5m]) │
│                                                                  │
│   Benefits:                                                      │
│   • One dashboard for all services                               │
│   • Users can select what they want to see                       │
│   • No need to duplicate dashboards                              │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

Variable Types:
- **Query** — Values from data source (e.g., list of services)
- **Custom** — Static list of values
- **Constant** — Fixed value
- **Interval** — Time intervals (1m, 5m, 1h)

---

## 6. Panels & Visualizations

### 6.1 Time Series Panel

The most common panel for metrics over time:

```
┌─────────────────────────────────────────────────────────────────┐
│                    TIME SERIES PANEL                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Request Rate                                                   │
│   ┌────────────────────────────────────────────────────────────┐│
│   │ 200│                    ╭──╮                               ││
│   │    │      ╭───╮    ╭───╯  ╰───╮                            ││
│   │ 150│  ╭───╯   ╰────╯          ╰──╮                         ││
│   │    │──╯                          ╰──                       ││
│   │ 100│                                                       ││
│   │  50│                                                       ││
│   │   0└────────────────────────────────────────────────       ││
│   │     00:00    06:00    12:00    18:00    24:00              ││
│   └────────────────────────────────────────────────────────────┘│
│   ── service-a  ── service-b  ── service-c                      │
│                                                                  │
│   Options:                                                       │
│   • Line/Area/Bars                                               │
│   • Stack series                                                 │
│   • Multiple Y-axes                                              │
│   • Thresholds                                                   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 6.2 Stat Panel

Single value with optional trend:

```
┌───────────────────┐  ┌───────────────────┐  ┌───────────────────┐
│   Active Users    │  │  Error Rate       │  │  Uptime           │
│                   │  │                   │  │                   │
│      1,234        │  │      0.02%        │  │      99.99%       │
│       ▲ 5%        │  │     ▼ 0.01%       │  │                   │
│    ▁▂▃▄▅▆▇█▇▆▅    │  │    ▅▄▃▂▁▂▃▂▁▂    │  │    ▇▇▇▇▇▇▇▇▇▇    │
│                   │  │                   │  │                   │
└───────────────────┘  └───────────────────┘  └───────────────────┘
```

### 6.3 Gauge Panel

Value within a range:

```
┌─────────────────────────────────────────┐
│          CPU Usage                       │
│                                          │
│              ╭───╮                       │
│           ╭──┤   ├──╮                    │
│          ╱   │75%│   ╲                   │
│         │    ╰───╯    │                  │
│         ▼             ▼                  │
│        0%            100%                │
│                                          │
│   🟢 0-50  🟡 50-80  🔴 80-100           │
│                                          │
└─────────────────────────────────────────┘
```

### 6.4 Table Panel

Tabular data display:

```
┌─────────────────────────────────────────────────────────────────┐
│                    Top Endpoints                                 │
├─────────────────────────────────────────────────────────────────┤
│ Endpoint              │ Requests │ Avg Latency │ Error Rate     │
├───────────────────────┼──────────┼─────────────┼────────────────┤
│ /api/v1/agents        │  45,230  │    23ms     │    0.01%       │
│ /api/v1/verify        │  32,100  │    45ms     │    0.02%       │
│ /api/v1/trust-score   │  28,450  │    12ms     │    0.00%       │
│ /api/v1/audit         │  15,200  │    89ms     │    0.05%       │
│ /api/v1/bind          │   8,900  │    56ms     │    0.03%       │
└─────────────────────────────────────────────────────────────────┘
```

### 6.5 Heatmap Panel

Distribution over time:

```
┌─────────────────────────────────────────────────────────────────┐
│                Response Time Distribution                        │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│ 500ms │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░        │
│ 200ms │░░▒▒░░░░░░░░░░░░░░▒▒▒▒░░░░░░░░░░░░░░▒▒▒░░░░░░░░        │
│ 100ms │▒▒▓▓▒▒▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒▒▓▓▓▓▓▓▒▒▒▒▒▒▒▒        │
│  50ms │▓▓████▓▓▓▓▓▓▓▓▓▓████████▓▓▓▓▓▓▓▓████████▓▓▓▓▓▓        │
│  20ms │████████████████████████████████████████████████        │
│       └─────────────────────────────────────────────────        │
│        00:00    06:00    12:00    18:00    24:00                │
│                                                                  │
│   Density: ░ Low  ▒ Medium  ▓ High  █ Very High                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 7. Queries & Data Sources

### 7.1 PromQL Basics (for Prometheus)

PromQL is the query language for Prometheus:

```
┌─────────────────────────────────────────────────────────────────┐
│                     PROMQL BASICS                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   METRIC TYPES:                                                  │
│   ─────────────                                                  │
│   Counter   - Only goes up (requests_total, errors_total)        │
│   Gauge     - Can go up/down (temperature, memory_usage)         │
│   Histogram - Distribution (request_duration_seconds)            │
│   Summary   - Similar to histogram                               │
│                                                                  │
│   BASIC QUERIES:                                                 │
│   ─────────────                                                  │
│   http_requests_total                     # Raw metric           │
│   http_requests_total{job="api"}          # Filter by label      │
│   http_requests_total{status=~"5.."}      # Regex match          │
│                                                                  │
│   FUNCTIONS:                                                     │
│   ─────────────                                                  │
│   rate(metric[5m])        # Per-second rate over 5 minutes       │
│   increase(metric[1h])    # Total increase over 1 hour           │
│   sum(metric)             # Sum all series                       │
│   avg(metric)             # Average all series                   │
│   max(metric)             # Maximum value                        │
│   min(metric)             # Minimum value                        │
│                                                                  │
│   EXAMPLES:                                                      │
│   ─────────────                                                  │
│   # Request rate per second                                      │
│   rate(http_requests_total[5m])                                  │
│                                                                  │
│   # Error rate percentage                                        │
│   rate(http_errors_total[5m]) / rate(http_requests_total[5m])   │
│                                                                  │
│   # 95th percentile latency                                      │
│   histogram_quantile(0.95, rate(http_duration_bucket[5m]))      │
│                                                                  │
│   # Sum by service                                               │
│   sum by (service) (rate(http_requests_total[5m]))              │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 7.2 Common Query Patterns

```promql
# Request rate by endpoint
sum by (endpoint) (rate(http_requests_total[5m]))

# Error rate percentage
100 * sum(rate(http_requests_total{status=~"5.."}[5m]))
    / sum(rate(http_requests_total[5m]))

# Memory usage percentage
100 * process_resident_memory_bytes / machine_memory_bytes

# CPU usage
rate(process_cpu_seconds_total[5m]) * 100

# Top 5 endpoints by request count
topk(5, sum by (endpoint) (rate(http_requests_total[5m])))

# Latency percentiles
histogram_quantile(0.50, rate(http_request_duration_seconds_bucket[5m]))  # p50
histogram_quantile(0.95, rate(http_request_duration_seconds_bucket[5m]))  # p95
histogram_quantile(0.99, rate(http_request_duration_seconds_bucket[5m]))  # p99
```

### 7.3 Adding a Data Source

```
┌─────────────────────────────────────────────────────────────────┐
│              ADDING A DATA SOURCE                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   1. Go to Configuration → Data Sources                          │
│                                                                  │
│   2. Click "Add data source"                                     │
│                                                                  │
│   3. Select type (e.g., Prometheus)                              │
│                                                                  │
│   4. Configure:                                                  │
│      ┌────────────────────────────────────────────────────────┐ │
│      │ Name: Prometheus                                       │ │
│      │ URL:  http://prometheus:9090                           │ │
│      │ Access: Server (default)                               │ │
│      │ Scrape interval: 15s                                   │ │
│      └────────────────────────────────────────────────────────┘ │
│                                                                  │
│   5. Click "Save & Test"                                         │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. Alerting

### 8.1 Alert Rules

```
┌─────────────────────────────────────────────────────────────────┐
│                      ALERT RULES                                 │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Alert: High Error Rate                                         │
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │ Query:                                                   │   │
│   │ sum(rate(http_errors_total[5m]))                        │   │
│   │   / sum(rate(http_requests_total[5m])) > 0.05           │   │
│   │                                                          │   │
│   │ Condition: IS ABOVE 0.05 (5%)                           │   │
│   │ For: 5 minutes                                          │   │
│   │                                                          │   │
│   │ Severity: Critical                                       │   │
│   └─────────────────────────────────────────────────────────┘   │
│                                                                  │
│   States:                                                        │
│   🟢 OK       - Condition not met                               │
│   🟡 Pending  - Condition met, waiting for duration             │
│   🔴 Firing   - Condition met for required duration             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 8.2 Contact Points

Where alerts get sent:

| Contact Point | Use Case |
|---------------|----------|
| **Email** | Async notifications |
| **PagerDuty** | On-call rotation |
| **Webhook** | Custom integrations |
| **OpsGenie** | Alert management |

### 8.3 Notification Policies

Route alerts to the right people:

```
┌─────────────────────────────────────────────────────────────────┐
│                 NOTIFICATION POLICY                              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Root Policy                                                    │
│   └── Default contact: #alerts-channel                           │
│       │                                                          │
│       ├── If severity = critical                                 │
│       │   └── Contact: PagerDuty (on-call)                       │
│       │                                                          │
│       ├── If team = platform                                     │
│       │   └── Contact: #platform-alerts                          │
│       │                                                          │
│       └── If team = security                                     │
│           └── Contact: #security-alerts + Email                  │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 9. Grafana in DAT Platform

### 9.1 Accessing Grafana

```
┌─────────────────────────────────────────────────────────────────┐
│                   DAT GRAFANA ACCESS                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   URL: http://localhost:3001                                     │
│                                                                  │
│   Default Credentials:                                           │
│   Username: admin                                                │
│   Password: admin (change on first login)                        │
│                                                                  │
│   Pre-configured Data Sources:                                   │
│   • Prometheus (http://dat-prometheus:9090)                      │
│   • TimescaleDB (for audit data)                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 9.2 DAT Dashboards

```
┌─────────────────────────────────────────────────────────────────┐
│                  DAT PLATFORM DASHBOARDS                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   📊 Overview Dashboard                                          │
│      • Total requests                                            │
│      • Active agents                                             │
│      • Trust score distribution                                  │
│      • Service health status                                     │
│                                                                  │
│   📊 Service Dashboards                                          │
│      • Identity Service metrics                                  │
│      • Authorization Service metrics                             │
│      • Reputation Service metrics                                │
│      • Audit Service metrics                                     │
│                                                                  │
│   📊 Trust & Security Dashboard                                  │
│      • Trust score changes over time                             │
│      • Authorization decisions (allow/deny)                      │
│      • Dynamic scoping events                                    │
│      • Anomaly detection alerts                                  │
│                                                                  │
│   📊 Infrastructure Dashboard                                    │
│      • Container resource usage                                  │
│      • Database connections                                      │
│      • Redis operations                                          │
│      • Network traffic                                           │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 9.3 Key DAT Metrics

```promql
# Agent verification rate
rate(dat_agent_verifications_total[5m])

# Trust score distribution
histogram_quantile(0.5, dat_agent_trust_score_bucket)

# Authorization decisions
sum by (decision) (rate(dat_authorization_decisions_total[5m]))

# Dynamic scoping events
sum by (action) (rate(dat_dynamic_scoping_events_total[5m]))

# Audit log ingestion rate
rate(dat_audit_logs_ingested_total[5m])

# Service request latency (p99)
histogram_quantile(0.99, rate(dat_http_request_duration_seconds_bucket[5m]))
```

---

## 10. Best Practices

### 10.1 Dashboard Design

| Practice | Description |
|----------|-------------|
| **Clear titles** | Name panels descriptively |
| **Consistent time** | Use same time range across related panels |
| **Logical grouping** | Group related metrics together |
| **Use rows** | Organize panels into collapsible rows |
| **Don't overcrowd** | 4-8 panels per row max |
| **Add descriptions** | Document what panels show |

### 10.2 Query Optimization

```promql
# ❌ BAD - No time range
http_requests_total

# ✅ GOOD - Use rate with time range
rate(http_requests_total[5m])

# ❌ BAD - Too many series
http_requests_total

# ✅ GOOD - Aggregate appropriately
sum by (service) (rate(http_requests_total[5m]))

# ❌ BAD - High cardinality labels
http_requests_total{user_id="..."}  # Millions of series!

# ✅ GOOD - Use low-cardinality labels
http_requests_total{service="api", endpoint="/health"}
```

### 10.3 Alerting Best Practices

| Practice | Description |
|----------|-------------|
| **Alert on symptoms** | High error rate, not "disk 80% full" |
| **Set appropriate thresholds** | Avoid alert fatigue |
| **Use `for` duration** | Avoid flapping alerts |
| **Include runbook links** | How to fix the issue |
| **Test alerts** | Verify they fire correctly |

---

## 11. Hands-On Exercises

### Exercise 1: Explore Grafana UI

```
1. Open Grafana: http://localhost:3001
2. Login: admin / admin
3. Explore the sidebar:
   - Dashboards
   - Explore
   - Alerting
   - Configuration
4. Go to Explore
5. Select Prometheus data source
6. Enter query: up
7. Click "Run query"
8. See which services are up/down
```

### Exercise 2: Create Your First Panel

```
1. Click "+" → New Dashboard
2. Click "Add visualization"
3. Select "Prometheus" data source
4. Enter query: rate(process_cpu_seconds_total[5m]) * 100
5. Set title: "CPU Usage %"
6. In Panel options:
   - Unit: percent (0-100)
7. Click "Apply"
8. Click "Save" (name: "My First Dashboard")
```

### Exercise 3: Build a Multi-Panel Dashboard

```
1. Create new dashboard
2. Add panels for:

   Panel 1: Request Rate
   Query: sum(rate(http_requests_total[5m]))
   Type: Time series

   Panel 2: Error Rate
   Query: sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m])) * 100
   Type: Stat
   Unit: percent

   Panel 3: Memory Usage
   Query: process_resident_memory_bytes
   Type: Time series
   Unit: bytes

3. Arrange panels in a row
4. Save dashboard
```

### Exercise 4: Add Variables

```
1. Go to Dashboard Settings → Variables
2. Add new variable:
   Name: service
   Type: Query
   Data source: Prometheus
   Query: label_values(http_requests_total, service)

3. Update a panel query to use variable:
   rate(http_requests_total{service="$service"}[5m])

4. Save and test the dropdown
```

### Exercise 5: Create an Alert

```
1. Edit a panel (e.g., Error Rate)
2. Go to "Alert" tab
3. Click "Create alert rule from this panel"
4. Configure:
   - Name: High Error Rate
   - Condition: IS ABOVE 5
   - For: 5 minutes
5. Set notification:
   - Contact point: (configure one first)
6. Save
```

---

## Quick Reference Card

```
┌─────────────────────────────────────────────────────────────────┐
│                  GRAFANA QUICK REFERENCE                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ACCESS                                                          │
│  http://localhost:3001              DAT Grafana                  │
│  admin / admin                      Default credentials          │
│                                                                  │
│  NAVIGATION                                                      │
│  + → New Dashboard                  Create dashboard             │
│  Explore                            Ad-hoc queries               │
│  Dashboards → Browse                View all dashboards          │
│  Alerting → Alert rules             Manage alerts                │
│  Configuration → Data sources       Manage connections           │
│                                                                  │
│  KEYBOARD SHORTCUTS                                              │
│  Ctrl+S                             Save dashboard               │
│  Ctrl+D                             Open dashboard search        │
│  Ctrl+K                             Command palette              │
│  Esc                                Exit edit mode               │
│  t                                  Cycle time ranges            │
│  r                                  Refresh dashboard            │
│                                                                  │
│  COMMON PROMQL                                                   │
│  rate(metric[5m])                   Per-second rate              │
│  sum by (label) (metric)            Aggregate by label           │
│  histogram_quantile(0.95, ...)      95th percentile              │
│  increase(metric[1h])               Total increase               │
│                                                                  │
│  PANEL TYPES                                                     │
│  Time series                        Metrics over time            │
│  Stat                               Single value                 │
│  Gauge                              Value in range               │
│  Table                              Tabular data                 │
│  Heatmap                            Distribution                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

*Document maintained by DatOps Engineering Team*
