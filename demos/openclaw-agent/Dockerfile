# =============================================================================
# OpenClaw with DAT Trust Plugin
# Pre-installs @datplatform/openclaw-dat-trust for live demo
# Connects to DAT platform at datops.ai (testnet)
# =============================================================================

FROM alpine/openclaw:latest

USER root

# Copy pre-built DAT Trust plugin from local build
COPY plugin/ /opt/openclaw-dat-trust-plugin/
RUN cd /opt/openclaw-dat-trust-plugin && npm install --omit=dev

# Copy default config and entrypoint
COPY config/openclaw.json /opt/openclaw-default-config.json
COPY entrypoint.sh /opt/entrypoint.sh
RUN chmod +x /opt/entrypoint.sh && \
    chown -R node:node /opt/openclaw-dat-trust-plugin /opt/openclaw-default-config.json /opt/entrypoint.sh

# Default to non-root user (Trivy DS-0002 compliance)
# docker-compose.yml overrides to root so entrypoint can fix volume ownership,
# then entrypoint drops to node via exec su
USER node

ENTRYPOINT ["/opt/entrypoint.sh"]
