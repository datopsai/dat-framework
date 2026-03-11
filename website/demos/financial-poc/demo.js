/**
 * DAT Financial Services Demo - SecureBank Trading Platform
 * Demonstrates trust-based verification for AI trading agents
 */

// ============================================================================
// Market Data & Configuration
// ============================================================================

const STOCKS = {
    AAPL: { name: 'Apple Inc.', price: 178.52, change: 2.34, changePercent: 1.33 },
    GOOGL: { name: 'Alphabet Inc.', price: 141.80, change: -0.95, changePercent: -0.67 },
    MSFT: { name: 'Microsoft Corp.', price: 378.91, change: 4.12, changePercent: 1.10 },
    AMZN: { name: 'Amazon.com Inc.', price: 178.25, change: 1.87, changePercent: 1.06 },
    NVDA: { name: 'NVIDIA Corp.', price: 875.28, change: 12.45, changePercent: 1.44 },
    TSLA: { name: 'Tesla Inc.', price: 248.50, change: -5.20, changePercent: -2.05 },
    META: { name: 'Meta Platforms', price: 505.75, change: 8.30, changePercent: 1.67 },
    JPM: { name: 'JPMorgan Chase', price: 198.40, change: 1.15, changePercent: 0.58 }
};

const TRADING_AGENTS = [
    {
        id: 'AGT-001',
        name: 'AlphaTrader Pro',
        type: 'Institutional',
        trustScore: 0.94,
        permissions: ['view', 'small_trade', 'medium_trade', 'large_trade'],
        description: 'High-frequency trading agent with extensive verification history',
        certified: true,
        lastVerified: '2 minutes ago',
        preferredStock: 'NVDA',
        preferredQuantity: 150
    },
    {
        id: 'AGT-002',
        name: 'RetailBot',
        type: 'Retail',
        trustScore: 0.76,
        permissions: ['view', 'small_trade', 'medium_trade'],
        description: 'Standard retail trading assistant with good track record',
        certified: true,
        lastVerified: '15 minutes ago',
        preferredStock: 'AAPL',
        preferredQuantity: 100
    },
    {
        id: 'AGT-003',
        name: 'NewTrader AI',
        type: 'Basic',
        trustScore: 0.58,
        permissions: ['view', 'small_trade'],
        description: 'New agent with limited verification history',
        certified: false,
        lastVerified: '1 hour ago',
        preferredStock: 'MSFT',
        preferredQuantity: 50
    },
    {
        id: 'AGT-004',
        name: 'SuspiciousBot',
        type: 'Unverified',
        trustScore: 0.32,
        permissions: ['view'],
        description: 'Agent with questionable activity patterns',
        certified: false,
        lastVerified: '3 days ago',
        preferredStock: 'GOOGL',
        preferredQuantity: 25
    }
];

const TRUST_THRESHOLDS = {
    view_balance: { threshold: 0.50, riskLevel: 'low', label: 'View Balance' },
    view_portfolio: { threshold: 0.60, riskLevel: 'low', label: 'View Portfolio' },
    small_trade: { threshold: 0.70, riskLevel: 'medium', maxAmount: 10000, label: 'Small Trade' },
    medium_trade: { threshold: 0.80, riskLevel: 'high', maxAmount: 100000, label: 'Medium Trade' },
    large_trade: { threshold: 0.90, riskLevel: 'critical', maxAmount: Infinity, label: 'Large Trade' },
    transfer_funds: { threshold: 0.95, riskLevel: 'critical', label: 'Transfer Funds' }
};

// Demo scenario agents (always available regardless of API)
const SCENARIO_AGENTS = [
    {
        id: 'DEMO-HIGH',
        name: 'AlphaTrader Pro',
        type: 'Institutional',
        trustScore: 0.94,
        permissions: ['view', 'small_trade', 'medium_trade', 'large_trade'],
        description: 'High-frequency trading agent with extensive verification history',
        certified: true,
        lastVerified: '2 minutes ago',
        preferredStock: 'NVDA',
        preferredQuantity: 175,
        scenarioKey: 'high-trust'
    },
    {
        id: 'DEMO-LOW',
        name: 'SuspiciousBot',
        type: 'Unverified',
        trustScore: 0.32,
        permissions: ['view'],
        description: 'Agent flagged for unusual trading volume patterns',
        certified: false,
        lastVerified: '3 days ago',
        preferredStock: 'AAPL',
        preferredQuantity: 50,
        scenarioKey: 'low-trust'
    },
    {
        id: 'DEMO-MID',
        name: 'NewTrader AI',
        type: 'Basic',
        trustScore: 0.58,
        permissions: ['view', 'small_trade'],
        description: 'New agent with limited verification history',
        certified: false,
        lastVerified: '1 hour ago',
        preferredStock: 'MSFT',
        preferredQuantity: 100,
        scenarioKey: 'mid-trust'
    }
];

// ============================================================================
// Application State
// ============================================================================

let state = {
    selectedAgent: null,
    orderType: 'buy',
    selectedStock: 'AAPL',
    quantity: 100,
    accountBalance: 1250000.00,
    cashAvailable: 485000.00,
    portfolio: {
        AAPL: { shares: 500, avgCost: 165.00 },
        MSFT: { shares: 200, avgCost: 350.00 },
        NVDA: { shares: 100, avgCost: 750.00 },
        GOOGL: { shares: 300, avgCost: 135.00 }
    },
    pendingOrders: [],
    executedTrades: [],
    activityLog: []
};

// ============================================================================
// Initialization
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
    await initializeAgentSelector();
    initializeScenarioButtons();
    initializeOrderForm();
    initializeOrderBook();
    updatePortfolioDisplay();
    updateAccountDisplay();
    startMarketSimulation();
    startTimeUpdate();
    addInitialActivity();
});

async function initializeAgentSelector() {
    const container = document.getElementById('agent-selector');
    if (!container) return;

    // Always start with demo scenario agents
    let agents = [...SCENARIO_AGENTS];

    // Try to fetch real agents from DAT API and append them
    try {
        const response = await fetch('/api/v1/agents/public/verified');
        if (response.ok) {
            const data = await response.json();
            if (data.agents && data.agents.length > 0) {
                const tradingTypes = ['Retail', 'Retail', 'Basic', 'Basic'];
                const realAgents = await Promise.all(data.agents.slice(0, 4).map(async (agent, index) => {
                    let trustScore = 0.5;
                    try {
                        const repResponse = await fetch(`/api/v1/reputation/${agent.did}`);
                        if (repResponse.ok) {
                            const repData = await repResponse.json();
                            trustScore = (repData.trustScore || 50) / 100;
                        }
                    } catch (e) {
                        console.log('Could not fetch reputation for', agent.did);
                    }

                    const permissions = ['view'];
                    if (trustScore >= 0.7) permissions.push('small_trade');
                    if (trustScore >= 0.8) permissions.push('medium_trade');
                    if (trustScore >= 0.9) permissions.push('large_trade');

                    const tradePresets = [
                        { stock: 'AAPL', quantity: 100 },
                        { stock: 'GOOGL', quantity: 75 },
                        { stock: 'TSLA', quantity: 50 },
                        { stock: 'META', quantity: 40 }
                    ];
                    const preset = tradePresets[index % tradePresets.length];

                    return {
                        id: agent.did,
                        name: agent.name || `Trading Agent ${index + 1}`,
                        type: tradingTypes[index % tradingTypes.length],
                        trustScore: trustScore,
                        permissions: permissions,
                        description: `DAT verified agent - ${agent.verificationStatus || 'pending'}`,
                        certified: agent.verificationStatus === 'verified',
                        lastVerified: 'Live from DAT',
                        isRealAgent: true,
                        preferredStock: preset.stock,
                        preferredQuantity: preset.quantity
                    };
                }));

                agents = [...SCENARIO_AGENTS, ...realAgents];
                console.log('Loaded', realAgents.length, 'real agents from DAT API');
                logActivity('verify', `Loaded ${realAgents.length} live agents from DAT network`);
            }
        }
    } catch (error) {
        console.log('Could not fetch real agents, using demo scenarios:', error);
        logActivity('verify', 'Using demo scenario agents');
    }

    // Update global TRADING_AGENTS
    TRADING_AGENTS.length = 0;
    TRADING_AGENTS.push(...agents);

    container.innerHTML = agents.map((agent, index) => `
        <div class="agent-option ${agent.scenarioKey ? 'scenario-agent' : ''}" data-agent-index="${index}" data-scenario-key="${agent.scenarioKey || ''}">
            <div class="agent-info">
                <div>
                    <div class="agent-name">${agent.name}</div>
                    <div class="agent-id">${agent.isRealAgent ? truncateDid(agent.id) : agent.id} | ${agent.type}</div>
                </div>
                <span class="trust-badge ${getTrustClass(agent.trustScore)}">${formatPercent(agent.trustScore)}</span>
            </div>
            <div class="trust-bar-container">
                <div class="trust-bar" style="width: ${agent.trustScore * 100}%; background: ${getTrustColor(agent.trustScore)}"></div>
            </div>
            <div class="agent-permissions">
                ${generatePermissionTags(agent)}
            </div>
        </div>
    `).join('');

    // Add click handlers using event delegation
    container.addEventListener('click', (e) => {
        const agentOption = e.target.closest('.agent-option');
        if (agentOption) {
            const index = parseInt(agentOption.dataset.agentIndex);
            selectAgentByIndex(index);
        }
    });

    // Select first agent (AlphaTrader Pro) by default
    selectAgentByIndex(0);
}

function initializeScenarioButtons() {
    document.querySelectorAll('.scenario-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const scenarioKey = btn.dataset.scenario;
            const agentIndex = TRADING_AGENTS.findIndex(a => a.scenarioKey === scenarioKey);
            if (agentIndex >= 0) {
                selectAgentByIndex(agentIndex);
                // Scroll agent into view
                const agentEl = document.querySelector(`.agent-option[data-scenario-key="${scenarioKey}"]`);
                if (agentEl) agentEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        });
    });
}

function truncateDid(did) {
    if (!did || did.length < 30) return did;
    return did.substring(0, 20) + '...' + did.substring(did.length - 8);
}

function generatePermissionTags(agent) {
    const allPerms = ['view', 'small_trade', 'medium_trade', 'large_trade', 'transfer'];
    return allPerms.map(perm => {
        const hasPermission = agent.permissions.includes(perm) ||
                            (perm === 'view' && agent.trustScore >= 0.5);
        return `<span class="permission-tag ${hasPermission ? 'active' : ''}">${perm.replace('_', ' ')}</span>`;
    }).join('');
}

function selectAgentByIndex(index) {
    console.log('[DAT] selectAgentByIndex called, index:', index, 'agents count:', TRADING_AGENTS.length);

    if (index < 0 || index >= TRADING_AGENTS.length) {
        console.log('[DAT] Invalid index');
        return;
    }

    state.selectedAgent = TRADING_AGENTS[index];
    console.log('[DAT] Selected:', state.selectedAgent.name, 'Trust:', state.selectedAgent.trustScore);

    // Update visual selection
    document.querySelectorAll('.agent-option').forEach((el, i) => {
        if (i === index) {
            el.classList.add('selected');
        } else {
            el.classList.remove('selected');
        }
    });

    // Update scenario button active state
    const scenarioKey = state.selectedAgent.scenarioKey || '';
    document.querySelectorAll('.scenario-btn').forEach(btn => {
        if (btn.dataset.scenario === scenarioKey) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // Apply agent's preferred trade configuration
    if (state.selectedAgent.preferredStock) {
        state.selectedStock = state.selectedAgent.preferredStock;
        const stockSelect = document.getElementById('stock-select');
        if (stockSelect) {
            stockSelect.value = state.selectedAgent.preferredStock;
        }
    }

    if (state.selectedAgent.preferredQuantity) {
        state.quantity = state.selectedAgent.preferredQuantity;
        const quantityInput = document.getElementById('quantity-input');
        if (quantityInput) {
            quantityInput.value = state.selectedAgent.preferredQuantity;
        }
    }

    // Update order form and summary
    updateOrderFormState();

    // Log to activity
    logActivity('verify', `Selected agent: ${state.selectedAgent.name} (Trust: ${formatPercent(state.selectedAgent.trustScore)})`);
}

function selectAgent(agentId) {
    const index = TRADING_AGENTS.findIndex(a => a.id === agentId);
    if (index >= 0) {
        selectAgentByIndex(index);
    }
}

function initializeOrderForm() {
    // Stock selector
    const stockSelect = document.getElementById('stock-select');
    if (stockSelect) {
        stockSelect.innerHTML = Object.entries(STOCKS).map(([symbol, data]) =>
            `<option value="${symbol}">${symbol} - ${data.name}</option>`
        ).join('');
        stockSelect.addEventListener('change', (e) => {
            state.selectedStock = e.target.value;
            updateOrderSummary();
        });
    }

    // Quantity input
    const quantityInput = document.getElementById('quantity-input');
    if (quantityInput) {
        quantityInput.addEventListener('input', (e) => {
            state.quantity = parseInt(e.target.value) || 0;
            updateOrderSummary();
        });
    }

    // Order type tabs
    document.querySelectorAll('.order-type-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            state.orderType = tab.dataset.type;
            document.querySelectorAll('.order-type-tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            updateOrderSummary();
        });
    });

    // Submit button
    const submitBtn = document.getElementById('submit-order');
    if (submitBtn) {
        submitBtn.addEventListener('click', initiateTransaction);
    }

    updateOrderSummary();
}

function updateOrderSummary() {
    const stock = STOCKS[state.selectedStock];
    const totalValue = stock.price * state.quantity;
    const commission = Math.max(1, totalValue * 0.0001); // 0.01% commission, min $1
    const totalWithFees = state.orderType === 'buy' ? totalValue + commission : totalValue - commission;

    document.getElementById('summary-price').textContent = formatCurrency(stock.price);
    document.getElementById('summary-quantity').textContent = state.quantity.toLocaleString();
    document.getElementById('summary-subtotal').textContent = formatCurrency(totalValue);
    document.getElementById('summary-commission').textContent = formatCurrency(commission);
    document.getElementById('summary-total').textContent = formatCurrency(totalWithFees);

    // Update submit button
    const submitBtn = document.getElementById('submit-order');
    if (submitBtn) {
        submitBtn.className = `submit-order ${state.orderType}`;
        submitBtn.textContent = `${state.orderType === 'buy' ? 'Buy' : 'Sell'} ${state.selectedStock}`;
    }

    // Determine trade size category
    const tradeCategory = getTradeCategory(totalValue);
    document.getElementById('trade-category').textContent = tradeCategory.label;
    document.getElementById('trade-category').className = `risk-level risk-${tradeCategory.riskLevel}`;
    document.getElementById('required-trust').textContent = formatPercent(tradeCategory.threshold);

    // Also update the trust comparison section
    updateTrustComparison();
}

function getTradeCategory(amount) {
    if (amount <= 10000) return TRUST_THRESHOLDS.small_trade;
    if (amount <= 100000) return TRUST_THRESHOLDS.medium_trade;
    return TRUST_THRESHOLDS.large_trade;
}

function updateOrderFormState() {
    const submitBtn = document.getElementById('submit-order');
    if (!submitBtn) return;

    // Update the order summary to reflect the selected agent's trust
    updateOrderSummary();

    // Update trust comparison display
    updateTrustComparison();
}

function updateTrustComparison() {
    const agentTrustEl = document.getElementById('agent-trust-display');
    const requiredTrustEl = document.getElementById('required-trust-display');
    const trustStatusEl = document.getElementById('trust-status');
    const submitBtn = document.getElementById('submit-order');

    if (!agentTrustEl || !requiredTrustEl || !trustStatusEl) return;

    // Get current trade value and required threshold
    const stock = STOCKS[state.selectedStock];
    const totalValue = stock.price * state.quantity;
    const tradeCategory = getTradeCategory(totalValue);
    const requiredThreshold = tradeCategory.threshold;

    // Update required trust display
    requiredTrustEl.textContent = formatPercent(requiredThreshold);

    if (!state.selectedAgent) {
        agentTrustEl.textContent = '--';
        trustStatusEl.className = 'trust-status pending';
        trustStatusEl.innerHTML = '<span class="status-icon">⚠️</span><span class="status-text">Select an agent to trade</span>';
        if (submitBtn) submitBtn.disabled = true;
        return;
    }

    // Update agent trust display
    const agentTrust = state.selectedAgent.trustScore;
    agentTrustEl.textContent = formatPercent(agentTrust);

    // Check if agent is authorized
    const isAuthorized = agentTrust >= requiredThreshold;

    if (isAuthorized) {
        trustStatusEl.className = 'trust-status authorized';
        trustStatusEl.innerHTML = '<span class="status-icon">✅</span><span class="status-text">Authorized to execute trade</span>';
        if (submitBtn) submitBtn.disabled = false;
    } else {
        trustStatusEl.className = 'trust-status unauthorized';
        const deficit = ((requiredThreshold - agentTrust) * 100).toFixed(0);
        trustStatusEl.innerHTML = `<span class="status-icon">❌</span><span class="status-text">Trust score ${deficit}% below requirement</span>`;
        if (submitBtn) submitBtn.disabled = false; // Still allow click to show rejection
    }
}

// ============================================================================
// Order Book Simulation
// ============================================================================

function initializeOrderBook() {
    updateOrderBook();
    setInterval(updateOrderBook, 2000);
}

function updateOrderBook() {
    const stock = STOCKS[state.selectedStock];
    const basePrice = stock.price;

    // Generate asks (sell orders) - prices above current
    const asks = [];
    for (let i = 5; i >= 1; i--) {
        const price = basePrice + (i * 0.05);
        const size = Math.floor(Math.random() * 500 + 100);
        const total = Math.floor(Math.random() * 10000 + 1000);
        asks.push({ price, size, total, depth: Math.random() * 100 });
    }

    // Generate bids (buy orders) - prices below current
    const bids = [];
    for (let i = 1; i <= 5; i++) {
        const price = basePrice - (i * 0.05);
        const size = Math.floor(Math.random() * 500 + 100);
        const total = Math.floor(Math.random() * 10000 + 1000);
        bids.push({ price, size, total, depth: Math.random() * 100 });
    }

    const asksContainer = document.getElementById('order-book-asks');
    const bidsContainer = document.getElementById('order-book-bids');
    const spreadElement = document.getElementById('spread-value');

    if (asksContainer) {
        asksContainer.innerHTML = asks.map(order => `
            <div class="order-row ask" style="--depth: ${order.depth}%">
                <span>${formatCurrency(order.price)}</span>
                <span>${order.size}</span>
                <span>${order.total.toLocaleString()}</span>
            </div>
        `).join('');
    }

    if (bidsContainer) {
        bidsContainer.innerHTML = bids.map(order => `
            <div class="order-row bid" style="--depth: ${order.depth}%">
                <span>${formatCurrency(order.price)}</span>
                <span>${order.size}</span>
                <span>${order.total.toLocaleString()}</span>
            </div>
        `).join('');
    }

    if (spreadElement) {
        const spread = asks[asks.length - 1].price - bids[0].price;
        spreadElement.textContent = `$${spread.toFixed(2)} (${((spread / basePrice) * 100).toFixed(3)}%)`;
    }
}

// ============================================================================
// Portfolio & Account Display
// ============================================================================

function updatePortfolioDisplay() {
    const container = document.getElementById('holdings-list');
    if (!container) return;

    let totalValue = 0;
    let totalPnL = 0;

    const holdings = Object.entries(state.portfolio).map(([symbol, holding]) => {
        const stock = STOCKS[symbol];
        const currentValue = stock.price * holding.shares;
        const costBasis = holding.avgCost * holding.shares;
        const pnl = currentValue - costBasis;
        const pnlPercent = ((currentValue - costBasis) / costBasis) * 100;

        totalValue += currentValue;
        totalPnL += pnl;

        return {
            symbol,
            shares: holding.shares,
            currentValue,
            pnl,
            pnlPercent
        };
    });

    container.innerHTML = holdings.map(h => `
        <div class="holding-item">
            <div class="holding-info">
                <span class="holding-symbol">${h.symbol}</span>
                <span class="holding-shares">${h.shares} shares</span>
            </div>
            <div class="holding-value">
                <span class="holding-current">${formatCurrency(h.currentValue)}</span>
                <span class="holding-pnl ${h.pnl >= 0 ? 'positive' : 'negative'}">
                    ${h.pnl >= 0 ? '+' : ''}${formatCurrency(h.pnl)} (${h.pnlPercent.toFixed(2)}%)
                </span>
            </div>
        </div>
    `).join('');

    // Update total portfolio value
    document.getElementById('portfolio-value').textContent = formatCurrency(totalValue);
    document.getElementById('total-pnl').textContent = `${totalPnL >= 0 ? '+' : ''}${formatCurrency(totalPnL)}`;
    document.getElementById('total-pnl').className = `stat-value ${totalPnL >= 0 ? 'positive' : 'negative'}`;
}

function updateAccountDisplay() {
    document.getElementById('account-balance').textContent = formatCurrency(state.accountBalance);
    document.getElementById('cash-available').textContent = formatCurrency(state.cashAvailable);
}

// ============================================================================
// DAT Verification Process
// ============================================================================

async function initiateTransaction() {
    if (!state.selectedAgent) {
        alert('Please select a trading agent first.');
        return;
    }

    const stock = STOCKS[state.selectedStock];
    const totalValue = stock.price * state.quantity;
    const tradeCategory = getTradeCategory(totalValue);

    // Show verification modal
    showVerificationModal({
        agent: state.selectedAgent,
        operation: state.orderType === 'buy' ? 'BUY' : 'SELL',
        symbol: state.selectedStock,
        quantity: state.quantity,
        price: stock.price,
        totalValue: totalValue,
        tradeCategory: tradeCategory
    });
}

function showVerificationModal(transaction) {
    const modal = document.getElementById('verification-overlay');
    const content = document.getElementById('verification-content');

    // Populate transaction details
    document.getElementById('tx-operation').textContent = transaction.operation;
    document.getElementById('tx-symbol').textContent = transaction.symbol;
    document.getElementById('tx-quantity').textContent = transaction.quantity.toLocaleString();
    document.getElementById('tx-price').textContent = formatCurrency(transaction.price);
    document.getElementById('tx-total').textContent = formatCurrency(transaction.totalValue);

    // Risk assessment
    document.getElementById('risk-level-badge').textContent = transaction.tradeCategory.riskLevel.toUpperCase();
    document.getElementById('risk-level-badge').className = `risk-level risk-${transaction.tradeCategory.riskLevel}`;

    document.getElementById('agent-trust-score').textContent = formatPercent(transaction.agent.trustScore);
    document.getElementById('required-trust-score').textContent = formatPercent(transaction.tradeCategory.threshold);

    // Comparison icon
    const comparisonIcon = document.getElementById('comparison-icon');
    const willPass = transaction.agent.trustScore >= transaction.tradeCategory.threshold;
    comparisonIcon.textContent = willPass ? '>' : '<';
    comparisonIcon.className = `comparison-icon ${willPass ? 'pass' : 'fail'}`;

    // Reset verification steps
    document.querySelectorAll('.verification-step').forEach(step => {
        step.classList.remove('active', 'complete', 'failed', 'warning');
        step.querySelector('.step-icon').className = 'step-icon pending';
        step.querySelector('.step-icon').textContent = '';
    });
    // Reset anomaly step description
    const anomalyStep = document.getElementById('step-anomaly');
    if (anomalyStep) anomalyStep.querySelector('.step-description').textContent = 'ML scan for unusual trading patterns';
    document.getElementById('verification-result').style.display = 'none';

    // Show modal
    modal.classList.add('active');

    // Start verification process
    runVerificationProcess(transaction);
}

async function runVerificationProcess(transaction) {
    const steps = [
        { id: 'step-identity', duration: 800, text: 'Verifying agent identity...' },
        { id: 'step-trust', duration: 1200, text: 'Retrieving trust score from network...' },
        { id: 'step-threshold', duration: 600, text: 'Checking threshold requirements...' },
        { id: 'step-anomaly', duration: 1000, text: 'Running ML anomaly scan...' },
        { id: 'step-compliance', duration: 900, text: 'Running compliance checks...' },
        { id: 'step-authorize', duration: 700, text: 'Generating authorization...' }
    ];

    const willPass = transaction.agent.trustScore >= transaction.tradeCategory.threshold;
    const isAnomalous = transaction.agent.trustScore < 0.40;

    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const element = document.getElementById(step.id);
        const iconElement = element.querySelector('.step-icon');

        // Activate step
        element.classList.add('active');
        iconElement.className = 'step-icon active';
        iconElement.innerHTML = '<span class="loading-spinner"></span>';

        await sleep(step.duration);

        // Check if this is the threshold step and it should fail
        if (step.id === 'step-threshold' && !willPass) {
            iconElement.className = 'step-icon failed';
            iconElement.textContent = '\u2717';
            element.classList.remove('active');
            element.classList.add('failed');

            // Show failure result
            showVerificationResult(false, transaction);
            return;
        }

        // Anomaly step — show warning for low-trust, pass for others
        if (step.id === 'step-anomaly') {
            if (isAnomalous) {
                iconElement.className = 'step-icon warning';
                iconElement.textContent = '⚠';
                element.classList.remove('active');
                element.classList.add('warning');
                // Update description to show detection
                element.querySelector('.step-description').textContent = 'Unusual volume pattern detected — score adjustment pending';
                continue;
            } else {
                // Update description for clean agents
                element.querySelector('.step-description').textContent = 'No anomalous patterns detected';
            }
        }

        // Complete step
        iconElement.className = 'step-icon complete';
        iconElement.textContent = '\u2713';
        element.classList.remove('active');
        element.classList.add('complete');
    }

    // Show success result
    showVerificationResult(true, transaction);
}

function showVerificationResult(success, transaction) {
    const resultContainer = document.getElementById('verification-result');
    resultContainer.style.display = 'block';
    resultContainer.className = `verification-result ${success ? 'success' : 'failure'}`;

    const txnId = 'TXN-' + Date.now().toString(36).toUpperCase();

    if (success) {
        // Calculate post-trade state
        const newCash = state.cashAvailable - transaction.totalValue;
        const currentHolding = state.portfolio[transaction.symbol];
        const newShares = (currentHolding ? currentHolding.shares : 0) + transaction.quantity;
        const scopeLimit = transaction.agent.trustScore >= 0.9 ? '$500K' :
                          transaction.agent.trustScore >= 0.8 ? '$100K' : '$10K';

        resultContainer.innerHTML = `
            <div class="result-icon">\u2713</div>
            <h3 class="result-title">Transaction Authorized</h3>
            <p class="result-message">DAT verification successful. Your ${transaction.operation.toLowerCase()} order has been executed.</p>
            <div class="result-details">
                <div class="result-detail">
                    <span class="result-detail-label">Execution Price</span>
                    <span class="result-detail-value">${formatCurrency(transaction.price)}</span>
                </div>
                <div class="result-detail">
                    <span class="result-detail-label">Verification Time</span>
                    <span class="result-detail-value">4.2s</span>
                </div>
                <div class="result-detail">
                    <span class="result-detail-label">Transaction ID</span>
                    <span class="result-detail-value">${txnId}</span>
                </div>
            </div>
            <div class="result-post-trade">
                <div class="post-trade-title">Post-Trade Summary</div>
                <div class="post-trade-grid">
                    <div class="post-trade-item">
                        <span class="post-trade-label">New Cash Balance</span>
                        <span class="post-trade-value">${formatCurrency(newCash)}</span>
                    </div>
                    <div class="post-trade-item">
                        <span class="post-trade-label">${transaction.symbol} Position</span>
                        <span class="post-trade-value">${newShares.toLocaleString()} shares</span>
                    </div>
                </div>
            </div>
            <div class="result-trust-breakdown">
                <span>Score: ${formatPercent(transaction.agent.trustScore)}</span>
                <span>Scope: ${scopeLimit} limit</span>
                <span>Anomaly: None</span>
            </div>
            <div class="result-audit">
                \uD83D\uDCCB Trade ${txnId} logged to immutable audit trail
            </div>
            <div class="result-cta">
                <a href="/pages/signup.html" class="result-cta-link">Integrate this in your trading bot → Get SDK</a>
            </div>
            <button class="close-modal" data-action="close-verification" data-success="true">Close</button>
        `;

        executeTransaction(transaction);
        logActivity('trade', `${transaction.operation} ${transaction.quantity} ${transaction.symbol} @ ${formatCurrency(transaction.price)}`);
    } else {
        // Contextual failure based on trust level
        const trustScore = transaction.agent.trustScore;
        const trustGap = transaction.tradeCategory.threshold - trustScore;
        let denialTitle, denialMessage, denialReason, remediation;

        if (trustScore < 0.40) {
            // Very low trust — anomalous agent
            denialTitle = 'ACCESS DENIED \u2014 Agent Quarantined';
            denialMessage = 'Anomaly detected: Unusual trading volume pattern flagged by ML engine. Agent restricted to view-only mode pending review.';
            denialReason = 'Recent anomaly flagged';
            remediation = 'Complete identity re-verification and pass anomaly review to restore trading privileges.';
        } else if (trustScore < 0.65) {
            // Mid-low trust — new/unproven agent
            denialTitle = 'RESTRICTED ACCESS';
            denialMessage = `Insufficient reputation history. Agent trust ${formatPercent(trustScore)} is below the ${formatPercent(transaction.tradeCategory.threshold)} threshold for ${transaction.tradeCategory.label}s.`;
            denialReason = 'Limited verification history';
            remediation = 'Complete identity verification (+15% trust) or reduce trade to under $10K (requires 70%).';
        } else {
            // Close to threshold — elevated risk
            denialTitle = 'ELEVATED RISK \u2014 Trade Restricted';
            denialMessage = `Agent trust ${formatPercent(trustScore)} is ${formatPercent(trustGap)} below the ${formatPercent(transaction.tradeCategory.threshold)} threshold. Approved for smaller trades only.`;
            denialReason = 'Below threshold for trade size';
            remediation = 'Reduce trade size or wait for trust score to improve with successful smaller trades.';
        }

        resultContainer.innerHTML = `
            <div class="result-icon">\u2717</div>
            <h3 class="result-title">${denialTitle}</h3>
            <p class="result-message">${denialMessage}</p>
            <div class="result-details">
                <div class="result-detail">
                    <span class="result-detail-label">Trust Gap</span>
                    <span class="result-detail-value">${formatPercent(trustGap)}</span>
                </div>
                <div class="result-detail">
                    <span class="result-detail-label">Reason</span>
                    <span class="result-detail-value">${denialReason}</span>
                </div>
                <div class="result-detail">
                    <span class="result-detail-label">Risk Level</span>
                    <span class="result-detail-value">${transaction.tradeCategory.riskLevel.toUpperCase()}</span>
                </div>
            </div>
            <div class="result-remediation">
                <strong>Next steps:</strong> ${remediation}
            </div>
            <div class="result-actions">
                <button class="close-modal try-different" data-action="close-verification" data-success="false">Try Different Agent</button>
            </div>
        `;

        logActivity('denied', `${transaction.operation} ${transaction.quantity} ${transaction.symbol} - ${denialReason}`);
    }
}

function closeVerificationModal(success = false) {
    document.getElementById('verification-overlay').classList.remove('active');
}

function executeTransaction(transaction) {
    const symbol = transaction.symbol;
    const quantity = transaction.quantity;
    const price = transaction.price;
    const totalValue = transaction.totalValue;

    if (transaction.operation === 'BUY') {
        // Update cash
        state.cashAvailable -= totalValue;

        // Update portfolio
        if (state.portfolio[symbol]) {
            const existing = state.portfolio[symbol];
            const totalShares = existing.shares + quantity;
            const totalCost = (existing.shares * existing.avgCost) + (quantity * price);
            state.portfolio[symbol] = {
                shares: totalShares,
                avgCost: totalCost / totalShares
            };
        } else {
            state.portfolio[symbol] = {
                shares: quantity,
                avgCost: price
            };
        }
    } else {
        // SELL
        state.cashAvailable += totalValue;

        if (state.portfolio[symbol]) {
            state.portfolio[symbol].shares -= quantity;
            if (state.portfolio[symbol].shares <= 0) {
                delete state.portfolio[symbol];
            }
        }
    }

    // Add to executed trades
    state.executedTrades.push({
        timestamp: new Date(),
        operation: transaction.operation,
        symbol: symbol,
        quantity: quantity,
        price: price,
        total: totalValue,
        agent: transaction.agent.name
    });

    updatePortfolioDisplay();
    updateAccountDisplay();
}

// ============================================================================
// Quick Actions
// ============================================================================

function viewBalance() {
    if (!state.selectedAgent) {
        alert('Please select a trading agent first.');
        return;
    }

    const threshold = TRUST_THRESHOLDS.view_balance.threshold;

    if (state.selectedAgent.trustScore >= threshold) {
        logActivity('verify', `Balance inquiry authorized for ${state.selectedAgent.name}`);
        alert(`Account Balance: ${formatCurrency(state.accountBalance)}\nCash Available: ${formatCurrency(state.cashAvailable)}`);
    } else {
        logActivity('denied', `Balance inquiry denied - Trust ${formatPercent(state.selectedAgent.trustScore)} < ${formatPercent(threshold)}`);
        alert(`Access Denied: Agent trust score (${formatPercent(state.selectedAgent.trustScore)}) is below required threshold (${formatPercent(threshold)})`);
    }
}

function viewPortfolio() {
    if (!state.selectedAgent) {
        alert('Please select a trading agent first.');
        return;
    }

    const threshold = TRUST_THRESHOLDS.view_portfolio.threshold;

    if (state.selectedAgent.trustScore >= threshold) {
        logActivity('verify', `Portfolio access authorized for ${state.selectedAgent.name}`);
        // Already visible, just highlight
        document.getElementById('holdings-list').style.animation = 'flashUp 0.5s ease';
    } else {
        logActivity('denied', `Portfolio access denied - Trust ${formatPercent(state.selectedAgent.trustScore)} < ${formatPercent(threshold)}`);
        alert(`Access Denied: Agent trust score (${formatPercent(state.selectedAgent.trustScore)}) is below required threshold (${formatPercent(threshold)})`);
    }
}

function transferFunds() {
    if (!state.selectedAgent) {
        alert('Please select a trading agent first.');
        return;
    }

    const threshold = TRUST_THRESHOLDS.transfer_funds.threshold;

    if (state.selectedAgent.trustScore >= threshold) {
        logActivity('verify', `Fund transfer capability verified for ${state.selectedAgent.name}`);
        alert('Fund transfer authorized. In a real system, you would now be able to transfer funds externally.');
    } else {
        logActivity('denied', `Fund transfer denied - Trust ${formatPercent(state.selectedAgent.trustScore)} < ${formatPercent(threshold)}`);
        alert(`Access Denied: Fund transfers require a trust score of ${formatPercent(threshold)}.\nCurrent agent score: ${formatPercent(state.selectedAgent.trustScore)}`);
    }
}

function viewHistory() {
    if (!state.selectedAgent) {
        alert('Please select a trading agent first.');
        return;
    }

    const threshold = TRUST_THRESHOLDS.view_portfolio.threshold;

    if (state.selectedAgent.trustScore >= threshold) {
        logActivity('verify', `Trade history accessed by ${state.selectedAgent.name}`);
        const history = state.executedTrades.slice(-5).map(t =>
            `${t.operation} ${t.quantity} ${t.symbol} @ ${formatCurrency(t.price)}`
        ).join('\n') || 'No recent trades';
        alert(`Recent Trades:\n\n${history}`);
    } else {
        logActivity('denied', `Trade history access denied`);
        alert(`Access Denied: Insufficient trust score for this operation.`);
    }
}

// ============================================================================
// Market Simulation
// ============================================================================

function startMarketSimulation() {
    // Update prices every 3 seconds
    setInterval(() => {
        Object.keys(STOCKS).forEach(symbol => {
            const stock = STOCKS[symbol];
            const changePercent = (Math.random() - 0.5) * 0.5; // -0.25% to +0.25%
            const priceChange = stock.price * (changePercent / 100);

            stock.price = Math.max(1, stock.price + priceChange);
            stock.change = priceChange;
            stock.changePercent = changePercent;
        });

        updateTickerDisplay();
        updatePortfolioDisplay();
        updateOrderSummary();
    }, 3000);
}

function updateTickerDisplay() {
    const ticker = document.getElementById('market-ticker');
    if (!ticker) return;

    const tickerHTML = Object.entries(STOCKS).map(([symbol, data]) => `
        <div class="ticker-item">
            <span class="ticker-symbol">${symbol}</span>
            <span class="ticker-price">${formatCurrency(data.price)}</span>
            <span class="ticker-change ${data.change >= 0 ? 'up' : 'down'}">
                ${data.change >= 0 ? '+' : ''}${data.change.toFixed(2)} (${data.changePercent.toFixed(2)}%)
            </span>
        </div>
    `).join('');

    ticker.querySelector('.ticker-wrapper').innerHTML = tickerHTML + tickerHTML; // Duplicate for infinite scroll
}

function startTimeUpdate() {
    const updateTime = () => {
        const now = new Date();
        const timeStr = now.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false
        });
        document.getElementById('market-time').textContent = timeStr + ' EST';
    };

    updateTime();
    setInterval(updateTime, 1000);
}

// ============================================================================
// Activity Log
// ============================================================================

function logActivity(type, message) {
    const activity = {
        type,
        message,
        timestamp: new Date()
    };

    state.activityLog.unshift(activity);
    if (state.activityLog.length > 20) {
        state.activityLog.pop();
    }

    updateActivityDisplay();
}

function updateActivityDisplay() {
    const container = document.getElementById('activity-log');
    if (!container) return;

    container.innerHTML = state.activityLog.slice(0, 10).map(activity => {
        const icons = {
            trade: '\u21C4',
            verify: '\u2713',
            denied: '\u2717'
        };

        return `
            <div class="activity-item">
                <div class="activity-icon ${activity.type}">${icons[activity.type] || '\u2022'}</div>
                <div class="activity-content">
                    <div class="activity-text">${activity.message}</div>
                    <div class="activity-time">${formatTime(activity.timestamp)}</div>
                </div>
            </div>
        `;
    }).join('');
}

function addInitialActivity() {
    logActivity('verify', 'Trading session initialized');
    logActivity('verify', 'DAT network connection established');
    logActivity('verify', 'Market data feed active');
}

// ============================================================================
// Utility Functions
// ============================================================================

function formatCurrency(amount) {
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(amount);
}

function formatPercent(value) {
    return (value * 100).toFixed(0) + '%';
}

function formatTime(date) {
    return date.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function getTrustClass(score) {
    if (score >= 0.8) return 'trust-high';
    if (score >= 0.6) return 'trust-medium';
    return 'trust-low';
}

function getTrustColor(score) {
    if (score >= 0.8) return 'linear-gradient(90deg, #00c853, #009624)';
    if (score >= 0.6) return 'linear-gradient(90deg, #ff9100, #ff6d00)';
    return 'linear-gradient(90deg, #ff1744, #d50000)';
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Make functions available globally
window.selectAgent = selectAgent;
window.selectAgentByIndex = selectAgentByIndex;
window.viewBalance = viewBalance;
window.viewPortfolio = viewPortfolio;
window.transferFunds = transferFunds;
window.viewHistory = viewHistory;
window.closeVerificationModal = closeVerificationModal;

// Event delegation for migrated inline handlers
document.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.dataset.action;
    if (action === 'view-balance') viewBalance();
    else if (action === 'view-portfolio') viewPortfolio();
    else if (action === 'transfer-funds') transferFunds();
    else if (action === 'view-history') viewHistory();
    else if (action === 'close-verification') closeVerificationModal(btn.dataset.success === 'true');
    else if (action === 'reset-demo') resetDemo();
});

function resetDemo() {
    // Reset state to initial values
    state.selectedAgent = null;
    state.orderType = 'buy';
    state.selectedStock = 'AAPL';
    state.quantity = 100;
    state.accountBalance = 1250000.00;
    state.cashAvailable = 485000.00;
    state.portfolio = {
        AAPL: { shares: 500, avgCost: 165.00 },
        MSFT: { shares: 200, avgCost: 350.00 },
        NVDA: { shares: 100, avgCost: 750.00 },
        GOOGL: { shares: 300, avgCost: 135.00 }
    };
    state.pendingOrders = [];
    state.executedTrades = [];
    state.activityLog = [];

    // Reset UI
    updatePortfolioDisplay();
    updateAccountDisplay();
    updateOrderSummary();

    // Clear scenario button states
    document.querySelectorAll('.scenario-btn').forEach(btn => btn.classList.remove('active'));

    // Reset quantity input
    var quantityInput = document.getElementById('quantity-input');
    if (quantityInput) quantityInput.value = 100;

    // Reset stock selector
    var stockSelect = document.getElementById('stock-select');
    if (stockSelect) stockSelect.value = 'AAPL';

    // Re-initialize activity
    addInitialActivity();

    // Select first agent
    selectAgentByIndex(0);

    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });

    logActivity('verify', 'Demo reset — all positions restored');
}
