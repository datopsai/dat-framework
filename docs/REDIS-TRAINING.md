# Redis Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic programming knowledge, understanding of key-value concepts

---

## Table of Contents

1. [What is Redis?](#1-what-is-redis)
2. [Why Redis? The Problem It Solves](#2-why-redis-the-problem-it-solves)
3. [Core Concepts](#3-core-concepts)
4. [Data Types](#4-data-types)
5. [Essential Commands](#5-essential-commands)
6. [Persistence](#6-persistence)
7. [Pub/Sub Messaging](#7-pubsub-messaging)
8. [Transactions](#8-transactions)
9. [Redis in DAT Platform](#9-redis-in-dat-platform)
10. [Best Practices](#10-best-practices)
11. [Monitoring & Debugging](#11-monitoring--debugging)
12. [Hands-On Exercises](#12-hands-on-exercises)

---

## 1. What is Redis?

Redis (Remote Dictionary Server) is an **in-memory data structure store** used as:
- **Cache** — Store frequently accessed data for fast retrieval
- **Database** — Primary data store for certain use cases
- **Message Broker** — Pub/Sub messaging between services
- **Session Store** — Store user sessions
- **Rate Limiter** — Control API request rates

### Simple Analogy

```
┌─────────────────────────────────────────────────────────────────┐
│                    REDIS = SUPER FAST NOTEPAD                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Imagine you're a librarian:                                    │
│                                                                  │
│   📚 Database (PostgreSQL) = The entire library                  │
│      - All books organized on shelves                            │
│      - Takes time to find and retrieve                           │
│      - Permanent storage                                         │
│                                                                  │
│   📝 Redis = Your desk notepad                                   │
│      - Quick notes of popular books                              │
│      - Instant access                                            │
│      - "Harry Potter is on Shelf 3, Row 2"                       │
│      - Temporary (notepad can be cleared)                        │
│                                                                  │
│   When someone asks for Harry Potter:                            │
│   1. Check notepad (Redis) → Found? Return instantly!            │
│   2. Not in notepad? Go to shelves (Database)                    │
│   3. Write location in notepad for next time                     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Characteristics

| Feature | Description |
|---------|-------------|
| **In-Memory** | Data stored in RAM = blazing fast |
| **Single-Threaded** | One operation at a time = no race conditions |
| **Persistent** | Can save to disk (optional) |
| **Data Structures** | Not just key-value; lists, sets, hashes, etc. |
| **Atomic Operations** | Operations complete fully or not at all |

---

## 2. Why Redis? The Problem It Solves

### The Speed Problem

```
┌─────────────────────────────────────────────────────────────────┐
│                    LATENCY COMPARISON                            │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Operation                          Time                        │
│   ─────────────────────────────────────────────                  │
│   L1 Cache Reference                 0.5 ns                      │
│   RAM Reference                      100 ns                      │
│   Redis GET (local)                  ~0.1 ms    ◄── Super fast   │
│   SSD Read                           ~0.1 ms                     │
│   PostgreSQL Query (indexed)         ~1-10 ms                    │
│   PostgreSQL Query (complex)         ~100-1000 ms                │
│   Network Round Trip (same region)   ~0.5 ms                     │
│   Network Round Trip (cross-region)  ~100 ms                     │
│                                                                  │
│   Redis is 10-1000x faster than database queries!                │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Without Redis (Slow)

```
┌────────┐     ┌─────────┐     ┌────────────┐
│ Client │ ──► │   API   │ ──► │  Database  │
│        │ ◄── │ Server  │ ◄── │  (slow)    │
└────────┘     └─────────┘     └────────────┘
                                    │
                              100ms latency
                              High DB load
```

### With Redis (Fast)

```
┌────────┐     ┌─────────┐     ┌─────────┐
│ Client │ ──► │   API   │ ──► │  Redis  │  Cache HIT → 0.1ms
│        │ ◄── │ Server  │ ◄── │ (cache) │
└────────┘     └─────────┘     └────┬────┘
                                    │
                              Cache MISS
                                    │
                                    ▼
                              ┌────────────┐
                              │  Database  │
                              │  (backup)  │
                              └────────────┘
```

### Common Use Cases

| Use Case | Example |
|----------|---------|
| **Caching** | Cache database queries, API responses |
| **Session Storage** | Store user login sessions |
| **Rate Limiting** | Limit API requests per user |
| **Leaderboards** | Real-time gaming leaderboards |
| **Real-time Analytics** | Page view counters |
| **Message Queues** | Task queues, job processing |
| **Pub/Sub** | Real-time notifications |

---

## 3. Core Concepts

### 3.1 Key-Value Store

Everything in Redis is stored as key-value pairs:

```
┌─────────────────────────────────────────────────────────────────┐
│                      REDIS KEY-VALUE STORE                       │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   KEY                              VALUE                         │
│   ───────────────────────────────────────────────                │
│   "user:1001:name"                 "John Doe"                    │
│   "user:1001:email"                "john@example.com"            │
│   "session:abc123"                 "{user_id: 1001, ...}"        │
│   "cache:products:list"            "[{id:1}, {id:2}, ...]"       │
│   "rate:api:192.168.1.1"           "42"                          │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 Key Naming Convention

Use colons (`:`) to create namespaces:

```
# Pattern: object-type:id:field

user:1001:name          # User 1001's name
user:1001:email         # User 1001's email
session:abc123          # Session with ID abc123
cache:products:list     # Cached product list
agent:did:xyz:trust     # Agent trust score
rate_limit:api:user:42  # Rate limit for user 42
```

### 3.3 TTL (Time To Live)

Keys can automatically expire:

```bash
# Set key with expiration
SET session:abc123 "user_data" EX 3600    # Expires in 1 hour

# Check remaining time
TTL session:abc123                         # Returns seconds left

# Remove expiration
PERSIST session:abc123

# Set expiration on existing key
EXPIRE session:abc123 1800                 # 30 minutes
```

---

## 4. Data Types

Redis supports multiple data structures:

```
┌─────────────────────────────────────────────────────────────────┐
│                     REDIS DATA TYPES                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   STRING      "Hello World"           Most basic type            │
│                                                                  │
│   LIST        [A, B, C, D, E]         Ordered, duplicates OK     │
│                                                                  │
│   SET         {A, B, C, D}            Unique, unordered          │
│                                                                  │
│   SORTED SET  {A:1, B:2, C:3}         Unique, ordered by score   │
│                                                                  │
│   HASH        {name:"John",           Like a mini dictionary     │
│                age:"30"}                                         │
│                                                                  │
│   STREAM      [(id1,data), ...]       Append-only log            │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 4.1 Strings

The simplest type. Can store text, numbers, or binary data.

```bash
# Set and Get
SET name "John"
GET name                    # "John"

# Numbers (stored as strings, but can do math)
SET counter 10
INCR counter                # 11
INCRBY counter 5            # 16
DECR counter                # 15

# Set only if not exists
SETNX name "Jane"           # Fails, key exists

# Set with expiration
SETEX session:123 3600 "data"   # Expires in 1 hour

# Get multiple keys
MGET name counter session:123
```

### 4.2 Lists

Ordered collection of strings. Good for queues, recent items.

```bash
# Add to list
LPUSH mylist "first"        # Add to left (head)
RPUSH mylist "last"         # Add to right (tail)

# Get from list
LPOP mylist                 # Remove and return from left
RPOP mylist                 # Remove and return from right
LRANGE mylist 0 -1          # Get all elements
LRANGE mylist 0 9           # Get first 10 elements
LLEN mylist                 # Get length

# Use case: Recent activity feed
LPUSH user:1001:activity "Logged in"
LPUSH user:1001:activity "Viewed page"
LTRIM user:1001:activity 0 99   # Keep only last 100
LRANGE user:1001:activity 0 9   # Get last 10
```

### 4.3 Sets

Unordered collection of unique strings. Good for tags, unique visitors.

```bash
# Add to set
SADD myset "apple"
SADD myset "banana"
SADD myset "apple"          # Ignored, already exists

# Get members
SMEMBERS myset              # {"apple", "banana"}
SISMEMBER myset "apple"     # 1 (true)
SCARD myset                 # 2 (count)

# Set operations
SADD set1 "a" "b" "c"
SADD set2 "b" "c" "d"
SINTER set1 set2            # {"b", "c"} - intersection
SUNION set1 set2            # {"a", "b", "c", "d"} - union
SDIFF set1 set2             # {"a"} - difference

# Use case: Unique visitors today
SADD visitors:2026-02-05 "user:1001"
SADD visitors:2026-02-05 "user:1002"
SCARD visitors:2026-02-05   # Count unique visitors
```

### 4.4 Sorted Sets (ZSets)

Like sets, but each member has a score. Auto-sorted by score.

```bash
# Add with score
ZADD leaderboard 100 "player1"
ZADD leaderboard 200 "player2"
ZADD leaderboard 150 "player3"

# Get by rank
ZRANGE leaderboard 0 -1                 # All, lowest to highest
ZREVRANGE leaderboard 0 -1              # All, highest to lowest
ZREVRANGE leaderboard 0 2 WITHSCORES    # Top 3 with scores

# Get by score range
ZRANGEBYSCORE leaderboard 100 200       # Scores between 100-200

# Get rank
ZRANK leaderboard "player1"             # 0 (lowest score)
ZREVRANK leaderboard "player2"          # 0 (highest score)

# Increment score
ZINCRBY leaderboard 50 "player1"        # player1 now has 150

# Use case: Trust scores in DAT
ZADD agent:trust:scores 85.5 "did:dat:agent1"
ZADD agent:trust:scores 72.3 "did:dat:agent2"
ZREVRANGE agent:trust:scores 0 9        # Top 10 trusted agents
```

### 4.5 Hashes

Like a dictionary/object. Good for storing objects.

```bash
# Set fields
HSET user:1001 name "John"
HSET user:1001 email "john@example.com"
HSET user:1001 age "30"

# Or set multiple at once
HMSET user:1001 name "John" email "john@example.com" age "30"

# Get fields
HGET user:1001 name                     # "John"
HMGET user:1001 name email              # ["John", "john@example.com"]
HGETALL user:1001                       # {name:"John", email:"...", age:"30"}

# Check/Count
HEXISTS user:1001 name                  # 1 (true)
HLEN user:1001                          # 3 (field count)

# Increment
HINCRBY user:1001 age 1                 # 31

# Use case: Agent metadata in DAT
HSET agent:did:xyz name "TradingBot"
HSET agent:did:xyz owner "user:1001"
HSET agent:did:xyz trust_score "85.5"
HSET agent:did:xyz status "active"
```

---

## 5. Essential Commands

### 5.1 Command Cheat Sheet

```
┌─────────────────────────────────────────────────────────────────┐
│                   REDIS COMMAND CHEAT SHEET                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  KEYS & GENERAL                                                  │
│  ─────────────────────────────────────────                       │
│  KEYS pattern          Find keys matching pattern                │
│  EXISTS key            Check if key exists                       │
│  DEL key               Delete key                                │
│  EXPIRE key seconds    Set expiration                            │
│  TTL key               Get time to live                          │
│  TYPE key              Get data type                             │
│  RENAME key newkey     Rename key                                │
│                                                                  │
│  STRINGS                                                         │
│  ─────────────────────────────────────────                       │
│  SET key value         Set value                                 │
│  GET key               Get value                                 │
│  INCR/DECR key         Increment/Decrement                       │
│  APPEND key value      Append to string                          │
│                                                                  │
│  LISTS                                                           │
│  ─────────────────────────────────────────                       │
│  LPUSH/RPUSH key val   Add to left/right                         │
│  LPOP/RPOP key         Remove from left/right                    │
│  LRANGE key start end  Get range                                 │
│  LLEN key              Get length                                │
│                                                                  │
│  SETS                                                            │
│  ─────────────────────────────────────────                       │
│  SADD key member       Add to set                                │
│  SREM key member       Remove from set                           │
│  SMEMBERS key          Get all members                           │
│  SISMEMBER key member  Check membership                          │
│                                                                  │
│  SORTED SETS                                                     │
│  ─────────────────────────────────────────                       │
│  ZADD key score member Add with score                            │
│  ZRANGE key start end  Get by rank                               │
│  ZREVRANGE key s e     Get by rank (descending)                  │
│  ZSCORE key member     Get score                                 │
│                                                                  │
│  HASHES                                                          │
│  ─────────────────────────────────────────                       │
│  HSET key field value  Set field                                 │
│  HGET key field        Get field                                 │
│  HGETALL key           Get all fields                            │
│  HDEL key field        Delete field                              │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 5.2 Connecting to Redis

```bash
# Connect to local Redis
redis-cli

# Connect to remote Redis
redis-cli -h hostname -p 6379

# Connect with password
redis-cli -h hostname -p 6379 -a password

# Connect to DAT Redis container
docker exec -it dat-redis redis-cli
```

### 5.3 Useful Commands

```bash
# Ping (check connection)
PING                        # Returns "PONG"

# Get server info
INFO                        # All info
INFO memory                 # Memory usage
INFO stats                  # Statistics

# Get database size
DBSIZE                      # Number of keys

# Find keys (use with caution in production!)
KEYS user:*                 # All keys starting with "user:"
SCAN 0 MATCH user:* COUNT 100  # Safer iteration

# Flush database (DANGEROUS!)
FLUSHDB                     # Clear current database
FLUSHALL                    # Clear all databases

# Monitor commands in real-time
MONITOR                     # See all commands (Ctrl+C to stop)
```

---

## 6. Persistence

Redis stores data in memory, but can persist to disk:

### 6.1 RDB (Snapshotting)

Creates point-in-time snapshots of your data.

```
┌─────────────────────────────────────────────────────────────────┐
│                         RDB SNAPSHOT                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Time ─────────────────────────────────────────────────►        │
│                                                                  │
│   Memory:  [Data] ──────────────────────────────────────         │
│                     │              │              │               │
│                     ▼              ▼              ▼               │
│   Disk:         [Snapshot]    [Snapshot]    [Snapshot]           │
│                  dump.rdb      dump.rdb      dump.rdb            │
│                                                                  │
│   Pros:                                                          │
│   ✅ Compact single file                                         │
│   ✅ Good for backups                                            │
│   ✅ Fast restart                                                │
│                                                                  │
│   Cons:                                                          │
│   ❌ Data loss between snapshots                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

Configuration:
```
# redis.conf
save 900 1      # Save if 1 key changed in 900 seconds
save 300 10     # Save if 10 keys changed in 300 seconds
save 60 10000   # Save if 10000 keys changed in 60 seconds
```

### 6.2 AOF (Append-Only File)

Logs every write operation.

```
┌─────────────────────────────────────────────────────────────────┐
│                       AOF LOGGING                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Commands:     SET x 1 ──► INCR x ──► SET y 2 ──► DEL x        │
│                     │          │          │          │           │
│                     ▼          ▼          ▼          ▼           │
│   AOF File:    [SET x 1] [INCR x] [SET y 2] [DEL x]             │
│                                                                  │
│   Recovery: Replay all commands to rebuild state                 │
│                                                                  │
│   Pros:                                                          │
│   ✅ Minimal data loss (can sync every second)                   │
│   ✅ Human-readable log                                          │
│                                                                  │
│   Cons:                                                          │
│   ❌ Larger files than RDB                                       │
│   ❌ Slower restart (must replay commands)                       │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

Configuration:
```
# redis.conf
appendonly yes
appendfsync everysec    # Sync every second (recommended)
# appendfsync always    # Sync every command (slowest, safest)
# appendfsync no        # Let OS decide (fastest, risky)
```

### 6.3 Recommendation

Use **both** for production:
- RDB for backups and fast recovery
- AOF for minimal data loss

---

## 7. Pub/Sub Messaging

Redis can act as a message broker:

```
┌─────────────────────────────────────────────────────────────────┐
│                     REDIS PUB/SUB                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   PUBLISHER                                SUBSCRIBERS           │
│   ┌─────────────┐                         ┌─────────────┐       │
│   │  Service A  │ ── PUBLISH ──►          │  Service B  │       │
│   │             │    "news"     │          │ (subscribed)│       │
│   └─────────────┘               │          └─────────────┘       │
│                                 │                                │
│                           ┌─────┴─────┐    ┌─────────────┐       │
│                           │   Redis   │    │  Service C  │       │
│                           │  Channel  │───►│ (subscribed)│       │
│                           │  "news"   │    └─────────────┘       │
│                           └───────────┘                          │
│                                                                  │
│   Messages are NOT persisted - subscribers must be connected     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Commands

```bash
# Terminal 1: Subscribe to channel
SUBSCRIBE news
SUBSCRIBE news alerts      # Multiple channels
PSUBSCRIBE news:*          # Pattern subscribe

# Terminal 2: Publish messages
PUBLISH news "Breaking: Redis is awesome!"
PUBLISH news:sports "Goal scored!"

# Check subscribers
PUBSUB CHANNELS            # List active channels
PUBSUB NUMSUB news         # Count subscribers
```

### Use Case in DAT: Trust Score Updates

```bash
# When agent trust score changes
PUBLISH agent:trust:updates '{"agent_id": "did:dat:xyz", "new_score": 85.5}'

# Services subscribed to this channel get notified instantly
```

---

## 8. Transactions

Redis supports atomic transactions:

### 8.1 MULTI/EXEC

```bash
# Start transaction
MULTI

# Queue commands (not executed yet)
SET balance:1001 100
DECRBY balance:1001 30
INCRBY balance:1002 30

# Execute all commands atomically
EXEC

# Or abort transaction
DISCARD
```

### 8.2 WATCH (Optimistic Locking)

```bash
# Watch a key for changes
WATCH balance:1001

# Start transaction
MULTI
DECRBY balance:1001 50
INCRBY balance:1002 50
EXEC

# If balance:1001 was modified by another client between
# WATCH and EXEC, the transaction fails (returns nil)
```

---

## 9. Redis in DAT Platform

### 9.1 How DAT Uses Redis

```
┌─────────────────────────────────────────────────────────────────┐
│                    REDIS IN DAT PLATFORM                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   USE CASE                        KEY PATTERN                    │
│   ────────────────────────────────────────────────               │
│                                                                  │
│   1. TRUST SCORE CACHE                                           │
│      Cache agent trust scores     agent:trust:{did}              │
│      TTL: 5 minutes                                              │
│                                                                  │
│   2. SESSION STORAGE                                             │
│      User sessions                session:{session_id}           │
│      TTL: 24 hours                                               │
│                                                                  │
│   3. RATE LIMITING                                               │
│      API rate limits              rate:{endpoint}:{client_id}    │
│      TTL: 1 minute (sliding)                                     │
│                                                                  │
│   4. AUTHORIZATION CACHE                                         │
│      Permission lookups           auth:{agent_id}:{resource}     │
│      TTL: 1 minute                                               │
│                                                                  │
│   5. PUB/SUB EVENTS                                              │
│      Trust score updates          channel: agent:trust:updates   │
│      Agent status changes         channel: agent:status          │
│                                                                  │
│   6. LEADERBOARD                                                 │
│      Top trusted agents           sorted set: trust:leaderboard  │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 9.2 Example: Trust Score Caching

```javascript
// Node.js example

const redis = require('redis');
const client = redis.createClient({ url: 'redis://dat-redis:6379' });

async function getTrustScore(agentDid) {
  const cacheKey = `agent:trust:${agentDid}`;

  // Try cache first
  const cached = await client.get(cacheKey);
  if (cached) {
    console.log('Cache HIT');
    return JSON.parse(cached);
  }

  console.log('Cache MISS - fetching from database');

  // Fetch from database
  const score = await database.query(
    'SELECT trust_score FROM agents WHERE did = $1',
    [agentDid]
  );

  // Store in cache with 5 minute TTL
  await client.setEx(cacheKey, 300, JSON.stringify(score));

  return score;
}

// Invalidate cache when trust score changes
async function updateTrustScore(agentDid, newScore) {
  await database.query(
    'UPDATE agents SET trust_score = $1 WHERE did = $2',
    [newScore, agentDid]
  );

  // Delete cached value
  await client.del(`agent:trust:${agentDid}`);

  // Publish update event
  await client.publish('agent:trust:updates', JSON.stringify({
    agent_id: agentDid,
    new_score: newScore,
    timestamp: Date.now()
  }));
}
```

### 9.3 Example: Rate Limiting

```javascript
async function checkRateLimit(clientId, endpoint, limit = 100, windowSec = 60) {
  const key = `rate:${endpoint}:${clientId}`;

  const current = await client.incr(key);

  if (current === 1) {
    // First request, set expiration
    await client.expire(key, windowSec);
  }

  if (current > limit) {
    return { allowed: false, remaining: 0 };
  }

  return { allowed: true, remaining: limit - current };
}

// Usage
const result = await checkRateLimit('user:1001', '/api/verify', 100, 60);
if (!result.allowed) {
  throw new Error('Rate limit exceeded');
}
```

### 9.4 Connecting to DAT Redis

```bash
# Access Redis CLI in DAT
docker exec -it dat-redis redis-cli

# Common commands to check DAT data
KEYS agent:*                    # List agent keys
KEYS session:*                  # List sessions
DBSIZE                          # Total keys
INFO memory                     # Memory usage
```

---

## 10. Best Practices

### 10.1 Key Naming

```bash
# ✅ GOOD - Use colons for namespaces
user:1001:profile
agent:did:xyz:trust
cache:products:category:electronics

# ❌ BAD - No structure
user1001profile
agentTrustXyz
productsElectronics
```

### 10.2 Memory Management

```bash
# Set memory limit in redis.conf
maxmemory 256mb

# Eviction policy when memory full
maxmemory-policy allkeys-lru    # Remove least recently used
# Other options: volatile-lru, allkeys-random, noeviction
```

### 10.3 Key Expiration

```bash
# ✅ ALWAYS set TTL for cache data
SETEX cache:query:123 3600 "result"    # 1 hour

# ❌ Don't let cache grow indefinitely
SET cache:query:123 "result"            # No expiration = memory leak
```

### 10.4 Avoid Expensive Commands

```bash
# ❌ AVOID in production (blocks server)
KEYS *                  # Scans entire database

# ✅ USE instead
SCAN 0 MATCH user:* COUNT 100    # Iterates safely
```

### 10.5 Connection Pooling

```javascript
// ✅ GOOD - Reuse connections
const client = redis.createClient();
await client.connect();
// Use same client for all operations

// ❌ BAD - New connection per request
async function getData() {
  const client = redis.createClient();  // Don't do this!
  await client.connect();
  const data = await client.get('key');
  await client.disconnect();
  return data;
}
```

---

## 11. Monitoring & Debugging

### 11.1 Redis CLI Commands

```bash
# Server info
INFO                            # All info
INFO memory                     # Memory stats
INFO stats                      # Command stats
INFO replication                # Replication status

# Real-time monitoring
MONITOR                         # See all commands (CTRL+C to stop)

# Slow query log
SLOWLOG GET 10                  # Last 10 slow queries

# Memory analysis
MEMORY USAGE key                # Memory used by specific key
MEMORY DOCTOR                   # Memory issues report

# Client connections
CLIENT LIST                     # All connected clients
```

### 11.2 Key Metrics to Watch

| Metric | Command | Healthy Value |
|--------|---------|---------------|
| Memory Used | `INFO memory` | < 80% of maxmemory |
| Connected Clients | `INFO clients` | < max connections |
| Hit Rate | `INFO stats` | > 90% ideal |
| Blocked Clients | `INFO clients` | 0 |
| Evicted Keys | `INFO stats` | Low |

### 11.3 Debugging Tips

```bash
# Check if key exists and its type
EXISTS mykey
TYPE mykey

# Check TTL
TTL mykey                       # -1 = no expiration, -2 = doesn't exist

# Debug object
DEBUG OBJECT mykey              # Internal details

# Check memory of specific key
MEMORY USAGE mykey
```

---

## 12. Hands-On Exercises

### Exercise 1: Basic Operations

```bash
# Connect to Redis
docker exec -it dat-redis redis-cli

# 1. Set and get a value
SET greeting "Hello, DAT!"
GET greeting

# 2. Set with expiration
SETEX temp_key 30 "I will disappear in 30 seconds"
TTL temp_key
# Wait 30 seconds...
GET temp_key    # Should return nil

# 3. Increment a counter
SET visitor_count 0
INCR visitor_count
INCR visitor_count
INCRBY visitor_count 10
GET visitor_count    # Should be 12
```

### Exercise 2: Working with Lists

```bash
# Create a task queue
LPUSH tasks "Send email"
LPUSH tasks "Process payment"
LPUSH tasks "Update inventory"

# Check queue
LRANGE tasks 0 -1
LLEN tasks

# Process tasks (FIFO)
RPOP tasks    # "Send email"
RPOP tasks    # "Process payment"
LRANGE tasks 0 -1    # Only "Update inventory" left
```

### Exercise 3: Building a Leaderboard

```bash
# Add players with scores
ZADD leaderboard 1500 "Alice"
ZADD leaderboard 2000 "Bob"
ZADD leaderboard 1800 "Charlie"
ZADD leaderboard 2200 "Diana"

# Get top 3
ZREVRANGE leaderboard 0 2 WITHSCORES

# Get Alice's rank (0-indexed)
ZREVRANK leaderboard "Alice"

# Update score
ZINCRBY leaderboard 500 "Alice"

# Get new top 3
ZREVRANGE leaderboard 0 2 WITHSCORES
```

### Exercise 4: Hash for User Profile

```bash
# Create user profile
HSET user:1001 name "John Doe"
HSET user:1001 email "john@example.com"
HSET user:1001 login_count 0

# Get all fields
HGETALL user:1001

# Update login count
HINCRBY user:1001 login_count 1

# Get specific fields
HMGET user:1001 name login_count
```

### Exercise 5: Pub/Sub Communication

```bash
# Terminal 1: Subscribe
SUBSCRIBE notifications

# Terminal 2: Publish
PUBLISH notifications "New agent registered: did:dat:agent123"
PUBLISH notifications "Trust score updated: did:dat:agent456 -> 85.5"

# Watch Terminal 1 receive messages
```

### Exercise 6: Simple Rate Limiter

```bash
# Simulate rate limiting (10 requests per minute)
# First, set up the counter
SETEX rate:user:1001 60 1

# Increment for each request
INCR rate:user:1001
INCR rate:user:1001
# ... continue until 10

# Check current count
GET rate:user:1001

# After 10, should reject (application logic)
```

---

## Quick Reference Card

```
┌─────────────────────────────────────────────────────────────────┐
│                   REDIS QUICK REFERENCE                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  CONNECT                                                         │
│  redis-cli                      Local connection                 │
│  redis-cli -h host -p 6379      Remote connection                │
│  docker exec -it dat-redis redis-cli  DAT Redis                  │
│                                                                  │
│  STRINGS                                                         │
│  SET key value                  Set value                        │
│  GET key                        Get value                        │
│  SETEX key sec value            Set with expiration              │
│  INCR/DECR key                  Increment/Decrement              │
│                                                                  │
│  LISTS                                                           │
│  LPUSH/RPUSH key value          Add to list                      │
│  LPOP/RPOP key                  Remove from list                 │
│  LRANGE key 0 -1                Get all                          │
│                                                                  │
│  SETS                                                            │
│  SADD key member                Add to set                       │
│  SMEMBERS key                   Get all members                  │
│  SISMEMBER key member           Check membership                 │
│                                                                  │
│  SORTED SETS                                                     │
│  ZADD key score member          Add with score                   │
│  ZREVRANGE key 0 9              Top 10 by score                  │
│  ZRANK key member               Get rank                         │
│                                                                  │
│  HASHES                                                          │
│  HSET key field value           Set field                        │
│  HGET key field                 Get field                        │
│  HGETALL key                    Get all fields                   │
│                                                                  │
│  KEYS                                                            │
│  KEYS pattern                   Find keys (careful!)             │
│  TTL key                        Get expiration                   │
│  DEL key                        Delete key                       │
│  EXISTS key                     Check existence                  │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

*Document maintained by DatOps Engineering Team*
