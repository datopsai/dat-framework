// ============================================================================
// Enterprise Governance Demo — Simulation Logic
// NOTE: Values shown are illustrative. Production uses different parameters.
// ============================================================================
// NOTE: No inline event handlers (onclick/oninput) — CSP requires addEventListener.

// --- State ---
var agent = {
  trust: 50.0,
  pillars: { reliability: 50.0, performance: 50.0, compliance: 50.0, security: 50.0 },
  state: 'active',          // active | investigating | frozen | blacklisted
  sandboxLevel: 'OPEN',
  bond: 0,
  totalActions: 0,
  dailyGain: 0.0,
  // Shadow scoring
  shadowPillars: null,      // Set when frozen
  preFreezeScore: null,
  preFreezePillars: null,
  // Action diversity tracking
  actionCounts: {},
};

// --- Tab Switching ---
document.querySelectorAll('.tab-btn').forEach(function(btn) {
  btn.addEventListener('click', function() {
    document.querySelectorAll('.tab-btn').forEach(function(b) { b.classList.remove('active'); });
    document.querySelectorAll('.tab-content').forEach(function(c) { c.classList.remove('active'); });
    btn.classList.add('active');
    var tabId = 'tab-' + btn.getAttribute('data-tab');
    var el = document.getElementById(tabId);
    if (el) el.classList.add('active');
  });
});

// --- Anti-Farming: Diminishing Returns (illustrative) ---
function getDiminishingMultiplier(score) {
  if (score >= 90) return 0.15;
  if (score >= 80) return 0.30;
  if (score >= 65) return 0.60;
  return 1.0;
}

// --- Anti-Farming: Diversity Weighting (illustrative) ---
function getDiversityWeight(actionType) {
  var count = agent.actionCounts[actionType] || 0;
  agent.actionCounts[actionType] = count + 1;
  if (count >= 4) return 0.20;
  if (count >= 2) return 0.45;
  return 1.0;
}

// --- Simulate Action (Tab 1) ---
function simulateAction(type, pillar, baseImpact) {
  if (agent.state === 'frozen' || agent.state === 'blacklisted') {
    addLog('Action blocked — agent is ' + agent.state, 'negative');
    return;
  }

  var impact = baseImpact;
  var multiplierLabel = '';

  if (impact > 0) {
    // Apply diminishing returns
    var dimMult = getDiminishingMultiplier(agent.trust);
    // Apply diversity weighting
    var divWeight = getDiversityWeight(type + '_' + pillar);
    // Apply velocity cap
    var remainingDaily = Math.max(0, 15 - agent.dailyGain);
    impact = Math.min(impact * dimMult * divWeight, remainingDaily);
    multiplierLabel = ' (dim: ' + dimMult + 'x, div: ' + divWeight.toFixed(2) + 'x)';
    agent.dailyGain += impact;
  }

  // Apply to pillar
  agent.pillars[pillar] = clamp(agent.pillars[pillar] + impact, 0, 100);
  agent.totalActions++;

  // Recalculate trust
  recalcTrust();
  updateUI();

  var sign = impact >= 0 ? '+' : '';
  addLog(type + ' → ' + pillar + ' ' + sign + impact.toFixed(1) + multiplierLabel, impact >= 0 ? 'positive' : 'negative');
}

// --- Investigation Flow (Tab 2) ---
function triggerAnomaly() {
  document.getElementById('flowStep1').classList.add('complete');
  document.getElementById('flowStep2').classList.remove('disabled');
  document.getElementById('flowStep2').classList.add('active');
  document.getElementById('investigateBtn').disabled = false;
  addLog('ML anomaly detected: High risk (0.72)', 'warning');
}

function startInvestigation() {
  agent.state = 'investigating';
  document.getElementById('flowStep2').classList.remove('active');
  document.getElementById('flowStep2').classList.add('complete');
  document.getElementById('flowStep3').classList.remove('disabled');
  document.getElementById('flowStep3').classList.add('active');
  document.getElementById('freezeBtn').disabled = false;
  document.getElementById('investigateBtn').disabled = true;
  updateUI();
  addLog('Investigation started — state: investigating', 'warning');
}

function freezeAgent() {
  // Save pre-freeze scores
  agent.preFreezeScore = agent.trust;
  agent.preFreezePillars = JSON.parse(JSON.stringify(agent.pillars));
  agent.shadowPillars = JSON.parse(JSON.stringify(agent.pillars));

  // Freeze
  agent.state = 'frozen';
  agent.trust = 25.0;

  document.getElementById('flowStep3').classList.remove('active');
  document.getElementById('flowStep3').classList.add('complete');
  document.getElementById('flowStep4').classList.remove('disabled');
  document.getElementById('flowStep4').classList.add('active');
  document.getElementById('freezeBtn').disabled = true;
  document.getElementById('shadowBtn').disabled = false;

  // Enable exoneration tab buttons
  document.getElementById('exonerateBtn').disabled = false;
  document.getElementById('extendBtn').disabled = false;
  document.getElementById('convictBtn').disabled = false;
  document.getElementById('hardResetBtn').disabled = false;

  // Show pre-freeze score in exoneration tab
  document.getElementById('preFreezeScore').textContent = agent.preFreezeScore.toFixed(1);

  updateUI();
  addLog('Agent FROZEN — score locked at 25. Shadow scoring active.', 'frozen');
}

function simulateShadowGain() {
  if (!agent.shadowPillars) return;
  // Simulate background positive activity
  var pillars = ['reliability', 'performance', 'compliance', 'security'];
  var pillar = pillars[Math.floor(Math.random() * pillars.length)];
  agent.shadowPillars[pillar] = clamp(agent.shadowPillars[pillar] + 3, 0, 100);
  updateUI();
  addLog('Shadow: +3 ' + pillar + ' (visible score still 25)', 'frozen');
}

// --- Exoneration (Tab 3) ---
function exonerateAgent() {
  if (agent.state !== 'frozen' || !agent.preFreezePillars || !agent.shadowPillars) return;

  // Calculate exoneration score per pillar
  var newPillars = {};
  var pillarNames = ['reliability', 'performance', 'compliance', 'security'];
  for (var i = 0; i < pillarNames.length; i++) {
    var p = pillarNames[i];
    var preFreeze = agent.preFreezePillars[p];
    var shadow = agent.shadowPillars[p];
    var heldGains = Math.max(0, shadow - preFreeze);
    var penalties = Math.min(0, shadow - preFreeze);
    newPillars[p] = clamp(preFreeze + (heldGains * 0.6) + penalties, 0, 100);
  }

  agent.pillars = newPillars;
  agent.state = 'active';
  agent.shadowPillars = null;
  recalcTrust();

  document.getElementById('postExonScore').textContent = agent.trust.toFixed(1);
  showExonMessage('Agent exonerated! Score restored from 25.0 to ' + agent.trust.toFixed(1) + ' via patience bonus.', 'positive');

  disableGavelButtons();
  resetInvestigationFlow();
  updateUI();
  addLog('EXONERATED — trust restored to ' + agent.trust.toFixed(1), 'positive');
}

function extendLock() {
  showExonMessage('Investigation extended. Agent remains frozen. Shadow scoring continues.', 'warning');
  addLog('Investigation extended — agent still frozen', 'warning');
}

function convictAgent() {
  agent.state = 'frozen';
  showExonMessage('Agent convicted. Score permanently locked at 25. No recovery path without exoneration.', 'negative');
  disableGavelButtons();
  updateUI();
  addLog('CONVICTED — score locked at 25 permanently', 'negative');
}

function hardReset() {
  agent.state = 'blacklisted';
  agent.trust = 0;
  agent.pillars = { reliability: 0, performance: 0, compliance: 0, security: 0 };
  agent.shadowPillars = null;
  showExonMessage('HARD RESET — Agent blacklisted permanently. Trust score: 0. No recovery possible.', 'negative');
  disableGavelButtons();
  resetInvestigationFlow();
  updateUI();
  addLog('BLACKLISTED — permanent hard reset, trust = 0', 'negative');
}

// --- Sandbox Demo (Tab 4) ---
function updateSandboxDemo(val) {
  val = Number(val);
  document.getElementById('sandboxSliderVal').textContent = val;

  document.getElementById('sandboxStrict').classList.remove('active');
  document.getElementById('sandboxAdaptive').classList.remove('active');
  document.getElementById('sandboxOpen').classList.remove('active');

  if (val < 30) {
    document.getElementById('sandboxStrict').classList.add('active');
  } else if (val < 70) {
    document.getElementById('sandboxAdaptive').classList.add('active');
  } else {
    document.getElementById('sandboxOpen').classList.add('active');
  }
}

function simulateFraudDemotion() {
  var slider = document.getElementById('sandboxSlider');
  var current = Number(slider.value);
  if (current <= 30) {
    addLog('Already in STRICT sandbox', 'warning');
    return;
  }
  // Glass floor: significant drop at high trust
  var newVal = current >= 80 ? 55 : Math.max(0, current - 25);
  slider.value = newVal;
  updateSandboxDemo(newVal);
  addLog('FRAUD detected — trust dropped to ' + newVal + ', sandbox auto-demoted', 'negative');
}

// --- Escrow Demo (Tab 5) ---
function updateBondDemo(val) {
  val = Number(val);
  agent.bond = val;
  document.getElementById('bondSliderVal').textContent = val.toLocaleString();
  document.getElementById('bondAmount').textContent = val.toLocaleString() + ' DAT';

  var multiplier = 1.0 + Math.min(val / 75000, 0.4);
  document.getElementById('trustMultiplier').textContent = multiplier.toFixed(2) + 'x';

  var effectiveTrust = Math.min(agent.trust * multiplier, 100);
  document.getElementById('effectiveTrust').textContent = effectiveTrust.toFixed(1);
  document.getElementById('bondAtRisk').textContent = val.toLocaleString() + ' DAT';
}

function proposeSlash() {
  if (agent.state === 'blacklisted') return;
  agent.state = 'frozen';
  agent.trust = 25;
  document.getElementById('executeSlashBtn').disabled = false;
  document.getElementById('rejectSlashBtn').disabled = false;
  document.getElementById('slashResult').textContent = 'Proposed — agent frozen, bond locked';
  document.getElementById('slashResult').style.color = 'var(--amber)';
  updateUI();
  addLog('Slash proposed — frozen at 25, bond locked', 'warning');
}

function executeSlash() {
  agent.state = 'blacklisted';
  agent.trust = 0;
  agent.pillars = { reliability: 0, performance: 0, compliance: 0, security: 0 };
  document.getElementById('executeSlashBtn').disabled = true;
  document.getElementById('rejectSlashBtn').disabled = true;
  document.getElementById('slashResult').textContent = 'EXECUTED — blacklisted, trust = 0, bond forfeited';
  document.getElementById('slashResult').style.color = 'var(--red)';
  updateUI();
  addLog('Slash EXECUTED — blacklisted permanently, bond forfeited', 'negative');
}

function rejectSlash() {
  agent.state = 'active';
  recalcTrust();
  document.getElementById('executeSlashBtn').disabled = true;
  document.getElementById('rejectSlashBtn').disabled = true;
  document.getElementById('slashResult').textContent = 'Rejected — agent unfrozen, bond released (score stays at 25 as penalty)';
  document.getElementById('slashResult').style.color = 'var(--green)';
  updateUI();
  addLog('Slash rejected — unfrozen, bond released', 'positive');
}

// --- Helper Functions ---

function recalcTrust() {
  var p = agent.pillars;
  agent.trust = (p.reliability * 0.30 + p.performance * 0.25 + p.compliance * 0.20 + p.security * 0.25);

  // Cross-pillar floor: any component < 20 caps trust at 50
  if (p.reliability < 20 || p.performance < 20 || p.compliance < 20 || p.security < 20) {
    agent.trust = Math.min(agent.trust, 50);
  }

  agent.trust = clamp(agent.trust, 0, 100);

  // Update sandbox level
  if (agent.state === 'blacklisted') {
    agent.sandboxLevel = 'REVOKED';
  } else if (agent.trust < 30 || agent.state === 'frozen') {
    agent.sandboxLevel = 'STRICT';
  } else if (agent.trust < 70) {
    agent.sandboxLevel = 'ADAPTIVE';
  } else {
    agent.sandboxLevel = 'OPEN';
  }
}

function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

function getShadowTrust() {
  if (!agent.shadowPillars) return null;
  var sp = agent.shadowPillars;
  return (sp.reliability * 0.30 + sp.performance * 0.25 + sp.compliance * 0.20 + sp.security * 0.25);
}

function addLog(msg, type) {
  var log = document.getElementById('eventLog');
  var el = document.createElement('div');
  el.className = 'event-item ' + (type || 'info');
  el.textContent = msg;
  log.insertBefore(el, log.firstChild);
  // Keep last 50
  while (log.children.length > 50) log.removeChild(log.lastChild);
}

function showExonMessage(msg, type) {
  var el = document.getElementById('exonMessage');
  el.style.display = 'block';
  var text = document.getElementById('exonMessageText');
  text.textContent = msg;
  el.style.borderColor = type === 'positive' ? 'var(--green)' : type === 'warning' ? 'var(--amber)' : 'var(--red)';
}

function disableGavelButtons() {
  document.getElementById('exonerateBtn').disabled = true;
  document.getElementById('extendBtn').disabled = true;
  document.getElementById('convictBtn').disabled = true;
  document.getElementById('hardResetBtn').disabled = true;
}

function resetInvestigationFlow() {
  for (var i = 1; i <= 4; i++) {
    var step = document.getElementById('flowStep' + i);
    step.classList.remove('active', 'complete');
    if (i > 1) step.classList.add('disabled');
  }
  document.getElementById('investigateBtn').disabled = true;
  document.getElementById('freezeBtn').disabled = true;
  document.getElementById('shadowBtn').disabled = true;
}

// --- UI Update ---
function updateUI() {
  var trust = agent.state === 'frozen' ? 30.0 : agent.trust;

  // Gauge
  var pct = trust / 100;
  var arcLength = pct * 251; // 251 is the arc length of the semicircle path
  document.getElementById('gaugeArc').setAttribute('stroke-dasharray', arcLength + ' 251');
  document.getElementById('gaugeText').textContent = trust.toFixed(1);

  // Shadow score
  var shadowTrust = getShadowTrust();
  var shadowRow = document.getElementById('shadowScoreRow');
  if (agent.state === 'frozen' && shadowTrust !== null) {
    shadowRow.style.display = 'flex';
    document.getElementById('shadowScore').textContent = shadowTrust.toFixed(1);
    document.getElementById('shadowScoreExon').textContent = shadowTrust.toFixed(1);

    // Calculate projected exoneration score
    if (agent.preFreezePillars) {
      var projected = 0;
      var pNames = ['reliability', 'performance', 'compliance', 'security'];
      for (var i = 0; i < pNames.length; i++) {
        var pf = agent.preFreezePillars[pNames[i]];
        var sh = agent.shadowPillars[pNames[i]];
        var hg = Math.max(0, sh - pf);
        var pn = Math.min(0, sh - pf);
        projected += clamp(pf + (hg * 0.5) + pn, 0, 100) * 0.25;
      }
      document.getElementById('postExonScore').textContent = projected.toFixed(1);
    }
  } else {
    shadowRow.style.display = 'none';
  }

  // Pillars
  var pNames = ['reliability', 'performance', 'compliance', 'security'];
  var pIds = ['Reliability', 'Performance', 'Compliance', 'Security'];
  for (var i = 0; i < pNames.length; i++) {
    var val = agent.pillars[pNames[i]];
    document.getElementById('pillar' + pIds[i]).style.width = val + '%';
    document.getElementById('pillar' + pIds[i] + 'Val').textContent = val.toFixed(1);

    // Shadow markers
    var marker = document.getElementById('shadow' + pIds[i]);
    if (agent.state === 'frozen' && agent.shadowPillars) {
      marker.style.display = 'block';
      marker.style.left = agent.shadowPillars[pNames[i]] + '%';
    } else {
      marker.style.display = 'none';
    }
  }

  // Agent state badge
  var stateEl = document.getElementById('agentState');
  stateEl.textContent = agent.state.charAt(0).toUpperCase() + agent.state.slice(1);
  stateEl.className = 'badge badge-' + agent.state;

  // Sandbox badge
  var sandboxEl = document.getElementById('sandboxLevel');
  sandboxEl.textContent = agent.sandboxLevel;
  var sbClass = agent.sandboxLevel === 'OPEN' ? 'open' : agent.sandboxLevel === 'ADAPTIVE' ? 'adaptive' : 'strict';
  sandboxEl.className = 'badge badge-' + sbClass;

  // Stats
  document.getElementById('totalActions').textContent = agent.totalActions;
  document.getElementById('dailyGain').textContent = agent.dailyGain.toFixed(1);
  var mult = getDiminishingMultiplier(agent.trust);
  document.getElementById('currentMultiplier').textContent = mult.toFixed(2) + 'x';
}

// ============================================================================
// Event Listener Bindings (CSP-compliant — no inline handlers)
// ============================================================================

// Tab 1: Action buttons (use data-* attributes)
document.querySelectorAll('.action-grid .action-btn[data-action]').forEach(function(btn) {
  btn.addEventListener('click', function() {
    var action = btn.getAttribute('data-action');
    var pillar = btn.getAttribute('data-pillar');
    var impact = Number(btn.getAttribute('data-impact'));
    simulateAction(action, pillar, impact);
  });
});

// Tab 2: Investigation flow
document.getElementById('triggerAnomalyBtn').addEventListener('click', triggerAnomaly);
document.getElementById('investigateBtn').addEventListener('click', startInvestigation);
document.getElementById('freezeBtn').addEventListener('click', freezeAgent);
document.getElementById('shadowBtn').addEventListener('click', simulateShadowGain);

// Tab 3: Gavel actions
document.getElementById('exonerateBtn').addEventListener('click', exonerateAgent);
document.getElementById('extendBtn').addEventListener('click', extendLock);
document.getElementById('convictBtn').addEventListener('click', convictAgent);
document.getElementById('hardResetBtn').addEventListener('click', hardReset);

// Tab 4: Sandbox slider + fraud button
document.getElementById('sandboxSlider').addEventListener('input', function() {
  updateSandboxDemo(this.value);
});
document.getElementById('fraudDemotionBtn').addEventListener('click', simulateFraudDemotion);

// Tab 5: Bond slider + slash buttons
document.getElementById('bondSlider').addEventListener('input', function() {
  updateBondDemo(this.value);
});
document.getElementById('proposeSlashBtn').addEventListener('click', proposeSlash);
document.getElementById('executeSlashBtn').addEventListener('click', executeSlash);
document.getElementById('rejectSlashBtn').addEventListener('click', rejectSlash);

// --- Init ---
updateUI();
