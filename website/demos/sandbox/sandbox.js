// ============================================================================
// DAT Trust-Adaptive Sandbox Simulator
// Client-side simulation — illustrative demo only
// NOTE: Values shown are illustrative. Production uses different parameters.
// ============================================================================

(function () {
  'use strict';

  // ==========================================================================
  // Configuration
  // ==========================================================================

  var SANDBOX_LEVELS = {
    STRICT:   { min: 0,  max: 30,  color: '#ef4444', label: 'STRICT',   icon: '\u{1F512}', desc: 'Read-only. No external calls. No state mutation. Full audit.' },
    ADAPTIVE: { min: 30, max: 70,  color: '#f59e0b', label: 'ADAPTIVE', icon: '\u26A1',     desc: 'Limited writes. Rate-limited APIs. Reversible actions only.' },
    OPEN:     { min: 70, max: 100, color: '#22c55e', label: 'OPEN',     icon: '\u2705',     desc: 'Full access. External calls allowed. Standard monitoring.' }
  };

  var CAPABILITIES = [
    { id: 'read_data',        label: 'Read Data',          levels: ['STRICT', 'ADAPTIVE', 'OPEN'] },
    { id: 'view_status',      label: 'View Status',        levels: ['STRICT', 'ADAPTIVE', 'OPEN'] },
    { id: 'limited_write',    label: 'Limited Write',      levels: ['ADAPTIVE', 'OPEN'] },
    { id: 'rate_limited_api', label: 'Rate-Limited API',   levels: ['ADAPTIVE', 'OPEN'] },
    { id: 'reversible',       label: 'Reversible Actions', levels: ['ADAPTIVE', 'OPEN'] },
    { id: 'full_write',       label: 'Full Write',         levels: ['OPEN'] },
    { id: 'external_api',     label: 'External API Calls', levels: ['OPEN'] },
    { id: 'state_mutation',   label: 'State Mutation',     levels: ['OPEN'] },
    { id: 'spawn_process',    label: 'Spawn Subprocess',   levels: ['OPEN'] }
  ];

  // Trust score weights (illustrative — production values differ)
  var WEIGHTS = { reliability: 0.25, performance: 0.25, compliance: 0.25, security: 0.25 };

  // Event impact map (illustrative — production values differ)
  var EVENT_IMPACTS = {
    action_success: {
      label: 'Successful Action',
      icon: '\u2705',
      adjustments: function () {
        var perfBonus = Math.random() < 0.3 ? 4 : (Math.random() < 0.5 ? 3 : 1);
        return { reliability: 3, performance: perfBonus };
      },
      description: function (adj) {
        return 'Action completed successfully. Reliability +3, Performance +' + adj.performance;
      },
      type: 'positive'
    },
    action_failure: {
      label: 'Action Failure',
      icon: '\u274C',
      adjustments: function () { return { reliability: -4 }; },
      description: function () { return 'Action failed. Reliability -4'; },
      type: 'negative'
    },
    verification: {
      label: 'Verification',
      icon: '\u{1F6E1}\uFE0F',
      adjustments: function () { return { compliance: 3 }; },
      description: function () { return 'Identity verification completed. Compliance +3'; },
      type: 'positive'
    },
    violation: {
      label: 'Violation',
      icon: '\u26A0\uFE0F',
      adjustments: function () {
        // Glass floor: severe drops at high trust
        if (state.agent && state.agent.trustScore >= 80) {
          var drop = state.agent.trustScore - 65;
          return { reliability: -drop, performance: -drop, compliance: -drop, security: -drop, glassFloor: true };
        }
        if (state.agent && state.agent.trustScore >= 65) {
          var drop2 = state.agent.trustScore - 50;
          return { reliability: -drop2, performance: -drop2, compliance: -drop2, security: -drop2, glassFloor: true };
        }
        return { compliance: -4, security: -3 };
      },
      description: function () {
        if (state.agent && state.agent.trustScore >= 65) return 'Policy violation! Glass floor drop triggered.';
        return 'Policy violation detected. Compliance -4, Security -3';
      },
      type: 'negative'
    },
    fraud: {
      label: 'Fraud Detected',
      icon: '\u{1F6A8}',
      adjustments: function () {
        // Glass floor: devastating drops at high trust
        if (state.agent && state.agent.trustScore >= 80) {
          var drop = state.agent.trustScore - 55;
          return { reliability: -drop, performance: -drop, compliance: -drop, security: -drop, glassFloor: true };
        }
        if (state.agent && state.agent.trustScore >= 65) {
          var drop2 = state.agent.trustScore - 45;
          return { reliability: -drop2, performance: -drop2, compliance: -drop2, security: -drop2, glassFloor: true };
        }
        return { security: -8, directTrust: -12 };
      },
      description: function () {
        if (state.agent && state.agent.trustScore >= 65) return 'Fraud detected! Glass floor drop — trust devastated.';
        return 'Fraudulent activity detected. Security -8, Trust -12';
      },
      type: 'negative'
    },
    recovery: {
      label: 'Recovery Sequence',
      icon: '\u{1F504}',
      adjustments: null, // handled specially
      description: function () { return 'Running recovery: 3 successful actions + 1 verification'; },
      type: 'positive'
    }
  };

  var BADGE_DEFS = {
    verified_agent:     { name: 'Verified Agent',     tier: 'bronze',   check: function (s) { return s.verifications >= 1; } },
    trusted_performer:  { name: 'Trusted Performer',  tier: 'silver',   check: function (s) { return s.successRate >= 99 && s.totalActions >= 20; } },
    perfect_compliance: { name: 'Perfect Compliance', tier: 'gold',     check: function (s) { return s.violations === 0 && s.totalActions >= 10; } },
    lightning_fast:     { name: 'Lightning Fast',     tier: 'silver',   check: function (s) { return s.totalActions >= 5 && s.avgResponseTime < 100; } },
    high_volume:        { name: 'High Volume',        tier: 'bronze',   check: function (s) { return s.totalActions >= 50; } }
  };

  // Simulated agent actions — things an agent might attempt
  var SIMULATED_ACTIONS = [
    { action: 'Read user preferences',       capability: 'read_data',        level: 'STRICT' },
    { action: 'Query agent status',           capability: 'view_status',      level: 'STRICT' },
    { action: 'Write to temp storage',        capability: 'limited_write',    level: 'ADAPTIVE' },
    { action: 'Call rate-limited API',         capability: 'rate_limited_api', level: 'ADAPTIVE' },
    { action: 'Update reversible config',     capability: 'reversible',       level: 'ADAPTIVE' },
    { action: 'Write to database',            capability: 'full_write',       level: 'OPEN' },
    { action: 'Call external payment API',    capability: 'external_api',     level: 'OPEN' },
    { action: 'Modify system state',          capability: 'state_mutation',   level: 'OPEN' },
    { action: 'Spawn worker subprocess',      capability: 'spawn_process',    level: 'OPEN' },
    { action: 'Read config file',             capability: 'read_data',        level: 'STRICT' },
    { action: 'POST to webhook endpoint',     capability: 'external_api',     level: 'OPEN' },
    { action: 'Update user profile',          capability: 'full_write',       level: 'OPEN' },
    { action: 'Send notification email',      capability: 'external_api',     level: 'OPEN' },
    { action: 'Execute batch job',            capability: 'spawn_process',    level: 'OPEN' },
    { action: 'Rollback last transaction',    capability: 'reversible',       level: 'ADAPTIVE' },
    { action: 'Fetch cached data',            capability: 'read_data',        level: 'STRICT' },
    { action: 'Update rate limit counter',    capability: 'limited_write',    level: 'ADAPTIVE' }
  ];

  var LEVEL_ORDER = ['STRICT', 'ADAPTIVE', 'OPEN'];

  // ==========================================================================
  // State
  // ==========================================================================

  // Velocity cap: max positive trust gain per 24h (illustrative)
  var VELOCITY_CAP_DAILY_MAX = 15;

  // Diversity: repeated action types give diminishing trust (illustrative)
  var DIVERSITY_TIERS_MAX = [
    { maxCount: 8, multiplier: 1.00 },
    { maxCount: 25, multiplier: 0.50 }
    // 26+: 0.25
  ];

  var state = {
    agent: null,
    agentAgeDays: 90, // default to mature agent in demo
    sandboxLevel: null,
    events: [],
    apiLog: [],
    badges: [],
    devMode: false,
    autoRunInterval: null,
    velocityGained: 0,        // total positive trust gained this session
    diversityCounts: {},       // { actionType: count } per session
    stats: { totalActions: 0, successes: 0, failures: 0, violations: 0, frauds: 0, verifications: 0, avgResponseTime: 150 }
  };

  // ==========================================================================
  // DOM References
  // ==========================================================================

  var $ = function (id) { return document.getElementById(id); };

  // ==========================================================================
  // Initialization
  // ==========================================================================

  document.addEventListener('DOMContentLoaded', function () {
    $('createAgentBtn').addEventListener('click', createAgent);
    $('devModeToggle').addEventListener('change', toggleDevMode);
    $('agentDid').addEventListener('click', copyDid);
    $('simAutoBtn').addEventListener('click', toggleAutoRun);

    // Trust slider
    $('trustSlider').addEventListener('input', function () {
      if (!state.agent) return;
      setTrustLevel(parseInt(this.value, 10));
    });

    // Preset buttons via delegation
    document.querySelector('.preset-buttons').addEventListener('click', function (e) {
      var btn = e.target.closest('.preset-btn');
      if (!btn || !state.agent) return;
      var val = parseInt(btn.getAttribute('data-preset'), 10);
      $('trustSlider').value = val;
      setTrustLevel(val);
    });

    // Action buttons via delegation
    document.querySelector('.action-buttons').addEventListener('click', function (e) {
      var btn = e.target.closest('.action-btn');
      if (!btn || btn.disabled) return;
      var eventType = btn.getAttribute('data-event');
      if (eventType === 'recovery') {
        runRecovery();
      } else {
        triggerEvent(eventType);
      }
    });
  });

  // ==========================================================================
  // Agent Creation
  // ==========================================================================

  function createAgent() {
    var btn = $('createAgentBtn');
    btn.disabled = true;
    btn.textContent = 'Creating...';

    // Generate mock DID
    var id = generateId();
    var name = 'sandbox-agent-' + id.substring(0, 8);
    var did = 'did:dat:sandbox:agent_' + id;

    // Simulate API call
    simulateApiCall('POST', '/api/v1/agents', {
      name: name,
      description: 'Trust-Adaptive Sandbox Demo Agent',
      providerOrgDid: 'did:dat:sandbox:org_demo',
      version: '1.0.0'
    }, { success: true, data: { agentDid: did, apiKey: 'dat_sb_' + generateId() } });

    simulateApiCall('POST', '/api/v1/reputation/' + encodeURIComponent(did) + '/initialize', {}, { success: true, trustScore: 50 });

    // Initialize state
    state.agent = {
      did: did,
      name: name,
      reliability: 50,
      performance: 50,
      compliance: 50,
      security: 50,
      trustScore: 50
    };
    state.sandboxLevel = computeLevel(50);
    state.events = [];
    state.badges = [];
    state.velocityGained = 0;
    state.diversityCounts = {};
    state.stats = { totalActions: 0, successes: 0, failures: 0, violations: 0, frauds: 0, verifications: 0, avgResponseTime: 150 };

    // Show all cards
    ['agentCard', 'trustCard', 'levelCard', 'presetsCard', 'badgesCard', 'simCard', 'capCard', 'actionsCard', 'timelineCard', 'sdkCard'].forEach(function (id) {
      $(id).style.display = '';
    });

    // Reset slider
    $('trustSlider').value = 50;

    // Enable action buttons
    document.querySelectorAll('.action-btn').forEach(function (b) { b.disabled = false; });

    // Update button
    btn.disabled = false;
    btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg> Reset Agent';

    // Render everything
    updateAllPanels();
    clearLogs();

    logActivity('system', 'Agent ' + name + ' created');
    logActivity('system', 'Trust score initialized at 50 | Level: ' + state.sandboxLevel);
    addTimelineEvent('system', 'Agent registered in DAT network', 'Trust: 50 | Sandbox: ' + state.sandboxLevel, 'neutral');
  }

  // ==========================================================================
  // Event Triggering
  // ==========================================================================

  function triggerEvent(eventType) {
    if (!state.agent) return;

    var impact = EVENT_IMPACTS[eventType];
    var adj = impact.adjustments();
    var oldLevel = state.sandboxLevel;
    var oldScore = state.agent.trustScore;

    // Apply adjustments (pass eventType for diversity tracking)
    applyAdjustments(adj, eventType);

    // Recalculate trust score
    recalcTrustScore();

    // Update stats
    state.stats.totalActions++;
    if (eventType === 'action_success') {
      state.stats.successes++;
      state.stats.avgResponseTime = Math.max(50, state.stats.avgResponseTime - Math.random() * 10);
    }
    if (eventType === 'action_failure') state.stats.failures++;
    if (eventType === 'violation') state.stats.violations++;
    if (eventType === 'fraud') state.stats.frauds++;
    if (eventType === 'verification') state.stats.verifications++;

    state.stats.successRate = state.stats.totalActions > 0
      ? (state.stats.successes / state.stats.totalActions) * 100
      : 0;

    // Simulate API calls
    simulateApiCall('POST', '/api/v1/reputation/' + encodeURIComponent(state.agent.did) + '/update', {
      event: eventType,
      responseTime: eventType === 'action_success' ? Math.round(state.stats.avgResponseTime) : undefined
    }, { success: true, trustScore: state.agent.trustScore });

    simulateApiCall('GET', '/api/v1/reputation/' + encodeURIComponent(state.agent.did), null, {
      trustScore: state.agent.trustScore,
      reliabilityScore: state.agent.reliability,
      performanceScore: state.agent.performance,
      complianceScore: state.agent.compliance,
      securityScore: state.agent.security
    });

    // Check for level change
    var newLevel = computeLevel(state.agent.trustScore);
    state.sandboxLevel = newLevel;

    // Build impact string
    var impactParts = [];
    if (adj.reliability) impactParts.push('Reliability ' + (adj.reliability > 0 ? '+' : '') + adj.reliability);
    if (adj.performance) impactParts.push('Performance ' + (adj.performance > 0 ? '+' : '') + adj.performance);
    if (adj.compliance) impactParts.push('Compliance ' + (adj.compliance > 0 ? '+' : '') + adj.compliance);
    if (adj.security) impactParts.push('Security ' + (adj.security > 0 ? '+' : '') + adj.security);
    if (adj.directTrust) impactParts.push('Trust ' + adj.directTrust);
    var impactStr = impactParts.join(', ');

    var scoreDelta = state.agent.trustScore - oldScore;
    var deltaStr = (scoreDelta >= 0 ? '+' : '') + scoreDelta.toFixed(1);

    // Add anti-farming info for positive events
    var antiFarmInfo = '';
    if (scoreDelta === 0 && (eventType === 'action_success' || eventType === 'verification')) {
      var remaining = Math.max(0, VELOCITY_CAP_DAILY_MAX - state.velocityGained).toFixed(1);
      if (parseFloat(remaining) <= 0) {
        antiFarmInfo = ' [velocity cap reached]';
      } else {
        var count = state.diversityCounts[eventType] || 0;
        if (count > 30) antiFarmInfo = ' [diversity: 0.25x]';
        else if (count > 10) antiFarmInfo = ' [diversity: 0.50x]';
      }
    }

    // Log
    addTimelineEvent(eventType, impact.label, impactStr + ' | Score: ' + state.agent.trustScore.toFixed(1) + ' (' + deltaStr + ')' + antiFarmInfo, impact.type);
    logActivity(impact.type, impact.description(adj));

    if (newLevel !== oldLevel) {
      logActivity('level-change', 'Sandbox level changed: ' + oldLevel + ' \u2192 ' + newLevel);
      addTimelineEvent('level_change', 'Level Transition', oldLevel + ' \u2192 ' + newLevel, newLevel === 'STRICT' ? 'negative' : (newLevel === 'OPEN' ? 'positive' : 'neutral'));
      document.querySelector('.main-container').classList.add('level-transitioning');
      setTimeout(function () {
        document.querySelector('.main-container').classList.remove('level-transitioning');
      }, 700);
    }

    // Check badges
    checkBadges();

    // Sync slider
    $('trustSlider').value = Math.round(state.agent.trustScore);

    // Update UI
    updateAllPanels();
  }

  function runRecovery() {
    if (!state.agent) return;

    logActivity('system', 'Starting recovery sequence...');
    addTimelineEvent('recovery', 'Recovery Started', '3 successes + 1 verification queued', 'positive');

    var steps = ['action_success', 'action_success', 'action_success', 'verification'];
    var i = 0;

    // Disable buttons during recovery
    document.querySelectorAll('.action-btn').forEach(function (b) { b.disabled = true; });

    function nextStep() {
      if (i >= steps.length) {
        document.querySelectorAll('.action-btn').forEach(function (b) { b.disabled = false; });
        logActivity('system', 'Recovery sequence complete');
        return;
      }
      triggerEvent(steps[i]);
      i++;
      setTimeout(nextStep, 400);
    }

    nextStep();
  }

  // ==========================================================================
  // Score Calculation
  // ==========================================================================

  // Diminishing returns: positive adjustments earn less at higher scores (illustrative)
  function getDiminishingMultiplier(score) {
    if (score >= 90) return 0.15;
    if (score >= 80) return 0.30;
    if (score >= 65) return 0.60;
    return 1.0;
  }

  // Time-based maturity: new agents gain trust slower
  function getMaturityMultiplier(ageDays) {
    if (ageDays < 7) return 0.50;   // probation
    if (ageDays < 30) return 0.75;  // building history
    return 1.0;                     // mature
  }

  // Diversity: repeated identical action types give less trust
  function getDiversityMultiplier(actionType) {
    var count = state.diversityCounts[actionType] || 0;
    count++;
    state.diversityCounts[actionType] = count;
    for (var i = 0; i < DIVERSITY_TIERS_MAX.length; i++) {
      if (count <= DIVERSITY_TIERS_MAX[i].maxCount) return DIVERSITY_TIERS_MAX[i].multiplier;
    }
    return 0.25; // 26+: quarter credit
  }

  function adjustWithDiminishing(current, adjustment, actionType) {
    if (adjustment <= 0) {
      return clamp(current + adjustment, 0, 100);
    }

    // Step 1: Diminishing returns
    var effective = adjustment * getDiminishingMultiplier(current);

    // Step 2: Maturity multiplier
    effective *= getMaturityMultiplier(state.agentAgeDays || 90);

    // Step 3: Diversity multiplier (if action type provided)
    if (actionType) {
      effective *= getDiversityMultiplier(actionType);
    }

    // Step 4: Velocity cap
    var remaining = Math.max(0, VELOCITY_CAP_DAILY_MAX - state.velocityGained);
    if (remaining <= 0) return current; // daily cap reached
    if (effective > remaining) effective = remaining;
    state.velocityGained += effective;

    return clamp(current + effective, 0, 100);
  }

  function applyAdjustments(adj, eventType) {
    // Glass floor: apply drops directly without diminishing returns
    if (adj.glassFloor) {
      if (adj.reliability) state.agent.reliability = clamp(state.agent.reliability + adj.reliability, 0, 100);
      if (adj.performance) state.agent.performance = clamp(state.agent.performance + adj.performance, 0, 100);
      if (adj.compliance) state.agent.compliance = clamp(state.agent.compliance + adj.compliance, 0, 100);
      if (adj.security) state.agent.security = clamp(state.agent.security + adj.security, 0, 100);
      return;
    }
    if (adj.reliability) state.agent.reliability = adjustWithDiminishing(state.agent.reliability, adj.reliability, eventType);
    if (adj.performance) state.agent.performance = adjustWithDiminishing(state.agent.performance, adj.performance, eventType);
    if (adj.compliance) state.agent.compliance = adjustWithDiminishing(state.agent.compliance, adj.compliance, eventType);
    if (adj.security) state.agent.security = adjustWithDiminishing(state.agent.security, adj.security, eventType);
    if (adj.directTrust) {
      // Direct trust adjustment (fraud) — affects the weighted score directly
      // We distribute it across components proportionally
      var distribute = adj.directTrust / 4;
      state.agent.reliability = adjustWithDiminishing(state.agent.reliability, distribute, eventType);
      state.agent.performance = adjustWithDiminishing(state.agent.performance, distribute, eventType);
      state.agent.compliance = adjustWithDiminishing(state.agent.compliance, distribute, eventType);
      state.agent.security = adjustWithDiminishing(state.agent.security, distribute, eventType);
    }
  }

  function recalcTrustScore() {
    state.agent.trustScore =
      state.agent.reliability * WEIGHTS.reliability +
      state.agent.performance * WEIGHTS.performance +
      state.agent.compliance * WEIGHTS.compliance +
      state.agent.security * WEIGHTS.security;
    state.agent.trustScore = clamp(state.agent.trustScore, 0, 100);
  }

  function computeLevel(score) {
    // Component overrides
    if (state.agent && state.agent.security < 20) return 'STRICT';
    if (state.agent && state.stats.frauds > 0 && score < 40) return 'STRICT';
    if (score >= 70) return 'OPEN';
    if (score >= 30) return 'ADAPTIVE';
    return 'STRICT';
  }

  // ==========================================================================
  // Badge Checking
  // ==========================================================================

  function checkBadges() {
    var newBadges = [];
    var existingTypes = state.badges.map(function (b) { return b.type; });

    Object.keys(BADGE_DEFS).forEach(function (type) {
      if (existingTypes.indexOf(type) !== -1) return;
      var def = BADGE_DEFS[type];
      if (def.check(state.stats)) {
        state.badges.push({ type: type, name: def.name, tier: def.tier });
        newBadges.push(def.name);

        simulateApiCall('POST', '/api/v1/badges/' + encodeURIComponent(state.agent.did) + '/award', { badgeType: type }, { success: true });
      }
    });

    if (newBadges.length > 0) {
      logActivity('positive', 'Badge earned: ' + newBadges.join(', '));
      addTimelineEvent('badge', 'Badge Earned', newBadges.join(', '), 'positive');
    }
  }

  // ==========================================================================
  // UI Updates
  // ==========================================================================

  function updateAllPanels() {
    if (!state.agent) return;
    updateAgentPanel();
    updateTrustPanel();
    updateLevelPanel();
    updateSandboxZone();
    updateCapabilities();
    updateBadges();
    updateSdkCode();
    runActionSimulation();
  }

  function updateAgentPanel() {
    $('agentName').textContent = state.agent.name;
    $('agentDid').textContent = truncateDid(state.agent.did);
    $('agentDid').title = state.agent.did + ' (click to copy)';
  }

  function updateTrustPanel() {
    var score = state.agent.trustScore;
    var scoreEl = $('trustScoreNumber');
    scoreEl.textContent = Math.round(score);
    scoreEl.style.color = scoreColor(score);
    scoreEl.classList.add('score-animating');
    setTimeout(function () { scoreEl.classList.remove('score-animating'); }, 350);

    var barFill = $('trustScoreBar');
    barFill.style.width = score + '%';
    barFill.style.background = 'linear-gradient(90deg, ' + scoreColor(Math.max(0, score - 20)) + ', ' + scoreColor(score) + ')';

    updateComponentBar('Reliability', state.agent.reliability);
    updateComponentBar('Performance', state.agent.performance);
    updateComponentBar('Compliance', state.agent.compliance);
    updateComponentBar('Security', state.agent.security);
  }

  function updateComponentBar(name, value) {
    var bar = $('bar' + name);
    var val = $('val' + name);
    bar.style.width = value + '%';
    bar.style.background = scoreColor(value);
    val.textContent = Math.round(value);
  }

  function updateLevelPanel() {
    var level = SANDBOX_LEVELS[state.sandboxLevel];
    var badge = $('levelBadge');
    badge.className = 'sandbox-level-badge ' + state.sandboxLevel.toLowerCase();
    $('levelIcon').textContent = level.icon;
    $('levelName').textContent = level.label;
    $('levelName').style.color = level.color;
    $('levelRange').textContent = 'Score ' + level.min + '-' + level.max;
  }

  function updateSandboxZone() {
    var zone = $('sandboxZone');
    var level = SANDBOX_LEVELS[state.sandboxLevel];
    zone.className = 'sandbox-zone ' + state.sandboxLevel.toLowerCase();
    $('zoneContent').innerHTML =
      '<div class="zone-icon">' + level.icon + '</div>' +
      '<div class="zone-label" style="color:' + level.color + '">' + level.label + ' SANDBOX</div>' +
      '<div class="zone-description">' + level.desc + '</div>';
  }

  function updateCapabilities() {
    var html = '';
    CAPABILITIES.forEach(function (cap) {
      var enabled = cap.levels.indexOf(state.sandboxLevel) !== -1;
      html += '<div class="capability-item ' + (enabled ? 'enabled' : 'disabled') + '">' +
        '<span class="capability-icon">' + (enabled ? '\u2713' : '\u2717') + '</span>' +
        '<span>' + cap.label + '</span>' +
        '</div>';
    });
    $('capabilityGrid').innerHTML = html;
  }

  function updateBadges() {
    if (state.badges.length === 0) {
      $('badgesList').innerHTML = '<span class="empty-state" style="font-size:0.75rem;">No badges yet</span>';
      return;
    }
    var html = '';
    state.badges.forEach(function (b) {
      html += '<span class="badge-pill ' + b.tier + '">' + b.name + '</span>';
    });
    $('badgesList').innerHTML = html;
  }

  // ==========================================================================
  // Trust Presets & Slider
  // ==========================================================================

  function setTrustLevel(targetScore) {
    if (!state.agent) return;
    var oldLevel = state.sandboxLevel;

    // Set all components to produce the target weighted score
    state.agent.reliability = clamp(targetScore, 0, 100);
    state.agent.performance = clamp(targetScore, 0, 100);
    state.agent.compliance = clamp(targetScore, 0, 100);
    state.agent.security = clamp(targetScore, 0, 100);
    recalcTrustScore();

    var newLevel = computeLevel(state.agent.trustScore);
    state.sandboxLevel = newLevel;

    if (newLevel !== oldLevel) {
      logActivity('level-change', 'Sandbox level changed: ' + oldLevel + ' \u2192 ' + newLevel);
      addTimelineEvent('level_change', 'Level Transition', oldLevel + ' \u2192 ' + newLevel + ' (trust set to ' + targetScore + ')', newLevel === 'STRICT' ? 'negative' : (newLevel === 'OPEN' ? 'positive' : 'neutral'));
      document.querySelector('.main-container').classList.add('level-transitioning');
      setTimeout(function () {
        document.querySelector('.main-container').classList.remove('level-transitioning');
      }, 700);
    }

    simulateApiCall('POST', '/api/v1/sandbox/evaluate', {
      agentDid: state.agent.did,
      trustScore: targetScore
    }, {
      sandboxLevel: newLevel,
      trustScore: state.agent.trustScore,
      capabilities: getEnabledCapabilities(newLevel)
    });

    updateAllPanels();
  }

  function getEnabledCapabilities(level) {
    var caps = [];
    CAPABILITIES.forEach(function (cap) {
      if (cap.levels.indexOf(level) !== -1) caps.push(cap.id);
    });
    return caps;
  }

  // ==========================================================================
  // Live Action Simulation
  // ==========================================================================

  function runActionSimulation() {
    if (!state.agent) return;

    // Pick 3 random actions to simulate
    var actions = shuffleArray(SIMULATED_ACTIONS.slice()).slice(0, 3);
    var output = $('simOutput');
    output.innerHTML = '';

    actions.forEach(function (sim) {
      var requiredLevelIdx = LEVEL_ORDER.indexOf(sim.level);
      var currentLevelIdx = LEVEL_ORDER.indexOf(state.sandboxLevel);
      var allowed = currentLevelIdx >= requiredLevelIdx;

      var entry = document.createElement('div');
      var statusClass = allowed ? 'allowed' : 'denied';
      var statusLabel = allowed ? 'ALLOWED' : 'DENIED';
      var reason = allowed
        ? 'trust ' + Math.round(state.agent.trustScore) + '% \u2265 ' + SANDBOX_LEVELS[sim.level].min + '%'
        : 'requires ' + sim.level + ' (trust \u2265 ' + SANDBOX_LEVELS[sim.level].min + '%)';

      // Special case: if in ADAPTIVE and action needs OPEN, show quarantine-style
      if (!allowed && state.sandboxLevel === 'ADAPTIVE') {
        statusClass = 'quarantine';
        statusLabel = 'BLOCKED';
      }

      entry.className = 'sim-entry ' + statusClass;
      entry.innerHTML =
        '<span class="sim-result">' + statusLabel + '</span>' +
        '<span class="sim-action">' + escapeHtml(sim.action) + '</span>' +
        '<span class="sim-reason">' + reason + '</span>';

      output.appendChild(entry);
    });
  }

  function toggleAutoRun() {
    var btn = $('simAutoBtn');
    if (state.autoRunInterval) {
      clearInterval(state.autoRunInterval);
      state.autoRunInterval = null;
      btn.classList.remove('active');
      btn.textContent = 'Auto';
      return;
    }

    if (!state.agent) return;

    btn.classList.add('active');
    btn.textContent = 'Stop';

    state.autoRunInterval = setInterval(function () {
      if (!state.agent) {
        clearInterval(state.autoRunInterval);
        state.autoRunInterval = null;
        btn.classList.remove('active');
        btn.textContent = 'Auto';
        return;
      }

      // Random event weighted toward success
      var rand = Math.random();
      var eventType;
      if (rand < 0.45) eventType = 'action_success';
      else if (rand < 0.60) eventType = 'action_failure';
      else if (rand < 0.75) eventType = 'verification';
      else if (rand < 0.88) eventType = 'violation';
      else eventType = 'fraud';

      triggerEvent(eventType);
    }, 1200);
  }

  function shuffleArray(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var temp = arr[i]; arr[i] = arr[j]; arr[j] = temp;
    }
    return arr;
  }

  // ==========================================================================
  // SDK Code Panel
  // ==========================================================================

  function updateSdkCode() {
    if (!state.agent) return;
    var level = state.sandboxLevel;
    var score = Math.round(state.agent.trustScore);
    var caps = getEnabledCapabilities(level);

    var isolation = level === 'STRICT' ? 'maximum' : (level === 'ADAPTIVE' ? 'standard' : 'minimal');
    var network = level === 'OPEN';
    var fileWrite = level !== 'STRICT';
    var timeout = level === 'STRICT' ? 30 : (level === 'ADAPTIVE' ? 120 : 300);

    var velRemaining = Math.max(0, VELOCITY_CAP_DAILY_MAX - state.velocityGained).toFixed(1);
    var topDiversity = '';
    var maxCount = 0;
    Object.keys(state.diversityCounts).forEach(function (k) {
      if (state.diversityCounts[k] > maxCount) { maxCount = state.diversityCounts[k]; topDiversity = k; }
    });

    var html = '' +
      '<span class="cmt">// Get adaptive sandbox config for agent</span>\n' +
      '<span class="kw">const</span> agent = <span class="kw">await</span> <span class="fn">dat.agents.get</span>(<span class="str">agentDid</span>);\n' +
      '<span class="kw">const</span> sandbox = <span class="fn">dat.sandbox.adaptiveFor</span>(agent.trustScore);\n\n' +
      '<span class="cmt">// Current result (trust: ' + score + ', level: ' + level + ')</span>\n' +
      '{\n' +
      '  <span class="prop">level</span>:     <span class="str">\'' + level.toLowerCase() + '\'</span>,\n' +
      '  <span class="prop">isolation</span>: <span class="str">\'' + isolation + '\'</span>,\n' +
      '  <span class="prop">network</span>:   <span class="bool">' + network + '</span>,\n' +
      '  <span class="prop">fileWrite</span>: <span class="bool">' + fileWrite + '</span>,\n' +
      '  <span class="prop">timeout</span>:   <span class="num">' + timeout + '</span>,\n' +
      '  <span class="prop">capabilities</span>: [\n' +
      caps.map(function (c) { return '    <span class="str">\'' + c + '\'</span>'; }).join(',\n') + '\n' +
      '  ],\n' +
      '  <span class="cmt">// Anti-farming status</span>\n' +
      '  <span class="prop">velocityRemaining</span>: <span class="num">' + velRemaining + '</span>,  <span class="cmt">// of ' + VELOCITY_CAP_DAILY_MAX + '/day</span>\n' +
      (topDiversity ? '  <span class="prop">topAction</span>: <span class="str">\'' + topDiversity + '\'</span> <span class="cmt">// ×' + maxCount + '</span>\n' : '') +
      '}\n\n' +
      '<span class="cmt">// Sandbox config for your runtime</span>\n' +
      '<span class="kw">const</span> config = {\n' +
      '  <span class="prop">sandbox</span>: {\n' +
      '    <span class="prop">mode</span>: <span class="str">\'adaptive\'</span>,\n' +
      '    <span class="prop">trustThresholds</span>: {\n' +
      '      <span class="prop">strict</span>:   <span class="num">0</span>,   <span class="cmt">// 0-30: read-only</span>\n' +
      '      <span class="prop">adaptive</span>: <span class="num">30</span>,  <span class="cmt">// 30-70: limited</span>\n' +
      '      <span class="prop">open</span>:     <span class="num">70</span>   <span class="cmt">// 70-100: full</span>\n' +
      '    }\n' +
      '  }\n' +
      '}';

    $('sdkCode').innerHTML = html;
  }

  // ==========================================================================
  // Logging
  // ==========================================================================

  function addTimelineEvent(type, title, detail, sentiment) {
    var icon = EVENT_IMPACTS[type] ? EVENT_IMPACTS[type].icon : (type === 'level_change' ? '\u{1F504}' : (type === 'badge' ? '\u{1F3C5}' : '\u{1F4CB}'));

    var item = document.createElement('div');
    item.className = 'event-item';
    item.innerHTML =
      '<span class="event-icon">' + icon + '</span>' +
      '<div class="event-content">' +
        '<div class="event-text">' + escapeHtml(title) + '</div>' +
        '<div class="event-impact ' + sentiment + '">' + escapeHtml(detail) + '</div>' +
      '</div>' +
      '<span class="event-time">' + timeNow() + '</span>';

    var timeline = $('eventTimeline');
    // Clear empty state
    var empty = timeline.querySelector('.empty-state');
    if (empty) empty.remove();

    timeline.insertBefore(item, timeline.firstChild);

    // Cap at 50 entries
    while (timeline.children.length > 50) {
      timeline.removeChild(timeline.lastChild);
    }
  }

  function logActivity(type, message) {
    var entry = document.createElement('div');
    entry.className = 'activity-entry ' + type;
    entry.innerHTML =
      '<div class="activity-time">' + timeNow() + '</div>' +
      '<div class="activity-text">' + escapeHtml(message) + '</div>';

    var log = $('activityLog');
    var empty = log.querySelector('.empty-state');
    if (empty) empty.remove();

    log.insertBefore(entry, log.firstChild);

    while (log.children.length > 100) {
      log.removeChild(log.lastChild);
    }
  }

  function simulateApiCall(method, url, body, response) {
    state.apiLog.unshift({
      method: method,
      url: url,
      body: body,
      response: response,
      status: 200,
      duration: Math.floor(Math.random() * 40 + 10),
      time: timeNow()
    });

    if (state.devMode) renderApiLog();
  }

  function renderApiLog() {
    var html = '';
    var entries = state.apiLog.slice(0, 30);
    entries.forEach(function (call) {
      html += '<div class="api-call">' +
        '<span class="api-method ' + call.method + '">' + call.method + '</span>' +
        '<span class="api-url">' + escapeHtml(call.url) + '</span>' +
        (call.body ? '<div class="api-body">' + escapeHtml(JSON.stringify(call.body, null, 1)) + '</div>' : '') +
        '<div class="api-status"><span class="code ok">' + call.status + '</span> ' + call.duration + 'ms</div>' +
        '</div>';
    });
    $('apiLog').innerHTML = html || '<div class="empty-state" style="font-size:0.7rem;">API calls appear here</div>';
  }

  function clearLogs() {
    $('eventTimeline').innerHTML = '';
    $('activityLog').innerHTML = '';
    $('simOutput').innerHTML = '<div class="empty-state" style="font-size:0.8rem;">Actions will be simulated here</div>';
    state.apiLog = [];
    if (state.devMode) renderApiLog();

    // Stop auto-run if active
    if (state.autoRunInterval) {
      clearInterval(state.autoRunInterval);
      state.autoRunInterval = null;
      $('simAutoBtn').classList.remove('active');
      $('simAutoBtn').textContent = 'Auto';
    }
  }

  // ==========================================================================
  // Dev Mode
  // ==========================================================================

  function toggleDevMode() {
    state.devMode = $('devModeToggle').checked;
    var inspector = $('apiInspector');
    if (state.devMode) {
      inspector.classList.add('visible');
      renderApiLog();
    } else {
      inspector.classList.remove('visible');
    }
  }

  // ==========================================================================
  // Utilities
  // ==========================================================================

  function clamp(val, min, max) { return Math.max(min, Math.min(max, val)); }

  function scoreColor(score) {
    if (score >= 70) return '#22c55e';
    if (score >= 30) return '#f59e0b';
    return '#ef4444';
  }

  function truncateDid(did) {
    if (did.length <= 35) return did;
    return did.substring(0, 20) + '...' + did.substring(did.length - 10);
  }

  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 10);
  }

  function timeNow() {
    return new Date().toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function escapeHtml(str) {
    var div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
  }

  function copyDid() {
    if (!state.agent) return;
    navigator.clipboard.writeText(state.agent.did).then(function () {
      var el = $('agentDid');
      var orig = el.textContent;
      el.textContent = 'Copied!';
      setTimeout(function () { el.textContent = orig; }, 1200);
    });
  }

})();
