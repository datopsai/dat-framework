#!/bin/sh
set -e

CONFIG_DIR="/home/node/.openclaw"
EXTENSIONS_SRC="/opt/openclaw-dat-trust-plugin"

# Fix ownership of the mounted volume (runs as root initially)
chown node:node "$CONFIG_DIR" 2>/dev/null || true

# Always deploy latest plugin from image (overwrite any stale version in volume)
mkdir -p "$CONFIG_DIR/extensions"
rm -rf "$CONFIG_DIR/extensions/openclaw-dat-trust"
cp -r "$EXTENSIONS_SRC" "$CONFIG_DIR/extensions/openclaw-dat-trust"
chown -R node:node "$CONFIG_DIR/extensions"

# Copy default config if none exists
if [ ! -f "$CONFIG_DIR/openclaw.json" ]; then
  cp /opt/openclaw-default-config.json "$CONFIG_DIR/openclaw.json"
  chown node:node "$CONFIG_DIR/openclaw.json"
fi

# Configure Anthropic API key in auth profiles (OpenClaw reads from auth-profiles.json, not env vars)
if [ -n "$ANTHROPIC_API_KEY" ]; then
  AGENT_DIR="$CONFIG_DIR/agents/main/agent"
  mkdir -p "$AGENT_DIR"
  cat > "$AGENT_DIR/auth-profiles.json" <<AUTHEOF
{
  "default": {
    "anthropic": {
      "apiKey": "$ANTHROPIC_API_KEY"
    }
  }
}
AUTHEOF
  chown -R node:node "$CONFIG_DIR/agents"
fi

# Drop to node user and start the gateway
exec su -s /bin/sh node -c "cd /app && exec node dist/index.js gateway --bind lan --port 18789"
