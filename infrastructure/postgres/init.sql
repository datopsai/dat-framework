-- ============================================================================
-- DAT Platform - PostgreSQL Initialization
-- Creates databases for all services
-- ============================================================================
-- NOTE: Uses SELECT/CREATE pattern to avoid errors if database already exists

-- Core service databases (dat_ prefix — used in DATABASE_URL env vars)
SELECT 'CREATE DATABASE dat_identity' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_identity')\gexec
SELECT 'CREATE DATABASE dat_binding' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_binding')\gexec
SELECT 'CREATE DATABASE dat_auth' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_auth')\gexec
SELECT 'CREATE DATABASE dat_events' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_events')\gexec
SELECT 'CREATE DATABASE dat_reputation' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_reputation')\gexec

-- Phase 4: New service databases (dat_ prefix)
SELECT 'CREATE DATABASE dat_verifier' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_verifier')\gexec
SELECT 'CREATE DATABASE dat_zk' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_zk')\gexec
SELECT 'CREATE DATABASE dat_tee' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_tee')\gexec
SELECT 'CREATE DATABASE dat_escrow' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_escrow')\gexec

-- Competitive strategy: Bridge service database
SELECT 'CREATE DATABASE dat_erc8004' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_erc8004')\gexec

-- DAT Agent Framework databases (primary + specialized instances)
SELECT 'CREATE DATABASE dat_agent' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_agent')\gexec
SELECT 'CREATE DATABASE dat_agent_web' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_agent_web')\gexec
SELECT 'CREATE DATABASE dat_agent_comms' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_agent_comms')\gexec

-- Email MCP Service database
SELECT 'CREATE DATABASE dat_email_mcp' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_email_mcp')\gexec

-- AutoTune Service database (Karpathy-inspired parameter optimization)
SELECT 'CREATE DATABASE dat_autotune' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'dat_autotune')\gexec

-- Grant permissions
GRANT ALL PRIVILEGES ON DATABASE dat_identity TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_binding TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_auth TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_events TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_reputation TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_verifier TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_zk TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_tee TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_escrow TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_erc8004 TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_agent TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_agent_web TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_agent_comms TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_email_mcp TO postgres;
GRANT ALL PRIVILEGES ON DATABASE dat_autotune TO postgres;

-- Per-database connection limits (total max_connections=200)
-- Prevents any single database from exhausting the connection pool
ALTER DATABASE dat_identity CONNECTION LIMIT 60;
ALTER DATABASE dat_reputation CONNECTION LIMIT 25;
ALTER DATABASE dat_binding CONNECTION LIMIT 25;
ALTER DATABASE dat_verifier CONNECTION LIMIT 20;
ALTER DATABASE dat_escrow CONNECTION LIMIT 20;
ALTER DATABASE dat_zk CONNECTION LIMIT 15;
ALTER DATABASE dat_tee CONNECTION LIMIT 15;
ALTER DATABASE dat_auth CONNECTION LIMIT 5;
ALTER DATABASE dat_erc8004 CONNECTION LIMIT 15;
ALTER DATABASE dat_agent CONNECTION LIMIT 15;
ALTER DATABASE dat_agent_web CONNECTION LIMIT 10;
ALTER DATABASE dat_agent_comms CONNECTION LIMIT 10;
ALTER DATABASE dat_email_mcp CONNECTION LIMIT 10;
ALTER DATABASE dat_autotune CONNECTION LIMIT 5;
-- Remaining connections reserved for maintenance/monitoring

-- pgvector extension for semantic memory (RAG)
\c dat_agent
CREATE EXTENSION IF NOT EXISTS vector;

\c dat_agent_web
CREATE EXTENSION IF NOT EXISTS vector;

\c dat_agent_comms
CREATE EXTENSION IF NOT EXISTS vector;
