# PostgreSQL Training Guide for Fresh Graduates

**Last Updated:** February 5, 2026
**Audience:** Fresh college graduates joining the engineering team
**Prerequisites:** Basic SQL knowledge

---

## Table of Contents

1. [What is PostgreSQL?](#1-what-is-postgresql)
2. [Why PostgreSQL?](#2-why-postgresql)
3. [Core Concepts](#3-core-concepts)
4. [Data Types](#4-data-types)
5. [Essential SQL Commands](#5-essential-sql-commands)
6. [Indexes](#6-indexes)
7. [Transactions](#7-transactions)
8. [JSON Support](#8-json-support)
9. [PostgreSQL in DAT Platform](#9-postgresql-in-dat-platform)
10. [Best Practices](#10-best-practices)
11. [Monitoring & Debugging](#11-monitoring--debugging)
12. [Hands-On Exercises](#12-hands-on-exercises)

---

## 1. What is PostgreSQL?

PostgreSQL (often called "Postgres") is a powerful, open-source **relational database management system** (RDBMS) known for reliability, data integrity, and advanced features.

### Simple Analogy

```
┌─────────────────────────────────────────────────────────────────┐
│           POSTGRESQL = ORGANIZED FILING CABINET                  │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Think of a company's filing system:                            │
│                                                                  │
│   📁 Filing Cabinet (Database)                                   │
│   ├── 📂 Drawer: Employees (Table)                               │
│   │   ├── File: John Doe (Row)                                   │
│   │   │   ├── Name: John Doe (Column)                            │
│   │   │   ├── ID: 1001                                           │
│   │   │   └── Department: Engineering                            │
│   │   └── File: Jane Smith (Row)                                 │
│   │       └── ...                                                │
│   │                                                              │
│   ├── 📂 Drawer: Departments (Table)                             │
│   │   └── ...                                                    │
│   │                                                              │
│   └── 📂 Drawer: Projects (Table)                                │
│       └── ...                                                    │
│                                                                  │
│   Key features:                                                  │
│   • Organized structure (schemas, tables)                        │
│   • Fast retrieval (indexes)                                     │
│   • Data integrity (constraints)                                 │
│   • Relationships (foreign keys)                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Characteristics

| Feature | Description |
|---------|-------------|
| **ACID Compliant** | Reliable transactions |
| **Extensible** | Custom types, functions, operators |
| **JSON/JSONB** | Native JSON support |
| **Full-Text Search** | Built-in text search |
| **Replication** | Master-replica setups |
| **Open Source** | Free, PostgreSQL License |

---

## 2. Why PostgreSQL?

### Database Comparison

```
┌─────────────────────────────────────────────────────────────────┐
│                  DATABASE COMPARISON                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   PostgreSQL vs MySQL vs MongoDB                                 │
│                                                                  │
│   ┌─────────────┬────────────┬────────────┬────────────┐        │
│   │ Feature     │ PostgreSQL │ MySQL      │ MongoDB    │        │
│   ├─────────────┼────────────┼────────────┼────────────┤        │
│   │ Type        │ Relational │ Relational │ Document   │        │
│   │ ACID        │ ✓ Full     │ ✓ InnoDB   │ ~ Limited  │        │
│   │ JSON        │ ✓ JSONB    │ ✓ JSON     │ ✓ Native   │        │
│   │ Full-Text   │ ✓ Built-in │ ✓ Built-in │ ✓ Atlas    │        │
│   │ Joins       │ ✓ Advanced │ ✓ Standard │ ~ Lookup   │        │
│   │ Extensions  │ ✓ Many     │ ~ Limited  │ ~ Limited  │        │
│   │ Complexity  │ Any        │ Simple-Med │ Document   │        │
│   └─────────────┴────────────┴────────────┴────────────┘        │
│                                                                  │
│   When to use PostgreSQL:                                        │
│   ✓ Complex queries and joins                                    │
│   ✓ Data integrity is critical                                   │
│   ✓ Need advanced features (CTEs, window functions)              │
│   ✓ Mix of relational and JSON data                              │
│   ✓ PostGIS for geospatial data                                  │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### ACID Properties

```
┌─────────────────────────────────────────────────────────────────┐
│                    ACID PROPERTIES                               │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   A - Atomicity                                                  │
│       Transaction is all-or-nothing                              │
│       Either all changes commit, or none do                      │
│                                                                  │
│   C - Consistency                                                │
│       Database moves from one valid state to another             │
│       Constraints are always enforced                            │
│                                                                  │
│   I - Isolation                                                  │
│       Concurrent transactions don't interfere                    │
│       Each sees consistent view of data                          │
│                                                                  │
│   D - Durability                                                 │
│       Once committed, data survives crashes                      │
│       Written to disk before confirming                          │
│                                                                  │
│   Example (Bank Transfer):                                       │
│   BEGIN;                                                         │
│     UPDATE accounts SET balance = balance - 100 WHERE id = 1;   │
│     UPDATE accounts SET balance = balance + 100 WHERE id = 2;   │
│   COMMIT;  -- Both happen or neither happens                    │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Concepts

### 3.1 Database Structure

```
┌─────────────────────────────────────────────────────────────────┐
│                  DATABASE HIERARCHY                              │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   PostgreSQL Server                                              │
│   └── Database: dat_platform                                     │
│       ├── Schema: public (default)                               │
│       │   ├── Table: agents                                      │
│       │   │   ├── Column: id (uuid)                              │
│       │   │   ├── Column: did (text)                             │
│       │   │   ├── Column: name (text)                            │
│       │   │   └── Column: created_at (timestamp)                 │
│       │   │                                                      │
│       │   ├── Table: trust_scores                                │
│       │   └── Table: audit_logs                                  │
│       │                                                          │
│       └── Schema: auth                                           │
│           ├── Table: users                                       │
│           └── Table: sessions                                    │
│                                                                  │
│   Schemas = Namespaces to organize tables                        │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 Tables and Rows

```sql
-- Table definition
CREATE TABLE agents (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    did         TEXT UNIQUE NOT NULL,
    name        TEXT NOT NULL,
    owner_id    UUID REFERENCES users(id),
    status      TEXT DEFAULT 'active',
    metadata    JSONB,
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Row example
┌──────────────────────────────────────────────────────────────────┐
│ id       │ did           │ name      │ status │ created_at       │
├──────────┼───────────────┼───────────┼────────┼──────────────────┤
│ abc-123  │ did:dat:xyz   │ TradingBot│ active │ 2026-02-05 10:00 │
│ def-456  │ did:dat:abc   │ DataAgent │ active │ 2026-02-05 11:00 │
└──────────┴───────────────┴───────────┴────────┴──────────────────┘
```

### 3.3 Relationships

```
┌─────────────────────────────────────────────────────────────────┐
│                    TABLE RELATIONSHIPS                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   users                          agents                          │
│   ┌─────────────────┐           ┌─────────────────┐             │
│   │ id (PK)         │◄──────────│ owner_id (FK)   │             │
│   │ email           │     1:N   │ id (PK)         │             │
│   │ name            │           │ did             │             │
│   └─────────────────┘           │ name            │             │
│                                 └─────────────────┘             │
│                                         │                        │
│                                         │ 1:N                    │
│                                         ▼                        │
│                                 ┌─────────────────┐             │
│                                 │ trust_scores    │             │
│                                 │ agent_id (FK)   │             │
│                                 │ score           │             │
│                                 │ calculated_at   │             │
│                                 └─────────────────┘             │
│                                                                  │
│   PK = Primary Key (unique identifier)                           │
│   FK = Foreign Key (reference to another table)                  │
│   1:N = One-to-Many relationship                                 │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 4. Data Types

### 4.1 Common Types

| Type | Description | Example |
|------|-------------|---------|
| `INTEGER` | Whole numbers | `42` |
| `BIGINT` | Large whole numbers | `9223372036854775807` |
| `NUMERIC(p,s)` | Exact decimal | `NUMERIC(10,2)` → `12345678.90` |
| `TEXT` | Variable-length string | `'Hello World'` |
| `VARCHAR(n)` | String with max length | `VARCHAR(255)` |
| `BOOLEAN` | True/False | `TRUE`, `FALSE` |
| `TIMESTAMP` | Date and time | `'2026-02-05 10:30:00'` |
| `TIMESTAMPTZ` | Timestamp with timezone | `'2026-02-05 10:30:00+00'` |
| `DATE` | Date only | `'2026-02-05'` |
| `UUID` | Universally unique ID | `'550e8400-e29b-41d4-a716-446655440000'` |
| `JSONB` | Binary JSON | `'{"key": "value"}'` |
| `ARRAY` | Array of values | `'{1,2,3}'`, `ARRAY[1,2,3]` |

### 4.2 Choosing Types

```
┌─────────────────────────────────────────────────────────────────┐
│                  CHOOSING DATA TYPES                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   For IDs:                                                       │
│   ├── UUID     → Distributed systems, no coordination needed    │
│   ├── SERIAL   → Auto-increment, simpler but sequential         │
│   └── BIGSERIAL→ Large auto-increment                           │
│                                                                  │
│   For Text:                                                      │
│   ├── TEXT     → Variable length, most flexible                 │
│   ├── VARCHAR  → When you need max length constraint            │
│   └── CHAR     → Fixed length (rarely used)                     │
│                                                                  │
│   For Numbers:                                                   │
│   ├── INTEGER  → Most whole numbers (-2B to +2B)                │
│   ├── BIGINT   → Very large numbers                             │
│   ├── NUMERIC  → Exact decimals (money!)                        │
│   └── FLOAT    → Approximate decimals (scientific)              │
│                                                                  │
│   For Time:                                                      │
│   ├── TIMESTAMPTZ → Always use this for timestamps!             │
│   ├── DATE     → Date only                                      │
│   └── INTERVAL → Duration ('1 day', '2 hours')                  │
│                                                                  │
│   For Structured Data:                                           │
│   ├── JSONB    → Flexible schema, queryable                     │
│   └── Arrays   → Lists of same type                             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 5. Essential SQL Commands

### 5.1 CRUD Operations

```sql
-- CREATE (Insert)
INSERT INTO agents (did, name, owner_id)
VALUES ('did:dat:agent1', 'TradingBot', 'user-uuid-123');

-- INSERT multiple rows
INSERT INTO agents (did, name) VALUES
  ('did:dat:agent2', 'DataBot'),
  ('did:dat:agent3', 'AnalyticsBot');

-- READ (Select)
SELECT * FROM agents;
SELECT id, name FROM agents WHERE status = 'active';
SELECT * FROM agents WHERE created_at > '2026-01-01';
SELECT * FROM agents ORDER BY created_at DESC LIMIT 10;

-- UPDATE
UPDATE agents SET status = 'inactive' WHERE id = 'uuid-123';
UPDATE agents SET
  name = 'NewName',
  updated_at = CURRENT_TIMESTAMP
WHERE did = 'did:dat:agent1';

-- DELETE
DELETE FROM agents WHERE status = 'inactive';
DELETE FROM agents WHERE id = 'uuid-123';
```

### 5.2 Filtering and Sorting

```sql
-- WHERE conditions
SELECT * FROM agents WHERE status = 'active';
SELECT * FROM agents WHERE created_at > '2026-01-01';
SELECT * FROM agents WHERE name LIKE 'Trading%';
SELECT * FROM agents WHERE name ILIKE '%bot%';  -- Case insensitive
SELECT * FROM agents WHERE id IN ('uuid1', 'uuid2');
SELECT * FROM agents WHERE score BETWEEN 50 AND 100;
SELECT * FROM agents WHERE metadata IS NOT NULL;

-- AND/OR
SELECT * FROM agents
WHERE status = 'active' AND score > 80;

SELECT * FROM agents
WHERE status = 'active' OR status = 'pending';

-- ORDER BY
SELECT * FROM agents ORDER BY created_at DESC;
SELECT * FROM agents ORDER BY score DESC, name ASC;

-- LIMIT and OFFSET (pagination)
SELECT * FROM agents ORDER BY created_at DESC LIMIT 10;
SELECT * FROM agents ORDER BY created_at DESC LIMIT 10 OFFSET 20;
```

### 5.3 Joins

```sql
-- INNER JOIN (only matching rows)
SELECT a.name, u.email
FROM agents a
INNER JOIN users u ON a.owner_id = u.id;

-- LEFT JOIN (all left rows, matching right rows)
SELECT a.name, u.email
FROM agents a
LEFT JOIN users u ON a.owner_id = u.id;

-- Multiple joins
SELECT
  a.name AS agent_name,
  u.email AS owner_email,
  ts.score AS trust_score
FROM agents a
LEFT JOIN users u ON a.owner_id = u.id
LEFT JOIN trust_scores ts ON a.id = ts.agent_id;
```

### 5.4 Aggregations

```sql
-- COUNT
SELECT COUNT(*) FROM agents;
SELECT COUNT(*) FROM agents WHERE status = 'active';
SELECT status, COUNT(*) FROM agents GROUP BY status;

-- SUM, AVG, MIN, MAX
SELECT AVG(score) FROM trust_scores;
SELECT MIN(score), MAX(score), AVG(score) FROM trust_scores;

-- GROUP BY
SELECT
  status,
  COUNT(*) as count,
  AVG(score) as avg_score
FROM agents
GROUP BY status;

-- HAVING (filter groups)
SELECT owner_id, COUNT(*) as agent_count
FROM agents
GROUP BY owner_id
HAVING COUNT(*) > 5;
```

### 5.5 Subqueries and CTEs

```sql
-- Subquery
SELECT * FROM agents
WHERE owner_id IN (
  SELECT id FROM users WHERE role = 'admin'
);

-- Common Table Expression (CTE)
WITH active_agents AS (
  SELECT * FROM agents WHERE status = 'active'
),
high_trust AS (
  SELECT agent_id FROM trust_scores WHERE score > 80
)
SELECT a.*
FROM active_agents a
WHERE a.id IN (SELECT agent_id FROM high_trust);

-- Recursive CTE (for hierarchies)
WITH RECURSIVE org_tree AS (
  SELECT id, name, parent_id, 0 as depth
  FROM organizations
  WHERE parent_id IS NULL

  UNION ALL

  SELECT o.id, o.name, o.parent_id, t.depth + 1
  FROM organizations o
  JOIN org_tree t ON o.parent_id = t.id
)
SELECT * FROM org_tree;
```

---

## 6. Indexes

### 6.1 What Are Indexes?

```
┌─────────────────────────────────────────────────────────────────┐
│                    INDEXES EXPLAINED                             │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Without Index (Full Table Scan):                               │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │ Check row 1... no match                                  │   │
│   │ Check row 2... no match                                  │   │
│   │ Check row 3... no match                                  │   │
│   │ ... check ALL rows ...                                   │   │
│   │ Check row 999,999... FOUND!                              │   │
│   └─────────────────────────────────────────────────────────┘   │
│   Time: O(n) - 1 million rows = 1 million checks                │
│                                                                  │
│   With Index (B-Tree Lookup):                                    │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │              [M]                                         │   │
│   │             /   \                                        │   │
│   │          [F]     [T]                                     │   │
│   │         /  \    /   \                                    │   │
│   │       [C] [J] [P]   [X]                                  │   │
│   │       Found in 4 steps!                                  │   │
│   └─────────────────────────────────────────────────────────┘   │
│   Time: O(log n) - 1 million rows = ~20 checks                  │
│                                                                  │
│   Like a book's index vs reading every page!                     │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 6.2 Creating Indexes

```sql
-- Basic index
CREATE INDEX idx_agents_status ON agents(status);

-- Unique index
CREATE UNIQUE INDEX idx_agents_did ON agents(did);

-- Composite index (multiple columns)
CREATE INDEX idx_agents_owner_status ON agents(owner_id, status);

-- Partial index (only some rows)
CREATE INDEX idx_active_agents ON agents(owner_id)
WHERE status = 'active';

-- Index on expression
CREATE INDEX idx_agents_name_lower ON agents(LOWER(name));

-- GIN index for JSONB
CREATE INDEX idx_agents_metadata ON agents USING GIN(metadata);

-- View existing indexes
\di agents
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'agents';
```

### 6.3 When to Use Indexes

```
┌─────────────────────────────────────────────────────────────────┐
│                WHEN TO INDEX                                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ✓ DO Index:                                                    │
│   • Primary keys (automatic)                                     │
│   • Foreign keys                                                 │
│   • Columns in WHERE clauses                                     │
│   • Columns in JOIN conditions                                   │
│   • Columns in ORDER BY                                          │
│                                                                  │
│   ✗ DON'T Index:                                                 │
│   • Small tables (< 1000 rows)                                   │
│   • Columns rarely queried                                       │
│   • Columns with low cardinality (e.g., boolean)                 │
│   • Tables with heavy writes, light reads                        │
│                                                                  │
│   ⚠️ Trade-offs:                                                  │
│   • Indexes speed up reads                                       │
│   • Indexes slow down writes (must update index too)             │
│   • Indexes use disk space                                       │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 7. Transactions

### 7.1 Basic Transactions

```sql
-- Explicit transaction
BEGIN;
  UPDATE accounts SET balance = balance - 100 WHERE id = 1;
  UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;

-- Rollback on error
BEGIN;
  UPDATE accounts SET balance = balance - 100 WHERE id = 1;
  -- Something goes wrong...
ROLLBACK;  -- Undo all changes

-- Savepoints (partial rollback)
BEGIN;
  INSERT INTO orders (id, amount) VALUES (1, 100);
  SAVEPOINT order_created;

  INSERT INTO order_items (order_id, product_id) VALUES (1, 'bad-id');
  -- Error! Rollback to savepoint
  ROLLBACK TO order_created;

  INSERT INTO order_items (order_id, product_id) VALUES (1, 'good-id');
COMMIT;
```

### 7.2 Isolation Levels

```
┌─────────────────────────────────────────────────────────────────┐
│                  ISOLATION LEVELS                                │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   Level               │ Dirty Read │ Non-Rep │ Phantom          │
│   ────────────────────┼────────────┼─────────┼──────────        │
│   READ UNCOMMITTED    │ Possible   │ Possible│ Possible         │
│   READ COMMITTED (*)  │ No         │ Possible│ Possible         │
│   REPEATABLE READ     │ No         │ No      │ Possible         │
│   SERIALIZABLE        │ No         │ No      │ No               │
│                                                                  │
│   (*) PostgreSQL default                                         │
│                                                                  │
│   Example:                                                       │
│   SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;                  │
│   BEGIN;                                                         │
│     -- Your queries here                                         │
│   COMMIT;                                                        │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## 8. JSON Support

### 8.1 JSON vs JSONB

```
┌─────────────────────────────────────────────────────────────────┐
│                    JSON vs JSONB                                 │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   JSON:                                                          │
│   • Stored as text                                               │
│   • Preserves formatting, key order                              │
│   • Slower queries                                               │
│   • No indexing                                                  │
│                                                                  │
│   JSONB (Recommended):                                           │
│   • Stored as binary                                             │
│   • Doesn't preserve formatting                                  │
│   • Much faster queries                                          │
│   • Supports indexing                                            │
│                                                                  │
│   Always use JSONB unless you need exact text preservation       │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 8.2 JSONB Operations

```sql
-- Create table with JSONB
CREATE TABLE agents (
  id UUID PRIMARY KEY,
  did TEXT UNIQUE,
  metadata JSONB
);

-- Insert JSON data
INSERT INTO agents (id, did, metadata) VALUES (
  gen_random_uuid(),
  'did:dat:agent1',
  '{"name": "TradingBot", "version": "1.0", "capabilities": ["trade", "analyze"]}'
);

-- Query JSON fields
SELECT metadata->>'name' AS name FROM agents;  -- Returns text
SELECT metadata->'capabilities' FROM agents;   -- Returns JSON

-- Filter by JSON field
SELECT * FROM agents WHERE metadata->>'name' = 'TradingBot';
SELECT * FROM agents WHERE metadata @> '{"version": "1.0"}';

-- Check if key exists
SELECT * FROM agents WHERE metadata ? 'capabilities';

-- Array contains value
SELECT * FROM agents WHERE metadata->'capabilities' ? 'trade';

-- Update JSON field
UPDATE agents
SET metadata = metadata || '{"status": "active"}'
WHERE did = 'did:dat:agent1';

-- Remove JSON field
UPDATE agents
SET metadata = metadata - 'status'
WHERE did = 'did:dat:agent1';

-- Index JSONB
CREATE INDEX idx_agents_metadata ON agents USING GIN(metadata);
CREATE INDEX idx_agents_name ON agents((metadata->>'name'));
```

---

## 9. PostgreSQL in DAT Platform

### 9.1 DAT Database Schema

```sql
-- Core tables in DAT
┌─────────────────────────────────────────────────────────────────┐
│                    DAT DATABASE SCHEMA                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   agents                                                         │
│   ├── id (UUID, PK)                                              │
│   ├── did (TEXT, UNIQUE)                                         │
│   ├── name (TEXT)                                                │
│   ├── owner_id (UUID, FK → users)                                │
│   ├── public_key (TEXT)                                          │
│   ├── status (TEXT)                                              │
│   ├── metadata (JSONB)                                           │
│   ├── created_at (TIMESTAMPTZ)                                   │
│   └── updated_at (TIMESTAMPTZ)                                   │
│                                                                  │
│   trust_scores                                                   │
│   ├── id (UUID, PK)                                              │
│   ├── agent_id (UUID, FK → agents)                               │
│   ├── score (NUMERIC)                                            │
│   ├── factors (JSONB)                                            │
│   ├── calculated_at (TIMESTAMPTZ)                                │
│   └── valid_until (TIMESTAMPTZ)                                  │
│                                                                  │
│   authorization_decisions                                        │
│   ├── id (UUID, PK)                                              │
│   ├── agent_id (UUID, FK → agents)                               │
│   ├── resource (TEXT)                                            │
│   ├── action (TEXT)                                              │
│   ├── decision (TEXT)                                            │
│   ├── reason (TEXT)                                              │
│   └── decided_at (TIMESTAMPTZ)                                   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 9.2 Connecting to DAT Database

```bash
# Via Docker
docker exec -it dat-postgres psql -U postgres -d dat_platform

# Common psql commands
\l          -- List databases
\c dat_platform  -- Connect to database
\dt         -- List tables
\d agents   -- Describe table
\di         -- List indexes
\q          -- Quit
```

### 9.3 Common DAT Queries

```sql
-- Get agent with trust score
SELECT
  a.did,
  a.name,
  a.status,
  ts.score as trust_score
FROM agents a
LEFT JOIN trust_scores ts ON a.id = ts.agent_id
WHERE a.did = 'did:dat:agent1';

-- Get agents by trust score range
SELECT a.*, ts.score
FROM agents a
JOIN trust_scores ts ON a.id = ts.agent_id
WHERE ts.score BETWEEN 70 AND 100
ORDER BY ts.score DESC;

-- Authorization decision history
SELECT
  a.did,
  ad.resource,
  ad.action,
  ad.decision,
  ad.decided_at
FROM authorization_decisions ad
JOIN agents a ON ad.agent_id = a.id
WHERE a.did = 'did:dat:agent1'
ORDER BY ad.decided_at DESC
LIMIT 100;
```

---

## 10. Best Practices

### 10.1 Schema Design

```
┌─────────────────────────────────────────────────────────────────┐
│                  SCHEMA BEST PRACTICES                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│   ✓ DO:                                                          │
│   • Use UUIDs for distributed systems                            │
│   • Always include created_at, updated_at                        │
│   • Use TIMESTAMPTZ (not TIMESTAMP)                              │
│   • Add foreign key constraints                                  │
│   • Use meaningful names (agent_id not aid)                      │
│   • Normalize data (reduce duplication)                          │
│                                                                  │
│   ✗ DON'T:                                                       │
│   • Store arrays of IDs (use junction tables)                    │
│   • Use TEXT for everything                                      │
│   • Skip constraints for "performance"                           │
│   • Store money as FLOAT (use NUMERIC)                           │
│                                                                  │
│   Example good table:                                            │
│   CREATE TABLE agents (                                          │
│     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),               │
│     did TEXT UNIQUE NOT NULL,                                    │
│     name TEXT NOT NULL,                                          │
│     owner_id UUID REFERENCES users(id) ON DELETE CASCADE,        │
│     status TEXT NOT NULL DEFAULT 'pending'                       │
│       CHECK (status IN ('pending', 'active', 'inactive')),       │
│     metadata JSONB DEFAULT '{}',                                 │
│     created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,            │
│     updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP             │
│   );                                                             │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

### 10.2 Query Performance

```sql
-- Use EXPLAIN ANALYZE to understand queries
EXPLAIN ANALYZE
SELECT * FROM agents WHERE status = 'active';

-- Add indexes for common queries
CREATE INDEX idx_agents_status ON agents(status);

-- Use specific columns, not SELECT *
SELECT id, name, status FROM agents;  -- Good
SELECT * FROM agents;                  -- Avoid

-- Use LIMIT for large results
SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100;

-- Use prepared statements (prevents SQL injection too)
PREPARE get_agent(text) AS
  SELECT * FROM agents WHERE did = $1;
EXECUTE get_agent('did:dat:agent1');
```

---

## 11. Monitoring & Debugging

### 11.1 Useful Queries

```sql
-- Active connections
SELECT * FROM pg_stat_activity;

-- Table sizes
SELECT
  relname AS table,
  pg_size_pretty(pg_total_relation_size(relid)) AS size
FROM pg_catalog.pg_statio_user_tables
ORDER BY pg_total_relation_size(relid) DESC;

-- Index usage
SELECT
  indexrelname AS index,
  idx_scan AS scans,
  idx_tup_read AS tuples_read
FROM pg_stat_user_indexes
ORDER BY idx_scan DESC;

-- Slow queries (requires pg_stat_statements extension)
SELECT query, calls, mean_time, total_time
FROM pg_stat_statements
ORDER BY mean_time DESC
LIMIT 10;

-- Table row counts
SELECT relname, n_live_tup
FROM pg_stat_user_tables
ORDER BY n_live_tup DESC;
```

### 11.2 Common Issues

| Issue | Solution |
|-------|----------|
| Slow queries | Check EXPLAIN ANALYZE, add indexes |
| Too many connections | Use connection pooling (PgBouncer) |
| Table bloat | Run VACUUM ANALYZE |
| Lock contention | Check pg_locks, optimize transactions |

---

## 12. Hands-On Exercises

### Exercise 1: Basic CRUD

```sql
-- Connect to database
docker exec -it dat-postgres psql -U postgres -d dat_platform

-- Create a test table
CREATE TABLE test_agents (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  score INTEGER DEFAULT 50,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Insert data
INSERT INTO test_agents (name, score) VALUES ('Agent1', 75);
INSERT INTO test_agents (name, score) VALUES ('Agent2', 85);
INSERT INTO test_agents (name, score) VALUES ('Agent3', 60);

-- Query
SELECT * FROM test_agents;
SELECT * FROM test_agents WHERE score > 70;
SELECT * FROM test_agents ORDER BY score DESC;

-- Update
UPDATE test_agents SET score = 90 WHERE name = 'Agent1';

-- Delete
DELETE FROM test_agents WHERE name = 'Agent3';

-- Cleanup
DROP TABLE test_agents;
```

### Exercise 2: Joins

```sql
-- Create related tables
CREATE TABLE test_users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE
);

CREATE TABLE test_agents (
  id SERIAL PRIMARY KEY,
  name TEXT,
  owner_id INTEGER REFERENCES test_users(id)
);

-- Insert data
INSERT INTO test_users (email) VALUES ('user1@test.com'), ('user2@test.com');
INSERT INTO test_agents (name, owner_id) VALUES ('Agent1', 1), ('Agent2', 1), ('Agent3', 2);

-- Join query
SELECT u.email, a.name
FROM test_users u
JOIN test_agents a ON u.id = a.owner_id;

-- Count agents per user
SELECT u.email, COUNT(a.id) as agent_count
FROM test_users u
LEFT JOIN test_agents a ON u.id = a.owner_id
GROUP BY u.id;

-- Cleanup
DROP TABLE test_agents;
DROP TABLE test_users;
```

### Exercise 3: JSONB

```sql
-- Create table with JSONB
CREATE TABLE test_configs (
  id SERIAL PRIMARY KEY,
  name TEXT,
  settings JSONB
);

-- Insert JSON
INSERT INTO test_configs (name, settings) VALUES
  ('config1', '{"theme": "dark", "notifications": true, "limits": {"daily": 100}}'),
  ('config2', '{"theme": "light", "notifications": false}');

-- Query JSON
SELECT name, settings->>'theme' AS theme FROM test_configs;
SELECT * FROM test_configs WHERE settings->>'theme' = 'dark';
SELECT * FROM test_configs WHERE settings @> '{"notifications": true}';
SELECT settings->'limits'->>'daily' FROM test_configs WHERE name = 'config1';

-- Update JSON
UPDATE test_configs
SET settings = settings || '{"language": "en"}'
WHERE name = 'config1';

-- Cleanup
DROP TABLE test_configs;
```

---

## Quick Reference

```
┌─────────────────────────────────────────────────────────────────┐
│               POSTGRESQL QUICK REFERENCE                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  CONNECT                                                         │
│  psql -U postgres -d database          Connect                   │
│  docker exec -it dat-postgres psql     DAT database              │
│                                                                  │
│  PSQL COMMANDS                                                   │
│  \l                    List databases                            │
│  \c database           Connect to database                       │
│  \dt                   List tables                               │
│  \d table              Describe table                            │
│  \di                   List indexes                              │
│  \q                    Quit                                      │
│                                                                  │
│  CRUD                                                            │
│  INSERT INTO t (col) VALUES (val);     Insert                    │
│  SELECT * FROM t WHERE col = val;      Select                    │
│  UPDATE t SET col = val WHERE ...;     Update                    │
│  DELETE FROM t WHERE ...;              Delete                    │
│                                                                  │
│  JOINS                                                           │
│  INNER JOIN    Only matching rows                                │
│  LEFT JOIN     All left + matching right                         │
│  RIGHT JOIN    All right + matching left                         │
│  FULL JOIN     All rows from both                                │
│                                                                  │
│  AGGREGATIONS                                                    │
│  COUNT(*), SUM(col), AVG(col), MIN(col), MAX(col)               │
│  GROUP BY col HAVING condition                                   │
│                                                                  │
│  TRANSACTIONS                                                    │
│  BEGIN; ... COMMIT;    Complete transaction                      │
│  BEGIN; ... ROLLBACK;  Abort transaction                         │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

*Document maintained by DatOps Engineering Team*
