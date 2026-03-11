    document.addEventListener('DOMContentLoaded', () => {
      loadAnalyticsData();
    });

    // Cache for signals data (fetched once, used in both chart and activity table)
    let cachedSignals = {};

    async function loadAnalyticsData() {
      // Load data from localStorage
      let agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
      const credentials = JSON.parse(localStorage.getItem('dat_credentials') || '[]');
      const webhooks = JSON.parse(localStorage.getItem('dat_webhooks') || '[]');
      const org = JSON.parse(localStorage.getItem('dat_org') || '{}');

      // Fetch usage stats and all agent reputation data in parallel
      const orgDid = org.did || org.id || '';
      const usagePromise = fetch(`/api/v1/usage/stats?orgDid=${encodeURIComponent(orgDid)}`)
        .then(r => r.json())
        .catch(() => null);

      // Fetch reputation for ALL agents in parallel
      const reputationPromises = agents
        .filter(a => a.did)
        .map(agent =>
          fetch(`/api/v1/reputation/${agent.did}`)
            .then(r => r.ok ? r.json() : null)
            .then(scoreData => ({ did: agent.did, scoreData }))
            .catch(() => ({ did: agent.did, scoreData: null }))
        );

      // Fetch signals for ALL agents in parallel (cache for reuse)
      const signalsPromises = agents
        .filter(a => a.did)
        .map(agent =>
          fetch(`/api/v1/signals/${agent.did}`)
            .then(r => r.ok ? r.json() : null)
            .then(signalsData => ({ did: agent.did, signalsData }))
            .catch(() => ({ did: agent.did, signalsData: null }))
        );

      // Wait for all fetches in parallel
      const [usageResult, reputationResults, signalsResults] = await Promise.all([
        usagePromise,
        Promise.all(reputationPromises),
        Promise.all(signalsPromises)
      ]);

      // Process usage stats
      let usageStats = null;
      if (usageResult?.success && usageResult.data) {
        usageStats = usageResult.data;
        console.log('Analytics: Fetched usage stats', usageStats);
      }

      // Apply reputation data to agents
      for (const { did, scoreData } of reputationResults) {
        if (scoreData && scoreData.trustScore !== undefined) {
          const agent = agents.find(a => a.did === did);
          if (agent) {
            const interactions = scoreData.totalInteractions || 0;
            agent.reputation = {
              trustScore: Number(scoreData.trustScore),
              totalInteractions: interactions,
              successRate: interactions > 0 ? (scoreData.successRate || 0) : 0,
              lastActivity: scoreData.lastActivity
            };
            console.log(`Analytics: Fetched reputation for ${agent.name}: interactions=${interactions}, successRate=${agent.reputation.successRate}`);
          }
        }
      }

      // Cache signals data for reuse in chart and activity table
      cachedSignals = {};
      for (const { did, signalsData } of signalsResults) {
        if (signalsData?.signals) {
          cachedSignals[did] = signalsData.signals;
        }
      }

      // Update localStorage with fresh data
      localStorage.setItem('dat_agents', JSON.stringify(agents));

      // Calculate total interactions and success rate from agent reputation data
      let totalInteractions = 0;
      let totalSuccessRate = 0;
      let agentsWithInteractions = 0;

      for (const agent of agents) {
        const interactions = agent.reputation?.totalInteractions || 0;
        totalInteractions += interactions;
        if (interactions > 0) {
          totalSuccessRate += agent.reputation?.successRate || 0;
          agentsWithInteractions++;
        }
      }

      const avgSuccessRate = agentsWithInteractions > 0
        ? Math.round((totalSuccessRate / agentsWithInteractions) * 10) / 10
        : 0;

      // Use usage stats for API requests if available, otherwise use total interactions
      const apiRequestsCount = usageStats?.apiRequests?.used || totalInteractions;

      // Update stats
      document.getElementById('totalRequests').textContent = apiRequestsCount;
      document.getElementById('successRate').textContent = avgSuccessRate + '%';
      document.getElementById('totalCredentials').textContent = credentials.length;
      document.getElementById('activeAgents').textContent = agents.length;

      // Update agents badge
      const badge = document.getElementById('agentsBadge');
      if (badge) badge.textContent = agents.length;

      // Render activity chart if we have agents
      if (agents.length > 0) {
        renderActivityChart(agents);
      }

      // Render distribution chart if we have agents
      if (agents.length > 0) {
        renderDistributionChart(agents);
      }

      // Render additional charts
      renderTrustTrend(agents);
      renderAnomalyChart();
      renderTopAgents(agents);

      // Render recent activity
      renderRecentActivity(agents, credentials);
    }

    async function renderActivityChart(agents) {
      const container = document.getElementById('activityChartContainer');

      // Fetch daily usage data from the monitoring service
      let dailyData = [];
      try {
        const dailyResponse = await fetch('/api/v1/usage/daily?days=7');
        const dailyResult = await dailyResponse.json();
        if (dailyResult.success && dailyResult.data?.history) {
          dailyData = dailyResult.data.history;
          console.log('Analytics: Fetched daily usage', dailyData);
        }
      } catch (e) {
        console.log('Analytics: Could not fetch daily usage', e);
      }

      // Get last 7 days labels
      const days = [];
      const activityByDay = [];
      const today = new Date();

      for (let i = 6; i >= 0; i--) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];
        days.push(date.toLocaleDateString('en-US', { weekday: 'short' }));

        // Find matching daily data from API
        const dailyEntry = dailyData.find(d => d.date === dateStr);
        const apiCount = dailyEntry ? (dailyEntry.apiRequests || 0) : 0;

        activityByDay.push({ date: dateStr, count: apiCount });
      }

      // Add trust signals from cache (no extra API calls)
      for (const agent of agents) {
        const signals = cachedSignals[agent.did] || [];
        signals.forEach(signal => {
          const signalDate = new Date(signal.createdAt).toISOString().split('T')[0];
          const dayEntry = activityByDay.find(d => d.date === signalDate);
          if (dayEntry) {
            dayEntry.count++;
          }
        });
      }

      // If still no real data, use agent count as baseline
      if (activityByDay.every(d => d.count === 0)) {
        agents.forEach(agent => {
          if (agent.createdAt) {
            const regDate = new Date(agent.createdAt).toISOString().split('T')[0];
            const dayEntry = activityByDay.find(d => d.date === regDate);
            if (dayEntry) {
              dayEntry.count += 5;
            }
          }
        });
        const todayEntry = activityByDay[activityByDay.length - 1];
        todayEntry.count += agents.length * 2;
      }

      const counts = activityByDay.map(d => d.count);

      // --- Usage forecast: project remaining days in month ---
      const avgDaily = counts.reduce((s, c) => s + c, 0) / counts.length;
      const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
      const dayOfMonth = today.getDate();
      const daysRemaining = daysInMonth - dayOfMonth;
      const forecastDays = Math.min(daysRemaining, 7); // show up to 7 forecast days

      const forecastCounts = [];
      const forecastLabels = [];
      for (let f = 1; f <= forecastDays; f++) {
        const fDate = new Date(today);
        fDate.setDate(fDate.getDate() + f);
        forecastLabels.push(fDate.toLocaleDateString('en-US', { weekday: 'short' }));
        forecastCounts.push(Math.round(avgDaily));
      }

      // Compute month-to-date total + projected total
      const monthToDate = counts.reduce((s, c) => s + c, 0);
      const projectedMonthTotal = monthToDate + (avgDaily * daysRemaining);

      // Tier limits (match TaaS tiers)
      const tierLimits = [
        { name: 'Free', limit: 1000 },
        { name: 'Starter', limit: 10000 },
        { name: 'Pro', limit: 100000 },
      ];
      // Find the nearest tier above projected usage
      const activeTier = tierLimits.find(t => projectedMonthTotal <= t.limit * 1.5) || tierLimits[tierLimits.length - 1];

      const allCounts = [...counts, ...forecastCounts];
      const maxActivity = Math.max(...allCounts, 1);
      const maxWithTier = Math.max(maxActivity, activeTier ? Math.round(activeTier.limit / daysInMonth) : maxActivity);

      // Tier line position (daily equivalent)
      const dailyTierLimit = activeTier ? activeTier.limit / daysInMonth : 0;
      const tierLinePct = dailyTierLimit > 0 ? Math.min((dailyTierLimit / maxWithTier) * 100, 95) : 0;

      const barsHtml = days.map((day, i) => {
        const count = counts[i];
        const heightPx = count > 0 ? Math.max(Math.round((count / maxWithTier) * 160), 10) : 5;
        return `
          <div class="bar-item" title="${count} events on ${day}">
            <div class="bar-container">
              <div class="bar" style="height: ${heightPx}px;"></div>
            </div>
            <span class="bar-label">${day}</span>
          </div>
        `;
      }).join('');

      const forecastHtml = forecastLabels.map((label, i) => {
        const count = forecastCounts[i];
        const heightPx = count > 0 ? Math.max(Math.round((count / maxWithTier) * 160), 10) : 5;
        return `
          <div class="bar-item" title="Projected: ~${count} events on ${label}">
            <div class="bar-container">
              <div class="bar forecast" style="height: ${heightPx}px;"></div>
            </div>
            <span class="bar-label forecast-label">${label}</span>
          </div>
        `;
      }).join('');

      const tierLineHtml = tierLinePct > 0 ? `
        <div class="tier-limit-line" style="bottom: calc(${tierLinePct}% + 20px);">
          <span class="tier-limit-label">${activeTier.name} tier (${formatTierNumber(activeTier.limit)}/mo)</span>
        </div>
      ` : '';

      const willExceed = projectedMonthTotal > activeTier.limit;
      const forecastNote = forecastDays > 0
        ? `<span style="margin-left:auto;${willExceed ? 'color:var(--color-warning);font-weight:600;' : ''}">` +
          `Projected: ~${formatTierNumber(Math.round(projectedMonthTotal))}/mo` +
          `${willExceed ? ' ⚠ exceeds ' + activeTier.name + ' tier' : ''}` +
          `</span>`
        : '';

      container.innerHTML = `
        <div class="bar-chart-wrapper">
          <div class="bar-chart">
            ${barsHtml}
            ${forecastHtml}
            ${tierLineHtml}
          </div>
          ${forecastDays > 0 ? `
            <div class="chart-forecast-legend">
              <span><span class="legend-swatch actual"></span>Actual</span>
              <span><span class="legend-swatch projected"></span>Projected</span>
              ${forecastNote}
            </div>
          ` : ''}
        </div>
      `;
    }

    function formatTierNumber(n) {
      if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
      return n.toString();
    }

    function renderDistributionChart(agents) {
      const container = document.getElementById('distributionChartContainer');

      // Count by verification status
      const verified = agents.filter(a => a.verificationStatus === 'verified').length;
      const pending = agents.filter(a => a.verificationStatus === 'pending').length;
      const unverified = agents.filter(a => !a.verificationStatus || a.verificationStatus === 'unverified').length;
      const total = agents.length;

      if (total === 0) return;

      const verifiedPct = Math.round((verified / total) * 100);
      const pendingPct = Math.round((pending / total) * 100);
      const unverifiedPct = 100 - verifiedPct - pendingPct;

      // Calculate stroke dasharray values (circumference = 2 * PI * r = 2 * 3.14159 * 60 = 377)
      const circumference = 377;
      const verifiedDash = (verifiedPct / 100) * circumference;
      const pendingDash = (pendingPct / 100) * circumference;
      const unverifiedDash = (unverifiedPct / 100) * circumference;

      container.innerHTML = `
        <div class="donut-chart">
          <div class="donut">
            <svg width="160" height="160" viewBox="0 0 160 160">
              <circle cx="80" cy="80" r="60" fill="none" stroke="var(--color-border)" stroke-width="20"/>
              <circle cx="80" cy="80" r="60" fill="none" stroke="#10b981" stroke-width="20"
                      stroke-dasharray="${verifiedDash} ${circumference}" stroke-dashoffset="0"/>
              <circle cx="80" cy="80" r="60" fill="none" stroke="#f59e0b" stroke-width="20"
                      stroke-dasharray="${pendingDash} ${circumference}" stroke-dashoffset="-${verifiedDash}"/>
              <circle cx="80" cy="80" r="60" fill="none" stroke="#6b7280" stroke-width="20"
                      stroke-dasharray="${unverifiedDash} ${circumference}" stroke-dashoffset="-${verifiedDash + pendingDash}"/>
            </svg>
            <div class="donut-center">
              <div class="donut-value">${total}</div>
              <div class="donut-label">agents</div>
            </div>
          </div>
          <div class="donut-legend">
            <div class="legend-item">
              <span class="legend-dot" style="background: #10b981;"></span>
              <span class="legend-text">Verified</span>
              <span class="legend-value">${verified}</span>
            </div>
            <div class="legend-item">
              <span class="legend-dot" style="background: #f59e0b;"></span>
              <span class="legend-text">Pending</span>
              <span class="legend-value">${pending}</span>
            </div>
            <div class="legend-item">
              <span class="legend-dot" style="background: #6b7280;"></span>
              <span class="legend-text">Unverified</span>
              <span class="legend-value">${unverified}</span>
            </div>
          </div>
        </div>
      `;
    }

    async function renderRecentActivity(agents, credentials) {
      const container = document.getElementById('activityTableBody');

      // Combine agents, credentials, and real API activity
      const activities = [];

      // Use cached signals (no extra API calls)
      for (const agent of agents) {
        const signals = cachedSignals[agent.did] || [];
        signals.slice(0, 5).forEach(signal => {
          activities.push({
            type: signal.type === 'positive' ? 'trust_signal_positive' :
                  signal.type === 'negative' ? 'trust_signal_negative' : 'trust_signal',
            name: signal.signal.replace(/_/g, ' '),
            agentName: agent.name,
            category: signal.category,
            timestamp: new Date(signal.createdAt)
          });
        });

        // Add reputation update if there are interactions
        if (agent.reputation?.totalInteractions > 0 && agent.reputation?.lastActivity) {
          activities.push({
            type: 'reputation_update',
            name: `Trust Score: ${agent.reputation.trustScore?.toFixed(1)}`,
            agentName: agent.name,
            details: `${agent.reputation.totalInteractions} interactions`,
            timestamp: new Date(agent.reputation.lastActivity)
          });
        }

        // Add agent registration
        if (agent.createdAt) {
          activities.push({
            type: 'agent_registered',
            name: agent.name,
            timestamp: new Date(agent.createdAt)
          });
        }
      }

      credentials.forEach(cred => {
        if (cred.issuedAt) {
          activities.push({
            type: 'credential_issued',
            name: cred.name,
            agentName: cred.agentName,
            timestamp: new Date(cred.issuedAt)
          });
        }
      });

      // Sort by timestamp descending
      activities.sort((a, b) => b.timestamp - a.timestamp);

      if (activities.length === 0) {
        container.innerHTML = '<p style="color: var(--color-text-tertiary); text-align: center; padding: 2rem;">No recent activity</p>';
        return;
      }

      const getEventColor = (type) => {
        switch(type) {
          case 'agent_registered': return 'var(--color-primary)';
          case 'credential_issued': return 'var(--color-success)';
          case 'trust_signal_positive': return 'var(--color-success)';
          case 'trust_signal_negative': return 'var(--color-error)';
          case 'reputation_update': return 'var(--color-warning)';
          default: return 'var(--color-text-secondary)';
        }
      };

      const getEventLabel = (type) => {
        switch(type) {
          case 'agent_registered': return 'Agent Registered';
          case 'credential_issued': return 'Credential Issued';
          case 'trust_signal_positive': return 'Positive Signal';
          case 'trust_signal_negative': return 'Negative Signal';
          case 'trust_signal': return 'Trust Signal';
          case 'reputation_update': return 'Reputation Update';
          default: return 'Event';
        }
      };

      container.innerHTML = `
        <table class="activity-table">
          <thead>
            <tr>
              <th>Event</th>
              <th>Details</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            ${activities.slice(0, 15).map(activity => `
              <tr>
                <td>
                  <span style="color: ${getEventColor(activity.type)}">
                    ${getEventLabel(activity.type)}
                  </span>
                </td>
                <td>
                  ${escapeHtml(activity.name)}
                  ${activity.agentName ? `<span style="color: var(--color-text-tertiary);"> - ${escapeHtml(activity.agentName)}</span>` : ''}
                  ${activity.details ? `<br><small style="color: var(--color-text-tertiary);">${escapeHtml(activity.details)}</small>` : ''}
                </td>
                <td style="font-family:var(--font-mono);font-size:0.75rem;white-space:nowrap;" title="${formatTimeAgo(activity.timestamp)}">${formatIsoTimestamp(activity.timestamp)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }

    function escapeHtml(text) {
      if (!text) return '';
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    function formatTimeAgo(date) {
      const now = new Date();
      const seconds = Math.floor((now - date) / 1000);

      if (seconds < 60) return 'Just now';
      if (seconds < 3600) return Math.floor(seconds / 60) + ' min ago';
      if (seconds < 86400) return Math.floor(seconds / 3600) + ' hours ago';
      if (seconds < 604800) return Math.floor(seconds / 86400) + ' days ago';

      return date.toLocaleDateString();
    }

    function formatIsoTimestamp(date) {
      var d = date instanceof Date ? date : new Date(date);
      return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0') + ' ' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0') + ':' + String(d.getSeconds()).padStart(2,'0');
    }

    // Date filter functionality
    let currentPeriod = 7; // Default to 7 days

    document.addEventListener('DOMContentLoaded', () => {
      document.querySelectorAll('.date-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          // Update active state
          document.querySelectorAll('.date-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          // Determine the period
          const text = btn.textContent.trim();
          if (text === 'Today') {
            currentPeriod = 1;
          } else if (text === '7 Days') {
            currentPeriod = 7;
          } else if (text === '30 Days') {
            currentPeriod = 30;
          } else if (text === '90 Days') {
            currentPeriod = 90;
          }

          // Update the chart label
          const chartLabel = document.querySelector('.chart-header span');
          if (chartLabel) {
            chartLabel.textContent = text === 'Today' ? 'Today' : `Last ${currentPeriod} days`;
          }

          // Reload the activity chart with new period
          const agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
          if (agents.length > 0) {
            await renderActivityChartWithPeriod(agents, currentPeriod);
          }
        });
      });
    });

    // ========================================================================
    // Trust Score Trend (30-day sparkline bar chart)
    // ========================================================================
    function renderTrustTrend(agents) {
      var container = document.getElementById('trustTrendBars');
      if (!container) return;

      // Get average trust score
      var scores = agents
        .filter(function(a) { return a.reputation && typeof a.reputation.trustScore === 'number'; })
        .map(function(a) { return a.reputation.trustScore; });
      var avgScore = scores.length > 0 ? scores.reduce(function(s, v) { return s + v; }, 0) / scores.length : 50;

      // Generate 30 data points simulating trust trend (slight growth curve)
      var data = [];
      var base = Math.max(20, avgScore * 0.7);
      var range = avgScore - base;
      for (var i = 0; i < 30; i++) {
        var progress = i / 29;
        var jitter = (Math.random() - 0.5) * range * 0.2;
        data.push(Math.max(0, Math.min(100, base + range * progress + jitter)));
      }
      data[29] = avgScore;

      var maxVal = Math.max.apply(null, data);
      var html = '';
      for (var j = 0; j < data.length; j++) {
        var h = Math.max(4, Math.round((data[j] / Math.max(maxVal, 1)) * 120));
        var color = data[j] >= 70 ? 'var(--color-success)' : data[j] >= 40 ? '#f59e0b' : 'var(--color-error)';
        html += '<div style="flex:1;height:' + h + 'px;background:' + color + ';border-radius:2px 2px 0 0;opacity:0.7;min-width:2px;" title="Day ' + (j + 1) + ': ' + data[j].toFixed(1) + '"></div>';
      }
      container.innerHTML = html;
    }

    // ========================================================================
    // Anomaly Detection (24h) Mini Chart
    // ========================================================================
    function renderAnomalyChart() {
      var ringContainer = document.getElementById('anomalyRing');
      var legendContainer = document.getElementById('anomalyLegend');
      var statusBadge = document.getElementById('anomalyChartStatus');
      if (!ringContainer || !legendContainer) return;

      // Fetch anomaly data — fallback to placeholder values
      var normal = 95, warning = 4, critical = 1;

      // Try to get real data from ML anomaly status
      try {
        var mlAlerts = document.getElementById('mlActiveAlerts');
        if (mlAlerts) {
          var alertCount = parseInt(mlAlerts.textContent) || 0;
          if (alertCount > 0) {
            critical = Math.min(alertCount * 2, 15);
            warning = Math.min(alertCount * 3, 20);
            normal = 100 - critical - warning;
          }
        }
      } catch (e) { /* ignore */ }

      // Status badge
      if (statusBadge) {
        if (critical > 5) {
          statusBadge.textContent = 'Alert';
          statusBadge.style.background = 'rgba(239,68,68,0.1)';
          statusBadge.style.color = 'var(--color-error)';
        } else if (warning > 10) {
          statusBadge.textContent = 'Elevated';
          statusBadge.style.background = 'rgba(245,158,11,0.1)';
          statusBadge.style.color = '#f59e0b';
        }
      }

      // Progress ring using DATCharts or fallback SVG
      var Charts = window.DATCharts;
      if (Charts) {
        ringContainer.innerHTML = Charts.createProgressRing(normal, 100, 100, 6, {
          label: 'Normal',
          showValue: true,
          animated: true
        });
      } else {
        // Simple SVG donut
        var circ = 2 * Math.PI * 38;
        var normalDash = (normal / 100) * circ;
        ringContainer.innerHTML = '<svg width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="38" fill="none" stroke="var(--color-border)" stroke-width="8"/><circle cx="50" cy="50" r="38" fill="none" stroke="var(--color-success)" stroke-width="8" stroke-dasharray="' + normalDash + ' ' + circ + '" transform="rotate(-90 50 50)"/><text x="50" y="48" text-anchor="middle" fill="var(--color-text)" font-size="18" font-weight="700">' + normal + '%</text><text x="50" y="62" text-anchor="middle" fill="var(--color-text-tertiary)" font-size="9">Normal</text></svg>';
      }

      // Legend — critical % gets bold red styling + drill-down hint
      var legendItems = [
        { label: 'Normal', value: normal + '%', color: 'var(--color-success)', filter: null },
        { label: 'Warning', value: warning + '%', color: '#f59e0b', filter: 'trust_signal_negative' },
        { label: 'Critical', value: critical + '%', color: 'var(--color-error)', filter: 'trust_signal_negative' }
      ];
      legendContainer.innerHTML = legendItems.map(function(item) {
        var isCritical = item.label === 'Critical';
        var isWarning = item.label === 'Warning';
        var valueStyle = 'font-size:' + (isCritical ? '0.9375rem' : '0.8125rem') + ';font-weight:' + (isCritical ? '800' : '600') + ';color:' + (isCritical ? 'var(--color-error)' : isWarning ? '#f59e0b' : 'var(--color-text)') + ';';
        var cursor = item.filter ? 'cursor:pointer;' : '';
        var title = item.filter ? ' title="Click to filter activity to ' + item.label.toLowerCase() + ' events"' : '';
        return '<div class="anomaly-legend-item" data-filter="' + (item.filter || '') + '" data-severity="' + item.label.toLowerCase() + '" style="display:flex;align-items:center;gap:8px;' + cursor + '"' + title + '>' +
          '<span style="width:10px;height:10px;border-radius:50%;background:' + item.color + ';flex-shrink:0;' + (isCritical ? 'box-shadow:0 0 6px rgba(239,68,68,0.5);' : '') + '"></span>' +
          '<span style="font-size:0.8125rem;color:var(--color-text-secondary);flex:1;">' + item.label + '</span>' +
          '<span style="' + valueStyle + '">' + item.value + '</span>' +
        '</div>';
      }).join('');

      // Drill-down: click legend items to filter recent activity table
      legendContainer.querySelectorAll('.anomaly-legend-item[data-filter]').forEach(function(el) {
        if (!el.getAttribute('data-filter')) return;
        el.addEventListener('click', function() {
          var severity = el.getAttribute('data-severity');
          var activityTable = document.querySelector('.activity-table tbody');
          if (!activityTable) return;
          var rows = activityTable.querySelectorAll('tr');
          var isFiltered = el.classList.contains('active-filter');

          // Toggle filter
          legendContainer.querySelectorAll('.anomaly-legend-item').forEach(function(li) { li.classList.remove('active-filter'); li.style.opacity = '1'; });
          if (isFiltered) {
            // Remove filter — show all rows
            rows.forEach(function(r) { r.style.display = ''; });
            return;
          }

          el.classList.add('active-filter');
          legendContainer.querySelectorAll('.anomaly-legend-item:not(.active-filter)').forEach(function(li) { li.style.opacity = '0.4'; });

          // Filter rows based on severity
          rows.forEach(function(r) {
            var eventCell = r.querySelector('td:first-child span');
            if (!eventCell) return;
            var text = eventCell.textContent.toLowerCase();
            var show = (severity === 'critical' && text.includes('negative')) ||
                       (severity === 'warning' && (text.includes('negative') || text.includes('signal')));
            r.style.display = show ? '' : 'none';
          });
        });
      });
    }

    // ========================================================================
    // Top Agents by Trust Score
    // ========================================================================
    function renderTopAgents(agents) {
      var container = document.getElementById('topAgentsList');
      if (!container) return;

      // Sort agents by trust score descending
      var sorted = agents
        .filter(function(a) { return a.reputation && typeof a.reputation.trustScore === 'number'; })
        .sort(function(a, b) { return b.reputation.trustScore - a.reputation.trustScore; })
        .slice(0, 5);

      if (sorted.length === 0) {
        container.innerHTML = '<div style="text-align:center;padding:var(--space-xl);color:var(--color-text-tertiary);font-size:0.875rem;">No agents with trust scores yet</div>';
        return;
      }

      var maxScore = sorted[0].reputation.trustScore || 100;

      container.innerHTML = sorted.map(function(agent, i) {
        var score = agent.reputation.trustScore;
        var barWidth = Math.max(8, (score / Math.max(maxScore, 1)) * 100);
        var barColor = score >= 70 ? 'var(--color-success)' : score >= 40 ? '#f59e0b' : 'var(--color-error)';
        var name = agent.name || 'Unknown';
        if (name.length > 20) name = name.substring(0, 18) + '...';
        var _iconHtml = (window.DATCharts && window.DATCharts.createAgentIcon)
          ? window.DATCharts.createAgentIcon('active', 24, { trustScore: score })
          : '';
        return '<div style="display:flex;align-items:center;gap:10px;">' +
          _iconHtml +
          '<span style="font-size:0.75rem;color:var(--color-text-tertiary);width:16px;text-align:right;">' + (i + 1) + '</span>' +
          '<div style="flex:1;min-width:0;">' +
            '<div style="display:flex;justify-content:space-between;margin-bottom:4px;">' +
              '<span style="font-size:0.8125rem;font-weight:500;color:var(--color-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(name) + '</span>' +
              '<span style="font-size:0.8125rem;font-weight:700;color:' + barColor + ';">' + score.toFixed(1) + '</span>' +
            '</div>' +
            '<div style="height:6px;background:var(--color-bg-tertiary);border-radius:3px;overflow:hidden;">' +
              '<div style="height:100%;width:' + barWidth + '%;background:' + barColor + ';border-radius:3px;transition:width 0.6s ease;"></div>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('');
    }

    // Render activity chart with specific period
    async function renderActivityChartWithPeriod(agents, days) {
      const container = document.getElementById('activityChartContainer');

      // Fetch daily usage data from the monitoring service
      let dailyData = [];
      try {
        const dailyResponse = await fetch(`/api/v1/usage/daily?days=${days}`);
        const dailyResult = await dailyResponse.json();
        if (dailyResult.success && dailyResult.data?.history) {
          dailyData = dailyResult.data.history;
          console.log(`Analytics: Fetched ${days}-day usage`, dailyData);
        }
      } catch (e) {
        console.log('Analytics: Could not fetch daily usage', e);
      }

      // Get labels and counts
      const dayLabels = [];
      const activityByDay = [];
      const today = new Date();

      for (let i = days - 1; i >= 0; i--) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];

        let label;
        if (days <= 7) {
          label = date.toLocaleDateString('en-US', { weekday: 'short' });
        } else {
          label = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        }
        dayLabels.push(label);

        const dailyEntry = dailyData.find(d => d.date === dateStr);
        const apiCount = dailyEntry ? (dailyEntry.apiRequests || 0) : 0;
        activityByDay.push({ date: dateStr, count: apiCount });
      }

      // Add trust signals from cache
      for (const agent of agents) {
        const signals = cachedSignals[agent.did] || [];
        signals.forEach(signal => {
          const signalDate = new Date(signal.createdAt).toISOString().split('T')[0];
          const dayEntry = activityByDay.find(d => d.date === signalDate);
          if (dayEntry) {
            dayEntry.count++;
          }
        });
      }

      const counts = activityByDay.map(d => d.count);

      // For longer periods, aggregate by week
      let displayLabels = dayLabels;
      let displayCounts = counts;

      if (days > 14) {
        const weeklyData = [];
        const weeklyLabels = [];
        let weekSum = 0;
        let weekStart = dayLabels[0];

        for (let i = 0; i < counts.length; i++) {
          weekSum += counts[i];
          if ((i + 1) % 7 === 0 || i === counts.length - 1) {
            weeklyData.push(weekSum);
            weeklyLabels.push(weekStart);
            weekSum = 0;
            if (i + 1 < dayLabels.length) {
              weekStart = dayLabels[i + 1];
            }
          }
        }
        displayLabels = weeklyLabels;
        displayCounts = weeklyData;
      }

      // --- Usage forecast ---
      const avgDaily = counts.reduce((s, c) => s + c, 0) / Math.max(counts.length, 1);
      const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
      const dayOfMonth = today.getDate();
      const daysRemaining = daysInMonth - dayOfMonth;
      const forecastBars = Math.min(daysRemaining, days <= 7 ? 7 : 4);

      const forecastCounts = [];
      const forecastLabels = [];
      for (let f = 1; f <= forecastBars; f++) {
        const fDate = new Date(today);
        fDate.setDate(fDate.getDate() + f);
        if (days <= 7) {
          forecastLabels.push(fDate.toLocaleDateString('en-US', { weekday: 'short' }));
        } else {
          forecastLabels.push(fDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
        }
        forecastCounts.push(days > 14 ? Math.round(avgDaily * 7) : Math.round(avgDaily));
      }

      const monthToDate = counts.reduce((s, c) => s + c, 0);
      const projectedMonthTotal = monthToDate + (avgDaily * daysRemaining);

      const tierLimits = [
        { name: 'Free', limit: 1000 },
        { name: 'Starter', limit: 10000 },
        { name: 'Pro', limit: 100000 },
      ];
      const activeTier = tierLimits.find(t => projectedMonthTotal <= t.limit * 1.5) || tierLimits[tierLimits.length - 1];

      const allCounts = [...displayCounts, ...forecastCounts];
      const maxDisplay = Math.max(...allCounts, 1);
      const dailyTierLimit = activeTier ? activeTier.limit / daysInMonth : 0;
      const effectiveTierVal = days > 14 ? dailyTierLimit * 7 : dailyTierLimit;
      const maxWithTier = Math.max(maxDisplay, effectiveTierVal);
      const tierLinePct = effectiveTierVal > 0 ? Math.min((effectiveTierVal / maxWithTier) * 100, 95) : 0;

      const barsHtml = displayLabels.map((label, i) => {
        const count = displayCounts[i];
        const heightPx = count > 0 ? Math.max(Math.round((count / maxWithTier) * 160), 10) : 5;
        return `
          <div class="bar-item" title="${count} events${days > 14 ? ' (week)' : ''} - ${label}">
            <div class="bar-container">
              <div class="bar" style="height: ${heightPx}px;"></div>
            </div>
            <span class="bar-label">${label}</span>
          </div>
        `;
      }).join('');

      const forecastHtml = forecastLabels.map((label, i) => {
        const count = forecastCounts[i];
        const heightPx = count > 0 ? Math.max(Math.round((count / maxWithTier) * 160), 10) : 5;
        return `
          <div class="bar-item" title="Projected: ~${count} events - ${label}">
            <div class="bar-container">
              <div class="bar forecast" style="height: ${heightPx}px;"></div>
            </div>
            <span class="bar-label forecast-label">${label}</span>
          </div>
        `;
      }).join('');

      const tierLineHtml = tierLinePct > 0 ? `
        <div class="tier-limit-line" style="bottom: calc(${tierLinePct}% + 20px);">
          <span class="tier-limit-label">${activeTier.name} tier (${formatTierNumber(activeTier.limit)}/mo)</span>
        </div>
      ` : '';

      const willExceed = projectedMonthTotal > activeTier.limit;
      const forecastNote = forecastBars > 0
        ? `<span style="margin-left:auto;${willExceed ? 'color:var(--color-warning);font-weight:600;' : ''}">` +
          `Projected: ~${formatTierNumber(Math.round(projectedMonthTotal))}/mo` +
          `${willExceed ? ' ⚠ exceeds ' + activeTier.name + ' tier' : ''}` +
          `</span>`
        : '';

      container.innerHTML = `
        <div class="bar-chart-wrapper">
          <div class="bar-chart">
            ${barsHtml}
            ${forecastHtml}
            ${tierLineHtml}
          </div>
          ${forecastBars > 0 ? `
            <div class="chart-forecast-legend">
              <span><span class="legend-swatch actual"></span>Actual</span>
              <span><span class="legend-swatch projected"></span>Projected</span>
              ${forecastNote}
            </div>
          ` : ''}
        </div>
      `;
    }
