#!/bin/bash
# ============================================================================
# DAT Platform - PostgreSQL Entrypoint Wrapper
#
# Wraps the default postgres entrypoint to sync the password from
# POSTGRES_PASSWORD env var into the running database on every startup.
#
# Problem: PostgreSQL's POSTGRES_PASSWORD env var is only used during
# first-time data volume initialization. If the password changes later,
# the data volume keeps the old password → all services fail to connect.
#
# Solution: This wrapper starts a background job that waits for postgres
# to be ready, then runs ALTER USER to sync the password.
# ============================================================================

# Background job: sync password after postgres is ready
(
  # Wait for postgres to accept connections
  for i in $(seq 1 30); do
    if pg_isready -U postgres -q 2>/dev/null; then
      if [ -n "$POSTGRES_PASSWORD" ]; then
        psql -U postgres -c "ALTER USER postgres WITH PASSWORD '$POSTGRES_PASSWORD';" > /dev/null 2>&1
        echo "sync-password: Password synchronized from POSTGRES_PASSWORD env var."
      fi
      break
    fi
    sleep 1
  done
) &

# Run the original postgres entrypoint with all arguments
exec docker-entrypoint.sh "$@"
