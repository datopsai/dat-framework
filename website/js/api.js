// ============================================================================
// DAT Platform - API Client
// ============================================================================

const DAT_API = {
  // Service endpoints - use nginx proxy on HTTPS port 443
  // All API routes are proxied through nginx to the backend services
  endpoints: {
    // Use relative paths when accessed via nginx on same origin
    // Fall back to direct localhost ports for development
    base: window.location.port === '8080' ? 'https://localhost' : '',
    identity: '',  // Will be set in init()
    binding: '',
    authorization: '',
    gateway: '',
    monitoring: '',
    reputation: '',
    graphql: ''
  },

  // Current auth state
  authToken: null,
  currentOrg: null,

  // Initialize API client
  init() {
    // Try to get API key from org data first, then fallback to auth token
    const orgData = localStorage.getItem('dat_org');
    if (orgData) {
      this.currentOrg = JSON.parse(orgData);
      // Use org's API key if available
      if (this.currentOrg.apiKey) {
        this.authToken = this.currentOrg.apiKey;
      }
    }
    // Fallback to general auth token
    if (!this.authToken) {
      this.authToken = localStorage.getItem('dat_auth_token');
    }

    // Configure endpoints based on environment
    // When served via nginx (port 8080 or 80 or 443), use same-origin API routes
    // For file:// protocol or other ports, use nginx on localhost:8080
    const port = window.location.port;
    const protocol = window.location.protocol;
    const isNginxPort = port === '8080' || port === '80' || port === '443' || port === '';
    const isFileProtocol = protocol === 'file:';

    // Determine base URL for API calls
    let apiBase;
    if (isFileProtocol) {
      // File protocol: use nginx proxy on localhost:8080
      apiBase = 'http://localhost:8080';
    } else if (isNginxPort) {
      // Served via nginx: use same-origin
      apiBase = window.location.origin;
    } else {
      // Other port (development): still prefer nginx proxy for consistency
      apiBase = 'http://localhost:8080';
    }

    // Set all endpoints to use the nginx proxy
    this.endpoints.identity = `${apiBase}/api/v1`;
    this.endpoints.binding = `${apiBase}/api/v1`;
    this.endpoints.authorization = `${apiBase}/api/v1`;
    this.endpoints.gateway = `${apiBase}/gateway`;
    this.endpoints.monitoring = `${apiBase}/api/v1`;
    this.endpoints.reputation = `${apiBase}/api/v1`;
    this.endpoints.graphql = `${apiBase}/graphql`;
    this.endpoints.datAgent = `${apiBase}/api/v1/agent`;

    return this;
  },

  // Get auth headers
  getHeaders() {
    const headers = {
      'Content-Type': 'application/json'
    };
    // Only add Authorization header if we have a valid API key
    // API keys start with 'dat_' prefix
    // The backend returns 401 if Authorization header is present but invalid
    const token = this.authToken;
    const isValidApiKey = token && typeof token === 'string' && token.startsWith('dat_');

    if (isValidApiKey) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  },

  // Generic fetch wrapper with error handling
  async request(url, options = {}, retryWithoutAuth = true) {
    try {
      const response = await fetch(url, {
        ...options,
        credentials: 'include', // Send httpOnly cookies for session auth
        headers: {
          ...this.getHeaders(),
          ...options.headers
        }
      });

      // Safe JSON parsing — handle HTML error pages (nginx 502, ngrok interstitial)
      const contentType = response.headers.get('content-type') || '';
      let data;
      if (contentType.includes('application/json')) {
        data = await response.json();
      } else {
        const text = await response.text();
        if (text.trimStart().startsWith('<!DOCTYPE') || text.trimStart().startsWith('<html')) {
          throw new Error('HTTP ' + response.status + ' ' + response.statusText);
        }
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error('HTTP ' + response.status + ' ' + response.statusText);
        }
      }

      // Handle 401 - session expired or invalid API key
      if (response.status === 401 && this.authToken) {
        const errorCode = data.error?.code || '';

        // If user is logged in via dashboard (has dat_auth_token), their session is invalid
        const hasSessionToken = localStorage.getItem('dat_auth_token');
        if (hasSessionToken && this.authToken.startsWith('dat_')) {
          // Clear all auth state
          this.authToken = null;
          localStorage.removeItem('dat_auth_token');
          localStorage.removeItem('dat_user');
          localStorage.removeItem('dat_agents');
          document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
          const orgData = localStorage.getItem('dat_org');
          if (orgData) {
            const org = JSON.parse(orgData);
            delete org.apiKey;
            localStorage.setItem('dat_org', JSON.stringify(org));
          }

          // Show appropriate message based on reason
          const isReplaced = errorCode === 'SESSION_REPLACED';
          const message = isReplaced
            ? 'You\'ve been signed out because your account was logged in from another device.'
            : 'Your session has expired. Please sign in again.';

          if (typeof showNotification === 'function') {
            showNotification(message, 'warning');
          }
          setTimeout(() => {
            window.location.replace('/pages/login.html');
          }, isReplaced ? 3000 : 1500);

          throw new Error(isReplaced ? 'Session replaced. Redirecting to login...' : 'Session expired. Redirecting to login...');
        }

        // Non-session API key failure: clear key and retry GET requests without auth
        if (this.authToken.startsWith('dat_')) {
          this.authToken = null;
          const orgData = localStorage.getItem('dat_org');
          if (orgData) {
            const org = JSON.parse(orgData);
            delete org.apiKey;
            localStorage.setItem('dat_org', JSON.stringify(org));
          }
        }

        if (retryWithoutAuth && (!options.method || options.method === 'GET')) {
          return this.request(url, options, false);
        }
        throw new Error(data.error?.message || 'Authentication required');
      }

      if (!response.ok) {
        // Skip verbose logging for expected 404s (reputation/anomaly data may not exist yet)
        const isExpected404 = response.status === 404 && (
          url.includes('/reputation/') ||
          url.includes('/detect/') ||
          url.includes('/signals/')
        );

        if (!isExpected404) {
          // Log full error details for debugging
          console.error('API Error Response:', {
            status: response.status,
            statusText: response.statusText,
            error: data.error,
            details: data.error?.details || data.details,
            data: data
          });
        }

        // Format validation errors nicely
        let errorMessage = (typeof data.error === 'string' ? data.error : data.error?.message) || data.message || `HTTP ${response.status}`;
        if (data.error?.details?.errors && Array.isArray(data.error.details.errors)) {
          const validationErrors = data.error.details.errors.map(e => `${e.path}: ${e.message}`).join('\n');
          errorMessage = `Validation failed:\n${validationErrors}`;
        } else if (data.details && Array.isArray(data.details)) {
          // Zod validation issues come as top-level details array
          const zodErrors = data.details.map(e => `${(e.path || []).join('.')}: ${e.message}`).join(', ');
          errorMessage = `${errorMessage} (${zodErrors})`;
        }
        throw new Error(errorMessage);
      }

      return data;
    } catch (error) {
      // Only log unexpected errors (not 404s for data that may not exist)
      const isExpectedError = error.message?.includes('No reputation') ||
                              error.message?.includes('No signals') ||
                              error.message?.includes('No recent anomaly') ||
                              error.message?.includes('Not Found');
      if (!isExpectedError) {
        console.error('API Error:', error);
      }
      throw error;
    }
  },

  // ============================================================================
  // ORGANIZATIONS
  // ============================================================================

  organizations: {
    async register(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async get(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations/${encodeURIComponent(did)}`);
    },

    async list(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations?${query}`);
    },

    async getStats(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations/${encodeURIComponent(did)}/stats`);
    },

    async update(did, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations/${encodeURIComponent(did)}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },

    async rotateKey(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/organizations/${encodeURIComponent(did)}/rotate-key`, {
        method: 'POST'
      });
    }
  },

  // ============================================================================
  // USER PREFERENCES
  // ============================================================================

  preferences: {
    async get() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/preferences`);
    },

    async update(preferences) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/preferences`, {
        method: 'PUT',
        body: JSON.stringify(preferences)
      });
    },

    async reset() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/preferences`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // AGENTS
  // ============================================================================

  agents: {
    async register(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async list(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents?${query}`);
    },

    async get(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}`);
    },

    async getCard(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/card`);
    },

    async update(did, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },

    async enable(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/enable`, {
        method: 'POST'
      });
    },

    async disable(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/disable`, {
        method: 'POST'
      });
    },

    async rotateKey(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/rotate-key`, {
        method: 'POST'
      });
    },

    async listApiKeys(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/api-keys`);
    },

    async revokeApiKey(did, keyId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(did)}/api-keys/${keyId}`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // VERIFICATION
  // ============================================================================

  verification: {
    async requestVerification(did, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/agents/${encodeURIComponent(did)}/request`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async getStatus(did) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/agents/${encodeURIComponent(did)}/status`);
    },

    async listRequests(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/requests?${query}`);
    },

    async reviewRequest(requestId, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/requests/${requestId}/review`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async addAttestations(did, attestations) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/agents/${encodeURIComponent(did)}/attestations`, {
        method: 'POST',
        body: JSON.stringify({ attestations })
      });
    },

    // Direct verification for dashboard admins (no API key required)
    async verifyDirect(did, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/verification/agents/${encodeURIComponent(did)}/verify-direct`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  // ============================================================================
  // REPUTATION
  // ============================================================================

  reputation: {
    async get(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}`);
    },

    async getHistory(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/history?${query}`);
    },

    async compare(agentDids) {
      const query = `agents=${agentDids.join(',')}`;
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/compare?${query}`);
    },

    async initialize(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/initialize`, {
        method: 'POST'
      });
    },

    async update(agentDid, data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/update`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    // Admin endpoints — session cookie auth (admin role) or X-Admin-Secret header
    async getInvestigated(adminSecret) {
      var headers = {};
      if (adminSecret) headers['X-Admin-Secret'] = adminSecret;
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/admin/investigating`, {
        headers: headers
      });
    },

    async getSilent(params) {
      var query = params ? new URLSearchParams(params).toString() : '';
      return DAT_API.request(
        `${DAT_API.endpoints.reputation}/reputation/admin/silent${query ? '?' + query : ''}`,
        { credentials: 'include' }
      );
    },

    async escrowAction(agentDid, action, reason, adminSecret) {
      var headers = {};
      if (adminSecret) headers['X-Admin-Secret'] = adminSecret;
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/escrow-action`, {
        method: 'POST',
        body: JSON.stringify({ action, reason }),
        headers: headers
      });
    },

    async setInvestigationState(agentDid, state, reason, adminSecret) {
      var headers = {};
      if (adminSecret) headers['X-Admin-Secret'] = adminSecret;
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/state`, {
        method: 'PUT',
        body: JSON.stringify({ state, reason }),
        headers: headers
      });
    },

    async exonerate(agentDid, data, adminSecret) {
      var headers = {};
      if (adminSecret) headers['X-Admin-Secret'] = adminSecret;
      return DAT_API.request(`${DAT_API.endpoints.reputation}/reputation/${encodeURIComponent(agentDid)}/exonerate`, {
        method: 'POST',
        body: JSON.stringify(data),
        headers: headers
      });
    }
  },

  // ============================================================================
  // ANOMALY DETECTION
  // ============================================================================

  anomalyDetection: {
    async getLatest(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/detect/${encodeURIComponent(agentDid)}`);
    },

    async getHistory(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/anomaly/agents/${encodeURIComponent(agentDid)}/history`);
    },

    async getHealth() {
      return DAT_API.request('/api/v1/anomaly/health');
    },

    async getStatus() {
      return DAT_API.request('/api/v1/anomaly/status');
    },

    async getAlerts(limit = 50) {
      return DAT_API.request(`/api/v1/anomaly/alerts?limit=${limit}`);
    },

    async triggerTraining(force = false) {
      return DAT_API.request('/api/v1/anomaly/train/auto', {
        method: 'POST',
        body: JSON.stringify({ force })
      });
    }
  },

  // ============================================================================
  // DVN (Decentralized Verifier Network)
  // ============================================================================

  dvn: {
    async createRound(data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/rounds/create`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async getRound(roundId) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/rounds/${encodeURIComponent(roundId)}`);
    },

    async listRounds(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/rounds?${query}`);
    },

    async resolveRound(roundId, decision, reason) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/rounds/${encodeURIComponent(roundId)}/resolve`, {
        method: 'PUT',
        body: JSON.stringify({ decision, resolvedBy: 'admin', reason })
      });
    }
  },

  // ============================================================================
  // DISPUTES
  // ============================================================================

  disputes: {
    async getPending(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/disputes/admin/pending?${query}`);
    },

    async getById(disputeId) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/disputes/id/${encodeURIComponent(disputeId)}`);
    },

    async getByAgent(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/disputes/${encodeURIComponent(agentDid)}?${query}`);
    },

    async resolve(disputeId, data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/disputes/id/${encodeURIComponent(disputeId)}/resolve`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },

    async updateStatus(disputeId, status) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/disputes/id/${encodeURIComponent(disputeId)}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status })
      });
    }
  },

  // ============================================================================
  // SIGNALS
  // ============================================================================

  signals: {
    async list(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/signals/${encodeURIComponent(agentDid)}?${query}`);
    },

    async add(data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/signals`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async delete(signalId) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/signals/${signalId}`, {
        method: 'DELETE'
      });
    },

    async getTypes() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/signals/meta/types`);
    }
  },

  // ============================================================================
  // BADGES
  // ============================================================================

  badges: {
    async list(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/badges/${encodeURIComponent(agentDid)}`);
    },

    async award(agentDid, data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/badges/${encodeURIComponent(agentDid)}/award`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async checkEligibility(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/badges/${encodeURIComponent(agentDid)}/check`, {
        method: 'POST'
      });
    },

    async revoke(badgeId) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/badges/${badgeId}`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // BINDINGS
  // ============================================================================

  bindings: {
    async create(data) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async get(bindingId) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/${bindingId}`);
    },

    async listByHuman(humanDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/human/${encodeURIComponent(humanDid)}?${query}`);
    },

    async listByAgent(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/agent/${encodeURIComponent(agentDid)}?${query}`);
    },

    async verify(bindingId) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/${bindingId}/verify`, {
        method: 'POST'
      });
    },

    async revoke(bindingId, data) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/${bindingId}`, {
        method: 'DELETE',
        body: JSON.stringify(data)
      });
    },

    async delegate(bindingId, data) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/${bindingId}/delegate`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async checkSpending(bindingId, data) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/bindings/${bindingId}/spending/check`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    }
  },

  // ============================================================================
  // SESSIONS
  // ============================================================================

  sessions: {
    async create(data) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/sessions`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async verify(sessionToken) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/sessions/verify`, {
        method: 'POST',
        body: JSON.stringify({ sessionToken })
      });
    },

    async get(sessionId) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/sessions/${sessionId}`);
    },

    async revoke(sessionId) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/sessions/${sessionId}`, {
        method: 'DELETE'
      });
    },

    async revokeAll(bindingId) {
      return DAT_API.request(`${DAT_API.endpoints.binding}/sessions/binding/${bindingId}/all`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // MONITORING / EVENTS
  // ============================================================================

  events: {
    async log(data) {
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/events`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async list(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/events/${encodeURIComponent(agentDid)}?${query}`);
    }
  },

  // ============================================================================
  // RISK ASSESSMENT
  // ============================================================================

  risk: {
    async get(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/risk/${encodeURIComponent(agentDid)}`);
    },

    async killSwitch(agentDid, reason) {
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/risk/${encodeURIComponent(agentDid)}/kill`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
    },

    async getKillStatus(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/risk/${encodeURIComponent(agentDid)}/kill/status`);
    },

    async removeKill(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.monitoring}/risk/${encodeURIComponent(agentDid)}/kill`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // AUTHORIZATION
  // ============================================================================

  authorization: {
    async check(data) {
      return DAT_API.request(`${DAT_API.endpoints.authorization}/authorize`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async checkBatch(requests) {
      return DAT_API.request(`${DAT_API.endpoints.authorization}/authorize/batch`, {
        method: 'POST',
        body: JSON.stringify({ requests })
      });
    }
  },

  // ============================================================================
  // GATEWAY (MCP/A2A)
  // ============================================================================

  gateway: {
    async getCapabilities(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/mcp/v1/capabilities`, {
        headers: {
          'X-DAT-Agent-DID': agentDid
        }
      });
    },

    async callTool(agentDid, toolName, params, signature = null) {
      const headers = {
        'X-DAT-Agent-DID': agentDid,
        'X-DAT-Timestamp': Date.now().toString(),
        'X-DAT-Nonce': Math.random().toString(36).substring(2)
      };
      if (signature) {
        headers['X-DAT-Signature'] = signature;
      }

      return DAT_API.request(`${DAT_API.endpoints.gateway}/mcp/v1/tools/${toolName}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: Date.now(),
          params
        })
      });
    },

    async discoverAgents(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.gateway}/a2a/v1/agents?${query}`, {
        headers: {
          'X-DAT-Agent-DID': DAT_API.currentOrg?.did || ''
        }
      });
    },

    async sendMessage(agentDid, to, type, content) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/a2a/v1/message`, {
        method: 'POST',
        headers: {
          'X-DAT-Agent-DID': agentDid
        },
        body: JSON.stringify({ to, type, content })
      });
    }
  },

  // ============================================================================
  // SECURITY EVENTS
  // ============================================================================

  security: {
    async getEvents(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.identity}/security/events?${query}`);
    },

    async getSummary(period = '24h') {
      return DAT_API.request(`${DAT_API.endpoints.identity}/security/events/summary?period=${period}`);
    },

    async getRecent() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/security/events/recent`);
    }
  },

  // ============================================================================
  // ORACLE VERIFICATION
  // ============================================================================

  oracle: {
    async getStats() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/stats`);
    },

    async getPending() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/pending`);
    },

    async assign(data) {
      // Custom handling: return 409 conflict data instead of throwing
      const url = `${DAT_API.endpoints.reputation}/oracle/assign`;
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { ...DAT_API.getHeaders() },
        body: JSON.stringify(data)
      });
      const result = await response.json();
      if (response.status === 409) {
        // Return conflict data with flag so caller can handle resume
        return { conflict: true, ...result };
      }
      if (!response.ok) {
        throw new Error(result.message || result.error?.message || `HTTP ${response.status}`);
      }
      return result;
    },

    async start(verificationId) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/${encodeURIComponent(verificationId)}/start`, {
        method: 'PUT'
      });
    },

    async complete(verificationId, data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/${encodeURIComponent(verificationId)}/complete`, {
        method: 'PUT',
        body: JSON.stringify(data)
      });
    },

    async getHistory(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/${encodeURIComponent(agentDid)}/history`);
    },

    async getConsensus(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/oracle/${encodeURIComponent(agentDid)}/consensus`);
    }
  },

  // ============================================================================
  // TAAS API KEYS (Trust as a Service)
  // ============================================================================

  taas: {
    async listKeys() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/public/trust/admin/keys`);
    },

    async createKey(data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/public/trust/admin/keys`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async updateKey(id, data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/public/trust/admin/keys/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(data)
      });
    },

    async deleteKey(id) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/public/trust/admin/keys/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    },

    async getUsage() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/public/trust/admin/usage`);
    }
  },

  // ============================================================================
  // SDK KEYS
  // ============================================================================

  sdkKeys: {
    async create(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/sdk-keys`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async list() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/sdk-keys`);
    },

    async revoke(keyId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/sdk-keys/${encodeURIComponent(keyId)}`, {
        method: 'DELETE'
      });
    }
  },

  // ============================================================================
  // BRIDGE (ERC-8004)
  // ============================================================================

  bridge: {
    async getStatus() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/status`);
    },

    async getGas() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/gas`);
    },

    async getMapping(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/mappings/${encodeURIComponent(agentDid)}`);
    },

    async listMappings(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/mappings?${query}`);
    },

    async createMapping(data) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/mappings`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async deleteMapping(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/mappings/${encodeURIComponent(agentDid)}`, {
        method: 'DELETE'
      });
    },

    async syncAgent(agentDid) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/sync/${encodeURIComponent(agentDid)}`, {
        method: 'POST'
      });
    },

    async syncBatch() {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/sync/batch`, {
        method: 'POST'
      });
    },

    async listTransactions(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/transactions?${query}`);
    },

    async getTransaction(txHash) {
      return DAT_API.request(`${DAT_API.endpoints.reputation}/bridge/transactions/${encodeURIComponent(txHash)}`);
    }
  },

  // ============================================================================
  // x402 (Trust-Gated Payments)
  // ============================================================================

  x402: {
    async getConfig() {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/config`);
    },
    async updateConfig(tiers) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/config`, {
        method: 'PUT',
        body: JSON.stringify({ tiers })
      });
    },
    async getPayments(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/payments${query ? '?' + query : ''}`);
    },
    async getStats() {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/stats`);
    },
    async getTopSpenders(days = 7, limit = 10) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/top?days=${days}&limit=${limit}`);
    },
    async getAgentSpend(agentDid, days = 7) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/agent/${encodeURIComponent(agentDid)}?days=${days}`);
    },
    async getOrgSpend(orgDid, days = 7) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/org/${encodeURIComponent(orgDid)}?days=${days}`);
    },
    async getThresholds(orgDid) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/thresholds?orgDid=${encodeURIComponent(orgDid)}`);
    },
    async saveThresholds(orgDid, config) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/thresholds`, {
        method: 'PUT',
        body: JSON.stringify({ orgDid, ...config })
      });
    },
    async getAlerts(orgDid, limit = 20) {
      return DAT_API.request(`${DAT_API.endpoints.gateway}/x402/spend/alerts?orgDid=${encodeURIComponent(orgDid)}&limit=${limit}`);
    }
  },

  // ============================================================================
  // CREDENTIALS
  // ============================================================================

  credentials: {
    async list(agentDid, params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(agentDid)}/credentials?${query}`);
    },

    async get(agentDid, credentialId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(agentDid)}/credentials/${encodeURIComponent(credentialId)}`);
    },

    async create(agentDid, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(agentDid)}/credentials`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async rotate(agentDid, credentialId, data = {}) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(agentDid)}/credentials/${encodeURIComponent(credentialId)}/rotate`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },

    async revoke(agentDid, credentialId, data = {}) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/agents/${encodeURIComponent(agentDid)}/credentials/${encodeURIComponent(credentialId)}`, {
        method: 'DELETE',
        body: JSON.stringify(data)
      });
    }
  },

  // ============================================================================
  // AGENT FRAMEWORK
  // ============================================================================

  // ============================================================================
  // TEAM MANAGEMENT
  // ============================================================================

  team: {
    async list() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/`);
    },
    async getMyTeamInfo() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/me`);
    },
    async invite(email, role) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/invite`, {
        method: 'POST',
        body: JSON.stringify({ email, role })
      });
    },
    async listInvitations() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/invitations`);
    },
    async revokeInvitation(id) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/invitations/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
    },
    async changeRole(userId, role) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/members/${encodeURIComponent(userId)}/role`, {
        method: 'PUT',
        body: JSON.stringify({ role })
      });
    },
    async removeMember(userId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/members/${encodeURIComponent(userId)}`, {
        method: 'DELETE'
      });
    },
    async verifyInviteToken(token) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/accept-invite?token=${encodeURIComponent(token)}`);
    },
    async acceptInvite(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/accept-invite`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    async getApprovalRoles(userId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/${encodeURIComponent(userId)}/approval-roles`);
    },
    async updateApprovalRoles(userId, roles) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/${encodeURIComponent(userId)}/approval-roles`, {
        method: 'PUT',
        body: JSON.stringify({ approvalRoles: roles })
      });
    },
  },

  // ============================================================================
  // ADMIN — User Approvals (Platform Admin)
  // ============================================================================

  admin: {
    async pendingUsers(status = 'pending') {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/pending-users?status=${encodeURIComponent(status)}`);
    },
    async approveUser(userId) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/approve-user`, {
        method: 'POST',
        body: JSON.stringify({ userId })
      });
    },
    async rejectUser(userId, reason) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/team/reject-user`, {
        method: 'POST',
        body: JSON.stringify({ userId, reason })
      });
    },
  },

  // ============================================================================
  // LLM CONFIG (BYOK)
  // ============================================================================

  llmConfig: {
    async get() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/llm-config/`);
    },
    async update(config) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/llm-config/`, {
        method: 'PUT',
        body: JSON.stringify(config)
      });
    },
    async remove() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/llm-config/`, {
        method: 'DELETE'
      });
    },
    async validate() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/llm-config/validate`, {
        method: 'POST'
      });
    },
  },

  // ============================================================================
  // DAT AGENT FRAMEWORK
  // ============================================================================

  agent: {
    async getIdentity() {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/identity`);
    },
    async getCapabilities() {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/capabilities`);
    },
    async getTools() {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tools`);
    },
    async listTasks(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tasks?${query}`);
    },
    async getTask(taskId) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tasks/${encodeURIComponent(taskId)}`);
    },
    async createTask(data) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tasks`, {
        method: 'POST',
        body: JSON.stringify(data)
      });
    },
    async cancelTask(taskId) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: 'PUT'
      });
    },
    /**
     * Stream task events via SSE (fallback transport).
     * @param {string} taskId
     * @param {function} onEvent - called with parsed event object
     * @returns {EventSource} - caller can call .close() to stop
     */
    streamTask(taskId, onEvent) {
      var url = DAT_API.endpoints.datAgent + '/tasks/' + encodeURIComponent(taskId) + '/stream';
      var source = new EventSource(url, { withCredentials: true });
      source.onmessage = function(e) {
        try {
          onEvent(JSON.parse(e.data));
        } catch (err) {
          console.error('SSE parse error:', err);
        }
      };
      source.onerror = function() {
        source.close();
        onEvent({ type: 'error', message: 'Stream connection lost' });
      };
      return source;
    },
    /**
     * Connect to WebSocket for bidirectional task streaming.
     * Returns a wrapper object with subscribe/cancel/approve/close methods.
     * Falls back to SSE via streamTask() on WebSocket failure.
     * @param {function} onEvent - called with parsed event object
     * @param {function} onFallback - called when falling back to SSE
     * @returns {{ ws, subscribe, unsubscribe, cancel, approve, reject, close, isWs }}
     */
    connectWebSocket(onEvent, onFallback) {
      var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      var wsUrl = protocol + '//' + location.host + '/api/v1/agent/ws';
      var wrapper = { ws: null, isWs: true, _subscribedTaskId: null };
      try {
        var ws = new WebSocket(wsUrl);
        wrapper.ws = ws;
        ws.onopen = function() {
          console.log('[WS] Connected');
        };
        ws.onmessage = function(e) {
          try {
            var data = JSON.parse(e.data);
            if (data.type === 'heartbeat' || data.type === 'pong') return;
            onEvent(data);
          } catch (err) {
            console.error('[WS] Parse error:', err);
          }
        };
        ws.onerror = function() {
          console.warn('[WS] Error — falling back to SSE');
          wrapper.isWs = false;
          if (onFallback) onFallback();
        };
        ws.onclose = function() {
          wrapper.ws = null;
        };
      } catch (err) {
        console.warn('[WS] Not available — falling back to SSE');
        wrapper.isWs = false;
        if (onFallback) onFallback();
        return wrapper;
      }
      wrapper.subscribe = function(taskId) {
        wrapper._subscribedTaskId = taskId;
        if (wrapper.ws && wrapper.ws.readyState === WebSocket.OPEN) {
          wrapper.ws.send(JSON.stringify({ type: 'subscribe', taskId: taskId }));
        }
      };
      wrapper.unsubscribe = function(taskId) {
        if (wrapper.ws && wrapper.ws.readyState === WebSocket.OPEN) {
          wrapper.ws.send(JSON.stringify({ type: 'unsubscribe', taskId: taskId }));
        }
        wrapper._subscribedTaskId = null;
      };
      wrapper.cancel = function(taskId) {
        if (wrapper.ws && wrapper.ws.readyState === WebSocket.OPEN) {
          wrapper.ws.send(JSON.stringify({ type: 'cancel', taskId: taskId }));
          return true;
        }
        return false;
      };
      wrapper.approve = function(taskId, approvalId) {
        if (wrapper.ws && wrapper.ws.readyState === WebSocket.OPEN) {
          wrapper.ws.send(JSON.stringify({ type: 'approve', taskId: taskId, approvalId: approvalId }));
          return true;
        }
        return false;
      };
      wrapper.reject = function(taskId, approvalId) {
        if (wrapper.ws && wrapper.ws.readyState === WebSocket.OPEN) {
          wrapper.ws.send(JSON.stringify({ type: 'reject', taskId: taskId, approvalId: approvalId }));
          return true;
        }
        return false;
      };
      wrapper.close = function() {
        if (wrapper.ws) {
          wrapper.ws.close();
          wrapper.ws = null;
        }
      };
      return wrapper;
    },
    /**
     * Respond to an approval request (approve or reject).
     * @param {string} taskId
     * @param {string} approvalId
     * @param {'approved'|'rejected'} status
     */
    async respondToApproval(taskId, approvalId, status, comment) {
      const body = { status };
      if (comment) body.comment = comment;
      return DAT_API.request(
        `${DAT_API.endpoints.datAgent}/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}/respond`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      );
    },
  },

  // ============================================================================
  // APPROVALS
  // ============================================================================

  approvals: {
    /**
     * List approval requests across all tasks.
     * @param {Object} params - { status: 'pending'|'approved'|'rejected'|'all', limit, offset }
     */
    async list(params = {}) {
      const qs = new URLSearchParams(params).toString();
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/tasks/approvals${qs ? '?' + qs : ''}`);
    },
    /**
     * Respond to an approval request (approve or reject).
     * Delegates to agent.respondToApproval.
     */
    async respond(taskId, approvalId, status, comment) {
      return DAT_API.agent.respondToApproval(taskId, approvalId, status, comment);
    },
  },

  // ============================================================================
  // GOVERNANCE — Org-level approval policy configuration
  // ============================================================================

  governance: {
    /**
     * Get current org's approval policy (or defaults).
     */
    async getPolicy() {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/policies/approval`);
    },
    /**
     * Save (upsert) org's approval policy. Admin only.
     * @param {Object} data - { highThreshold, mediumThreshold, lowThreshold, timeoutMinutes, allowSelfApprove }
     */
    async savePolicy(data) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/policies/approval`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
  },

  // ============================================================================
  // CONNECTED APPS
  // ============================================================================

  connectedApps: {
    async list() {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps`);
    },
    async register(config) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps`, {
        method: 'POST',
        body: JSON.stringify(config),
      });
    },
    async update(id, config) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async remove(id) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    async discover(id) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps/${encodeURIComponent(id)}/discover`, {
        method: 'POST',
      });
    },
    async test(id) {
      return DAT_API.request(`${DAT_API.endpoints.datAgent}/apps/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
    },
  },

  // ============================================================================
  // EMAIL INTEGRATIONS
  // ============================================================================

  emailIntegration: {
    async getStatus() {
      return DAT_API.request('/api/v1/email/auth/status');
    },
    async disconnect(provider) {
      return DAT_API.request('/api/v1/email/auth/disconnect', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
    },
    async connectImap(config) {
      return DAT_API.request('/api/v1/email/auth/connect/imap', {
        method: 'POST',
        body: JSON.stringify(config),
      });
    },
    async getOAuthConfig(provider) {
      return DAT_API.request('/api/v1/email/auth/config/' + provider);
    },
    async saveOAuthConfig(provider, config) {
      return DAT_API.request('/api/v1/email/auth/config/' + provider, {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async removeOAuthConfig(provider) {
      return DAT_API.request('/api/v1/email/auth/config/' + provider, {
        method: 'DELETE',
      });
    },
  },

  // ============================================================================
  // USER AUDIT (User Action Audit Trail)
  // ============================================================================

  audit: {
    async getActions(params = {}) {
      const query = new URLSearchParams(params).toString();
      return DAT_API.request(`/api/v1/security/user-actions${query ? '?' + query : ''}`);
    },
    async getActionsSummary(period = '24h') {
      return DAT_API.request(`/api/v1/security/user-actions/summary?period=${encodeURIComponent(period)}`);
    },
  },

  // ============================================================================
  // SIEM EXPORT
  // ============================================================================

  siem: {
    async getConfig() {
      return DAT_API.request('/api/v1/siem/config');
    },
    async saveConfig(data) {
      return DAT_API.request('/api/v1/siem/config', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async removeConfig() {
      return DAT_API.request('/api/v1/siem/config', {
        method: 'DELETE',
      });
    },
    async test() {
      return DAT_API.request('/api/v1/siem/test', {
        method: 'POST',
      });
    },
  },

  // ============================================================================
  // Compliance Reports
  // ============================================================================

  compliance: {
    async getSummary(period = 'weekly') {
      return DAT_API.request(`/api/v1/compliance/summary?period=${period}`);
    },
    async getReport(id) {
      return DAT_API.request(`/api/v1/compliance/report?id=${encodeURIComponent(id)}`);
    },
    async getHistory() {
      return DAT_API.request('/api/v1/compliance/history');
    },
    async generate(type, startDate, endDate) {
      return DAT_API.request('/api/v1/compliance/generate', {
        method: 'POST',
        body: JSON.stringify({ type, startDate, endDate }),
      });
    },
  },

  // ============================================================================
  // DATA RETENTION
  // ============================================================================

  retention: {
    async getStats() {
      return DAT_API.request('/api/v1/retention/stats');
    },
    async getConfig() {
      return DAT_API.request('/api/v1/retention/config');
    },
    async setConfig(retentionDays) {
      return DAT_API.request('/api/v1/retention/config', {
        method: 'PUT',
        body: JSON.stringify({ retentionDays }),
      });
    },
    async trigger() {
      return DAT_API.request('/api/v1/retention/trigger', {
        method: 'POST',
      });
    },
  },

  // ============================================================================
  // DLP (Data Loss Prevention)
  // ============================================================================

  dlp: {
    async get() {
      return DAT_API.request('/api/v1/agent/policies/dlp');
    },
    async update(config) {
      return DAT_API.request('/api/v1/agent/policies/dlp', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async remove() {
      return DAT_API.request('/api/v1/agent/policies/dlp', {
        method: 'DELETE',
      });
    },
    async test(text, policy) {
      var body = { text: text };
      if (policy) body.policy = policy;
      return DAT_API.request('/api/v1/agent/policies/dlp/test', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    async getStats() {
      return DAT_API.request('/api/v1/agent/policies/dlp/stats');
    },
  },

  // ============================================================================
  // Cognitive Security (Prompt Injection Defense)
  // ============================================================================

  cognitiveSecurity: {
    async get() {
      return DAT_API.request('/api/v1/agent/policies/cognitive-security');
    },
    async update(config) {
      return DAT_API.request('/api/v1/agent/policies/cognitive-security', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async remove() {
      return DAT_API.request('/api/v1/agent/policies/cognitive-security', {
        method: 'DELETE',
      });
    },
    async test(text, policy) {
      var body = { text: text };
      if (policy) body.policy = policy;
      return DAT_API.request('/api/v1/agent/policies/cognitive-security/test', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
  },

  // ============================================================================
  // Token Budget (LLM Cost Governance)
  // ============================================================================

  tokenBudget: {
    async get() {
      return DAT_API.request('/api/v1/agent/policies/budget');
    },
    async update(config) {
      return DAT_API.request('/api/v1/agent/policies/budget', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async remove() {
      return DAT_API.request('/api/v1/agent/policies/budget', {
        method: 'DELETE',
      });
    },
    async getSpend() {
      return DAT_API.request('/api/v1/agent/policies/budget/spend');
    },
    async getAlerts(limit) {
      var url = '/api/v1/agent/policies/budget/alerts';
      if (limit) url += '?limit=' + limit;
      return DAT_API.request(url);
    },
  },

  // ============================================================================
  // ZK Approval Binding — Cryptographic proofs for HITL approvals
  // ============================================================================

  zkApproval: {
    async get() {
      return DAT_API.request('/api/v1/agent/policies/zk-approval');
    },
    async update(config) {
      return DAT_API.request('/api/v1/agent/policies/zk-approval', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
  },

  // ============================================================================
  // Personality — Per-org agent persona settings
  // ============================================================================

  personality: {
    async get() {
      return DAT_API.request('/api/v1/agent/policies/personality');
    },
    async update(config) {
      return DAT_API.request('/api/v1/agent/policies/personality', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
    },
    async remove() {
      return DAT_API.request('/api/v1/agent/policies/personality', {
        method: 'DELETE',
      });
    },
  },

  // ============================================================================
  // AutoTune — Karpathy-inspired parameter optimization
  // ============================================================================

  autotune: {
    async getFeatures() {
      return DAT_API.request('/api/v1/autotune/features');
    },
    async getFeature(featureId) {
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(featureId));
    },
    async updateFeature(featureId, data) {
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(featureId), {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async runExperiment(featureId) {
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(featureId) + '/run', {
        method: 'POST',
      });
    },
    async clearOverrides(featureId) {
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(featureId) + '/overrides', {
        method: 'DELETE',
      });
    },
    async getMetrics(featureId) {
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(featureId) + '/metrics');
    },
    async getExperiments(params) {
      var qs = [];
      if (params) {
        if (params.featureId) qs.push('featureId=' + params.featureId);
        if (params.status) qs.push('status=' + params.status);
        if (params.limit) qs.push('limit=' + params.limit);
        if (params.offset) qs.push('offset=' + params.offset);
      }
      return DAT_API.request('/api/v1/autotune/experiments' + (qs.length ? '?' + qs.join('&') : ''));
    },
    async getExperiment(id) {
      return DAT_API.request('/api/v1/autotune/experiments/' + encodeURIComponent(id));
    },
    async approveExperiment(id) {
      return DAT_API.request('/api/v1/autotune/experiments/' + encodeURIComponent(id) + '/approve', {
        method: 'POST',
      });
    },
    async rejectExperiment(id) {
      return DAT_API.request('/api/v1/autotune/experiments/' + encodeURIComponent(id) + '/reject', {
        method: 'POST',
      });
    },
    async rollbackExperiment(id) {
      return DAT_API.request('/api/v1/autotune/experiments/' + encodeURIComponent(id) + '/rollback', {
        method: 'POST',
      });
    },
    async getSnapshots(params) {
      var qs = [];
      if (params) {
        if (params.featureId) qs.push('featureId=' + params.featureId);
        if (params.limit) qs.push('limit=' + params.limit);
      }
      return DAT_API.request('/api/v1/autotune/features/' + encodeURIComponent(params.featureId) + '/snapshots' + (qs.length ? '?' + qs.join('&') : ''));
    },
  },

  // ============================================================================
  // Micropayments — Agent credit balance & transaction management
  // ============================================================================

  micropayments: {
    async getBalance() {
      return DAT_API.request('/api/v1/agent/payments/balance');
    },
    async getAllBalances() {
      return DAT_API.request('/api/v1/agent/payments/balances');
    },
    async getBalanceFor(agentDid) {
      return DAT_API.request('/api/v1/agent/payments/balance/' + encodeURIComponent(agentDid));
    },
    async seed(agentDid, amount, reason) {
      return DAT_API.request('/api/v1/agent/payments/seed', {
        method: 'POST',
        body: JSON.stringify({ agentDid, amount, reason }),
      });
    },
    async listTransactions(params) {
      var qs = [];
      if (params) {
        if (params.status) qs.push('status=' + params.status);
        if (params.limit) qs.push('limit=' + params.limit);
        if (params.offset) qs.push('offset=' + params.offset);
      }
      return DAT_API.request('/api/v1/agent/payments/transactions' + (qs.length ? '?' + qs.join('&') : ''));
    },
    async getTransaction(id) {
      return DAT_API.request('/api/v1/agent/payments/transactions/' + encodeURIComponent(id));
    },
    async getStats() {
      return DAT_API.request('/api/v1/agent/payments/stats');
    },
  },

  // ============================================================================
  // SIWA (Sign In With Agent) — Wallet Authentication
  // ============================================================================

  siwa: {
    async challenge(address) {
      return DAT_API.request('/api/v1/auth/siwa/challenge', {
        method: 'POST',
        body: JSON.stringify({ address }),
      });
    },
    async verify(data) {
      return DAT_API.request('/api/v1/auth/siwa/verify', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    async status(address) {
      return DAT_API.request('/api/v1/auth/siwa/status/' + encodeURIComponent(address));
    },
    async link(data) {
      return DAT_API.request('/api/v1/auth/siwa/link', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
  },

  // ============================================================================
  // SAML SSO
  // ============================================================================

  saml: {
    async getConfig() {
      return DAT_API.request('/api/v1/auth/saml/config');
    },
    async saveConfig(data) {
      return DAT_API.request('/api/v1/auth/saml/config', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async removeConfig() {
      return DAT_API.request('/api/v1/auth/saml/config', {
        method: 'DELETE',
      });
    },
    async checkDomain(email) {
      return DAT_API.request('/api/v1/auth/saml/check-domain', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },
    async initSSO(email) {
      return DAT_API.request('/api/v1/auth/saml/init', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },
  },

  // ============================================================================
  // SCIM PROVISIONING
  // ============================================================================

  scim: {
    async getConfig() {
      return DAT_API.request('/api/v1/auth/scim/config');
    },
    async saveConfig(data) {
      return DAT_API.request('/api/v1/auth/scim/config', {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async removeConfig() {
      return DAT_API.request('/api/v1/auth/scim/config', {
        method: 'DELETE',
      });
    },
    async rotateToken() {
      return DAT_API.request('/api/v1/auth/scim/config/rotate-token', {
        method: 'POST',
      });
    },
    async getStatus() {
      return DAT_API.request('/api/v1/auth/scim/config/status');
    },
  },

  // ============================================================================
  // ROLES (Custom Role Management)
  // ============================================================================

  roles: {
    async list() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles`);
    },
    async get(name) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles/${encodeURIComponent(name)}`);
    },
    async create(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    async update(name, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles/${encodeURIComponent(name)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async remove(name) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles/${encodeURIComponent(name)}`, {
        method: 'DELETE',
      });
    },
    async listPermissions() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/roles/permissions/catalog`);
    },
  },

  // ============================================================================
  // ORG API KEYS
  // ============================================================================

  orgKeys: {
    async list() {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/org-keys`);
    },
    async create(data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/org-keys`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    async update(id, data) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/org-keys/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },
    async revoke(id) {
      return DAT_API.request(`${DAT_API.endpoints.identity}/auth/org-keys/${id}`, {
        method: 'DELETE',
      });
    },
  },

  // ============================================================================
  // GRAPHQL
  // ============================================================================

  graphql: {
    async query(query, variables = {}) {
      return DAT_API.request(DAT_API.endpoints.graphql, {
        method: 'POST',
        body: JSON.stringify({ query, variables })
      });
    },

    // Common queries
    async getAgentFull(did) {
      const query = `
        query GetAgent($did: String!) {
          agent(did: $did) {
            id
            did
            name
            description
            version
            provider {
              name
              did
            }
            verification {
              status
              level
              attestations {
                type
                issuer
                issuedAt
              }
            }
            reputation {
              trustScore
              successRate
              totalInteractions
            }
            bindings(limit: 10) {
              id
              humanDid
              scopes
              expiresAt
            }
          }
        }
      `;
      return this.query(query, { did });
    },

    async getDashboardStats(orgDid) {
      const query = `
        query GetDashboardStats($orgDid: String!) {
          organization(did: $orgDid) {
            id
            name
            agents {
              did
              name
              verification {
                status
              }
              reputation {
                trustScore
              }
            }
          }
        }
      `;
      return this.query(query, { orgDid });
    }
  }
};

// Initialize on load
DAT_API.init();

// Export for use
window.DAT_API = DAT_API;
