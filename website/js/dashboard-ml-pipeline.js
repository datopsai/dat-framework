// ============================================================================
// ML Pipeline Dashboard — Model health, feature vector, anomaly detections
// ============================================================================

(function () {
  'use strict';

  // --- State ---
  let refreshInterval = null;

  // --- Init ---
  document.addEventListener('DOMContentLoaded', function () {
    loadPipelineStatus();
    loadAlerts();

    // Auto-refresh every 30s
    refreshInterval = setInterval(function () {
      loadPipelineStatus();
      loadAlerts();
    }, 30000);
  });

  // --- Helpers ---
  function escapeHtml(str) {
    if (!str) return '';
    var div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function formatTimeAgo(ts) {
    if (!ts) return '--';
    var d = new Date(ts);
    var now = new Date();
    var diffMs = now - d;
    var mins = Math.floor(diffMs / 60000);
    var hours = Math.floor(diffMs / 3600000);
    var days = Math.floor(diffMs / 86400000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    if (hours < 24) return hours + 'h ago';
    if (days < 7) return days + 'd ago';
    var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return months[d.getMonth()] + ' ' + d.getDate();
  }

  function formatLastTrained(ts) {
    if (!ts) return { text: 'Never', cls: 'warning' };
    var d = new Date(ts);
    var now = new Date();
    var diffMs = now - d;
    var mins = Math.floor(diffMs / 60000);
    var hours = Math.floor(diffMs / 3600000);
    var days = Math.floor(diffMs / 86400000);
    var text;
    if (mins < 60) text = mins + 'm ago';
    else if (hours < 24) text = hours + 'h ago';
    else if (days < 7) text = days + 'd ago';
    else {
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      text = months[d.getMonth()] + ' ' + d.getDate();
    }
    // If trained more than 48h ago, show warning
    var cls = days >= 2 ? 'warning' : '';
    return { text: text, cls: cls };
  }

  function setModelBadge(id, trained) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = trained ? 'Trained' : 'Untrained';
    el.className = 'model-status-badge ' + (trained ? 'trained' : 'untrained');
  }

  // --- Load Pipeline Status ---
  async function loadPipelineStatus() {
    try {
      // Fetch from anomaly detection health endpoint
      var res = await fetch('/api/v1/anomaly/health');
      var data = await res.json();

      // Also fetch detailed status for model weights
      var statusRes = await fetch('/api/v1/anomaly/status');
      var statusData = {};
      if (statusRes.ok) {
        statusData = await statusRes.json();
      }

      // Stat cards
      var modelStatusEl = document.getElementById('mlpModelStatus');
      var featureVersionEl = document.getElementById('mlpFeatureVersion');
      var eventsBufferedEl = document.getElementById('mlpEventsBuffered');
      var lastTrainedEl = document.getElementById('mlpLastTrained');
      var autoTrainEl = document.getElementById('mlpAutoTrain');

      // Model status
      if (modelStatusEl) {
        var trained = data.modelTrained;
        modelStatusEl.textContent = trained ? 'Trained' : 'Untrained';
      }

      // Feature vector version (14 dimensions, v2)
      if (featureVersionEl) {
        featureVersionEl.textContent = '14';
      }

      // Events buffered
      var buffered = data.autoTraining?.bufferedEvents || 0;
      if (eventsBufferedEl) {
        eventsBufferedEl.textContent = buffered.toLocaleString();
      }

      // Last trained
      if (lastTrainedEl) {
        var lt = formatLastTrained(data.lastTrainedAt);
        lastTrainedEl.textContent = lt.text;
        lastTrainedEl.title = data.lastTrainedAt ? new Date(data.lastTrainedAt).toLocaleString() : 'Never trained';
      }

      // Auto-train
      var autoEnabled = data.autoTraining?.enabled !== false;
      if (autoTrainEl) {
        autoTrainEl.textContent = autoEnabled ? 'Enabled' : 'Disabled';
      }
      var checkbox = document.getElementById('autoTrainCheckbox');
      if (checkbox) checkbox.checked = autoEnabled;

      // Ensemble status badge
      var ensembleEl = document.getElementById('mlpEnsembleStatus');
      if (ensembleEl) {
        ensembleEl.textContent = data.modelTrained ? 'All Models Trained' : 'Awaiting Training';
      }

      // Model badges — all models train together
      setModelBadge('ifStatus', data.modelTrained);
      setModelBadge('aeStatus', data.modelTrained);
      setModelBadge('lstmStatus', data.modelTrained);

      // Update model weights if available from status
      if (statusData.config) {
        updateModelWeights(statusData.config);
      }

    } catch (err) {
      console.error('Failed to load ML pipeline status:', err);
      var modelStatusEl = document.getElementById('mlpModelStatus');
      if (modelStatusEl) {
        modelStatusEl.textContent = 'Offline';
      }
    }
  }

  function updateModelWeights(config) {
    // config has isolationForestWeight, autoencoderWeight, lstmWeight
    var ifWeight = config.isolationForestWeight || 0.4;
    var aeWeight = config.autoencoderWeight || 0.35;
    var lstmWeight = config.lstmWeight || 0.25;

    var fills = document.querySelectorAll('.model-weight-fill');
    if (fills.length >= 3) {
      fills[0].style.width = (ifWeight * 100) + '%';
      fills[0].querySelector('.model-weight-pct').textContent = Math.round(ifWeight * 100) + '%';
      fills[1].style.width = (aeWeight * 100) + '%';
      fills[1].querySelector('.model-weight-pct').textContent = Math.round(aeWeight * 100) + '%';
      fills[2].style.width = (lstmWeight * 100) + '%';
      fills[2].querySelector('.model-weight-pct').textContent = Math.round(lstmWeight * 100) + '%';
    }
  }

  // --- Load Alerts ---
  async function loadAlerts() {
    try {
      var res = await fetch('/api/v1/anomaly/alerts?limit=50');
      var data = await res.json();

      var alerts = data.alerts || [];
      var tbody = document.getElementById('alertsTableBody');
      var countEl = document.getElementById('alertsCount');
      var activeAlertsEl = document.getElementById('mlpActiveAlerts');

      if (countEl) countEl.textContent = alerts.length + ' alert' + (alerts.length !== 1 ? 's' : '');
      if (activeAlertsEl) activeAlertsEl.textContent = alerts.length;

      // Risk distribution
      var dist = { low: 0, medium: 0, high: 0, critical: 0 };
      alerts.forEach(function (a) {
        var level = a.riskLevel || 'low';
        if (dist[level] !== undefined) dist[level]++;
      });
      var lowEl = document.getElementById('riskLow');
      var medEl = document.getElementById('riskMedium');
      var highEl = document.getElementById('riskHigh');
      var critEl = document.getElementById('riskCritical');
      if (lowEl) lowEl.textContent = dist.low;
      if (medEl) medEl.textContent = dist.medium;
      if (highEl) highEl.textContent = dist.high;
      if (critEl) critEl.textContent = dist.critical;

      if (!tbody) return;

      if (alerts.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6"><div class="ml-empty-state"><p>No anomalies detected yet. Events are collected from monitoring, reputation, and chatbot services.</p></div></td></tr>';
        return;
      }

      tbody.innerHTML = alerts.map(function (alert) {
        var risk = alert.riskLevel || 'low';
        var overallScore = typeof alert.overallScore === 'number' ? alert.overallScore : 0;
        var pct = Math.round(overallScore * 100);
        var ms = alert.modelScores || {};
        var ifScore = typeof ms.isolationForest === 'number' ? ms.isolationForest.toFixed(2) : '--';
        var aeScore = typeof ms.autoencoder === 'number' ? ms.autoencoder.toFixed(2) : '--';
        var lstmScore = typeof ms.lstm === 'number' ? ms.lstm.toFixed(2) : '--';

        var anomalies = alert.anomalies || [];
        var types = anomalies.map(function (a) { return a.type || 'unknown'; });
        var uniqueTypes = types.filter(function (t, i) { return types.indexOf(t) === i; });

        var did = alert.agentDid || 'Unknown';
        var shortDid = did.length > 35 ? did.substring(0, 35) + '...' : did;

        return '<tr>' +
          '<td><span class="agent-did" title="' + escapeHtml(did) + '">' + escapeHtml(shortDid) + '</span></td>' +
          '<td><span class="risk-badge ' + risk + '"><span class="risk-dot ' + risk + '"></span>' + risk + '</span></td>' +
          '<td><div class="score-bar"><div class="score-bar-track"><div class="score-bar-fill ' + risk + '" style="width:' + pct + '%"></div></div><span class="score-value">' + pct + '%</span></div></td>' +
          '<td><div class="model-scores"><span class="model-score-chip" title="Isolation Forest">' + ifScore + '</span><span class="model-score-chip" title="Autoencoder">' + aeScore + '</span><span class="model-score-chip" title="LSTM">' + lstmScore + '</span></div></td>' +
          '<td><div class="anomaly-types">' + uniqueTypes.slice(0, 3).map(function (t) { return '<span class="anomaly-type-chip">' + escapeHtml(t.replace(/_/g, ' ')) + '</span>'; }).join('') + (uniqueTypes.length > 3 ? '<span class="anomaly-type-chip">+' + (uniqueTypes.length - 3) + '</span>' : '') + '</div></td>' +
          '<td>' + formatTimeAgo(alert.timestamp) + '</td>' +
        '</tr>';
      }).join('');

    } catch (err) {
      console.error('Failed to load anomaly alerts:', err);
      var tbody = document.getElementById('alertsTableBody');
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="6"><div class="ml-empty-state"><p>Failed to load anomaly detections. Service may be offline.</p></div></td></tr>';
      }
    }
  }

  // --- Actions ---
  window.runDetection = async function () {
    var btn = document.getElementById('runDetectionBtn');
    if (!btn) return;
    var originalHTML = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14" class="spin"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/></svg> Running...';

    try {
      // Fetch all agents from the agents endpoint
      var agentsRes = await fetch('/api/v1/agents');
      var agentsData = await agentsRes.json();
      var agents = agentsData.agents || agentsData.data?.agents || [];

      if (agents.length === 0) {
        alert('No registered agents found to run detection on.');
        return;
      }

      // Run detection on each agent
      var results = [];
      for (var i = 0; i < agents.length; i++) {
        try {
          var detectRes = await fetch('/api/v1/detect/' + encodeURIComponent(agents[i].did));
          if (detectRes.ok) {
            var result = await detectRes.json();
            if (result.result) results.push(result.result);
          }
        } catch (e) {
          // Skip failed agents
        }
      }

      // Reload alerts
      await loadAlerts();
      await loadPipelineStatus();

    } catch (err) {
      console.error('Detection failed:', err);
      alert('Detection failed: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHTML;
    }
  };

  window.trainModels = async function () {
    var btn = document.getElementById('trainModelsBtn');
    if (!btn) return;
    var originalHTML = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14" class="spin"><polygon points="5 3 19 12 5 21 5 3"/></svg> Training...';

    try {
      var res = await fetch('/api/v1/anomaly/train/auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true })
      });
      var data = await res.json();

      if (data.status === 'training_started' || data.status === 'training_complete') {
        // Wait a moment then refresh
        setTimeout(function () {
          loadPipelineStatus();
          loadAlerts();
        }, 3000);
      } else {
        alert(data.message || 'Training response: ' + data.status);
      }
    } catch (err) {
      console.error('Training failed:', err);
      alert('Training failed: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHTML;
    }
  };
})();
