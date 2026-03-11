/**
 * MedSecure Health Portal - DAT Healthcare POC Demo
 * Demonstrates AI agent trust verification for healthcare PHI access
 * Features: Three-tier access, stepped verification, verification summary, flow diagram
 */

// ============================================================================
// Configuration
// ============================================================================

const CONFIG = {
  apiBase: '/api/v1',
  defaultThreshold: 70,
  maxAuditEntries: 50
};

// Verification step durations (ms)
const STEP_DURATIONS = [600, 800, 700, 600, 500];

// ============================================================================
// State Management
// ============================================================================

const state = {
  currentThreshold: CONFIG.defaultThreshold,
  selectedAgent: null,
  accessStatus: 'idle', // idle, verifying, granted, quarantined, denied
  auditLog: [],
  agents: [],
  isVerifying: false,
  flowDiagramOpen: false,
  credentials: [],
  webhooks: [],
  anomalyStatus: null,
  apiUsage: null,
  authToken: null
};

// ============================================================================
// Mock Patient Data
// ============================================================================

const MOCK_PATIENT = {
  name: 'Sarah Mitchell',
  initials: 'SM',
  mrn: 'MRN-2847391',
  dob: '1985-03-15',
  age: 39,
  gender: 'Female',
  bloodType: 'O+',
  allergies: ['Penicillin', 'Latex'],
  primaryCare: 'Dr. James Wilson',
  insurance: 'BlueCross BlueShield',
  policyNumber: 'BCB-9928-4421',
  medications: [
    { name: 'Metformin 500mg', frequency: 'Twice daily', for: 'Type 2 Diabetes' },
    { name: 'Lisinopril 10mg', frequency: 'Once daily', for: 'Hypertension' },
    { name: 'Atorvastatin 20mg', frequency: 'Once daily', for: 'Cholesterol' }
  ],
  conditions: [
    { name: 'Type 2 Diabetes Mellitus', status: 'active', since: '2019' },
    { name: 'Essential Hypertension', status: 'chronic', since: '2018' },
    { name: 'Hyperlipidemia', status: 'active', since: '2020' },
    { name: 'Seasonal Allergies', status: 'resolved', since: '2023' }
  ],
  recentLabs: { hba1c: '6.8%', glucose: '142 mg/dL', ldl: '98 mg/dL', bp: '128/82 mmHg' },
  lastVisit: '2024-01-15',
  nextAppointment: '2024-02-28'
};

// ============================================================================
// Mock Agents
// ============================================================================

const MOCK_AGENTS = [
  {
    did: 'did:dat:testnet:agent:medassist-ai-7x9k2',
    name: 'MedAssist AI',
    type: 'medical',
    emoji: '🏥',
    description: 'Clinical decision support assistant',
    trustScore: 87,
    verificationStatus: 'verified',
    verificationLevel: 'enhanced',
    compliance: { hipaa: true, soc2: true, euAiAct: true },
    capabilities: ['chart_review', 'diagnosis_support', 'medication_check'],
    provider: 'HealthTech AI Inc.'
  },
  {
    did: 'did:dat:testnet:agent:pharmacheck-2m4n8',
    name: 'PharmaCheck Bot',
    type: 'medical',
    emoji: '💊',
    description: 'Medication interaction analyzer',
    trustScore: 92,
    verificationStatus: 'verified',
    verificationLevel: 'maximum',
    compliance: { hipaa: true, soc2: true, euAiAct: true },
    capabilities: ['drug_interaction', 'dosage_validation', 'allergy_check'],
    provider: 'PharmaSafe Systems'
  },
  {
    did: 'did:dat:testnet:agent:labhelper-5j3p1',
    name: 'LabHelper AI',
    type: 'medical',
    emoji: '🔬',
    description: 'Laboratory result interpreter',
    trustScore: 78,
    verificationStatus: 'verified',
    verificationLevel: 'standard',
    compliance: { hipaa: true, soc2: false, euAiAct: true },
    capabilities: ['lab_analysis', 'trend_detection', 'alert_generation'],
    provider: 'DiagnosticAI Labs'
  },
  {
    did: 'did:dat:testnet:agent:scheduler-8h2k9',
    name: 'Scheduling Agent',
    type: 'ai',
    emoji: '📅',
    description: 'Appointment management assistant',
    trustScore: 65,
    verificationStatus: 'pending',
    verificationLevel: 'basic',
    compliance: { hipaa: true, soc2: false, euAiAct: false },
    capabilities: ['appointment_booking', 'reminder_sending'],
    provider: 'MedSchedule Inc.'
  },
  {
    did: 'did:dat:testnet:agent:unknown-bot-x1y2z',
    name: 'Unknown Bot',
    type: 'unknown',
    emoji: '❓',
    description: 'Unverified agent',
    trustScore: 23,
    verificationStatus: 'unverified',
    verificationLevel: 'none',
    compliance: { hipaa: false, soc2: false, euAiAct: false },
    capabilities: ['unknown'],
    provider: 'Unknown'
  }
];

// ============================================================================
// Known Test Data (from E2E test runs — shown when auth is not available)
// ============================================================================

const KNOWN_CREDENTIALS = [
  {
    id: '68bc9ba7-cred-1',
    name: 'Test Credential',
    type: 'api_key',
    status: 'active',
    agentDid: 'did:dat:testnet:agent_22279c0070644a69',
    agentName: 'dat_chatbot_mlc10g3s',
    createdAt: new Date(Date.now() - 3600000).toISOString()
  },
  {
    id: '5d483f83-cred-2',
    name: 'Webhook Trigger Test Credential',
    type: 'webhook_secret',
    status: 'revoked',
    agentDid: 'did:dat:testnet:agent_22279c0070644a69',
    agentName: 'dat_chatbot_mlc10g3s',
    createdAt: new Date(Date.now() - 7200000).toISOString()
  },
  {
    id: 'c7b961a3-cred-3',
    name: 'Test Credential',
    type: 'api_key',
    status: 'rotated',
    agentDid: 'did:dat:testnet:agent_22279c0070644a69',
    agentName: 'dat_chatbot_mlc10g3s',
    createdAt: new Date(Date.now() - 10800000).toISOString()
  }
];

const KNOWN_WEBHOOKS = [
  {
    id: 'wh-test-1',
    url: 'https://webhook.site/dat-test-endpoint',
    name: 'E2E Test Webhook',
    isActive: true,
    events: ['credential.created', 'credential.rotated', 'credential.revoked', 'agent.updated'],
    agentDid: 'did:dat:testnet:agent_22279c0070644a69',
    agentName: 'dat_chatbot_mlc10g3s',
    createdAt: new Date(Date.now() - 3600000).toISOString()
  },
  {
    id: 'wh-test-2',
    url: 'https://webhook.site/dat-monitor',
    name: 'Monitoring Webhook',
    isActive: false,
    events: ['reputation.updated', 'anomaly.detected'],
    agentDid: 'did:dat:testnet:agent_20cdb2aa8fa0459d',
    agentName: 'dat_chatbot_mlc0xkjg',
    createdAt: new Date(Date.now() - 86400000).toISOString()
  }
];

// ============================================================================
// DOM Elements
// ============================================================================

const elements = {
  agentsList: null,
  accessStatus: null,
  patientRecord: null,
  recordLocked: null,
  recordQuarantined: null,
  patientCard: null,
  thresholdSlider: null,
  thresholdValue: null,
  auditList: null,
  auditCount: null,
  testInput: null,
  testResult: null,
  presetButtons: null,
  verificationSteps: null,
  verificationSummary: null,
  flowDiagramWrapper: null
};

// ============================================================================
// Initialization
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  initializeElements();
  initializeThresholdControl();
  initializeTestRealAgent();
  updateUI();
  addAuditEntry('system', 'Portal initialized', 'MedSecure Health Portal ready for agent verification');
  await initializeAgents();
  await fetchDashboardData();
});

function initializeElements() {
  elements.agentsList = document.getElementById('agents-list');
  elements.accessStatus = document.getElementById('access-status');
  elements.patientRecord = document.getElementById('patient-record');
  elements.recordLocked = document.getElementById('record-locked');
  elements.recordQuarantined = document.getElementById('record-quarantined');
  elements.patientCard = document.getElementById('patient-card');
  elements.thresholdSlider = document.getElementById('threshold-slider');
  elements.thresholdValue = document.getElementById('threshold-value');
  elements.auditList = document.getElementById('audit-list');
  elements.auditCount = document.getElementById('audit-count');
  elements.testInput = document.getElementById('test-agent-did');
  elements.testResult = document.getElementById('test-result');
  elements.presetButtons = document.querySelectorAll('.preset-btn');
  elements.verificationSteps = document.getElementById('verification-steps');
  elements.verificationSummary = document.getElementById('verification-summary');
  elements.flowDiagramWrapper = document.getElementById('flow-diagram-wrapper');
}

// ============================================================================
// Three-Tier Access Logic
// ============================================================================

function computeAccessTier(agent, threshold) {
  const isVerified = agent.verificationStatus === 'verified';
  const isPending = agent.verificationStatus === 'pending';
  const meetsThreshold = agent.trustScore >= threshold;
  const meetsQuarantineThreshold = agent.trustScore >= (threshold - 20);

  // Tier 1: Full Access — meets threshold AND fully verified
  if (meetsThreshold && isVerified) {
    return 'granted';
  }

  // Tier 2: Quarantined — close to threshold AND at least pending verification
  if (meetsQuarantineThreshold && (isVerified || isPending)) {
    return 'quarantined';
  }

  // Tier 3: Denied — everything else
  return 'denied';
}

// Returns which verification step should fail, or -1 if all pass
function getFailureStep(agent, threshold) {
  // Step 0: Resolve DID — always passes
  // Step 1: Reputation — fails if trust score is very low (< 30)
  if (agent.trustScore < 30) return 1;
  // Step 2: ZK Proof — fails if unverified
  if (agent.verificationStatus === 'unverified') return 2;
  // Step 3: Compliance — fails if no HIPAA and score below threshold
  if (!agent.compliance.hipaa && agent.trustScore < threshold) return 3;
  // Step 4: Scope Assignment — passes if we get here (tier determined by computeAccessTier)
  return -1; // All pass
}

// ============================================================================
// Agent Management
// ============================================================================

async function initializeAgents() {
  try {
    const response = await fetch(`${CONFIG.apiBase}/agents/public/verified`);
    if (response.ok) {
      const data = await response.json();
      if (data.agents && data.agents.length > 0) {
        const realAgents = await Promise.all(data.agents.map(async (agent, index) => {
          let trustScore = 50;
          let repData = null;
          try {
            const repResponse = await fetch(`${CONFIG.apiBase}/reputation/${encodeURIComponent(agent.did)}`);
            if (repResponse.ok) {
              repData = await repResponse.json();
              trustScore = Math.round(repData.trustScore || repData.data?.trustScore || 50);
            }
          } catch (e) {
            console.log('Could not fetch reputation for', agent.did);
          }
          const healthcareRoles = [
            { type: 'medical', emoji: '🏥', desc: 'Clinical decision support assistant' },
            { type: 'pharmacy', emoji: '💊', desc: 'Medication interaction analyzer' },
            { type: 'lab', emoji: '🔬', desc: 'Laboratory result interpreter' },
            { type: 'scheduling', emoji: '📅', desc: 'Appointment management assistant' },
            { type: 'unknown', emoji: '❓', desc: 'Unverified agent' }
          ];
          const role = healthcareRoles[index % healthcareRoles.length];
          return {
            did: agent.did,
            name: agent.name || `Agent ${index + 1}`,
            type: role.type,
            emoji: role.emoji,
            description: agent.description || role.desc,
            trustScore: trustScore,
            reputation: repData,
            verificationStatus: agent.verificationStatus || 'pending',
            verificationLevel: agent.verificationStatus === 'verified' ? 'enhanced' : 'none',
            compliance: { hipaa: trustScore > 70, soc2: trustScore > 80, euAiAct: trustScore > 85 },
            capabilities: agent.capabilities || ['data_access', 'analysis'],
            provider: 'DAT Registered Agent',
            isRealAgent: true,
            createdAt: agent.createdAt
          };
        }));
        state.agents = realAgents;
        addAuditEntry('system', 'Real agents loaded', `Fetched ${realAgents.length} agents from DAT network`);
        renderAgents();
        return;
      }
    }
  } catch (error) {
    console.log('Could not fetch real agents, using mock data:', error);
  }
  state.agents = MOCK_AGENTS;
  addAuditEntry('system', 'Demo mode', 'Using mock agents (DAT API unavailable)');
  renderAgents();
}

function renderAgents() {
  if (!elements.agentsList) return;

  elements.agentsList.innerHTML = state.agents.map(agent => `
    <div class="agent-card ${agent.did === state.selectedAgent?.did ? 'selected' : ''} ${getAgentStatusClass(agent)}"
         data-action="select-agent" data-did="${agent.did}"
         data-did="${agent.did}">
      <div class="agent-header">
        <div class="agent-avatar ${agent.type}">
          ${agent.emoji}
        </div>
        <div class="agent-info">
          <div class="agent-name">${agent.name}</div>
          <div class="agent-did">${truncateDid(agent.did)}</div>
        </div>
      </div>
      <div class="agent-badges">
        ${renderVerificationBadge(agent.verificationStatus)}
        ${agent.compliance.hipaa ? '<span class="badge badge-hipaa">HIPAA</span>' : ''}
        ${agent.compliance.soc2 ? '<span class="badge badge-soc2">SOC2</span>' : ''}
      </div>
      <div class="trust-score-display">
        <div class="trust-score-header">
          <span class="trust-score-label">Trust Score</span>
          <span class="trust-score-value ${getTrustClass(agent.trustScore)}">${agent.trustScore}%</span>
        </div>
        <div class="trust-bar">
          <div class="trust-bar-fill ${getTrustClass(agent.trustScore)}" style="width: ${agent.trustScore}%"></div>
        </div>
      </div>
    </div>
  `).join('');
}

function selectAgent(did) {
  if (state.isVerifying) return; // Prevent selecting during verification

  const agent = state.agents.find(a => a.did === did);
  if (!agent) return;

  state.selectedAgent = agent;
  state.accessStatus = 'verifying';
  state.isVerifying = true;
  updateUI();

  addAuditEntry('verifying', `Verifying ${agent.name}`, `DID: ${truncateDid(agent.did)} | Score: ${agent.trustScore}%`);
  runSteppedVerification(agent);
}

// ============================================================================
// Stepped Verification Animation
// ============================================================================

async function runSteppedVerification(agent) {
  const stepsContainer = elements.verificationSteps;
  const summaryContainer = elements.verificationSummary;

  // Reset and show steps
  if (summaryContainer) summaryContainer.style.display = 'none';
  if (stepsContainer) {
    stepsContainer.style.display = 'block';
    // Reset all steps
    for (let i = 0; i < 5; i++) {
      const step = document.getElementById(`vstep-${i}`);
      if (step) {
        step.className = 'verification-step';
        const icon = step.querySelector('.step-icon');
        icon.className = 'step-icon pending';
        icon.innerHTML = `<span>${i + 1}</span>`;
        step.querySelector('.step-status').textContent = '';
      }
    }
  }

  renderAgents();
  updateAccessStatus();

  const failStep = getFailureStep(agent, state.currentThreshold);
  const tier = computeAccessTier(agent, state.currentThreshold);

  const stepLabels = [
    'Resolving Agent DID...',
    'Querying Reputation Score...',
    'Validating ZK Proof...',
    'Checking Compliance (HIPAA/SOC2)...',
    'Assigning Access Scope...'
  ];

  const stepResults = [
    `DID: ${truncateDid(agent.did)}`,
    `Trust Score: ${agent.trustScore}%`,
    agent.verificationStatus === 'verified' ? 'ZK proof valid' : (agent.verificationStatus === 'pending' ? 'Pending verification' : 'No valid proof'),
    agent.compliance.hipaa ? 'HIPAA compliant' : 'Non-compliant',
    tier === 'granted' ? 'Full PHI Access' : (tier === 'quarantined' ? 'De-identified only' : 'Access denied')
  ];

  for (let i = 0; i < 5; i++) {
    const step = document.getElementById(`vstep-${i}`);
    const flowNode = document.getElementById(`flow-step-${i}`);

    if (step) {
      step.className = 'verification-step active';
      const icon = step.querySelector('.step-icon');
      icon.className = 'step-icon active';
      icon.innerHTML = '<span class="step-spinner"></span>';
      step.querySelector('.step-label').textContent = stepLabels[i];
    }

    // Highlight flow diagram node
    if (flowNode) flowNode.classList.add('active');

    await delay(STEP_DURATIONS[i]);

    // Check if this step should fail
    if (failStep === i) {
      if (step) {
        step.className = 'verification-step failed';
        const icon = step.querySelector('.step-icon');
        icon.className = 'step-icon failed';
        icon.innerHTML = '<span>✗</span>';
        step.querySelector('.step-status').textContent = stepResults[i];
      }
      if (flowNode) {
        flowNode.classList.remove('active');
        flowNode.classList.add('failed');
      }

      // Mark remaining steps as skipped
      for (let j = i + 1; j < 5; j++) {
        const skipStep = document.getElementById(`vstep-${j}`);
        if (skipStep) {
          skipStep.className = 'verification-step skipped';
          skipStep.querySelector('.step-icon').className = 'step-icon skipped';
          skipStep.querySelector('.step-status').textContent = 'Skipped';
        }
      }

      // Denied
      state.accessStatus = 'denied';
      state.isVerifying = false;
      const reason = getFailureReason(agent, failStep);
      addAuditEntry('denied', `Access DENIED to ${agent.name}`, reason);
      updateUI();
      renderVerificationSummary(agent, 'denied', reason);
      return;
    }

    // Step passed
    if (step) {
      step.className = 'verification-step complete';
      const icon = step.querySelector('.step-icon');
      icon.className = 'step-icon complete';
      icon.innerHTML = '<span>✓</span>';
      step.querySelector('.step-status').textContent = stepResults[i];
    }
    if (flowNode) {
      flowNode.classList.remove('active');
      flowNode.classList.add('complete');
    }
  }

  // All steps passed — determine final tier
  state.accessStatus = tier;
  state.isVerifying = false;

  if (tier === 'granted') {
    addAuditEntry('granted', `Full Access GRANTED to ${agent.name}`,
      `Trust: ${agent.trustScore}% >= ${state.currentThreshold}% | Verified: Yes | Scopes: Full PHI`);
  } else if (tier === 'quarantined') {
    addAuditEntry('quarantined', `Quarantined Access for ${agent.name}`,
      `Trust: ${agent.trustScore}% | De-identified data only | Enhanced monitoring active`);
  }

  updateUI();
  renderVerificationSummary(agent, tier);
}

function getFailureReason(agent, failStep) {
  switch (failStep) {
    case 1: return `Trust score ${agent.trustScore}% critically low (minimum 30% required)`;
    case 2: return `Agent verification failed — no valid ZK proof presented`;
    case 3: return `Non-compliant: HIPAA certification required for PHI access`;
    default: return `Trust score ${agent.trustScore}% below ${state.currentThreshold}% threshold`;
  }
}

function resetFlowDiagram() {
  for (let i = 0; i < 5; i++) {
    const node = document.getElementById(`flow-step-${i}`);
    if (node) {
      node.classList.remove('active', 'complete', 'failed');
    }
  }
}

// ============================================================================
// Verification Summary
// ============================================================================

function renderVerificationSummary(agent, tier, failReason) {
  const container = elements.verificationSummary;
  if (!container) return;

  let summaryHTML = '';

  if (tier === 'granted') {
    summaryHTML = `
      <div class="summary-card granted">
        <div class="summary-header">
          <span class="summary-badge granted">FULL ACCESS</span>
          <span class="summary-agent">${agent.name}</span>
        </div>
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">Trust Score</span>
            <span class="summary-value high">${agent.trustScore}%</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Scopes Granted</span>
            <span class="summary-value">Read-only PHI</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Verification</span>
            <span class="summary-value">${agent.verificationLevel === 'maximum' ? 'Maximum' : 'Enhanced'} via DVN</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Access Expiry</span>
            <span class="summary-value">24 hours</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Anomaly Detection</span>
            <span class="summary-value high">None detected</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Compliance</span>
            <span class="summary-value">${agent.compliance.hipaa ? 'HIPAA ✓' : 'HIPAA ✗'} ${agent.compliance.soc2 ? 'SOC2 ✓' : ''}</span>
          </div>
        </div>
      </div>
    `;
  } else if (tier === 'quarantined') {
    summaryHTML = `
      <div class="summary-card quarantined">
        <div class="summary-header">
          <span class="summary-badge quarantined">QUARANTINED ACCESS</span>
          <span class="summary-agent">${agent.name}</span>
        </div>
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">Trust Score</span>
            <span class="summary-value medium">${agent.trustScore}%</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Scopes Granted</span>
            <span class="summary-value medium">De-identified data only</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Verification</span>
            <span class="summary-value">${agent.verificationStatus === 'verified' ? 'Verified' : 'Pending'}</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Access Expiry</span>
            <span class="summary-value medium">1 hour</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Anomaly Monitoring</span>
            <span class="summary-value medium">Enhanced — active</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Restrictions</span>
            <span class="summary-value medium">PII redacted, names masked</span>
          </div>
        </div>
      </div>
    `;
  } else {
    summaryHTML = `
      <div class="summary-card denied">
        <div class="summary-header">
          <span class="summary-badge denied">ACCESS DENIED</span>
          <span class="summary-agent">${agent.name}</span>
        </div>
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">Trust Score</span>
            <span class="summary-value low">${agent.trustScore}%</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Required</span>
            <span class="summary-value">${state.currentThreshold}% minimum</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Reason</span>
            <span class="summary-value low">${failReason || 'Below trust threshold'}</span>
          </div>
          <div class="summary-item">
            <span class="summary-label">Recommendation</span>
            <span class="summary-value">${agent.verificationStatus === 'unverified' ? 'Complete agent verification' : 'Increase trust score through successful interactions'}</span>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = summaryHTML;
  container.style.display = 'block';
}

// ============================================================================
// Patient Record — Quarantine / Redaction
// ============================================================================

function applyRedaction(isQuarantined) {
  const redactables = document.querySelectorAll('.redactable');
  redactables.forEach(el => {
    if (isQuarantined) {
      el.textContent = el.dataset.redacted;
      el.classList.add('redacted');
    } else {
      el.textContent = el.dataset.original;
      el.classList.remove('redacted');
    }
  });
}

function updatePatientRecordVisibility() {
  if (!elements.recordLocked) return;

  const quarantineOverlay = elements.recordQuarantined;

  if (state.accessStatus === 'granted') {
    elements.recordLocked.classList.add('hidden');
    if (quarantineOverlay) quarantineOverlay.style.display = 'none';
    applyRedaction(false);
  } else if (state.accessStatus === 'quarantined') {
    elements.recordLocked.classList.add('hidden');
    if (quarantineOverlay) quarantineOverlay.style.display = 'block';
    applyRedaction(true);
  } else {
    elements.recordLocked.classList.remove('hidden');
    if (quarantineOverlay) quarantineOverlay.style.display = 'none';
    applyRedaction(false);
  }
}

// ============================================================================
// Flow Diagram
// ============================================================================

function toggleFlowDiagram() {
  state.flowDiagramOpen = !state.flowDiagramOpen;
  if (elements.flowDiagramWrapper) {
    elements.flowDiagramWrapper.classList.toggle('open', state.flowDiagramOpen);
  }
}

// ============================================================================
// Agent Helpers
// ============================================================================

function getAgentStatusClass(agent) {
  if (!state.selectedAgent || state.selectedAgent.did !== agent.did) return '';
  return state.accessStatus;
}

function getTrustClass(score) {
  if (score >= 80) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
}

function renderVerificationBadge(status) {
  switch (status) {
    case 'verified':
      return '<span class="badge badge-verified">Verified</span>';
    case 'pending':
      return '<span class="badge badge-pending">Pending</span>';
    default:
      return '<span class="badge badge-unverified">Unverified</span>';
  }
}

function truncateDid(did) {
  if (did.length <= 30) return did;
  return did.substring(0, 20) + '...' + did.substring(did.length - 8);
}

// ============================================================================
// Threshold Control
// ============================================================================

function initializeThresholdControl() {
  if (!elements.thresholdSlider) return;

  elements.thresholdSlider.value = state.currentThreshold;
  updateThresholdDisplay();

  elements.thresholdSlider.addEventListener('input', (e) => {
    state.currentThreshold = parseInt(e.target.value);
    updateThresholdDisplay();
    if (state.selectedAgent && !state.isVerifying) {
      reevaluateAccess();
    }
  });

  elements.presetButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const value = parseInt(btn.dataset.value);
      setThreshold(value);
    });
  });
}

function setThreshold(value) {
  state.currentThreshold = value;
  elements.thresholdSlider.value = value;
  updateThresholdDisplay();

  elements.presetButtons.forEach(btn => {
    btn.classList.toggle('active', parseInt(btn.dataset.value) === value);
  });

  addAuditEntry('system', 'Threshold updated', `New PHI access threshold: ${value}%`);

  if (state.selectedAgent && !state.isVerifying) {
    reevaluateAccess();
  }
}

function updateThresholdDisplay() {
  if (elements.thresholdValue) {
    elements.thresholdValue.textContent = state.currentThreshold + '%';
  }
  elements.presetButtons.forEach(btn => {
    btn.classList.toggle('active', parseInt(btn.dataset.value) === state.currentThreshold);
  });
}

function reevaluateAccess() {
  if (!state.selectedAgent) return;

  const agent = state.selectedAgent;
  const newTier = computeAccessTier(agent, state.currentThreshold);

  if (newTier !== state.accessStatus) {
    state.accessStatus = newTier;

    if (newTier === 'granted') {
      addAuditEntry('granted', `Full Access GRANTED to ${agent.name}`,
        `Trust: ${agent.trustScore}% >= ${state.currentThreshold}% threshold`);
    } else if (newTier === 'quarantined') {
      addAuditEntry('quarantined', `Quarantined Access for ${agent.name}`,
        `Trust: ${agent.trustScore}% | De-identified data only`);
    } else {
      addAuditEntry('denied', `Access DENIED to ${agent.name}`,
        `Trust: ${agent.trustScore}% < ${state.currentThreshold}% threshold`);
    }

    updateUI();
    renderVerificationSummary(agent, newTier, newTier === 'denied' ? `Trust score ${agent.trustScore}% below ${state.currentThreshold}% threshold` : undefined);
  }
}

// ============================================================================
// Access Status Display
// ============================================================================

function updateAccessStatus() {
  if (!elements.accessStatus) return;

  const statusConfig = {
    idle: {
      class: 'idle',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"/>
        <path d="M12 6v6l4 2"/>
      </svg>`,
      title: 'Awaiting Verification',
      message: 'Select an AI agent to verify access'
    },
    verifying: {
      class: 'verifying',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
      </svg>`,
      title: 'Verifying Agent...',
      message: `Running 5-step verification for ${state.selectedAgent?.name || 'agent'}`
    },
    granted: {
      class: 'granted',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
        <polyline points="22 4 12 14.01 9 11.01"/>
      </svg>`,
      title: 'FULL ACCESS GRANTED',
      message: `${state.selectedAgent?.name} (${state.selectedAgent?.trustScore}%) — Full PHI access authorized`
    },
    quarantined: {
      class: 'quarantined',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
        <line x1="12" y1="9" x2="12" y2="13"/>
        <line x1="12" y1="17" x2="12.01" y2="17"/>
      </svg>`,
      title: 'QUARANTINED ACCESS',
      message: `${state.selectedAgent?.name} (${state.selectedAgent?.trustScore}%) — De-identified data only`
    },
    denied: {
      class: 'denied',
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"/>
        <line x1="15" y1="9" x2="9" y2="15"/>
        <line x1="9" y1="9" x2="15" y2="15"/>
      </svg>`,
      title: 'ACCESS DENIED',
      message: state.selectedAgent
        ? `${state.selectedAgent.name} does not meet the ${state.currentThreshold}% trust threshold`
        : 'Agent failed verification'
    }
  };

  const config = statusConfig[state.accessStatus];

  elements.accessStatus.className = `access-status ${config.class}`;
  elements.accessStatus.innerHTML = `
    <div class="access-icon">${config.icon}</div>
    <div class="access-info">
      <h3>${config.title}</h3>
      <p>${config.message}</p>
    </div>
  `;
}

// ============================================================================
// Audit Log
// ============================================================================

function addAuditEntry(type, action, details) {
  const entry = {
    id: Date.now(),
    type,
    action,
    details,
    timestamp: new Date()
  };

  state.auditLog.unshift(entry);

  if (state.auditLog.length > CONFIG.maxAuditEntries) {
    state.auditLog = state.auditLog.slice(0, CONFIG.maxAuditEntries);
  }

  renderAuditLog();
}

function renderAuditLog() {
  if (!elements.auditList) return;

  if (state.auditLog.length === 0) {
    elements.auditList.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
          <path d="M14 2v6h6"/>
        </svg>
        <p>No activity logged yet</p>
      </div>
    `;
    return;
  }

  elements.auditList.innerHTML = state.auditLog.map(entry => `
    <div class="audit-entry ${entry.type}">
      <div class="audit-icon">
        ${getAuditIcon(entry.type)}
      </div>
      <div class="audit-content">
        <div class="audit-action">${entry.action}</div>
        <div class="audit-details">${entry.details}</div>
      </div>
      <div class="audit-time">${formatTime(entry.timestamp)}</div>
    </div>
  `).join('');

  if (elements.auditCount) {
    elements.auditCount.textContent = state.auditLog.length;
  }
}

function getAuditIcon(type) {
  const icons = {
    granted: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>`,
    quarantined: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
    denied: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    verifying: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
    system: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4"/></svg>`
  };
  return icons[type] || icons.system;
}

function formatTime(date) {
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// ============================================================================
// Test Real Agent
// ============================================================================

function initializeTestRealAgent() {
  const testBtn = document.getElementById('test-agent-btn');
  if (testBtn) testBtn.addEventListener('click', testRealAgent);
  if (elements.testInput) {
    elements.testInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') testRealAgent();
    });
  }
}

async function testRealAgent() {
  const did = elements.testInput?.value?.trim();
  if (!did) {
    showTestResult('error', 'Please enter an agent DID');
    return;
  }

  showTestResult('', 'Fetching agent from DAT API...');
  elements.testResult.className = 'test-result show';

  try {
    const agentResponse = await fetch(`${CONFIG.apiBase}/agents/${encodeURIComponent(did)}`);
    if (!agentResponse.ok) {
      if (agentResponse.status === 404) throw new Error('Agent not found in DAT network');
      throw new Error(`API error: ${agentResponse.status}`);
    }

    const agentData = await agentResponse.json();

    let trustScore = 50;
    try {
      const repResponse = await fetch(`${CONFIG.apiBase}/reputation/${encodeURIComponent(did)}`);
      if (repResponse.ok) {
        const repData = await repResponse.json();
        trustScore = repData.data?.trustScore || repData.trustScore || 50;
      }
    } catch (e) { /* Use default */ }

    let verificationStatus = 'pending';
    try {
      const verifyResponse = await fetch(`${CONFIG.apiBase}/verification/agents/${encodeURIComponent(did)}/status`);
      if (verifyResponse.ok) {
        const verifyData = await verifyResponse.json();
        verificationStatus = verifyData.data?.status || verifyData.status || 'pending';
      }
    } catch (e) { /* Use default */ }

    const realAgent = {
      did: agentData.data?.did || agentData.did || did,
      name: agentData.data?.name || agentData.name || 'Unknown Agent',
      type: 'ai',
      emoji: '<svg viewBox="0 0 32 32" fill="none" style="width:80%;height:80%;"><line x1="16" y1="16" x2="6" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="6" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><circle cx="6" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="26" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="6" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><circle cx="26" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><polygon points="16,11 20,13.5 20,18.5 16,21 12,18.5 12,13.5" fill="rgba(255,255,255,0.1)" stroke="white" stroke-width="1"/><circle cx="16" cy="16" r="2.2" fill="white" opacity="0.9"/></svg>',
      description: agentData.data?.description || agentData.description || 'Real DAT agent',
      trustScore: Math.round(trustScore),
      verificationStatus: verificationStatus,
      verificationLevel: 'standard',
      compliance: { hipaa: false, soc2: false, euAiAct: false },
      capabilities: agentData.data?.capabilities || agentData.capabilities || [],
      provider: agentData.data?.provider?.name || 'DAT Testnet'
    };

    const existingIndex = state.agents.findIndex(a => a.did === realAgent.did);
    if (existingIndex >= 0) {
      state.agents[existingIndex] = realAgent;
    } else {
      state.agents.unshift(realAgent);
    }

    renderAgents();
    showTestResult('success', `Agent loaded! Name: ${realAgent.name}, Trust: ${realAgent.trustScore}%`);
    addAuditEntry('system', 'Real agent loaded', `${realAgent.name} (${truncateDid(realAgent.did)}) from DAT API`);
    selectAgent(realAgent.did);

  } catch (error) {
    console.error('Error fetching agent:', error);
    showTestResult('error', `Failed to fetch agent: ${error.message}`);
    addAuditEntry('denied', 'Agent fetch failed', error.message);
  }
}

function showTestResult(type, message) {
  if (!elements.testResult) return;
  elements.testResult.className = `test-result show ${type}`;
  elements.testResult.textContent = message;
}

// ============================================================================
// UI Update
// ============================================================================

function updateUI() {
  renderAgents();
  updateAccessStatus();
  updatePatientRecordVisibility();
}

// ============================================================================
// Utility
// ============================================================================

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// Dashboard Data: Credentials, Webhooks, Anomaly, API Usage
// ============================================================================

async function fetchDashboardData() {
  // Credentials & webhooks require auth — use known E2E test data for public demo
  state.credentials = KNOWN_CREDENTIALS;
  state.webhooks = KNOWN_WEBHOOKS;

  // Anomaly detection status (public endpoint — no auth required)
  try {
    const anomalyResp = await fetch(`${CONFIG.apiBase}/anomaly/status`);
    if (anomalyResp.ok) {
      state.anomalyStatus = await anomalyResp.json();
    }
  } catch (e) { /* Service may be unavailable */ }

  renderDashboardPanels();
}

function renderDashboardPanels() {
  renderCredentialsPanel();
  renderWebhooksPanel();
  renderAnomalyPanel();
  renderApiUsagePanel();
}

function renderCredentialsPanel() {
  const container = document.getElementById('credentials-list');
  if (!container) return;

  if (state.credentials.length === 0) {
    container.innerHTML = `
      <div class="empty-state-sm">
        <span class="empty-icon">🔑</span>
        <p>No credentials found</p>
        <small>Create agent credentials via the API</small>
      </div>`;
    return;
  }

  container.innerHTML = state.credentials.map(cred => `
    <div class="dashboard-item credential-item ${cred.status}">
      <div class="item-icon credential-icon ${cred.status}">
        ${cred.status === 'active' ? '🔑' : cred.status === 'revoked' ? '🚫' : '🔄'}
      </div>
      <div class="item-content">
        <div class="item-title">${escapeHtml(cred.name || cred.type || 'Credential')}</div>
        <div class="item-meta">
          <span class="item-badge ${cred.status}">${cred.status}</span>
          <span class="item-type">${cred.type || 'api_key'}</span>
        </div>
        <div class="item-detail">${truncateDid(cred.agentDid)}</div>
      </div>
      <div class="item-time">${formatRelativeTime(cred.createdAt)}</div>
    </div>
  `).join('');

  const countEl = document.getElementById('credentials-count');
  if (countEl) countEl.textContent = state.credentials.length;
}

function renderWebhooksPanel() {
  const container = document.getElementById('webhooks-list');
  if (!container) return;

  if (state.webhooks.length === 0) {
    container.innerHTML = `
      <div class="empty-state-sm">
        <span class="empty-icon">🔗</span>
        <p>No webhooks registered</p>
        <small>Register webhooks to receive event notifications</small>
      </div>`;
    return;
  }

  container.innerHTML = state.webhooks.map(wh => `
    <div class="dashboard-item webhook-item ${wh.isActive ? 'active' : 'inactive'}">
      <div class="item-icon webhook-icon ${wh.isActive ? 'active' : 'inactive'}">
        ${wh.isActive ? '🔗' : '⛓️‍💥'}
      </div>
      <div class="item-content">
        <div class="item-title">${escapeHtml(wh.url || wh.name || 'Webhook')}</div>
        <div class="item-meta">
          <span class="item-badge ${wh.isActive ? 'active' : 'inactive'}">${wh.isActive ? 'Active' : 'Disabled'}</span>
          <span class="item-type">${(wh.events || []).length} events</span>
        </div>
        <div class="item-detail">${truncateDid(wh.agentDid)}</div>
      </div>
      <div class="item-time">${formatRelativeTime(wh.createdAt)}</div>
    </div>
  `).join('');

  const countEl = document.getElementById('webhooks-count');
  if (countEl) countEl.textContent = state.webhooks.length;
}

function renderAnomalyPanel() {
  const container = document.getElementById('anomaly-content');
  if (!container) return;

  const status = state.anomalyStatus;
  if (!status) {
    container.innerHTML = `
      <div class="empty-state-sm">
        <span class="empty-icon">🛡️</span>
        <p>Anomaly detection unavailable</p>
      </div>`;
    return;
  }

  const data = status.data || status;
  const modelTrained = data.modelTrained || false;
  const autoTraining = data.autoTraining || {};
  const bufferedEvents = autoTraining.bufferedEvents || data.bufferedEvents || 0;
  const requiredEvents = autoTraining.minEventsRequired || data.minEventsForTraining || 100;
  const autoTrainingEnabled = autoTraining.enabled !== undefined ? autoTraining.enabled : (data.autoTrainingEnabled || false);
  const bufferPct = Math.min(100, Math.round((bufferedEvents / requiredEvents) * 100));

  container.innerHTML = `
    <div class="anomaly-status-grid">
      <div class="anomaly-stat">
        <div class="stat-label">Model Status</div>
        <div class="stat-value ${modelTrained ? 'high' : 'medium'}">
          ${modelTrained ? 'Trained' : 'Not Trained'}
        </div>
      </div>
      <div class="anomaly-stat">
        <div class="stat-label">Events Buffered</div>
        <div class="stat-value">${bufferedEvents} / ${requiredEvents}</div>
      </div>
      <div class="anomaly-stat">
        <div class="stat-label">Auto-Training</div>
        <div class="stat-value ${autoTrainingEnabled ? 'high' : 'low'}">
          ${autoTrainingEnabled ? 'Enabled' : 'Disabled'}
        </div>
      </div>
      <div class="anomaly-stat">
        <div class="stat-label">Algorithms</div>
        <div class="stat-value">${(data.algorithms || []).length || 3}</div>
      </div>
    </div>
    <div class="buffer-progress">
      <div class="buffer-label">Training Data Progress</div>
      <div class="buffer-bar">
        <div class="buffer-fill" style="width: ${bufferPct}%"></div>
      </div>
      <div class="buffer-pct">${bufferPct}%</div>
    </div>
  `;
}

function renderApiUsagePanel() {
  const container = document.getElementById('api-usage-content');
  if (!container) return;

  // Build usage data from agent reputation stats
  const totalInteractions = state.agents.reduce((sum, a) => sum + (a.reputation?.totalInteractions || 0), 0);
  const avgResponseTime = state.agents.reduce((sum, a) => sum + (a.reputation?.avgResponseTime || 0), 0) / Math.max(state.agents.length, 1);
  const totalAgents = state.agents.length;
  const verifiedAgents = state.agents.filter(a => a.verificationStatus === 'verified').length;

  container.innerHTML = `
    <div class="usage-stats-grid">
      <div class="usage-stat">
        <div class="usage-stat-value">${totalAgents}</div>
        <div class="usage-stat-label">Total Agents</div>
      </div>
      <div class="usage-stat">
        <div class="usage-stat-value high">${verifiedAgents}</div>
        <div class="usage-stat-label">Verified</div>
      </div>
      <div class="usage-stat">
        <div class="usage-stat-value">${totalInteractions}</div>
        <div class="usage-stat-label">Interactions</div>
      </div>
      <div class="usage-stat">
        <div class="usage-stat-value">${Math.round(avgResponseTime)}ms</div>
        <div class="usage-stat-label">Avg Response</div>
      </div>
    </div>
    <div class="usage-agents-breakdown">
      ${state.agents.map(a => `
        <div class="usage-agent-row">
          <span class="usage-agent-name">${a.emoji} ${escapeHtml(a.name)}</span>
          <span class="usage-agent-score ${getTrustClass(a.trustScore)}">${a.trustScore}%</span>
          <span class="usage-agent-interactions">${a.reputation?.totalInteractions || 0} calls</span>
        </div>
      `).join('')}
    </div>
  `;
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatRelativeTime(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.round(diffMs / 60000);
  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.round(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}

// ============================================================================
// Global Functions
// ============================================================================

window.selectAgent = selectAgent;
window.setThreshold = setThreshold;
window.testRealAgent = testRealAgent;
window.toggleFlowDiagram = toggleFlowDiagram;

window.clearAuditLog = function() {
  state.auditLog = [];
  renderAuditLog();
  addAuditEntry('system', 'Audit log cleared', 'Manual clear by administrator');
};

window.resetDemo = function() {
  state.selectedAgent = null;
  state.accessStatus = 'idle';
  state.isVerifying = false;
  state.currentThreshold = CONFIG.defaultThreshold;
  state.auditLog = [];
  state.credentials = [];
  state.webhooks = [];
  state.anomalyStatus = null;
  state.apiUsage = null;
  state.agents = [...MOCK_AGENTS];

  if (elements.thresholdSlider) {
    elements.thresholdSlider.value = CONFIG.defaultThreshold;
  }
  if (elements.verificationSteps) {
    elements.verificationSteps.style.display = 'none';
  }
  if (elements.verificationSummary) {
    elements.verificationSummary.style.display = 'none';
  }

  resetFlowDiagram();
  updateThresholdDisplay();
  applyRedaction(false);
  updateUI();
  renderAuditLog();

  addAuditEntry('system', 'Demo reset', 'All state cleared and reset to defaults');
};

// Event delegation for migrated inline handlers
document.addEventListener('DOMContentLoaded', function() {
    var toggleFlowBtn = document.getElementById('toggleFlowBtn');
    if (toggleFlowBtn) toggleFlowBtn.addEventListener('click', toggleFlowDiagram);

    var resetDemoBtn = document.getElementById('resetDemoBtn');
    if (resetDemoBtn) resetDemoBtn.addEventListener('click', window.resetDemo);

    // Agent card selection
    document.addEventListener('click', function(e) {
        var card = e.target.closest('[data-action="select-agent"]');
        if (card) selectAgent(card.dataset.did);
    });
});
