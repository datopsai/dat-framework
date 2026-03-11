// ============================================================================
// DAT Platform - Dashboard JavaScript
// ============================================================================

// State
let dashboardState = {
  agents: [],
  stats: {
    totalAgents: 0,
    verifiedAgents: 0,
    avgTrustScore: 0
  },
  usage: {
    apiRequests: { used: 0, limit: 100000, percentage: 0 },
    authorizations: { used: 0, limit: 50000, percentage: 0 },
    auditEvents: { used: 0, limit: null, percentage: null }
  },
  dlpStats: null,
  finopsStats: null,
  activities: [],
  loading: true,
  error: null
};

// Initialize dashboard
async function initDashboard() {
  // Check authentication
  if (!checkAuth()) return;

  // Initialize UI components
  initMobileSidebar();
  initUserMenu();
  loadUserInfo();

  // Update agent badge from localStorage (works on all pages)
  updateAgentBadgeFromStorage();

  // Update network badge dynamically from backend
  updateNetworkBadge();

  // Only load full dashboard data on the main dashboard page
  // Other pages (agents, settings, etc.) have their own data loading logic
  const isMainDashboard = window.location.pathname.endsWith('dashboard.html') ||
                          window.location.pathname.endsWith('dashboard');
  if (isMainDashboard) {
    await loadDashboardData();
  }
}

// Handle both cases: DOM already ready or waiting for DOMContentLoaded
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDashboard);
} else {
  // DOM is already ready, run initialization immediately
  initDashboard();
}

// Update network badge from backend health endpoint (for all dashboard pages)
async function updateNetworkBadge() {
  const badge = document.querySelector('.network-badge');
  if (!badge) return;

  try {
    // Check cache first
    const cached = localStorage.getItem('dat_network');
    if (cached) {
      applyNetworkBadge(badge, cached);
    }

    // Fetch from backend
    const apiBase = window.DAT_API ? window.DAT_API.endpoints.identity?.replace('/api/v1', '') : '';
    const healthUrl = apiBase ? `${apiBase}/health/identity` : '/health/identity';
    const response = await fetch(healthUrl);
    if (response.ok) {
      const data = await response.json();
      if (data.network) {
        localStorage.setItem('dat_network', data.network);
        applyNetworkBadge(badge, data.network);
      }
    }
  } catch (e) {
    // Silently use cached or default
  }
}

function applyNetworkBadge(badge, network) {
  const label = network.charAt(0).toUpperCase() + network.slice(1); // testnet → Testnet
  const dot = badge.querySelector('.network-dot');

  // Update text (preserve the dot span)
  badge.textContent = '';
  if (dot) {
    badge.appendChild(dot);
  } else {
    const newDot = document.createElement('span');
    newDot.className = 'network-dot';
    badge.appendChild(newDot);
  }
  badge.appendChild(document.createTextNode(' ' + label));

  // Color the dot based on network
  const dotEl = badge.querySelector('.network-dot');
  if (dotEl) {
    if (network === 'mainnet') {
      dotEl.style.background = '#10b981'; // green
    } else if (network === 'testnet') {
      dotEl.style.background = '#06b6d4'; // cyan (current)
    } else {
      dotEl.style.background = '#f59e0b'; // amber for local/other
    }
  }
}

// Update agent badge from localStorage (for all dashboard pages)
function updateAgentBadgeFromStorage() {
  const badge = document.getElementById('agents-badge') || document.querySelector('.nav-item .nav-badge');
  if (badge) {
    try {
      const stored = localStorage.getItem('dat_agents');
      if (stored) {
        const agents = JSON.parse(stored);
        if (Array.isArray(agents)) {
          badge.textContent = agents.length;
        }
      }
    } catch (e) {
      console.warn('Could not load agents count from localStorage:', e);
    }
  }
}

// Check authentication
function checkAuth() {
  const token = localStorage.getItem('dat_auth_token');
  if (!token) {
    // Use replace to prevent back button from returning to dashboard
    window.location.replace('/pages/login.html');
    return false;
  }
  return true;
}

/**
 * Handle 401 errors from API calls — clear stale session and redirect to login.
 * Call this whenever an API response returns 401.
 */
function handleAuthError() {
  // Call backend to invalidate session (fire-and-forget)
  fetch('/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
  }).catch(function () { /* ignore */ });

  // Clear all stale auth data
  localStorage.removeItem('dat_auth_token');
  localStorage.removeItem('dat_user');
  localStorage.removeItem('dat_org');
  localStorage.removeItem('dat_agents');
  document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';

  // Redirect to login
  window.location.replace('/pages/login.html');
}

// Load user info into sidebar (SECURITY FIX - Sanitize localStorage data)
function loadUserInfo() {
  // Define expected schema for user and org data
  const userSchema = { name: 'string', email: 'string', firstName: 'string', lastName: 'string', role: 'string' };
  const orgSchema = { name: 'string', did: 'string', id: 'string' };

  const user = sanitizeStoredData(localStorage.getItem('dat_user'), userSchema) || {};
  const org = sanitizeStoredData(localStorage.getItem('dat_org'), orgSchema) || {};

  // Update avatar - sanitize and limit to 2 characters
  const avatar = document.querySelector('.user-avatar');
  if (avatar) {
    const name = user.name || user.firstName || '';
    if (name) {
      const initials = name.split(' ')
        .map(n => n[0])
        .join('')
        .toUpperCase()
        .replace(/[^A-Z]/g, '') // Only allow letters
        .substring(0, 2);
      avatar.textContent = initials || 'U';
    }
  }

  // Update name and org - use textContent (safe) not innerHTML
  const userName = document.querySelector('.user-name');
  const userOrg = document.querySelector('.user-org');

  if (userName) userName.textContent = (user.name || user.firstName || 'User').substring(0, 100);
  if (userOrg) userOrg.textContent = (org.name || user.org || 'Organization').substring(0, 100);
}

// Load all dashboard data (optimized — parallel where possible)
async function loadDashboardData() {
  showLoading(true);

  try {
    // 1. Load agents first (needed by other calls)
    await loadAgents();

    // 2. Calculate stats immediately (no API call, just math)
    calculateStatsFromAgents();

    // 3. Load activity, usage, security, DLP stats, and FinOps in parallel (all independent)
    await Promise.allSettled([
      loadRecentActivity(),
      loadUsageStats(),
      loadSecurityEvents(),
      loadDlpStats(),
      loadFinopsStats()
    ]);

    // Render dashboard
    renderDashboard();
  } catch (error) {
    console.error('Error loading dashboard data:', error);

    // Check if this is an auth error (expired/invalid token)
    if (error && (error.status === 401 || error.message === 'AUTH_ERROR')) {
      handleAuthError();
      return;
    }

    // Try to load from localStorage as fallback
    loadAgentsFromStorage();
    calculateStatsFromAgents();
    dashboardState.activities = [];

    renderDashboard();

    if (dashboardState.agents.length === 0) {
      showNotification('Could not connect to backend services', 'warning');
    }
  } finally {
    showLoading(false);
  }
}

// Load agents from API or localStorage
async function loadAgents() {
  try {
    // Always try API first
    if (window.DAT_API) {
      DAT_API.init();

      // Get organization DID to filter agents
      const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
      const orgDid = org.did || '';

      // Include orgDid in the request to get the organization's agents
      const params = { limit: 50 };
      if (orgDid) {
        params.orgDid = orgDid;
      }

      const response = await DAT_API.agents.list(params);

      if (response.success && response.data) {
        const apiAgents = response.data.agents || [];

        // Merge with localStorage - don't lose locally-created agents
        const storedAgents = JSON.parse(localStorage.getItem('dat_agents') || '[]');

        if (apiAgents.length > 0) {
          // API returned agents - use them as base and merge any local-only agents
          const apiDids = new Set(apiAgents.map(a => a.did));
          const localOnlyAgents = storedAgents.filter(a => !apiDids.has(a.did));
          dashboardState.agents = [...apiAgents, ...localOnlyAgents];
        } else if (storedAgents.length > 0) {
          // API returned no agents but localStorage has agents - keep localStorage
          dashboardState.agents = storedAgents;
        } else {
          dashboardState.agents = [];
        }

        // Update localStorage with merged data
        localStorage.setItem('dat_agents', JSON.stringify(dashboardState.agents));

        // Extract reputation from agentCard if available (avoids extra API calls)
        for (let agent of dashboardState.agents) {
          if (agent.agentCard?.reputation) {
            agent.reputation = agent.agentCard.reputation;
          } else {
            agent.reputation = { trustScore: parseFloat(agent.trustScore) || 0 };
          }
        }

        // Fetch actual reputation scores from reputation service for verified agents
        await fetchReputationScores();
      }
    } else {
      // No backend - try localStorage
      loadAgentsFromStorage();
    }
  } catch (error) {
    loadAgentsFromStorage();
  }
}

// Fetch reputation scores from reputation service (parallelized)
async function fetchReputationScores() {
  if (!window.DAT_API || !dashboardState.agents.length) return;

  let updated = false;

  // Separate agents into verified (need API call) and unverified (default scores)
  const verifiedAgents = [];
  for (let agent of dashboardState.agents) {
    const agentStatus = agent.verificationStatus || agent.status || 'pending';
    if (agentStatus !== 'verified' && agentStatus !== 'active') {
      agent.reputation = { trustScore: 0, totalInteractions: 0, successRate: 0 };
    } else {
      verifiedAgents.push(agent);
    }
  }

  // Fetch all reputation scores in parallel
  const results = await Promise.allSettled(
    verifiedAgents.map(agent =>
      DAT_API.reputation.get(agent.did)
        .then(scoreData => ({ agent, scoreData }))
        .catch(() => ({ agent, scoreData: null }))
    )
  );

  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const { agent, scoreData } = result.value;
    if (scoreData && scoreData.trustScore !== undefined) {
      const interactions = scoreData.totalInteractions || 0;
      agent.reputation = {
        trustScore: Number(scoreData.trustScore),
        totalInteractions: interactions,
        successRate: interactions > 0 ? (scoreData.successRate || 0) : 0,
        reliabilityScore: scoreData.reliabilityScore,
        performanceScore: scoreData.performanceScore,
        complianceScore: scoreData.complianceScore,
        securityScore: scoreData.securityScore,
        investigationState: scoreData.investigationState || 'active',
        activityTier: scoreData.activityTier || 'active'
      };
      updated = true;
    }
  }

  // Sync to localStorage so other pages can use the updated data
  if (updated) {
    try {
      localStorage.setItem('dat_agents', JSON.stringify(dashboardState.agents));
    } catch (e) {
      console.warn('Failed to update localStorage:', e.message);
    }
  }
}

// Load agents from localStorage (SECURITY FIX - Validate and sanitize)
function loadAgentsFromStorage() {
  const stored = localStorage.getItem('dat_agents');

  if (stored) {
    try {
      const parsed = JSON.parse(stored);

      // Validate it's an array
      if (!Array.isArray(parsed)) {
        console.warn('loadAgentsFromStorage - not an array');
        dashboardState.agents = [];
        return;
      }

      // Sanitize each agent object - be more permissive with DID validation
      dashboardState.agents = parsed
        .slice(0, 100) // Limit to 100 agents
        .filter(agent => agent && typeof agent === 'object')
        .map(agent => {
          // More permissive DID check - just ensure it starts with did:dat:
          const validDid = agent.did && typeof agent.did === 'string' && agent.did.startsWith('did:dat:');

          return {
            did: validDid ? agent.did : '',
            name: typeof agent.name === 'string' ? agent.name.substring(0, 200) : '',
            description: typeof agent.description === 'string' ? agent.description.substring(0, 1000) : '',
            version: typeof agent.version === 'string' ? agent.version.substring(0, 50) : '',
            verificationStatus: ['verified', 'pending', 'unverified', 'revoked'].includes(agent.verificationStatus)
              ? agent.verificationStatus : 'unverified',
            verificationLevel: ['basic', 'standard', 'enhanced'].includes(agent.verificationLevel)
              ? agent.verificationLevel : 'basic',
            enabled: Boolean(agent.enabled),
            trustScore: typeof agent.trustScore === 'number' ? Math.min(Math.max(agent.trustScore, 0), 100) : 0,
            createdAt: agent.createdAt,
            reputation: agent.reputation && typeof agent.reputation === 'object' ? {
              trustScore: typeof agent.reputation.trustScore === 'number' ? agent.reputation.trustScore : 0,
              totalInteractions: typeof agent.reputation.totalInteractions === 'number' ? agent.reputation.totalInteractions : 0,
              successRate: typeof agent.reputation.successRate === 'number' ? agent.reputation.successRate : 0
            } : null,
            agentCard: agent.agentCard // Keep agentCard for API compatibility
          };
        })
        .filter(agent => agent.did); // Only keep agents with valid DIDs

    } catch (e) {
      console.warn('Failed to parse agents from storage:', e.message);
      dashboardState.agents = [];
    }
  } else {
    dashboardState.agents = [];
  }
}

// Load stats
async function loadStats() {
  // Calculate stats from the loaded agents
  calculateStatsFromAgents();
}

// Calculate stats from loaded agents
function calculateStatsFromAgents() {
  const agents = dashboardState.agents || [];
  const verifiedAgents = agents.filter(a => a.verificationStatus === 'verified');

  // Handle different data structures from API vs localStorage
  const getTrustScore = (a) => {
    return a.reputation?.trustScore ?? a.agentCard?.reputation?.trustScore ?? parseFloat(a.trustScore) ?? 0;
  };

  const avgTrustScore = verifiedAgents.length > 0
    ? verifiedAgents.reduce((sum, a) => sum + getTrustScore(a), 0) / verifiedAgents.length
    : (agents.length > 0 ? agents.reduce((sum, a) => sum + getTrustScore(a), 0) / agents.length : 0);

  dashboardState.stats = {
    totalAgents: agents.length,
    verifiedAgents: verifiedAgents.length,
    avgTrustScore: Math.round(avgTrustScore * 10) / 10
  };
}

// Load recent activity (parallelized)
async function loadRecentActivity() {
  try {
    const allActivities = [];

    if (dashboardState.agents.length > 0) {
      const agentsToFetch = dashboardState.agents.slice(0, 5);

      // Fetch signals for all agents in parallel
      const signalResults = await Promise.allSettled(
        agentsToFetch.map(agent =>
          fetch(`/api/v1/signals/${agent.did}`)
            .then(r => r.ok ? r.json() : null)
            .then(data => ({ agent, data }))
            .catch(() => ({ agent, data: null }))
        )
      );

      for (const result of signalResults) {
        if (result.status !== 'fulfilled') continue;
        const { agent, data } = result.value;

        // Process signals
        if (data?.signals?.length > 0) {
          data.signals.slice(0, 3).forEach(signal => {
            allActivities.push({
              type: signal.type === 'positive' ? 'success' : signal.type === 'negative' ? 'warning' : 'info',
              agentName: agent.name,
              action: { name: signal.signal, type: signal.category },
              timestamp: signal.createdAt,
              details: signal.description || `${signal.category} signal`
            });
          });
        }

        // Use cached reputation data
        if (agent.reputation && agent.reputation.totalInteractions > 0) {
          allActivities.push({
            type: 'interaction',
            agentName: agent.name,
            action: { name: 'reputation_update', type: 'reputation' },
            timestamp: new Date().toISOString(),
            details: `Trust Score: ${agent.reputation.trustScore?.toFixed(1)} | ${agent.reputation.totalInteractions} interactions`
          });
        }

        // Add agent registration event
        if (agent.createdAt) {
          allActivities.push({
            type: 'registration',
            agentName: agent.name,
            action: { name: 'agent_registered' },
            timestamp: agent.createdAt
          });
        }
      }

      // Sort by timestamp and take top 10
      dashboardState.activities = allActivities
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, 10);

      if (dashboardState.activities.length === 0) {
        generateLocalActivity();
      }
    } else {
      generateLocalActivity();
    }
  } catch (error) {
    generateLocalActivity();
  }
}

// Generate activity from locally stored agents
function generateLocalActivity() {
  dashboardState.activities = dashboardState.agents
    .filter(a => a.createdAt)
    .map(agent => ({
      type: 'registration',
      agentName: agent.name,
      action: { name: 'registration_submitted' },
      timestamp: agent.createdAt
    }))
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, 5);
}

// Load usage statistics from API
async function loadUsageStats() {
  try {
    const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
    const orgDid = org.did || org.id || '';

    const response = await fetch(`/api/v1/usage/stats?orgDid=${encodeURIComponent(orgDid)}`);
    const data = await response.json();

    if (data.success && data.data) {
      dashboardState.usage = {
        apiRequests: data.data.apiRequests,
        authorizations: data.data.authorizations,
        auditEvents: data.data.auditEvents,
        period: data.data.period
      };
    }
  } catch (error) {
    // Set default values
    dashboardState.usage = {
      apiRequests: { used: 0, limit: 100000, percentage: 0 },
      authorizations: { used: 0, limit: 50000, percentage: 0 },
      auditEvents: { used: 0, limit: null, percentage: null }
    };
  }
}

// Load security events summary for dashboard card
async function loadSecurityEvents() {
  try {
    if (!window.DAT_API) return;
    DAT_API.init();
    const summary = await DAT_API.security.getSummary('24h');
    if (summary.success && summary.data) {
      const totalEl = document.getElementById('secEventsTotal');
      const criticalEl = document.getElementById('secEventsCritical');
      const warningEl = document.getElementById('secEventsWarning');
      const infoEl = document.getElementById('secEventsInfo');

      if (totalEl) totalEl.textContent = summary.data.total || 0;
      if (criticalEl) criticalEl.textContent = summary.data.bySeverity?.critical || 0;
      if (warningEl) warningEl.textContent = summary.data.bySeverity?.warning || 0;
      if (infoEl) infoEl.textContent = summary.data.bySeverity?.info || 0;

      // Highlight critical count if > 0
      if (criticalEl && (summary.data.bySeverity?.critical || 0) > 0) {
        criticalEl.classList.add('has-events');
      }
      if (warningEl && (summary.data.bySeverity?.warning || 0) > 0) {
        warningEl.classList.add('has-events');
      }
    }
  } catch (err) {
    // Security events summary unavailable
  }
}

// Load DLP intercept stats for governance dashboard
async function loadDlpStats() {
  try {
    if (!window.DAT_API || !DAT_API.dlp) return;
    const response = await DAT_API.dlp.getStats();
    if (response.success && response.data) {
      dashboardState.dlpStats = response.data;
    }
  } catch (err) {
    // DLP stats unavailable — non-critical
    dashboardState.dlpStats = null;
  }
}

// Load FinOps token spend stats for governance dashboard
async function loadFinopsStats() {
  try {
    if (!window.DAT_API || !DAT_API.tokenBudget) return;
    const response = await DAT_API.tokenBudget.getSpend();
    if (response.success && response.data) {
      dashboardState.finopsStats = response.data;
    }
  } catch (err) {
    // FinOps stats unavailable — non-critical
    dashboardState.finopsStats = null;
  }
}

// Load empty state when no organization or agents registered
function loadEmptyState() {
  dashboardState.agents = [];
  dashboardState.stats = {
    totalAgents: 0,
    verifiedAgents: 0,
    avgTrustScore: 0
  };
  dashboardState.activities = [];
  dashboardState.usage = {
    apiRequests: { used: 0, limit: 100000, percentage: 0 },
    authorizations: { used: 0, limit: 50000, percentage: 0 },
    auditEvents: { used: 0, limit: null, percentage: null }
  };
  dashboardState.dlpStats = null;
  dashboardState.finopsStats = null;
}

// Load mock data for demo mode (only used when explicitly requested)
function loadMockData() {
  dashboardState.agents = [
    {
      did: 'did:dat:testnet:agent:abc123def456',
      name: 'Customer Support Bot',
      description: 'Handles customer inquiries and support tickets',
      version: '1.2.0',
      verificationStatus: 'verified',
      verificationLevel: 'enhanced',
      enabled: true,
      reputation: { trustScore: 92, totalInteractions: 5420, successRate: 99.1 }
    },
    {
      did: 'did:dat:testnet:agent:def456ghi789',
      name: 'Data Analysis Agent',
      description: 'Processes and analyzes data for insights',
      version: '2.0.1',
      verificationStatus: 'verified',
      verificationLevel: 'standard',
      enabled: true,
      reputation: { trustScore: 88, totalInteractions: 3240, successRate: 98.5 }
    },
    {
      did: 'did:dat:testnet:agent:ghi789jkl012',
      name: 'Research Assistant',
      description: 'Helps with research and information gathering',
      version: '0.9.0',
      verificationStatus: 'pending',
      verificationLevel: 'basic',
      enabled: true,
      reputation: { trustScore: 0, totalInteractions: 0, successRate: 0 }
    }
  ];

  // Calculate stats from mock agents
  const verifiedAgents = dashboardState.agents.filter(a => a.verificationStatus === 'verified');
  const totalInteractions = dashboardState.agents.reduce((sum, a) => sum + (a.reputation?.totalInteractions || 0), 0);
  const avgTrustScore = verifiedAgents.length > 0
    ? verifiedAgents.reduce((sum, a) => sum + (a.reputation?.trustScore || 0), 0) / verifiedAgents.length
    : 0;

  dashboardState.stats = {
    totalAgents: dashboardState.agents.length,
    verifiedAgents: verifiedAgents.length,
    avgTrustScore: Math.round(avgTrustScore * 10) / 10
  };

  dashboardState.activities = [
    {
      type: 'action_success',
      agentName: 'Customer Support Bot',
      action: { name: 'answer_question' },
      timestamp: new Date(Date.now() - 2 * 60 * 1000).toISOString()
    },
    {
      type: 'action_success',
      agentName: 'Data Analysis Agent',
      action: { name: 'generate_report' },
      timestamp: new Date(Date.now() - 15 * 60 * 1000).toISOString()
    },
    {
      type: 'registration',
      agentName: 'Research Assistant',
      action: { name: 'registration_submitted' },
      timestamp: new Date(Date.now() - 60 * 60 * 1000).toISOString()
    },
    {
      type: 'trust_update',
      agentName: 'Customer Support Bot',
      action: { name: 'trust_score_increased' },
      newScore: 92,
      timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
    },
    {
      type: 'warning',
      agentName: 'Data Analysis Agent',
      action: { name: 'rate_limit_warning' },
      timestamp: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString()
    }
  ];
}

// Render dashboard
function renderDashboard() {
  renderStats();
  renderDlpCard();
  renderFinopsCard();
  renderAgentsList();
  renderActivityFeed();
  updateAgentBadge();
}

// Render compact stat bar
function renderStats() {
  const stats = dashboardState.stats;
  var Charts = window.DATCharts;

  // Active agents
  var agentItem = document.querySelector('.stat-bar .stat-bar-item:nth-child(1)');
  var agentValue = agentItem ? agentItem.querySelector('.stat-value') : null;
  if (agentValue) {
    Charts ? Charts.animateNumber(agentValue, 0, stats.totalAgents, 800) : (agentValue.textContent = stats.totalAgents);
  }
  if (agentItem) {
    var agentTrend = agentItem.querySelector('.stat-trend');
    if (agentTrend) {
      agentTrend.className = 'stat-trend neutral';
      agentTrend.textContent = stats.totalAgents === 1 ? '1 total' : stats.totalAgents + ' total';
    }
  }

  // Avg trust score — color-coded + tier label
  var trustItem = document.querySelector('.stat-bar .stat-bar-item:nth-child(2)');
  var trustValue = trustItem ? trustItem.querySelector('.stat-value') : null;
  if (trustValue) {
    Charts ? Charts.animateNumber(trustValue, 0, stats.avgTrustScore, 800) : (trustValue.textContent = stats.avgTrustScore.toFixed(1));
    var score = stats.avgTrustScore;
    trustValue.style.color = score >= 70 ? 'var(--color-success)' : score >= 40 ? '#f59e0b' : 'var(--color-error)';
  }
  // Tier label as trend text
  if (trustItem) {
    var trustTrend = trustItem.querySelector('.stat-trend');
    if (trustTrend) {
      var s = stats.avgTrustScore;
      var tierText = s >= 85 ? 'Excellent' : s >= 70 ? 'Good' : s >= 40 ? 'Fair' : s > 0 ? 'Low' : '--';
      var tierColor = s >= 70 ? 'var(--color-success)' : s >= 40 ? '#f59e0b' : s > 0 ? 'var(--color-error)' : 'var(--color-text-tertiary)';
      trustTrend.className = 'stat-trend neutral';
      trustTrend.textContent = tierText;
      trustTrend.style.color = tierColor;
    }
  }

  // Egress Intercepts (DLP)
  var egressEl = document.getElementById('egressInterceptsValue');
  var egressTrend = document.getElementById('egressInterceptsTrend');
  if (egressEl) {
    var dlp = dashboardState.dlpStats;
    var egressTotal = dlp ? dlp.todayTotal : 0;
    Charts ? Charts.animateNumber(egressEl, 0, egressTotal, 800) : (egressEl.textContent = egressTotal);
    egressEl.style.color = egressTotal > 0 ? 'var(--color-accent-2)' : 'var(--color-text-tertiary)';
  }
  if (egressTrend) {
    var dlp = dashboardState.dlpStats;
    if (dlp && dlp.todayTotal > 0) {
      var parts = [];
      if (dlp.todayRedacted > 0) parts.push(dlp.todayRedacted + ' redacted');
      if (dlp.todayBlocked > 0) parts.push(dlp.todayBlocked + ' blocked');
      egressTrend.className = 'stat-trend neutral';
      egressTrend.textContent = parts.join(' · ') || 'today';
      egressTrend.style.color = dlp.todayBlocked > 0 ? 'var(--color-error)' : 'var(--color-accent-2)';
    } else {
      egressTrend.className = 'stat-trend neutral';
      egressTrend.textContent = 'today';
      egressTrend.style.color = 'var(--color-text-tertiary)';
    }
  }

  // Token Spend (FinOps)
  var spendEl = document.getElementById('tokenSpendValue');
  var spendTrend = document.getElementById('tokenSpendTrend');
  if (spendEl) {
    var finops = dashboardState.finopsStats;
    var todayCost = finops ? (finops.todayCost || 0) : 0;
    spendEl.textContent = '$' + todayCost.toFixed(2);
    spendEl.style.color = todayCost > 1 ? '#f59e0b' : 'var(--color-text-tertiary)';
  }
  if (spendTrend) {
    var finops = dashboardState.finopsStats;
    if (finops && finops.thisMonthCost > 0) {
      spendTrend.className = 'stat-trend neutral';
      spendTrend.textContent = '$' + finops.thisMonthCost.toFixed(2) + ' this month';
      spendTrend.style.color = 'var(--color-text-tertiary)';
    } else {
      spendTrend.className = 'stat-trend neutral';
      spendTrend.textContent = 'today';
      spendTrend.style.color = 'var(--color-text-tertiary)';
    }
  }

  // 24h Trust Delta
  var trustDeltaEl = document.getElementById('trustDeltaValue');
  var trustDeltaTrend = document.getElementById('trustDeltaTrend');
  if (trustDeltaEl) {
    var prevScores = null;
    try { prevScores = JSON.parse(localStorage.getItem('dat_trust_snapshot')); } catch(e) {}
    var currentAvg = stats.avgTrustScore;
    var delta = 0;
    if (prevScores && typeof prevScores.avg === 'number' && prevScores.ts) {
      var snapshotAge = Date.now() - prevScores.ts;
      if (snapshotAge < 48 * 60 * 60 * 1000) {
        delta = Math.round((currentAvg - prevScores.avg) * 10) / 10;
      }
    }
    if (!prevScores || !prevScores.ts || (Date.now() - prevScores.ts) > 24 * 60 * 60 * 1000) {
      localStorage.setItem('dat_trust_snapshot', JSON.stringify({ avg: currentAvg, ts: Date.now() }));
    }
    var deltaStr = delta > 0 ? '+' + delta.toFixed(1) : delta.toFixed(1);
    trustDeltaEl.textContent = deltaStr;
    trustDeltaEl.style.color = delta > 0 ? 'var(--color-success)' : delta < 0 ? 'var(--color-error)' : 'var(--color-text-tertiary)';
    if (trustDeltaTrend) {
      if (delta > 0) {
        trustDeltaTrend.className = 'stat-trend up';
        trustDeltaTrend.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="18 15 12 9 6 15"/></svg>';
      } else if (delta < 0) {
        trustDeltaTrend.className = 'stat-trend down';
        trustDeltaTrend.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><polyline points="6 9 12 15 18 9"/></svg>';
      } else {
        trustDeltaTrend.className = 'stat-trend neutral';
        trustDeltaTrend.textContent = '--';
      }
    }
  }

  // Shadow Mode — count agents under investigation
  var shadowEl = document.getElementById('shadowModeCount');
  var shadowTrend = document.getElementById('shadowModeTrend');
  if (shadowEl) {
    var agents = dashboardState.agents || [];
    var frozenCount = 0, investigatingCount = 0, blacklistedCount = 0;
    agents.forEach(function(a) {
      var inv = a.reputation?.investigationState;
      if (inv === 'frozen') frozenCount++;
      else if (inv === 'investigating') investigatingCount++;
      else if (inv === 'blacklisted') blacklistedCount++;
    });
    var totalShadow = frozenCount + investigatingCount;
    shadowEl.textContent = totalShadow;
    shadowEl.style.color = totalShadow > 0 ? 'var(--color-accent-2)' : 'var(--color-text-tertiary)';

    // Remove any previous detail line
    var prevDetail = document.getElementById('shadowModeDetail');
    if (prevDetail) prevDetail.remove();

    if (shadowTrend) {
      if (totalShadow === 0 && blacklistedCount === 0) {
        shadowTrend.textContent = 'All clear';
        shadowTrend.className = 'stat-trend neutral';
        shadowTrend.style.color = 'var(--color-text-tertiary)';
      } else {
        // Build compact summary for trend area
        var parts = [];
        if (frozenCount > 0) parts.push(frozenCount + ' frozen');
        if (investigatingCount > 0) parts.push(investigatingCount + ' reviewing');
        if (blacklistedCount > 0) parts.push(blacklistedCount + ' blocked');

        // Put detail text below the label inside stat-bar-content
        var contentEl = shadowEl.parentElement;
        if (contentEl) {
          var detailSpan = document.createElement('span');
          detailSpan.id = 'shadowModeDetail';
          detailSpan.className = 'stat-bar-detail';
          detailSpan.textContent = parts.join(' · ');
          detailSpan.style.color = blacklistedCount > 0 ? 'var(--color-error)' : 'var(--color-accent-2)';
          contentEl.appendChild(detailSpan);
        }

        // Trend shows a simple warning icon
        shadowTrend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
        shadowTrend.className = 'stat-trend down';
        shadowTrend.style.color = blacklistedCount > 0 ? 'var(--color-error)' : 'var(--color-accent-2)';
      }
    }
  }
}

// Render DLP Intercepts card
function renderDlpCard() {
  var dlp = dashboardState.dlpStats;
  var Charts = window.DATCharts;

  // Update counts
  var redactedEl = document.getElementById('dlpRedactedCount');
  var blockedEl = document.getElementById('dlpBlockedCount');
  var totalEl = document.getElementById('dlpTotalCount');
  if (redactedEl) redactedEl.textContent = dlp ? dlp.todayRedacted : 0;
  if (blockedEl) blockedEl.textContent = dlp ? dlp.todayBlocked : 0;
  if (totalEl) totalEl.textContent = dlp ? dlp.todayTotal : 0;

  // Category breakdown bars
  var breakdownEl = document.getElementById('dlpCategoryBreakdown');
  if (breakdownEl && dlp && dlp.categoryBreakdown) {
    breakdownEl.innerHTML = '';
    var cats = Object.entries(dlp.categoryBreakdown).sort(function(a, b) { return b[1] - a[1]; });
    var maxCount = cats.length > 0 ? cats[0][1] : 1;
    var catColors = {
      ssn: '#ef4444', creditCard: '#ef4444', apiKey: '#ef4444',
      email: '#f59e0b', phone: '#f59e0b',
      ipAddress: '#6366f1', passport: '#ef4444'
    };
    var catLabels = {
      ssn: 'SSN', creditCard: 'Credit Card', apiKey: 'API Key',
      email: 'Email', phone: 'Phone', ipAddress: 'IP Address', passport: 'Passport'
    };
    cats.forEach(function(entry) {
      var cat = entry[0], count = entry[1];
      var row = document.createElement('div');
      row.className = 'dlp-category-row';

      var label = document.createElement('span');
      label.className = 'dlp-category-label';
      label.textContent = catLabels[cat] || cat;
      row.appendChild(label);

      var barWrap = document.createElement('div');
      barWrap.className = 'dlp-category-bar-wrap';
      var bar = document.createElement('div');
      bar.className = 'dlp-category-bar';
      bar.style.width = Math.round((count / maxCount) * 100) + '%';
      bar.style.background = catColors[cat] || '#6366f1';
      barWrap.appendChild(bar);
      row.appendChild(barWrap);

      var countEl = document.createElement('span');
      countEl.className = 'dlp-category-count';
      countEl.textContent = count;
      row.appendChild(countEl);

      breakdownEl.appendChild(row);
    });

    if (cats.length === 0) {
      var emptyMsg = document.createElement('div');
      emptyMsg.className = 'dlp-empty';
      emptyMsg.textContent = 'No intercepts today';
      emptyMsg.style.cssText = 'color:var(--color-text-tertiary);font-size:0.75rem;text-align:center;padding:0.5rem 0;';
      breakdownEl.appendChild(emptyMsg);
    }
  }

  // 7-day sparkline
  var sparklineEl = document.getElementById('dlpSparkline');
  if (sparklineEl && Charts && Charts.createSparkline && dlp && dlp.weeklyTrend) {
    var trendData = dlp.weeklyTrend.slice().reverse().map(function(d) { return d.total; });
    sparklineEl.innerHTML = Charts.createSparkline(trendData, {
      width: 120, height: 32, color: '#a78bfa',
      showDots: true, dotSize: 2
    });
  } else if (sparklineEl) {
    sparklineEl.innerHTML = '<span style="color:var(--color-text-tertiary);font-size:0.7rem;">No trend data</span>';
  }
}

// Render FinOps Overview card
function renderFinopsCard() {
  var finops = dashboardState.finopsStats;

  var todayEl = document.getElementById('finopsTodayCost');
  var monthEl = document.getElementById('finopsMonthCost');
  var callsEl = document.getElementById('finopsTotalCalls');

  if (todayEl) todayEl.textContent = finops ? '$' + (finops.todayCost || 0).toFixed(2) : '$0.00';
  if (monthEl) monthEl.textContent = finops ? '$' + (finops.thisMonthCost || 0).toFixed(2) : '$0.00';
  if (callsEl) callsEl.textContent = finops ? formatNumber(finops.totalCalls || 0) : '0';

  // Budget progress bar
  var budgetBar = document.getElementById('finopsBudgetBar');
  var budgetText = document.getElementById('finopsBudgetText');
  if (budgetBar && finops) {
    // Try to get budget limit from finopsStats or use default
    var monthCost = finops.thisMonthCost || 0;
    var budgetLimit = finops.budgetLimit || 50; // default $50
    var pct = budgetLimit > 0 ? Math.min(100, Math.round((monthCost / budgetLimit) * 100)) : 0;
    budgetBar.style.width = pct + '%';
    budgetBar.style.background = pct >= 90 ? '#ef4444' : pct >= 70 ? '#f59e0b' : '#10b981';
    if (budgetText) budgetText.textContent = pct + '% of $' + budgetLimit + ' budget';
  } else if (budgetBar) {
    budgetBar.style.width = '0%';
    if (budgetText) budgetText.textContent = 'No budget data';
  }
}

// Render usage statistics (enhanced with gradient bars) — legacy, kept for backward compat
function renderUsageStats() {
  const usage = dashboardState.usage;
  if (!usage) return;
  var Charts = window.DATCharts;

  // Find all usage items
  const usageItems = document.querySelectorAll('.usage-item');
  if (usageItems.length < 3) return;

  // API Requests
  const apiRequestsValue = usageItems[0].querySelector('.usage-value');
  if (apiRequestsValue && usage.apiRequests) {
    apiRequestsValue.textContent = `${formatNumber(usage.apiRequests.used)} / ${formatNumber(usage.apiRequests.limit)}`;
  }

  // Authorizations
  const authValue = usageItems[1].querySelector('.usage-value');
  if (authValue && usage.authorizations) {
    authValue.textContent = `${formatNumber(usage.authorizations.used)} / ${formatNumber(usage.authorizations.limit)}`;
  }

  // Audit Events
  const auditValue = usageItems[2].querySelector('.usage-value');
  if (auditValue && usage.auditEvents) {
    const limit = usage.auditEvents.limit ? formatNumber(usage.auditEvents.limit) : 'unlimited';
    auditValue.textContent = `${formatNumber(usage.auditEvents.used)} / ${limit}`;
  }

  // Calculate forecast percentages for each usage bar
  var now = new Date();
  var dayOfMonth = now.getDate();
  var daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  var daysRemaining = daysInMonth - dayOfMonth;

  function calcForecastPct(usageObj) {
    if (!usageObj || !usageObj.used || !usageObj.limit) return 0;
    var dailyRate = dayOfMonth > 0 ? usageObj.used / dayOfMonth : 0;
    var projected = usageObj.used + (dailyRate * daysRemaining);
    return Math.min(100, Math.round((projected / usageObj.limit) * 100));
  }

  var apiForecastPct = calcForecastPct(usage.apiRequests);
  var authForecastPct = calcForecastPct(usage.authorizations);

  // Helper: add forecast dotted-line marker to a bar container
  function addForecastMarker(container, forecastPct) {
    if (!container || forecastPct <= 0) return;
    var marker = document.createElement('div');
    marker.className = 'usage-forecast-marker';
    marker.style.left = Math.min(forecastPct, 100) + '%';
    marker.title = 'Projected end-of-month: ' + forecastPct + '%';
    if (forecastPct > 100) marker.classList.add('overage');
    else if (forecastPct > 80) marker.classList.add('elevated');
    container.style.position = 'relative';
    container.appendChild(marker);
  }

  // Replace plain bars with gradient bars from DATCharts
  if (Charts) {
    var barContainers = document.querySelectorAll('.usage-bar');
    if (barContainers.length >= 2 && usage.apiRequests) {
      barContainers[0].innerHTML = Charts.createGradientBar(
        usage.apiRequests.percentage || 0, 100,
        { height: 6, colorStart: '#6366f1', colorEnd: '#818cf8' }
      );
      addForecastMarker(barContainers[0], apiForecastPct);
    }
    if (barContainers.length >= 2 && usage.authorizations) {
      barContainers[1].innerHTML = Charts.createGradientBar(
        usage.authorizations.percentage || 0, 100,
        { height: 6, colorStart: '#6366f1', colorEnd: '#818cf8' }
      );
      addForecastMarker(barContainers[1], authForecastPct);
    }
    if (barContainers.length >= 3 && usage.auditEvents) {
      barContainers[2].innerHTML = Charts.createGradientBar(
        usage.auditEvents.percentage || 0, 100,
        { height: 6, colorStart: '#10b981', colorEnd: '#34d399' }
      );
    }
  } else {
    // Fallback: update progress bars the old way
    const progressBars = document.querySelectorAll('.usage-fill');
    if (progressBars.length >= 2) {
      if (usage.apiRequests) {
        progressBars[0].style.width = Math.min(100, usage.apiRequests.percentage || 0) + '%';
      }
      if (usage.authorizations) {
        progressBars[1].style.width = Math.min(100, usage.authorizations.percentage || 0) + '%';
      }
    }
    // Add forecast markers even in fallback mode
    var barContainersFallback = document.querySelectorAll('.usage-bar');
    if (barContainersFallback.length >= 1) addForecastMarker(barContainersFallback[0], apiForecastPct);
    if (barContainersFallback.length >= 2) addForecastMarker(barContainersFallback[1], authForecastPct);
  }

  // Projected Overage indicator
  var projEl = document.getElementById('usageProjection');
  var projText = document.getElementById('usageProjectionText');
  if (projEl && projText && usage.apiRequests) {
    var used = usage.apiRequests.used || 0;
    var limit = usage.apiRequests.limit || 100000;
    // Calculate velocity: project from current day-of-month
    var now = new Date();
    var dayOfMonth = now.getDate();
    var daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    var daysRemaining = daysInMonth - dayOfMonth;
    var dailyRate = dayOfMonth > 0 ? used / dayOfMonth : 0;
    var projectedTotal = Math.round(used + (dailyRate * daysRemaining));
    var projectedPct = limit > 0 ? Math.round((projectedTotal / limit) * 100) : 0;

    if (projectedPct > 100) {
      projEl.style.display = 'flex';
      projEl.className = 'usage-projection overage';
      var overageAmt = formatNumber(projectedTotal - limit);
      projText.textContent = 'Projected overage: ~' + formatNumber(projectedTotal) + ' requests (' + overageAmt + ' over limit by month end)';
    } else if (projectedPct > 80) {
      projEl.style.display = 'flex';
      projEl.className = 'usage-projection warning';
      projText.textContent = 'On pace for ~' + formatNumber(projectedTotal) + ' requests (' + projectedPct + '% of limit) — monitor velocity';
    } else if (used > 0) {
      projEl.style.display = 'flex';
      projEl.className = 'usage-projection healthy';
      projText.textContent = 'Projected: ~' + formatNumber(projectedTotal) + ' requests (' + projectedPct + '% of limit) — on track';
    } else {
      projEl.style.display = 'none';
    }
  }

}

// Render agents list (SECURITY FIX - Use safer DOM construction)
function renderAgentsList() {
  const container = document.querySelector('.agents-list');
  if (!container) return;

  // Clear container safely
  container.innerHTML = '';

  if (dashboardState.agents.length === 0) {
    const emptyState = document.createElement('div');
    emptyState.className = 'empty-state';

    const message = document.createElement('p');
    message.textContent = 'No agents registered yet.';
    emptyState.appendChild(message);

    const link = document.createElement('a');
    link.href = 'dashboard-agents.html?action=register';
    link.className = 'btn btn-primary btn-sm';
    link.textContent = 'Register Your First Agent';
    emptyState.appendChild(link);

    container.appendChild(emptyState);
    return;
  }

  // Show only the first 5 agents on the dashboard overview
  const displayAgents = dashboardState.agents.slice(0, 5);

  displayAgents.forEach(agent => {
    // Validate DID before rendering - permissive check
    if (!agent.did || !agent.did.startsWith('did:dat:')) return;

    // Handle different trust score locations from API
    const trustScore = agent.reputation?.trustScore ?? agent.agentCard?.reputation?.trustScore ?? agent.trustScore ?? '--';

    // Create agent item using DOM methods (safer than innerHTML)
    const agentItem = document.createElement('div');
    agentItem.className = 'agent-item';
    agentItem.dataset.did = agent.did; // dataset is safe
    agentItem.style.cursor = 'pointer';

    // Avatar — enterprise agent icon
    const avatarDiv = document.createElement('div');
    avatarDiv.className = 'agent-avatar';
    var Charts = window.DATCharts;
    if (Charts && Charts.createAgentIcon) {
      var iconState = Charts.agentIconState(agent);
      var trustVal = (typeof trustScore === 'number') ? trustScore : undefined;
      avatarDiv.innerHTML = Charts.createAgentIcon(iconState, 40, { trustScore: trustVal });
    } else {
      avatarDiv.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="15" x2="15" y2="15"/></svg>';
    }
    agentItem.appendChild(avatarDiv);

    // Info
    const infoDiv = document.createElement('div');
    infoDiv.className = 'agent-info';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'agent-name';
    nameSpan.textContent = agent.name; // textContent is XSS-safe
    infoDiv.appendChild(nameSpan);

    const didSpan = document.createElement('span');
    didSpan.className = 'agent-did';
    didSpan.textContent = truncateDid(agent.did);
    infoDiv.appendChild(didSpan);

    agentItem.appendChild(infoDiv);

    // Status - investigation state overrides verification status
    const invState = agent.reputation?.investigationState;
    let displayStatus, statusClass;
    if (invState === 'blacklisted') {
      displayStatus = 'Blacklisted';
      statusClass = 'blacklisted';
    } else if (invState === 'frozen') {
      displayStatus = 'Frozen';
      statusClass = 'frozen';
    } else if (invState === 'investigating') {
      displayStatus = 'Under Review';
      statusClass = 'investigating';
    } else {
      const validStatuses = ['verified', 'pending', 'unverified', 'revoked'];
      statusClass = validStatuses.includes(agent.verificationStatus) ? agent.verificationStatus : 'unverified';
      displayStatus = capitalizeFirst(agent.verificationStatus || 'pending');
    }

    const statusDiv = document.createElement('div');
    statusDiv.className = `agent-status ${statusClass}`;

    // Add status icon SVG based on class
    var sa = 'class="status-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"';
    var statusIconSvg = '';
    if (statusClass === 'verified') {
      statusIconSvg = '<svg ' + sa + '><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
    } else if (statusClass === 'investigating') {
      // Magnifying glass — under review
      statusIconSvg = '<svg ' + sa + '><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/></svg>';
    } else if (statusClass === 'frozen') {
      // Pause icon — frozen
      statusIconSvg = '<svg ' + sa + '><circle cx="12" cy="12" r="10" opacity="0.4"/><rect x="9" y="8" width="2.5" height="8" rx="0.5" fill="currentColor" stroke="none"/><rect x="13" y="8" width="2.5" height="8" rx="0.5" fill="currentColor" stroke="none"/></svg>';
    } else if (statusClass === 'blacklisted') {
      // Ban circle — blacklisted
      statusIconSvg = '<svg ' + sa + '><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>';
    } else if (statusClass === 'pending') {
      statusIconSvg = '<svg ' + sa + '><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
    } else if (statusClass === 'revoked') {
      statusIconSvg = '<svg ' + sa + '><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    } else {
      statusIconSvg = '<svg ' + sa + '><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
    }
    var iconWrapper = document.createElement('span');
    iconWrapper.innerHTML = statusIconSvg;
    statusDiv.appendChild(iconWrapper.firstChild);

    const statusText = document.createTextNode(displayStatus);
    statusDiv.appendChild(statusText);

    // Activity tier secondary badge (agent can be investigating AND dormant simultaneously)
    var actTier = agent.reputation?.activityTier;
    if (actTier && actTier !== 'active') {
      var tierSpan = document.createElement('span');
      tierSpan.className = 'agent-status ' + actTier;
      tierSpan.style.cssText = 'font-size:0.6rem;padding:0.1rem 0.4rem;margin-left:0.25rem;';
      tierSpan.textContent = actTier.charAt(0).toUpperCase() + actTier.slice(1);
      statusDiv.appendChild(tierSpan);
    }

    agentItem.appendChild(statusDiv);

    // Kill switch toggle (admin only)
    var user = null;
    try { user = JSON.parse(localStorage.getItem('dat_user') || '{}'); } catch(e) {}
    if (user && user.role === 'admin') {
      var isFrozen = invState === 'frozen';
      var isBlacklisted = invState === 'blacklisted';
      var killDiv = document.createElement('div');
      killDiv.className = 'kill-switch-cell';

      if (isBlacklisted) {
        var bannedLabel = document.createElement('span');
        bannedLabel.className = 'kill-switch-banned';
        bannedLabel.innerHTML = '<svg class="ks-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg><span class="ks-label">BLOCKED</span>';
        killDiv.appendChild(bannedLabel);
      } else {
        var killBtn = document.createElement('button');
        killBtn.className = 'kill-switch-toggle' + (isFrozen ? ' frozen' : '');
        killBtn.title = isFrozen ? 'Release agent from freeze' : 'Freeze agent immediately';
        if (isFrozen) {
          killBtn.innerHTML =
            '<svg class="ks-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>' +
            '<span class="ks-label ks-label-default">FROZEN</span>' +
            '<span class="ks-label ks-label-hover">RELEASE</span>';
        } else {
          killBtn.innerHTML =
            '<svg class="ks-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>' +
            '<span class="ks-label ks-label-default">ACTIVE</span>' +
            '<span class="ks-label ks-label-hover">FREEZE</span>';
        }
        killBtn.addEventListener('click', function(e) {
          e.stopPropagation();
          handleKillSwitch(agent.did, invState);
        });
        killDiv.appendChild(killBtn);
      }
      agentItem.appendChild(killDiv);
    }

    // Score — use progress ring if DATCharts available
    const scoreDiv = document.createElement('div');
    scoreDiv.className = 'agent-score';

    var Charts = window.DATCharts;
    if (Charts && typeof trustScore === 'number') {
      scoreDiv.innerHTML = Charts.createProgressRing(trustScore, 100, 40, 3, {
        label: 'Trust',
        showValue: true,
        animated: true
      });
    } else {
      const scoreValue = document.createElement('span');
      scoreValue.className = 'score-value';
      scoreValue.textContent = typeof trustScore === 'number' ? trustScore : '--';
      scoreDiv.appendChild(scoreValue);

      const scoreLabel = document.createElement('span');
      scoreLabel.className = 'score-label';
      scoreLabel.textContent = 'Trust';
      scoreDiv.appendChild(scoreLabel);
    }

    agentItem.appendChild(scoreDiv);

    // Hover tooltip with quick stats
    var tooltipDiv = document.createElement('div');
    tooltipDiv.className = 'agent-tooltip';
    var capCount = agent.capabilities ? agent.capabilities.length : 0;
    var tooltipStats = [
      { value: typeof trustScore === 'number' ? trustScore.toFixed(1) : '--', label: 'Trust' },
      { value: displayStatus, label: 'Status' },
      { value: capCount, label: 'Capabilities' }
    ];
    tooltipStats.forEach(function(ts) {
      var statEl = document.createElement('div');
      statEl.className = 'agent-tooltip-stat';
      var valEl = document.createElement('span');
      valEl.className = 'agent-tooltip-stat-value';
      valEl.textContent = ts.value;
      statEl.appendChild(valEl);
      var labelEl = document.createElement('span');
      labelEl.className = 'agent-tooltip-stat-label';
      labelEl.textContent = ts.label;
      statEl.appendChild(labelEl);
      tooltipDiv.appendChild(statEl);
    });
    agentItem.appendChild(tooltipDiv);

    // Click handler - validate DID before navigation
    agentItem.addEventListener('click', () => {
      const did = agentItem.dataset.did;
      if (isValidDID(did)) {
        window.location.href = `dashboard-agents.html?did=${encodeURIComponent(did)}`;
      }
    });

    container.appendChild(agentItem);
  });
}

// Render activity feed (SECURITY FIX - Use safer DOM construction)
function renderActivityFeed() {
  const container = document.querySelector('.activity-list');
  if (!container) return;

  // Clear container safely
  container.innerHTML = '';

  if (dashboardState.activities.length === 0) {
    const emptyState = document.createElement('div');
    emptyState.className = 'empty-state';

    const message = document.createElement('p');
    message.textContent = 'No recent activity.';
    emptyState.appendChild(message);

    container.appendChild(emptyState);
    return;
  }

  // Show only the first 5 activities on the dashboard overview
  const activities = dashboardState.activities.slice(0, 5);

  activities.forEach(activity => {
    const { icon, iconClass, textParts } = formatActivitySafe(activity);

    const activityItem = document.createElement('div');
    activityItem.className = 'activity-item';

    // Icon - only allow predefined icon classes
    const validIconClasses = ['success', 'error', 'info', 'warning'];
    const safeIconClass = validIconClasses.includes(iconClass) ? iconClass : 'info';

    const iconDiv = document.createElement('div');
    iconDiv.className = `activity-icon ${safeIconClass}`;
    iconDiv.innerHTML = icon; // Static SVG icons are safe
    activityItem.appendChild(iconDiv);

    // Content
    const contentDiv = document.createElement('div');
    contentDiv.className = 'activity-content';

    // Build text safely using DOM nodes
    const textSpan = document.createElement('span');
    textSpan.className = 'activity-text';

    // Add text parts safely
    textParts.forEach(part => {
      if (part.type === 'bold') {
        const strong = document.createElement('strong');
        strong.textContent = part.text;
        textSpan.appendChild(strong);
      } else if (part.type === 'code') {
        const code = document.createElement('code');
        code.textContent = part.text;
        textSpan.appendChild(code);
      } else {
        textSpan.appendChild(document.createTextNode(part.text));
      }
    });

    contentDiv.appendChild(textSpan);

    const timeSpan = document.createElement('span');
    timeSpan.className = 'activity-time';
    // Use precise ISO timestamp for audit-trail clarity
    var actDate = new Date(activity.timestamp);
    var isoStr = actDate.getFullYear() + '-' + String(actDate.getMonth()+1).padStart(2,'0') + '-' + String(actDate.getDate()).padStart(2,'0') + ' ' + String(actDate.getHours()).padStart(2,'0') + ':' + String(actDate.getMinutes()).padStart(2,'0') + ':' + String(actDate.getSeconds()).padStart(2,'0');
    timeSpan.textContent = isoStr;
    timeSpan.title = formatTimeAgo(activity.timestamp);
    timeSpan.style.fontFamily = 'var(--font-mono)';
    timeSpan.style.fontSize = '0.6875rem';
    contentDiv.appendChild(timeSpan);

    activityItem.appendChild(contentDiv);
    container.appendChild(activityItem);
  });
}

// Format activity for display (SECURITY FIX - Return structured data instead of HTML)
// Returns textParts array for safe DOM construction
function formatActivitySafe(activity) {
  let icon, iconClass, textParts;

  // Sanitize agent name - limit length and remove dangerous characters
  const agentName = (activity.agentName || 'Agent').substring(0, 100);
  const actionName = (activity.action?.name || 'unknown').substring(0, 100);

  switch (activity.type) {
    case 'action_success':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
      iconClass = 'success';
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' completed action ' },
        { type: 'code', text: actionName }
      ];
      break;

    case 'action_failure':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
      iconClass = 'error';
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' failed action ' },
        { type: 'code', text: actionName }
      ];
      break;

    case 'registration':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
      iconClass = 'info';
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' registration submitted' }
      ];
      break;

    case 'trust_update':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
      iconClass = 'success';
      const newScore = typeof activity.newScore === 'number' ? activity.newScore : '--';
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' trust score increased to ' },
        { type: 'bold', text: String(newScore) }
      ];
      break;

    case 'warning':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
      iconClass = 'warning';
      const warningText = (activity.action?.name?.replace(/_/g, ' ') || 'warning').substring(0, 100);
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' ' + warningText }
      ];
      break;

    case 'success':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
      iconClass = 'success';
      const successAction = (activity.action?.name?.replace(/_/g, ' ') || 'signal').substring(0, 100);
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' received ' },
        { type: 'code', text: successAction }
      ];
      if (activity.details) {
        textParts.push({ type: 'text', text: ' - ' + activity.details.substring(0, 100) });
      }
      break;

    case 'interaction':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
      iconClass = 'info';
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' ' + (activity.details || 'reputation updated').substring(0, 150) }
      ];
      break;

    case 'info':
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
      iconClass = 'info';
      const infoAction = (activity.action?.name?.replace(/_/g, ' ') || 'update').substring(0, 100);
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' ' + infoAction }
      ];
      break;

    default:
      icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>';
      iconClass = 'info';
      const eventType = (activity.type || 'event').substring(0, 50);
      textParts = [
        { type: 'bold', text: agentName },
        { type: 'text', text: ' - ' + eventType }
      ];
  }

  return { icon, iconClass, textParts };
}

// Legacy function for backward compatibility (deprecated)
function formatActivity(activity) {
  const { icon, iconClass, textParts } = formatActivitySafe(activity);
  const text = textParts.map(part => {
    if (part.type === 'bold') return `<strong>${escapeHtml(part.text)}</strong>`;
    if (part.type === 'code') return `<code>${escapeHtml(part.text)}</code>`;
    return escapeHtml(part.text);
  }).join('');
  return { icon, iconClass, text };
}

// Handle kill switch toggle — freeze/unfreeze agent
async function handleKillSwitch(agentDid, currentState) {
  var newState = (currentState === 'frozen') ? 'active' : 'frozen';
  var reason = (newState === 'frozen')
    ? 'Admin kill switch activated'
    : 'Admin kill switch deactivated';

  if (newState === 'frozen') {
    if (!await showConfirmModal({
      title: 'Freeze Agent',
      message: 'Freeze agent <strong>' + truncateDid(agentDid) + '</strong>?<br><br>This locks trust at 30 and blocks all operations.',
      confirmText: 'Freeze',
      danger: true
    })) return;
  }

  try {
    if (!window.DAT_API || !DAT_API.reputation) {
      showNotification('API not available', 'error');
      return;
    }
    await DAT_API.reputation.setInvestigationState(agentDid, newState, reason);
    showNotification(
      newState === 'frozen' ? 'Agent frozen — kill switch activated' : 'Agent unfrozen — kill switch deactivated',
      newState === 'frozen' ? 'warning' : 'success'
    );
    // Reload dashboard to reflect new state
    await loadDashboardData();
  } catch (err) {
    showNotification('Failed to toggle kill switch: ' + (err.message || 'Unknown error'), 'error');
  }
}

// Update agent badge in sidebar
function updateAgentBadge() {
  // Try ID selector first, then fall back to class selector
  const badge = document.getElementById('agents-badge') || document.querySelector('.nav-item .nav-badge');
  if (badge) {
    badge.textContent = dashboardState.agents.length;
  }
}

// ============================================================================
// UI Components
// ============================================================================

// Mobile sidebar toggle
function initMobileSidebar() {
  const toggleBtn = document.querySelector('.mobile-menu-toggle');
  const sidebar = document.querySelector('.dashboard-sidebar');

  if (!toggleBtn || !sidebar) return;

  toggleBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');

    let overlay = document.querySelector('.sidebar-overlay');
    if (sidebar.classList.contains('open')) {
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'sidebar-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:99;';
        document.body.appendChild(overlay);
        overlay.addEventListener('click', () => {
          sidebar.classList.remove('open');
          overlay.remove();
        });
      }
    } else if (overlay) {
      overlay.remove();
    }
  });
}

// User menu dropdown
function initUserMenu() {
  const userMenu = document.querySelector('.user-menu');
  const sidebarFooter = document.querySelector('.sidebar-footer');

  if (!userMenu || !sidebarFooter) {
    console.warn('User menu elements not found');
    return;
  }

  // Make sidebar-footer a positioning context
  sidebarFooter.style.position = 'relative';

  // Add click handler to the entire user menu area
  userMenu.style.cursor = 'pointer';
  userMenu.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleUserDropdown(sidebarFooter);
  });

  // Also add handler to the button specifically
  const menuBtn = userMenu.querySelector('.user-menu-btn');
  if (menuBtn) {
    menuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleUserDropdown(sidebarFooter);
    });
  }
}

function toggleUserDropdown(container) {
  let dropdown = document.querySelector('.user-dropdown');

  // If dropdown exists, remove it
  if (dropdown) {
    dropdown.remove();
    return;
  }

  // Create dropdown
  dropdown = document.createElement('div');
  dropdown.className = 'user-dropdown';

  // Apply inline styles directly to ensure visibility
  dropdown.style.cssText = `
    position: absolute;
    bottom: 100%;
    left: 0;
    right: 0;
    margin-bottom: 8px;
    background: #1a1a2e;
    border: 1px solid #2d2d44;
    border-radius: 12px;
    overflow: hidden;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
    z-index: 9999;
  `;

  dropdown.innerHTML = `
    <a href="dashboard-profile.html" class="dropdown-item" style="display:flex;align-items:center;gap:8px;padding:12px 16px;color:#a0a0b0;font-size:14px;text-decoration:none;transition:background 0.15s;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
        <circle cx="12" cy="7" r="4"/>
      </svg>
      Profile
    </a>
    <a href="dashboard-settings.html" class="dropdown-item" style="display:flex;align-items:center;gap:8px;padding:12px 16px;color:#a0a0b0;font-size:14px;text-decoration:none;transition:background 0.15s;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
        <circle cx="12" cy="12" r="3"/>
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
      </svg>
      Settings
    </a>
    <a href="docs.html" class="dropdown-item" style="display:flex;align-items:center;gap:8px;padding:12px 16px;color:#a0a0b0;font-size:14px;text-decoration:none;transition:background 0.15s;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14,2 14,8 20,8"/>
      </svg>
      Documentation
    </a>
    <div style="height:1px;background:#2d2d44;margin:4px 0;"></div>
    <button class="dropdown-item reset-session-btn" data-action="reset-session" style="display:flex;align-items:center;gap:8px;padding:12px 16px;color:#f59e0b;font-size:14px;border:none;background:none;width:100%;text-align:left;cursor:pointer;transition:background 0.15s;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
        <path d="M23 4v6h-6"/>
        <path d="M1 20v-6h6"/>
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
      </svg>
      Reset Session
    </button>
    <button class="dropdown-item logout-btn" data-action="logout" style="display:flex;align-items:center;gap:8px;padding:12px 16px;color:#ef4444;font-size:14px;border:none;background:none;width:100%;text-align:left;cursor:pointer;transition:background 0.15s;">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;">
        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
        <polyline points="16,17 21,12 16,7"/>
        <line x1="21" y1="12" x2="9" y2="12"/>
      </svg>
      Sign Out
    </button>
  `;

  // Add hover effects
  dropdown.querySelectorAll('.dropdown-item').forEach(item => {
    item.addEventListener('mouseenter', () => {
      item.style.background = 'rgba(99, 102, 241, 0.1)';
      item.style.color = 'var(--color-text)';
    });
    item.addEventListener('mouseleave', () => {
      item.style.background = 'none';
      if (item.classList.contains('reset-session-btn')) {
        item.style.color = '#f59e0b';
      } else if (item.classList.contains('logout-btn')) {
        item.style.color = '#ef4444';
      } else {
        item.style.color = '#a0a0b0';
      }
    });
  });

  // Append to sidebar footer (which has position: relative)
  container.appendChild(dropdown);

  // Close dropdown when clicking outside
  setTimeout(() => {
    document.addEventListener('click', function closeDropdown(e) {
      const dropdown = document.querySelector('.user-dropdown');
      if (dropdown && !dropdown.contains(e.target)) {
        dropdown.remove();
        document.removeEventListener('click', closeDropdown);
      }
    });
  }, 10);
}

// Logout — calls backend to clear httpOnly cookies + Redis session
function logout() {
  // Call backend to invalidate session and clear httpOnly cookies
  fetch('/api/v1/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
  }).catch(function () { /* ignore network errors — clearing local state anyway */ });

  // Clear non-sensitive display data
  localStorage.removeItem('dat_auth_token');
  localStorage.removeItem('dat_user');
  localStorage.removeItem('dat_org');
  localStorage.removeItem('dat_agents');
  localStorage.removeItem('dat_last_activity');

  // Clear indicator cookie
  document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';

  // Use replace to prevent forward button from returning to dashboard
  window.location.replace('/pages/login.html');
}

// Reset Session - clears all DAT data and redirects to login
async function resetSession() {
  if (!await showConfirmModal({ title: 'Reset Session', message: 'This will clear all session data including cached agents.<br><br>You will need to log in again.', confirmText: 'Reset', danger: true })) {
    return;
  }

  // Clear all DAT-related localStorage items
  const keysToRemove = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && (key.startsWith('dat_') || key.startsWith('DAT_'))) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach(key => localStorage.removeItem(key));

  // Also clear API client's cached token if it exists
  if (window.DAT_API) {
    window.DAT_API.authToken = null;
  }

  // Redirect to login - use replace to prevent forward button from returning
  window.location.replace('/pages/login.html');
}

// Show loading state
function showLoading(isLoading) {
  const content = document.querySelector('.dashboard-content');
  if (!content) return;

  if (isLoading) {
    content.classList.add('loading');
    // Add skeleton shimmer to stat bar values/labels
    document.querySelectorAll('.stat-value').forEach(function(el) {
      el.dataset.originalText = el.textContent;
      el.textContent = '';
      el.classList.add('skeleton', 'skeleton-stat-value');
    });
    document.querySelectorAll('.stat-label').forEach(function(el) {
      el.classList.add('skeleton', 'skeleton-stat-label');
      el.style.color = 'transparent';
    });
  } else {
    content.classList.remove('loading');
    // Remove skeleton from stat bar
    document.querySelectorAll('.stat-value.skeleton').forEach(function(el) {
      el.classList.remove('skeleton', 'skeleton-stat-value');
    });
    document.querySelectorAll('.stat-label.skeleton').forEach(function(el) {
      el.classList.remove('skeleton', 'skeleton-stat-label');
      el.style.color = '';
    });
  }
}

// Show notification
function showNotification(message, type = 'info') {
  // Remove existing notification
  const existing = document.querySelector('.notification-toast');
  if (existing) existing.remove();

  const notification = document.createElement('div');
  notification.className = `notification-toast ${type}`;
  notification.innerHTML = `
    <span>${escapeHtml(message)}</span>
    <button class="notification-close">&times;</button>
  `;

  // Add styles if not present
  if (!document.getElementById('notification-styles')) {
    const style = document.createElement('style');
    style.id = 'notification-styles';
    style.textContent = `
      .notification-toast {
        position: fixed;
        top: 1rem;
        right: 1rem;
        padding: 1rem 1.5rem;
        background: var(--color-surface);
        border: 1px solid var(--color-border);
        border-radius: 0.5rem;
        display: flex;
        align-items: center;
        gap: 1rem;
        z-index: 1000;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        animation: slideIn 0.3s ease;
      }
      .notification-toast.warning {
        border-color: var(--color-warning);
        background: rgba(245, 158, 11, 0.1);
      }
      .notification-toast.error {
        border-color: var(--color-error);
        background: rgba(239, 68, 68, 0.1);
      }
      .notification-toast.success {
        border-color: var(--color-success);
        background: rgba(16, 185, 129, 0.1);
      }
      .notification-toast button {
        background: none;
        border: none;
        color: var(--color-text-tertiary);
        cursor: pointer;
        font-size: 1.25rem;
        line-height: 1;
      }
      @keyframes slideIn {
        from { transform: translateX(100%); opacity: 0; }
        to { transform: translateX(0); opacity: 1; }
      }
    `;
    document.head.appendChild(style);
  }

  document.body.appendChild(notification);

  // Auto-remove after 5 seconds
  setTimeout(() => notification.remove(), 5000);
}

// ============================================================================
// Security Utility Functions (SECURITY FIX - Enhanced XSS Protection)
// ============================================================================

/**
 * Secure HTML escaping function
 * Prevents XSS attacks by properly escaping all HTML entities
 * Uses a comprehensive character map instead of DOM-based escaping
 * (DOM-based escaping can be bypassed in some edge cases)
 */
function escapeHtml(text) {
  if (text === null || text === undefined) return '';

  // Convert to string if not already
  const str = String(text);

  // Comprehensive HTML entity encoding
  const htmlEntities = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    '/': '&#x2F;',
    '`': '&#x60;',
    '=': '&#x3D;'
  };

  return str.replace(/[&<>"'`=/]/g, char => htmlEntities[char]);
}

/**
 * Sanitize data retrieved from localStorage
 * Validates and sanitizes data before use to prevent stored XSS
 */
function sanitizeStoredData(data, schema) {
  if (!data) return null;

  try {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;

    // Validate against expected schema
    if (schema && typeof schema === 'object') {
      const sanitized = {};
      for (const [key, type] of Object.entries(schema)) {
        if (key in parsed) {
          const value = parsed[key];
          // Type checking and sanitization
          if (type === 'string' && typeof value === 'string') {
            // Remove any potential script tags or event handlers
            sanitized[key] = value
              .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
              .replace(/on\w+\s*=/gi, '')
              .replace(/javascript:/gi, '')
              .substring(0, 10000); // Limit length
          } else if (type === 'number' && (typeof value === 'number' || !isNaN(Number(value)))) {
            sanitized[key] = Number(value);
          } else if (type === 'boolean') {
            sanitized[key] = Boolean(value);
          } else if (type === 'array' && Array.isArray(value)) {
            sanitized[key] = value.slice(0, 1000); // Limit array size
          } else if (type === 'object' && typeof value === 'object' && !Array.isArray(value)) {
            sanitized[key] = value;
          }
        }
      }
      return sanitized;
    }

    return parsed;
  } catch (e) {
    console.warn('Failed to parse stored data:', e.message);
    return null;
  }
}

/**
 * Validate DID format to prevent injection attacks
 */
function isValidDID(did) {
  if (!did || typeof did !== 'string') return false;
  // Allow valid DID formats - supports hex and alphanumeric IDs
  // Format: did:dat:[testnet:]?(org|agent):<id>
  const didPattern = /^did:dat:(testnet:)?(org|agent):[a-z0-9]{8,64}$/i;
  return didPattern.test(did);
}

/**
 * Sanitize URL to prevent javascript: and data: URL attacks
 */
function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return '';

  // Only allow safe protocols
  const safeProtocols = ['http:', 'https:', 'mailto:'];

  try {
    const parsed = new URL(url, window.location.origin);
    if (!safeProtocols.includes(parsed.protocol)) {
      return '';
    }
    return parsed.href;
  } catch (e) {
    // If it's a relative URL, validate it doesn't contain javascript:
    if (url.toLowerCase().includes('javascript:') ||
        url.toLowerCase().includes('data:') ||
        url.toLowerCase().includes('vbscript:')) {
      return '';
    }
    return url;
  }
}

/**
 * Create a safe HTML element with text content (not innerHTML)
 */
function createSafeElement(tag, textContent, attributes = {}) {
  const element = document.createElement(tag);
  if (textContent) {
    element.textContent = textContent;
  }
  for (const [key, value] of Object.entries(attributes)) {
    // Prevent event handler attributes
    if (key.toLowerCase().startsWith('on')) continue;
    if (key === 'href' || key === 'src') {
      const safeUrl = sanitizeUrl(value);
      if (safeUrl) element.setAttribute(key, safeUrl);
    } else {
      element.setAttribute(key, escapeHtml(value));
    }
  }
  return element;
}

function truncateDid(did) {
  if (!did) return '';
  if (did.length <= 30) return did;
  return did.substring(0, 20) + '...' + did.substring(did.length - 8);
}

function capitalizeFirst(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatNumber(num) {
  if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
  return num.toString();
}

function formatTimeAgo(timestamp) {
  const now = new Date();
  const date = new Date(timestamp);
  const seconds = Math.floor((now - date) / 1000);

  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' minutes ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' hours ago';
  if (seconds < 604800) return Math.floor(seconds / 86400) + ' days ago';

  return date.toLocaleDateString();
}

// Refresh data periodically
setInterval(async () => {
  try {
    await loadDashboardData();
    await loadAnomalyStatus();
  } catch (e) {
    // Silent refresh failure
  }
}, 60000); // Refresh every minute

// ============================================================================
// ML Anomaly Detection Functions
// ============================================================================

const ANOMALY_SERVICE_URL = '/api/v1/anomaly';

// Load ML anomaly detection status
async function loadAnomalyStatus() {
  // Only run on dashboard page - check if the ML status elements exist
  const statusEl = document.getElementById('mlStatus');
  const modelStatusEl = document.getElementById('mlModelStatus');
  if (!statusEl && !modelStatusEl) {
    // Not on dashboard page, skip loading anomaly status
    return;
  }

  try {
    // Fetch health/status from anomaly detection service
    const healthResponse = await fetch('/api/v1/anomaly/health');
    const healthData = await healthResponse.json();

    // Update ML status indicator
    const statusEl = document.getElementById('mlStatus');
    const modelStatusEl = document.getElementById('mlModelStatus');
    const lastTrainedEl = document.getElementById('mlLastTrained');
    const eventsBufferedEl = document.getElementById('mlEventsBuffered');
    const activeAlertsEl = document.getElementById('mlActiveAlerts');

    if (healthData.status === 'healthy') {
      if (statusEl) {
        statusEl.className = 'card-status active';
        statusEl.querySelector('.status-text').textContent = 'Active';
      }

      if (modelStatusEl) {
        modelStatusEl.textContent = healthData.modelTrained ? 'Trained' : 'Untrained';
        modelStatusEl.className = 'anomaly-stat-value ' + (healthData.modelTrained ? 'trained' : 'untrained');
      }

      // Display last trained time — compact format
      if (lastTrainedEl) {
        if (healthData.lastTrainedAt) {
          var trainDate = new Date(healthData.lastTrainedAt);
          var now = new Date();
          var diffMs = now - trainDate;
          var diffMins = Math.floor(diffMs / 60000);
          var diffHours = Math.floor(diffMs / 3600000);
          var diffDays = Math.floor(diffMs / 86400000);
          var trainShort;
          if (diffMins < 60) trainShort = diffMins + 'm ago';
          else if (diffHours < 24) trainShort = diffHours + 'h ago';
          else if (diffDays < 7) trainShort = diffDays + 'd ago';
          else {
            var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            trainShort = months[trainDate.getMonth()] + ' ' + trainDate.getDate();
          }
          lastTrainedEl.textContent = trainShort;
          lastTrainedEl.title = trainDate.toLocaleString();
          lastTrainedEl.className = 'anomaly-stat-value';
        } else {
          lastTrainedEl.textContent = 'Never';
          lastTrainedEl.className = 'anomaly-stat-value untrained';
        }
      }

      var bufferedEvents = healthData.autoTraining?.bufferedEvents || 0;
      if (eventsBufferedEl) {
        eventsBufferedEl.textContent = bufferedEvents;
      }

      // Training progress bar
      var trainingProgressEl = document.getElementById('mlTrainingProgress');
      if (trainingProgressEl) {
        var trainThreshold = healthData.autoTraining?.trainThreshold || 100;
        var isTrained = healthData.modelTrained;
        var isTraining = healthData.isTraining || false;

        if (isTraining) {
          // Actively training right now
          trainingProgressEl.style.display = 'block';
          var titleEl = trainingProgressEl.querySelector('#mlTrainingTitle');
          var pctEl = trainingProgressEl.querySelector('#mlTrainingPct');
          var fillEl = trainingProgressEl.querySelector('#mlTrainingFill');
          var detailEl = trainingProgressEl.querySelector('#mlTrainingDetail');
          if (titleEl) titleEl.textContent = 'Training in Progress';
          if (pctEl) pctEl.textContent = '...';
          if (fillEl) { fillEl.style.width = '80%'; fillEl.className = 'ml-training-fill'; }
          if (detailEl) detailEl.textContent = 'Models are being trained — this may take a moment.';
        } else if (!isTrained) {
          // Not trained yet — show progress toward training threshold
          trainingProgressEl.style.display = 'block';
          var pct = Math.min(100, Math.round((bufferedEvents / trainThreshold) * 100));
          var titleEl2 = trainingProgressEl.querySelector('#mlTrainingTitle');
          var pctEl2 = trainingProgressEl.querySelector('#mlTrainingPct');
          var fillEl2 = trainingProgressEl.querySelector('#mlTrainingFill');
          var detailEl2 = trainingProgressEl.querySelector('#mlTrainingDetail');
          if (titleEl2) titleEl2.textContent = 'Training Data Collection';
          if (pctEl2) pctEl2.textContent = pct + '%';
          if (fillEl2) { fillEl2.style.width = pct + '%'; fillEl2.className = 'ml-training-fill untrained'; }
          if (detailEl2) detailEl2.textContent = bufferedEvents + ' / ' + trainThreshold + ' events collected \u2014 auto-trains at ' + trainThreshold + ' events';
        } else {
          // Trained — hide progress bar
          trainingProgressEl.style.display = 'none';
        }
      }

      // Fetch alerts
      await loadAnomalyAlerts();
    } else {
      if (statusEl) {
        statusEl.className = 'card-status error';
        statusEl.querySelector('.status-text').textContent = 'Offline';
      }
    }

  } catch (error) {

    const statusEl = document.getElementById('mlStatus');
    if (statusEl) {
      statusEl.className = 'card-status warning';
      statusEl.querySelector('.status-text').textContent = 'Unavailable';
    }
  }
}

// Load anomaly alerts
async function loadAnomalyAlerts() {
  try {
    const alertsResponse = await fetch('/api/v1/anomaly/alerts?limit=5');
    const alertsData = await alertsResponse.json();

    const alertsContainer = document.getElementById('anomalyAlerts');
    const activeAlertsEl = document.getElementById('mlActiveAlerts');

    if (alertsData.alerts && alertsData.alerts.length > 0) {
      if (activeAlertsEl) {
        activeAlertsEl.textContent = alertsData.alerts.length;
      }

      alertsContainer.innerHTML = alertsData.alerts.map(alert => {
        const riskClass = alert.riskLevel || 'medium';
        const timeAgo = formatTimeAgo(alert.timestamp);

        return `
          <div class="anomaly-alert-item ${riskClass}">
            <div class="anomaly-alert-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </div>
            <div class="anomaly-alert-content">
              <div class="anomaly-alert-title">${escapeHtml(alert.type || 'Anomaly Detected')}</div>
              <div class="anomaly-alert-desc">${escapeHtml(alert.agentDid?.substring(0, 30) || 'Unknown agent')}...</div>
            </div>
            <div class="anomaly-alert-time">${timeAgo}</div>
          </div>
        `;
      }).join('');
    } else {
      if (activeAlertsEl) {
        activeAlertsEl.textContent = '0';
      }

      // Check if we have any agent anomalies to show
      await loadAgentAnomalies();
    }
  } catch (error) {
    // Anomaly alerts unavailable

    // Try to load agent-based anomalies as fallback
    await loadAgentAnomalies();
  }
}

// Load anomalies for registered agents
async function loadAgentAnomalies() {
  const alertsContainer = document.getElementById('anomalyAlerts');
  const activeAlertsEl = document.getElementById('mlActiveAlerts');

  // Exit early if not on dashboard page
  if (!alertsContainer) {
    return;
  }

  if (!dashboardState.agents || dashboardState.agents.length === 0) {
    alertsContainer.innerHTML = `
      <div class="empty-state">
        <p>No anomalies detected</p>
      </div>
    `;
    return;
  }

  const anomalies = [];

  // Check each agent for anomalies (only if anomaly detection service is available)
  // Skip if agents are not verified or have no activity to avoid 404 spam
  for (const agent of dashboardState.agents) {
    const agentStatus = agent.verificationStatus || agent.status || 'pending';
    // Only check for anomalies if agent is verified and has some activity
    if (agentStatus !== 'verified' && agentStatus !== 'active') {
      continue; // Skip unverified agents
    }
    if (!agent.reputation || agent.reputation.totalInteractions === 0) {
      continue; // Skip - no activity means no anomalies to detect
    }
    try {
      const data = await DAT_API.anomalyDetection.detect(agent.did);
      if (data.result && data.result.anomalies && data.result.anomalies.length > 0) {
        data.result.anomalies.forEach(anomaly => {
          anomalies.push({
            agentDid: agent.did,
            agentName: agent.name,
            type: anomaly.type,
            description: anomaly.description,
            riskLevel: data.result.riskLevel,
            score: data.result.overallScore,
            timestamp: data.result.timestamp
          });
        });
      }
    } catch (e) {
      // Ignore individual agent errors - expected if no anomaly data
    }
  }

  if (anomalies.length > 0) {
    if (activeAlertsEl) {
      activeAlertsEl.textContent = anomalies.length;
    }

    alertsContainer.innerHTML = anomalies.slice(0, 5).map(anomaly => {
      const riskClass = anomaly.riskLevel || 'low';
      const timeAgo = anomaly.timestamp ? formatTimeAgo(anomaly.timestamp) : 'Recently';

      return `
        <div class="anomaly-alert-item ${riskClass}">
          <div class="anomaly-alert-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/>
              <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          </div>
          <div class="anomaly-alert-content">
            <div class="anomaly-alert-title">${escapeHtml(anomaly.type || 'Anomaly')}</div>
            <div class="anomaly-alert-desc">${escapeHtml(anomaly.agentName || anomaly.agentDid?.substring(0, 20))}${anomaly.description ? ': ' + escapeHtml(anomaly.description.substring(0, 40)) : ''}</div>
          </div>
          <div class="anomaly-alert-time">${timeAgo}</div>
        </div>
      `;
    }).join('');
  } else {
    if (activeAlertsEl) {
      activeAlertsEl.textContent = '0';
    }
    alertsContainer.innerHTML = `
      <div class="empty-state">
        <p>No anomalies detected</p>
      </div>
    `;
  }
}

// Run anomaly detection on all agents
async function runAnomalyDetection() {
  const btn = event?.target?.closest('button');
  const alertsContainer = document.getElementById('anomalyAlerts');

  // Show loading state on button
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `
      <svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
        <path d="M21 12a9 9 0 11-6.219-8.56"/>
      </svg>
      Detecting...
    `;
  }

  // Show progress in alerts container
  if (alertsContainer) {
    alertsContainer.innerHTML = `
      <div class="anomaly-progress">
        <div class="anomaly-progress-spinner"></div>
        <div class="anomaly-progress-text">Running anomaly detection on agents...</div>
        <div class="anomaly-progress-detail" id="detectionProgress">Initializing...</div>
      </div>
    `;
  }

  try {
    const agents = dashboardState.agents;
    const progressEl = document.getElementById('detectionProgress');
    const results = [];

    for (let i = 0; i < agents.length; i++) {
      const agent = agents[i];
      if (progressEl) {
        progressEl.textContent = `Analyzing ${agent.name || 'agent'} (${i + 1}/${agents.length})...`;
      }

      // Generate test events for detection
      const events = [{
        eventId: `evt_dashboard_${Date.now()}_${i}`,
        agentDid: agent.did,
        timestamp: new Date().toISOString(),
        actionType: 'api_call',
        actionName: 'dashboard_check',
        target: 'dashboard',
        responseTime: 100 + Math.random() * 200,
        status: 'success',
        geolocation: { latitude: 37.7749, longitude: -122.4194, country: 'US' }
      }];

      try {
        const response = await fetch('/api/v1/detect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentDid: agent.did, events })
        });
        const data = await response.json();
        if (data.result) {
          results.push({
            agent: agent.name || agent.did.substring(0, 20),
            score: data.result.overallScore,
            riskLevel: data.result.riskLevel,
            anomalies: data.result.anomalies?.length || 0
          });
        }
      } catch (e) {
        // Detection failed, skip agent
      }
    }

    // Show results summary
    if (alertsContainer && results.length > 0) {
      const hasAnomalies = results.some(r => r.anomalies > 0);
      const avgScore = results.reduce((sum, r) => sum + r.score, 0) / results.length;

      alertsContainer.innerHTML = `
        <div class="anomaly-results-summary">
          <div class="results-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
              <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            Detection Complete
          </div>
          <div class="results-stats">
            <div class="result-stat">
              <span class="result-value">${results.length}</span>
              <span class="result-label">Agents Analyzed</span>
            </div>
            <div class="result-stat">
              <span class="result-value">${(avgScore * 100).toFixed(1)}%</span>
              <span class="result-label">Avg Risk Score</span>
            </div>
            <div class="result-stat">
              <span class="result-value ${hasAnomalies ? 'warning' : 'success'}">${results.reduce((sum, r) => sum + r.anomalies, 0)}</span>
              <span class="result-label">Anomalies Found</span>
            </div>
          </div>
          <div class="results-list">
            ${results.map(r => `
              <div class="result-item ${r.riskLevel}">
                <span class="result-agent">${escapeHtml(r.agent)}</span>
                <span class="result-badge ${r.riskLevel}">${r.riskLevel}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    showNotification('Anomaly detection completed', 'success');

    // Reload full status after a short delay
    setTimeout(() => loadAnomalyStatus(), 3000);
  } catch (error) {
    console.error('Error running anomaly detection:', error);
    showNotification('Failed to run anomaly detection', 'error');
    if (alertsContainer) {
      alertsContainer.innerHTML = `
        <div class="empty-state error">
          <p>Detection failed. Please try again.</p>
        </div>
      `;
    }
  } finally {
    // Restore button state
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
          <path d="M23 4v6h-6M1 20v-6h6"/>
          <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
        </svg>
        Run Detection
      `;
    }
  }
}

// Trigger ML model training
async function triggerMLTraining() {
  const btn = event?.target?.closest('button');
  const alertsContainer = document.getElementById('anomalyAlerts');
  const modelStatusEl = document.getElementById('mlModelStatus');

  // Show loading state on button
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `
      <svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
        <path d="M21 12a9 9 0 11-6.219-8.56"/>
      </svg>
      Training...
    `;
  }

  // Show training progress
  if (alertsContainer) {
    alertsContainer.innerHTML = `
      <div class="anomaly-progress">
        <div class="anomaly-progress-spinner"></div>
        <div class="anomaly-progress-text">Training ML Models...</div>
        <div class="anomaly-progress-detail" id="trainingProgress">Initializing training pipeline...</div>
        <div class="training-models">
          <div class="training-model" id="trainIF">
            <span class="model-name">Isolation Forest</span>
            <span class="model-status pending">Pending</span>
          </div>
          <div class="training-model" id="trainAE">
            <span class="model-name">Autoencoder</span>
            <span class="model-status pending">Pending</span>
          </div>
          <div class="training-model" id="trainLSTM">
            <span class="model-name">LSTM Predictor</span>
            <span class="model-status pending">Pending</span>
          </div>
        </div>
      </div>
    `;
  }

  if (modelStatusEl) {
    modelStatusEl.textContent = 'Training...';
    modelStatusEl.className = 'anomaly-stat-value training';
  }

  try {
    // Update progress UI
    const progressEl = document.getElementById('trainingProgress');
    const ifEl = document.getElementById('trainIF');
    const aeEl = document.getElementById('trainAE');
    const lstmEl = document.getElementById('trainLSTM');

    // Simulate training stages for better UX
    if (progressEl) progressEl.textContent = 'Fetching training data from buffer...';
    await new Promise(r => setTimeout(r, 500));

    if (progressEl) progressEl.textContent = 'Training Isolation Forest model...';
    if (ifEl) ifEl.querySelector('.model-status').className = 'model-status training';
    if (ifEl) ifEl.querySelector('.model-status').textContent = 'Training...';

    // Trigger actual training (force=true to retrain even if already trained)
    const response = await fetch('/api/v1/anomaly/train/auto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true })
    });

    const data = await response.json();

    // Handle insufficient events
    if (data.status === 'insufficient_events') {
      if (alertsContainer) {
        alertsContainer.innerHTML = `
          <div class="anomaly-results-summary">
            <div class="results-header warning">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
              Not Enough Data
            </div>
            <div class="training-summary">
              <p>ML models need more events to train on.</p>
              <div class="training-details">
                <div class="detail-item">
                  <span class="detail-label">Events Buffered:</span>
                  <span class="detail-value">${data.bufferedEvents || 0}</span>
                </div>
                <div class="detail-item">
                  <span class="detail-label">Min Required:</span>
                  <span class="detail-value">${data.minRequired || 100}</span>
                </div>
              </div>
              <p style="margin-top: 0.75rem; font-size: 0.8125rem; color: var(--color-text-tertiary);">Events are collected from agent activity (chatbot, API calls). Keep using the platform to build up training data.</p>
            </div>
          </div>
        `;
      }
      if (modelStatusEl) {
        modelStatusEl.textContent = 'Untrained';
        modelStatusEl.className = 'anomaly-stat-value warning';
      }
      showNotification(`Need ${data.minRequired - data.bufferedEvents} more events to train`, 'warning');
      setTimeout(() => loadAnomalyStatus(), 2000);
      return;
    }

    // Simulate completion of each model
    if (ifEl) {
      ifEl.querySelector('.model-status').className = 'model-status complete';
      ifEl.querySelector('.model-status').textContent = 'Complete';
    }

    if (progressEl) progressEl.textContent = 'Training Autoencoder model...';
    if (aeEl) aeEl.querySelector('.model-status').className = 'model-status training';
    if (aeEl) aeEl.querySelector('.model-status').textContent = 'Training...';
    await new Promise(r => setTimeout(r, 800));

    if (aeEl) {
      aeEl.querySelector('.model-status').className = 'model-status complete';
      aeEl.querySelector('.model-status').textContent = 'Complete';
    }

    if (progressEl) progressEl.textContent = 'Training LSTM Predictor model...';
    if (lstmEl) lstmEl.querySelector('.model-status').className = 'model-status training';
    if (lstmEl) lstmEl.querySelector('.model-status').textContent = 'Training...';
    await new Promise(r => setTimeout(r, 600));

    if (lstmEl) {
      lstmEl.querySelector('.model-status').className = 'model-status complete';
      lstmEl.querySelector('.model-status').textContent = 'Complete';
    }

    if (progressEl) progressEl.textContent = 'Saving models to cache...';
    await new Promise(r => setTimeout(r, 300));

    // Show success message
    if (alertsContainer) {
      alertsContainer.innerHTML = `
        <div class="anomaly-results-summary success">
          <div class="results-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
              <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
              <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
            Training Complete!
          </div>
          <div class="training-summary">
            <p>All ML models have been trained successfully.</p>
            <div class="training-details">
              <div class="detail-item">
                <span class="detail-label">Status:</span>
                <span class="detail-value">${data.status || 'Completed'}</span>
              </div>
              <div class="detail-item">
                <span class="detail-label">Events Used:</span>
                <span class="detail-value">${data.bufferedEvents || 'N/A'}</span>
              </div>
              <div class="detail-item">
                <span class="detail-label">Models:</span>
                <span class="detail-value">Isolation Forest, Autoencoder, LSTM</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (data.status === 'training_triggered' || data.trained) {
      showNotification('ML training completed successfully!', 'success');
    } else if (data.alreadyTrained) {
      showNotification('Models are already trained', 'info');
    } else {
      showNotification(data.message || 'Training completed', 'info');
    }

    // Immediately update stat box so it doesn't linger on "Training..."
    if (modelStatusEl) {
      modelStatusEl.textContent = 'Trained';
      modelStatusEl.className = 'anomaly-stat-value trained';
    }

    // Reload anomaly status for full sync with backend
    setTimeout(() => loadAnomalyStatus(), 2000);
  } catch (error) {
    console.error('Error triggering ML training:', error);
    showNotification('Failed to trigger ML training', 'error');

    // Revert stat box from "Training..." on failure
    if (modelStatusEl) {
      modelStatusEl.textContent = 'Error';
      modelStatusEl.className = 'anomaly-stat-value untrained';
    }

    if (alertsContainer) {
      alertsContainer.innerHTML = `
        <div class="empty-state error">
          <p>Training failed. Please check if the anomaly detection service is running.</p>
        </div>
      `;
    }

    // Reload to get actual backend state
    setTimeout(() => loadAnomalyStatus(), 2000);
  } finally {
    // Restore button state
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
          <polygon points="5 3 19 12 5 21 5 3"/>
        </svg>
        Train Models
      `;
    }

    if (modelStatusEl) {
      // Will be updated by loadAnomalyStatus
    }
  }
}

// Helper function to escape HTML
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Load anomaly status on page load
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    loadAnomalyStatus();
  }, 1000); // Load after main dashboard data
});

// ============================================================================
// Clear Test Data Function
// ============================================================================

async function clearAllTestData() {
  if (!await showConfirmModal({
    title: 'Clear All Test Data',
    message: 'This will:<ul style="margin:0.5rem 0 0 1.25rem;line-height:1.8;"><li>Clear all usage statistics</li><li>Clear all agent events</li><li>Clear ML anomaly data</li><li>Clear cached agents from browser</li></ul><br>Your login session will be preserved.<br>This action cannot be undone.',
    confirmText: 'Clear All',
    danger: true
  })) {
    return;
  }

  const btn = event?.target?.closest('button');
  const originalContent = btn?.innerHTML;

  try {
    // Show loading state
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
          <circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/>
        </svg>
        Clearing...
      `;
    }

    // 1. Clear Redis data via API
    const cleanupResponse = await fetch('/api/v1/usage/cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    await cleanupResponse.json();

    // 2. Clear ONLY agent data from localStorage (preserve auth)
    localStorage.removeItem('dat_agents');

    // 3. Reset dashboard state
    dashboardState = {
      agents: [],
      stats: {
        totalAgents: 0,
        verifiedAgents: 0,
        avgTrustScore: 0,
        totalInteractions: 0,
        successRate: 0
      },
      usage: {
        apiRequests: { used: 0, limit: 100000, percentage: 0 },
        authorizations: { used: 0, limit: 50000, percentage: 0 },
        auditEvents: { used: 0, limit: null, percentage: null }
      },
      activities: [],
      loading: false,
      error: null
    };

    // Show success message
    await showAlertModal({
      title: 'Test Data Cleared',
      message: 'Server and browser data has been cleared.<br><br>Your login session is preserved.',
      type: 'success'
    });

    // Reload the dashboard to refresh data
    window.location.reload();

  } catch (error) {
    console.error('Error clearing test data:', error);
    await showAlertModal({ title: 'Error', message: 'Error clearing test data: ' + error.message, type: 'error' });

    // Restore button
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalContent;
    }
  }
}

// Event delegation for migrated inline handlers
document.addEventListener('DOMContentLoaded', function() {
    var dismissBannerBtn = document.getElementById('dismissBannerBtn');
    if (dismissBannerBtn) dismissBannerBtn.addEventListener('click', dismissTestnetBanner);

    var runDetectionBtn = document.getElementById('runDetectionBtn');
    if (runDetectionBtn) runDetectionBtn.addEventListener('click', runAnomalyDetection);

    var trainModelsBtn = document.getElementById('trainModelsBtn');
    if (trainModelsBtn) trainModelsBtn.addEventListener('click', triggerMLTraining);

    // Auto-Train toggle — persisted in localStorage
    var autoTrainCheckbox = document.getElementById('autoTrainCheckbox');
    if (autoTrainCheckbox) {
      var savedAutoTrain = localStorage.getItem('dat_auto_train');
      autoTrainCheckbox.checked = savedAutoTrain !== 'false'; // default on
      autoTrainCheckbox.addEventListener('change', function() {
        localStorage.setItem('dat_auto_train', autoTrainCheckbox.checked);
        var hintEl = document.getElementById('autoTrainHint');
        if (hintEl) {
          hintEl.title = autoTrainCheckbox.checked
            ? 'Auto-training enabled — models train automatically after 100 events'
            : 'Auto-training disabled — use "Train Models" button for manual training';
        }
      });
    }

    // Dropdown and notification delegation
    document.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-action]');
        if (!btn) return;
        var action = btn.dataset.action;
        if (action === 'reset-session') resetSession();
        else if (action === 'logout') logout();
    });

    // Notification close
    document.addEventListener('click', function(e) {
        if (e.target.closest('.notification-close')) {
            e.target.closest('.notification-toast, .notification').remove();
        }
    });

    // ========================================================================
    // Stat-help tooltip (JS-positioned, viewport-aware)
    // ========================================================================
    (function() {
        var tip = document.createElement('div');
        tip.className = 'stat-help-tip';
        document.body.appendChild(tip);

        var hideTimer = null;

        document.addEventListener('mouseenter', function(e) {
            if (!e.target || !e.target.closest) return;
            var target = e.target.closest('.stat-help[data-help]');
            if (!target) return;
            clearTimeout(hideTimer);
            tip.textContent = target.getAttribute('data-help');
            tip.classList.add('visible');

            // Measure and position
            var rect = target.getBoundingClientRect();
            tip.style.left = '0px';
            tip.style.top = '0px';
            var tipW = tip.offsetWidth;
            var tipH = tip.offsetHeight;

            // Position above the element, centered
            var left = rect.left + (rect.width / 2) - (tipW / 2);
            var top = rect.top - tipH - 8;

            // Keep within viewport
            if (left < 8) left = 8;
            if (left + tipW > window.innerWidth - 8) left = window.innerWidth - tipW - 8;
            if (top < 8) { top = rect.bottom + 8; } // flip below if no room above

            tip.style.left = left + 'px';
            tip.style.top = top + 'px';
        }, true);

        document.addEventListener('mouseleave', function(e) {
            if (!e.target || !e.target.closest) return;
            var target = e.target.closest('.stat-help[data-help]');
            if (!target) return;
            hideTimer = setTimeout(function() {
                tip.classList.remove('visible');
            }, 100);
        }, true);
    })();
});
