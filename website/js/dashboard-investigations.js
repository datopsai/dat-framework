    // Investigations Page Logic — Admin Console
    // Covers: Investigations, Disputes, Signals, Badges
    let adminSecret = null;
    let isSessionAdmin = false;
    let investigationsState = {
      agents: [],
      disputes: [],
      loading: false
    };

    // ========================================================================
    // INITIALIZATION
    // ========================================================================

    function initInvestigationsPage() {
      // Check if user has admin role via session (no secret needed)
      var userData = null;
      try { userData = JSON.parse(localStorage.getItem('dat_user') || 'null'); } catch(e) {}

      if (userData && userData.role === 'admin') {
        isSessionAdmin = true;
        // Hide auth section immediately to prevent flash
        var authSection = document.getElementById('authSection');
        if (authSection) authSection.style.display = 'none';
        autoAuthenticateAdmin();
      } else {
        var stored = sessionStorage.getItem('dat_admin_secret');
        if (stored) {
          adminSecret = stored;
          showAuthenticatedState();
          loadInvestigations();
          loadDisputes();
        }
      }

      // Auth button (fallback for non-admin or manual secret entry)
      var authBtn = document.getElementById('authBtn');
      if (authBtn) {
        authBtn.addEventListener('click', function() {
          var input = document.getElementById('adminSecretInput');
          if (input && input.value.trim()) {
            authenticateAdmin(input.value.trim());
          }
        });
      }

      // Enter key on auth input
      var authInput = document.getElementById('adminSecretInput');
      if (authInput) {
        authInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (authInput.value.trim()) authenticateAdmin(authInput.value.trim());
          }
        });
      }

      // Tab switching
      document.querySelectorAll('.admin-tab').forEach(function(tab) {
        tab.addEventListener('click', function() {
          var tabName = tab.dataset.tab;
          switchTab(tabName);
        });
      });

      // Event delegation for investigation action buttons
      var tableBody = document.querySelector('#tab-investigations .investigations-table tbody');
      if (tableBody) {
        tableBody.addEventListener('click', function(e) {
          var btn = e.target.closest('[data-action]');
          if (!btn) return;
          var action = btn.dataset.action;
          var did = btn.dataset.did;
          if (action === 'open-review' && did) {
            openReviewModal(did);
            return;
          }
          if (action === 'change-state' && did) {
            var select = btn.closest('td').querySelector('.state-change-select');
            if (select && select.value) {
              confirmStateChange(did, select.value);
            }
            return;
          }
        });
      }

      // Custom dropdown: toggle on trigger click, select on option click
      document.addEventListener('click', function(e) {
        // Toggle dropdown
        var trigger = e.target.closest('.cdd-trigger');
        if (trigger) {
          e.stopPropagation();
          var wrap = trigger.closest('.cdd-wrap');
          var wasOpen = wrap.classList.contains('open');
          // Close all open dropdowns first
          document.querySelectorAll('.cdd-wrap.open').forEach(function(w) { w.classList.remove('open'); });
          if (!wasOpen) {
            wrap.classList.add('open');
            // Position the fixed dropdown below the trigger button
            var menu = wrap.querySelector('.cdd-menu');
            if (menu) {
              var rect = trigger.getBoundingClientRect();
              menu.style.top = (rect.bottom + 4) + 'px';
              menu.style.left = (rect.right - menu.offsetWidth) + 'px';
              // Ensure menu doesn't go off-screen left
              var menuRect = menu.getBoundingClientRect();
              if (menuRect.left < 8) menu.style.left = '8px';
            }
          }
          return;
        }
        // Select option
        var opt = e.target.closest('.cdd-option');
        if (opt) {
          var did = opt.dataset.did;
          var val = opt.dataset.value;
          opt.closest('.cdd-wrap').classList.remove('open');
          if (did && val) confirmStateChange(did, val);
          return;
        }
        // Click outside — close all
        document.querySelectorAll('.cdd-wrap.open').forEach(function(w) { w.classList.remove('open'); });
      });

      // Signal search
      var signalSearchBtn = document.getElementById('signalSearchBtn');
      if (signalSearchBtn) {
        signalSearchBtn.addEventListener('click', function() { searchSignals(); });
      }
      var signalInput = document.getElementById('signalAgentInput');
      if (signalInput) {
        signalInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') { e.preventDefault(); searchSignals(); }
        });
      }

      // Signal table action delegation
      var signalsTable = document.getElementById('signalsTable');
      if (signalsTable) {
        signalsTable.addEventListener('click', function(e) {
          var btn = e.target.closest('[data-action="delete-signal"]');
          if (btn) deleteSignal(btn.dataset.id);
        });
      }

      // Badge search
      var badgeSearchBtn = document.getElementById('badgeSearchBtn');
      if (badgeSearchBtn) {
        badgeSearchBtn.addEventListener('click', function() { searchBadges(); });
      }
      var badgeInput = document.getElementById('badgeAgentInput');
      if (badgeInput) {
        badgeInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') { e.preventDefault(); searchBadges(); }
        });
      }

      // Badge table action delegation
      var badgesTable = document.getElementById('badgesTable');
      if (badgesTable) {
        badgesTable.addEventListener('click', function(e) {
          var btn = e.target.closest('[data-action="revoke-badge"]');
          if (btn) revokeBadge(btn.dataset.id, btn.dataset.name);
        });
      }

      // Disputes table action delegation
      var disputesTable = document.getElementById('disputesTable');
      if (disputesTable) {
        disputesTable.addEventListener('click', function(e) {
          var btn = e.target.closest('[data-action]');
          if (!btn) return;
          var action = btn.dataset.action;
          var id = btn.dataset.id;
          if (action === 'resolve-dispute') openDisputeModal(id);
          else if (action === 'review-dispute') setDisputeStatus(id, 'reviewing');
        });
      }

      // Dispute modal
      var closeModal = document.getElementById('closeDisputeModal');
      var cancelBtn = document.getElementById('cancelDisputeBtn');
      var submitBtn = document.getElementById('submitDisputeBtn');
      if (closeModal) closeModal.addEventListener('click', closeDisputeModal);
      if (cancelBtn) cancelBtn.addEventListener('click', closeDisputeModal);
      if (submitBtn) submitBtn.addEventListener('click', submitDisputeResolution);
      var overlay = document.getElementById('disputeModal');
      if (overlay) {
        overlay.addEventListener('click', function(e) {
          if (e.target === overlay) closeDisputeModal();
        });
      }

      // Silent Agents tab — event delegation
      var silentTable = document.getElementById('silentTableBody');
      if (silentTable) {
        silentTable.addEventListener('click', function(e) {
          var btn = e.target.closest('[data-action]');
          if (!btn) return;
          var action = btn.dataset.action;
          var did = btn.dataset.did;
          var tier = btn.dataset.tier;
          var days = btn.dataset.days;
          if (action === 'escalate' && did) escalateSilentAgent(did);
          else if (action === 'dvn-audit' && did) requestSilenceDvnAudit(did, tier, days);
        });
      }
      var silentFilter = document.getElementById('silentTierFilter');
      if (silentFilter) {
        silentFilter.addEventListener('change', function() { loadSilentAgents(); });
      }
      var silentRefresh = document.getElementById('silentRefreshBtn');
      if (silentRefresh) {
        silentRefresh.addEventListener('click', function() { loadSilentAgents(); });
      }
    }

    // ========================================================================
    // TAB SWITCHING
    // ========================================================================

    function switchTab(tabName) {
      document.querySelectorAll('.admin-tab').forEach(function(t) { t.classList.remove('active'); });
      document.querySelectorAll('.tab-panel').forEach(function(p) { p.classList.remove('active'); });

      var tab = document.querySelector('.admin-tab[data-tab="' + tabName + '"]');
      var panel = document.getElementById('tab-' + tabName);
      if (tab) tab.classList.add('active');
      if (panel) panel.classList.add('active');

      // Refresh data when switching to a tab
      if (tabName === 'oracle') loadOracleData();
      if (tabName === 'disputes') loadDisputes();
      if (tabName === 'apikeys') loadApiKeys();
      if (tabName === 'silent') loadSilentAgents();
      if (tabName === 'x402') loadX402Data();
      if (tabName === 'approvals') loadPendingUsers();
    }

    // ========================================================================
    // AUTHENTICATION
    // ========================================================================

    async function autoAuthenticateAdmin() {
      try {
        if (!window.DAT_API) throw new Error('API client not available');
        resetStatBar();
        showAuthenticatedState();
        loadInvestigations();
        loadDisputes();
        loadSilentAgents();
      } catch (error) {
        isSessionAdmin = false;
        var authSection = document.getElementById('authSection');
        if (authSection) authSection.style.display = '';
        console.warn('Session-based admin auth failed, showing manual input:', error.message);
      }
    }

    async function authenticateAdmin(secret) {
      var authBtn = document.getElementById('authBtn');
      if (authBtn) { authBtn.disabled = true; authBtn.textContent = 'Authenticating...'; }

      try {
        if (!window.DAT_API) throw new Error('API client not available');
        DAT_API.init();
        // Validate the secret works
        var result = await DAT_API.reputation.getInvestigated(secret);
        adminSecret = secret;
        sessionStorage.setItem('dat_admin_secret', secret);
        showAuthenticatedState();
        investigationsState.agents = result.agents || result.data?.agents || [];
        renderSummaryCards(investigationsState.agents);
        renderInvestigationsTable(investigationsState.agents);
        loadDisputes();
        loadSilentAgents();
      } catch (error) {
        showNotification('Authentication failed: ' + error.message, 'error');
        if (authBtn) { authBtn.disabled = false; authBtn.textContent = 'Authenticate'; }
      }
    }

    function showAuthenticatedState() {
      var authSection = document.getElementById('authSection');
      if (authSection) {
        authSection.innerHTML = '<div class="auth-success"><span class="auth-badge">Authenticated</span> Admin access granted</div>';
      }
      var mainContent = document.getElementById('investigationsContent');
      if (mainContent) mainContent.style.display = 'block';
    }

    // ========================================================================
    // INVESTIGATIONS TAB
    // ========================================================================

    function resetStatBar() {
      ['investigatingCount','frozenCount','blacklistedCount','anomalySpikeCount','pendingDisputesCount'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.textContent = '—';
      });
    }

    async function loadInvestigations() {
      if (!adminSecret && !isSessionAdmin) return;

      // Reset stat bar immediately to prevent stale values showing
      resetStatBar();

      var tableBody = document.querySelector('#tab-investigations .investigations-table tbody');
      if (tableBody) {
        tableBody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:2rem;">Loading investigations...</td></tr>';
      }

      try {
        DAT_API.init();
        var result = await DAT_API.reputation.getInvestigated(adminSecret || undefined);
        investigationsState.agents = result.agents || result.data?.agents || [];
        renderSummaryCards(investigationsState.agents);
        renderInvestigationsTable(investigationsState.agents);
      } catch (error) {
        showNotification('Failed to load investigations: ' + error.message, 'error');
        if (tableBody) {
          tableBody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:2rem;color:var(--color-error);">Failed to load</td></tr>';
        }
      }
    }

    function renderSummaryCards(agents) {
      var investigating = 0, frozen = 0, blacklisted = 0;
      for (var i = 0; i < agents.length; i++) {
        var state = agents[i].investigationState;
        if (state === 'investigating') investigating++;
        else if (state === 'frozen') frozen++;
        else if (state === 'blacklisted') blacklisted++;
      }

      setCount('investigatingCount', investigating);
      setCount('frozenCount', frozen);
      setCount('blacklistedCount', blacklisted);

      // Load anomaly spike count (active agents with recent fraud/violation signals)
      loadAnomalySpikeCount();
    }

    async function loadAnomalySpikeCount() {
      // Fetch all agents and check for recent anomaly signals
      try {
        DAT_API.init();
        var result = await DAT_API.agents.list({ limit: 200 });
        var agents = result.agents || result || [];
        if (!Array.isArray(agents)) agents = [];

        var anomalyCount = 0;
        // Check each active agent for recent fraud/violation signals (batch sample)
        var agentsToCheck = agents.slice(0, 50); // check first 50 to avoid excessive requests
        var checks = agentsToCheck.map(function(agent) {
          var did = agent.did || agent.agentDid;
          if (!did) return Promise.resolve(null);
          return DAT_API.signals.list(did, { type: 'fraud' }).catch(function() { return null; });
        });

        var results = await Promise.allSettled(checks);
        for (var i = 0; i < results.length; i++) {
          if (results[i].status === 'fulfilled' && results[i].value) {
            var signals = results[i].value.signals || [];
            // Count agents with fraud/violation signals in the last 7 days
            var recent = signals.filter(function(s) {
              if (!s.createdAt) return false;
              var age = Date.now() - new Date(s.createdAt).getTime();
              return age < 7 * 24 * 60 * 60 * 1000; // 7 days
            });
            if (recent.length > 0) anomalyCount++;
          }
        }

        setCount('anomalySpikeCount', anomalyCount);
      } catch (e) {
        // Non-critical, keep at 0
        console.warn('Failed to load anomaly spike count:', e.message);
      }
    }

    function setCount(id, val) {
      var el = document.getElementById(id);
      if (el) el.textContent = val;
    }

    function renderInvestigationsTable(agents) {
      var tableBody = document.querySelector('#tab-investigations .investigations-table tbody');
      if (!tableBody) return;

      if (agents.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No agents under investigation</p><p style="color:var(--color-text-tertiary);font-size:0.875rem;margin-top:0.5rem;">All agents are in active state</p></td></tr>';
        return;
      }

      tableBody.innerHTML = agents.map(function(agent) {
        var did = agent.agentDid;
        var trustScore = agent.trustScore || 0;
        var state = agent.investigationState;
        var trustClass = trustScore >= 70 ? 'high' : trustScore >= 40 ? 'medium' : 'low';

        // Shadow score computation (live vitality indicator)
        var shadowR = agent.shadowReliability;
        var hasShadow = shadowR !== null && shadowR !== undefined;
        var shadowTrust = null;
        if (hasShadow) {
          shadowTrust = Math.round((Number(shadowR) * 0.25 + Number(agent.shadowPerformance) * 0.20 + Number(agent.shadowCompliance) * 0.20 + Number(agent.shadowSecurity) * 0.15 + Number(agent.shadowReportingFidelity || 50) * 0.20) * 100) / 100;
        }

        // Trend arrow — use shadow trend if available, otherwise infer from trust score
        var trendArrow = '';
        if (hasShadow && shadowTrust !== null) {
          // Shadow-based trend: compare shadow to locked score
          if (shadowTrust > trustScore + 5) {
            trendArrow = '<span class="trend-arrow up" title="Shadow score rising (good behavior while frozen)">▲</span>';
          } else if (shadowTrust < trustScore - 5) {
            trendArrow = '<span class="trend-arrow down" title="Shadow score dropping (continued failures)">▼</span>';
          } else {
            trendArrow = '<span class="trend-arrow flat" title="Shadow score stable">━</span>';
          }
        } else if (trustScore <= 0) {
          trendArrow = '<span class="trend-arrow down" title="Score at floor">▼</span>';
        } else if (trustScore <= 30) {
          trendArrow = '<span class="trend-arrow flat" title="Score locked">━</span>';
        } else if (trustScore >= 80) {
          trendArrow = '<span class="trend-arrow up" title="Score strong">▲</span>';
        } else if (trustScore >= 50) {
          trendArrow = '<span class="trend-arrow flat" title="Score stable">━</span>';
        } else {
          trendArrow = '<span class="trend-arrow down" title="Score below baseline">▼</span>';
        }

        var stateBadge = '';
        if (state === 'frozen') stateBadge = '<span class="inv-state-badge frozen">Frozen</span>';
        else if (state === 'blacklisted') stateBadge = '<span class="inv-state-badge blacklisted">Blacklisted</span>';
        else if (state === 'investigating') stateBadge = '<span class="inv-state-badge investigating">Investigating</span>';

        // Activity tier secondary badge (agent can be both investigating AND dormant)
        var actTier = agent.activityTier;
        if (actTier && actTier !== 'active') {
          var tierLabel = actTier.charAt(0).toUpperCase() + actTier.slice(1);
          stateBadge += ' <span class="inv-tier-badge ' + actTier + '">' + tierLabel + '</span>';
        }

        // Investigation source tag — infer from trust score and state
        var sourceTag = '';
        if (state === 'blacklisted' && trustScore === 0) {
          sourceTag = '<span class="inv-source-tag escrow" title="Trust reset to 0 by escrow slash execution">Escrow Slash</span>';
        } else if (state === 'frozen' && trustScore === 30) {
          sourceTag = '<span class="inv-source-tag escrow" title="Score locked at 30 by escrow slash proposal">Escrow Bond</span>';
        } else if (trustScore < 30) {
          sourceTag = '<span class="inv-source-tag anomaly" title="Flagged by anomaly detection or repeated violations">Anomaly Detection</span>';
        } else {
          sourceTag = '<span class="inv-source-tag manual" title="Manually set by admin">Manual Review</span>';
        }

        // Review button replaces per-action buttons
        var actions = '';
        if (state === 'blacklisted') {
          actions = '<span class="inv-permanent">Permanent</span>';
        } else {
          actions = '<div class="inv-actions-cell">';
          actions += '<button class="inv-action-btn review" data-action="open-review" data-did="' + escapeHtml(did) + '">Review</button>';
          // Custom state-change dropdown (no native <select>)
          var transitions = { investigating: ['active', 'frozen', 'blacklisted'], frozen: ['active', 'investigating', 'blacklisted'] };
          var available = transitions[state] || [];
          if (available.length) {
            var optItems = available.map(function(s) {
              var cls = s === 'active' ? 'active-opt' : s === 'frozen' ? 'frozen-opt' : s === 'blacklisted' ? 'blacklisted-opt' : '';
              return '<div class="cdd-option ' + cls + '" data-value="' + s + '" data-did="' + escapeHtml(did) + '">' + capitalizeFirst(s) + '</div>';
            }).join('');
            actions += '<div class="cdd-wrap">' +
                       '<button class="cdd-trigger" type="button">State <svg viewBox="0 0 10 6" width="8" height="5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l4 4 4-4"/></svg></button>' +
                       '<div class="cdd-menu">' + optItems + '</div></div>';
          }
          actions += '</div>';
        }

        // Trust score cell with shadow vitality indicator
        var trustCell = '<span class="trust-score ' + trustClass + '">' + trustScore + '</span>';
        if (hasShadow && shadowTrust !== null && (state === 'frozen' || state === 'investigating')) {
          var shadowClass = shadowTrust >= 50 ? 'shadow-healthy' : shadowTrust >= 30 ? 'shadow-neutral' : 'shadow-declining';
          trustCell += '<span class="shadow-vitality ' + shadowClass + '" title="Shadow score: agent\'s computed score if not frozen">(' + shadowTrust.toFixed(1) + ')</span>';
        }
        trustCell += trendArrow;

        var _invCharts = window.DATCharts;
        var _invIconHtml = '';
        if (_invCharts && _invCharts.createAgentIcon) {
          var _iconSt = state === 'blacklisted' ? 'blacklisted' : 'quarantine';
          _invIconHtml = _invCharts.createAgentIcon(_iconSt, 28, { trustScore: trustScore });
        }

        return '<tr>' +
          '<td class="did-cell"><div style="display:flex;align-items:center;gap:8px;">' + _invIconHtml + truncateDid(did) + '</div></td>' +
          '<td>' + trustCell + '</td>' +
          '<td>' + stateBadge + '</td>' +
          '<td>' + sourceTag + '</td>' +
          '<td>' + actions + '</td>' +
          '</tr>';
      }).join('');

      // Async: load recent signals per agent to refine source tags and trend arrows
      loadInvestigationSources(agents);
    }

    async function loadInvestigationSources(agents) {
      // Fetch recent signals for each agent to determine actual investigation trigger
      for (var i = 0; i < agents.length; i++) {
        (function(agent) {
          var did = agent.agentDid;
          DAT_API.signals.list(did, { limit: 10 }).then(function(result) {
            var signals = result.signals || [];
            if (signals.length === 0) return;

            // Find the most impactful negative signal
            var triggerSignal = null;
            for (var j = 0; j < signals.length; j++) {
              var s = signals[j];
              if (s.type === 'fraud' || s.type === 'violation' || (parseFloat(s.weight) || 0) < -3) {
                triggerSignal = s;
                break;
              }
            }

            // Update the source tag in the table row
            var rows = document.querySelectorAll('#tab-investigations .investigations-table tbody tr');
            for (var k = 0; k < rows.length; k++) {
              var row = rows[k];
              var didCell = row.querySelector('.did-cell');
              if (!didCell) continue;
              if (didCell.textContent.indexOf(did.substring(0, 15)) === -1 &&
                  didCell.textContent.indexOf(did.substring(did.length - 8)) === -1) continue;

              // Update source column (4th td)
              var tds = row.querySelectorAll('td');
              if (tds.length < 4) continue;

              if (triggerSignal) {
                var sourceLabel = '';
                var sourceClass = '';
                var sourceTitle = '';
                if (triggerSignal.source === 'escrow_service' || (triggerSignal.category || '').indexOf('escrow') !== -1) {
                  sourceLabel = 'Escrow Slash';
                  sourceClass = 'escrow';
                  sourceTitle = 'Triggered by escrow bond slash — ' + (triggerSignal.signal || triggerSignal.description || '');
                } else if (triggerSignal.source === 'anomaly_detection' || triggerSignal.type === 'fraud') {
                  sourceLabel = 'Anomaly Detection';
                  sourceClass = 'anomaly';
                  sourceTitle = 'Flagged by anomaly detection — ' + (triggerSignal.signal || triggerSignal.description || '');
                } else {
                  sourceLabel = capitalizeFirst(triggerSignal.source || triggerSignal.type || 'Unknown');
                  sourceClass = '';
                  sourceTitle = triggerSignal.signal || triggerSignal.description || '';
                }
                tds[3].innerHTML = '<span class="inv-source-tag ' + sourceClass + '" title="' + escapeHtml(sourceTitle) + '">' + escapeHtml(sourceLabel) + '</span>';
              }

              // Update trend arrow based on actual signal data
              var recentPositive = 0, recentNegative = 0;
              for (var m = 0; m < signals.length; m++) {
                var w = parseFloat(signals[m].weight) || 0;
                if (w > 0) recentPositive++;
                else if (w < 0) recentNegative++;
              }
              var trendHtml = '';
              if (recentNegative > recentPositive * 2) {
                trendHtml = '<span class="trend-arrow down" title="Recent signals: ' + recentNegative + ' negative, ' + recentPositive + ' positive">▼</span>';
              } else if (recentPositive > recentNegative * 2) {
                trendHtml = '<span class="trend-arrow up" title="Recent signals: ' + recentPositive + ' positive, ' + recentNegative + ' negative">▲</span>';
              } else {
                trendHtml = '<span class="trend-arrow flat" title="Recent signals: ' + recentPositive + ' positive, ' + recentNegative + ' negative">━</span>';
              }
              // Replace existing trend arrow in trust score cell (2nd td)
              var existingArrow = tds[1].querySelector('.trend-arrow');
              if (existingArrow) existingArrow.outerHTML = trendHtml;

              break;
            }
          }).catch(function() { /* non-critical */ });
        })(agents[i]);
      }
    }

    // ---- Review Modal ----
    var reviewState = { agentDid: null, agent: null, selectedAction: null, triggerSignalId: null };

    function openReviewModal(agentDid) {
      var agent = investigationsState.agents.find(function(a) { return a.agentDid === agentDid; });
      if (!agent) return;

      reviewState = { agentDid: agentDid, agent: agent, selectedAction: null, triggerSignalId: null };
      dvnRoundRequested = false;
      dvnTimedOut = false;
      stopDvnPolling();

      // Reset UI
      var titleEl = document.getElementById('reviewModalTitle');
      if (titleEl) titleEl.textContent = 'Investigation Review';

      // Hide audit form, show gavel grid
      var auditForm = document.getElementById('reviewAuditForm');
      if (auditForm) auditForm.style.display = 'none';
      var resolutionEl = document.getElementById('reviewResolution');
      if (resolutionEl) resolutionEl.value = '';
      var evidenceEl = document.getElementById('reviewEvidenceUrl');
      if (evidenceEl) evidenceEl.value = '';

      // Render evidence header from cached data (instant)
      renderEvidenceHeader(agent);

      // Render gavel buttons
      renderGavelGrid(agent);

      // Set default sub-tab
      document.querySelectorAll('.review-subtab').forEach(function(t) { t.classList.remove('active'); });
      document.querySelectorAll('.review-panel').forEach(function(p) { p.classList.remove('active'); });
      var pillarsTab = document.querySelector('.review-subtab[data-panel="pillars"]');
      var pillarsPanel = document.getElementById('panel-pillars');
      if (pillarsTab) pillarsTab.classList.add('active');
      if (pillarsPanel) pillarsPanel.classList.add('active');

      // Render pillars from cached data (instant)
      renderPillarsPanel(agent);

      // Show modal
      var modal = document.getElementById('reviewModal');
      if (modal) { modal.style.display = 'flex'; modal.classList.add('active'); }

      // Parallel async fetches for timeline, anomaly, DVN
      loadReviewAsyncData(agentDid);
    }

    function renderEvidenceHeader(agent) {
      var el = document.getElementById('reviewEvidence');
      if (!el) return;

      var state = agent.investigationState;
      var trustScore = agent.trustScore || 0;
      var preFreeze = agent.preFreezeScores || {};
      var shadowR = agent.shadowReliability;
      var shadowP = agent.shadowPerformance;
      var shadowC = agent.shadowCompliance;
      var shadowS = agent.shadowSecurity;
      var shadowRF = agent.shadowReportingFidelity;
      var hasShadow = shadowR !== null && shadowR !== undefined;
      var frozenAt = agent.frozenAt ? new Date(agent.frozenAt).toLocaleString() : null;

      // Compute shadow trust score approximation
      var shadowTrust = hasShadow
        ? Math.round((shadowR * 0.25 + shadowP * 0.20 + shadowC * 0.20 + shadowS * 0.15 + (Number(shadowRF) || 50) * 0.20) * 100) / 100
        : null;

      var html = '<div class="evidence-row">';
      html += '<span class="evidence-did">' + escapeHtml(agent.agentDid) + '</span>';
      html += '<span class="inv-state-badge ' + state + '">' + capitalizeFirst(state) + '</span>';
      if (frozenAt) {
        html += '<span style="font-size:0.75rem;color:var(--color-text-tertiary);">Frozen: ' + escapeHtml(frozenAt) + '</span>';
      }
      html += '</div>';

      // Score chips
      html += '<div class="evidence-scores">';
      html += '<div class="score-chip"><span class="score-label">Trust</span><span class="score-val locked"><svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12" style="vertical-align:-1px;margin-right:2px;opacity:0.7;"><path d="M11 5V4a3 3 0 0 0-6 0v1a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zM6 4a2 2 0 1 1 4 0v1H6V4z"/></svg>' + trustScore + ' (Locked)</span>';
      if (shadowTrust !== null) {
        var shadowColor = shadowTrust >= 50 ? '#10b981' : shadowTrust >= 30 ? '#f59e0b' : '#ef4444';
        html += '<span style="color:var(--color-text-tertiary);margin:0 0.25rem;">|</span><span class="score-val" style="color:' + shadowColor + ';">Shadow: ' + shadowTrust.toFixed(1) + '</span>';
      }
      html += '</div>';

      if (preFreeze.trustScore !== undefined) {
        html += '<div class="score-chip"><span class="score-label">Pre-Freeze</span><span class="score-val" style="color:var(--color-text);">' + Number(preFreeze.trustScore).toFixed(1) + '</span></div>';
      }

      // Interaction stats
      if (agent.totalInteractions !== undefined) {
        html += '<div class="score-chip"><span class="score-label">Interactions</span><span class="score-val" style="color:var(--color-text);">' + agent.totalInteractions + '</span></div>';
      }
      if (agent.fraudIncidents) {
        html += '<div class="score-chip"><span class="score-label">Fraud</span><span class="score-val" style="color:#f87171;">' + agent.fraudIncidents + '</span></div>';
      }
      if (agent.violations) {
        html += '<div class="score-chip"><span class="score-label">Violations</span><span class="score-val" style="color:#fbbf24;">' + agent.violations + '</span></div>';
      }

      html += '</div>';

      // DVN Audit Button
      html += '<div style="margin-top:0.75rem;">';
      html += '<button class="inv-action-btn review" id="reviewDvnBtn" style="font-size:0.8125rem;">Request DVN Audit</button>';
      html += '<span id="reviewDvnInline" style="margin-left:0.75rem;font-size:0.8125rem;color:var(--color-text-tertiary);"></span>';
      html += '</div>';

      el.innerHTML = html;

      // DVN audit button handler
      var dvnBtn = document.getElementById('reviewDvnBtn');
      if (dvnBtn) {
        dvnBtn.addEventListener('click', function() { requestDvnAudit(agent.agentDid); });
      }
    }

    function renderPillarsPanel(agent) {
      var panel = document.getElementById('panel-pillars');
      if (!panel) return;

      var preFreeze = agent.preFreezeScores || {};
      var lockedR = Number(agent.reliabilityScore) || 30;
      var lockedP = Number(agent.performanceScore) || 30;
      var lockedC = Number(agent.complianceScore) || 30;
      var lockedS = Number(agent.securityScore) || 30;
      var lockedRF = Number(agent.reportingFidelityScore || 50);
      var shadowR = agent.shadowReliability;
      var shadowP = agent.shadowPerformance;
      var shadowC = agent.shadowCompliance;
      var shadowS = agent.shadowSecurity;
      var shadowRF = agent.shadowReportingFidelity;
      var hasShadow = shadowR !== null && shadowR !== undefined;

      // Radar chart
      var axes = [
        { label: 'Reliability', value: lockedR, shadowValue: hasShadow ? shadowR : null },
        { label: 'Performance', value: lockedP, shadowValue: hasShadow ? shadowP : null },
        { label: 'Compliance', value: lockedC, shadowValue: hasShadow ? shadowC : null },
        { label: 'Security', value: lockedS, shadowValue: hasShadow ? shadowS : null },
        { label: 'Fidelity', value: lockedRF, shadowValue: hasShadow ? shadowRF : null }
      ];

      var html = '<div style="display:flex;gap:2rem;align-items:flex-start;flex-wrap:wrap;">';

      // Radar chart (left)
      html += '<div style="flex-shrink:0;">';
      if (window.DATCharts && window.DATCharts.createRadarChart) {
        html += DATCharts.createRadarChart(axes, 200, {
          color: '#6366f1',
          shadowColor: '#10b981'
        });
        if (hasShadow) {
          html += '<div style="display:flex;gap:1rem;justify-content:center;margin-top:0.5rem;font-size:0.6875rem;">';
          html += '<span style="color:#6366f1;">&#9632; Locked</span>';
          html += '<span style="color:#10b981;">&#9632; Shadow</span>';
          html += '</div>';
        }
      }
      html += '</div>';

      // Gradient bars (right)
      html += '<div style="flex:1;min-width:250px;">';
      var pillars = [
        { name: 'Reliability', locked: lockedR, shadow: shadowR, weight: '25%' },
        { name: 'Performance', locked: lockedP, shadow: shadowP, weight: '20%' },
        { name: 'Compliance', locked: lockedC, shadow: shadowC, weight: '20%' },
        { name: 'Security', locked: lockedS, shadow: shadowS, weight: '15%' },
        { name: 'Reporting Fidelity', locked: lockedRF, shadow: shadowRF, weight: '20%' }
      ];

      for (var i = 0; i < pillars.length; i++) {
        var p = pillars[i];
        var color = p.locked >= 70 ? '#10b981' : p.locked >= 40 ? '#f59e0b' : '#ef4444';
        var shadowPct = (hasShadow && p.shadow !== null) ? Number(p.shadow) : null;
        var shadowDelta = shadowPct !== null ? shadowPct - p.locked : null;

        html += '<div class="pillar-bar-row">';
        html += '<span class="pillar-name">' + p.name + ' <span style="color:var(--color-text-tertiary);font-size:0.6875rem;">(' + p.weight + ')</span></span>';
        html += '<div class="pillar-bar-track">';
        // Shadow bar (behind, wider or narrower)
        if (shadowPct !== null) {
          html += '<div class="pillar-bar-shadow" style="width:' + shadowPct + '%;"></div>';
          // Shadow marker line
          html += '<div class="pillar-shadow-marker" style="left:' + Math.min(shadowPct, 100) + '%;"></div>';
        }
        html += '<div class="pillar-bar-fill" style="width:' + p.locked + '%;background:' + color + ';"></div>';
        html += '</div>';
        html += '<span class="pillar-vals">';
        html += '<span style="color:' + color + ';">' + p.locked.toFixed(1) + '</span>';
        if (shadowPct !== null) {
          var deltaColor = shadowDelta >= 0 ? '#10b981' : '#ef4444';
          html += '<span style="color:#10b981;font-size:0.6875rem;margin-left:0.25rem;">' + Number(shadowPct).toFixed(1) + '</span>';
          html += '<span style="color:' + deltaColor + ';font-size:0.625rem;margin-left:0.125rem;">(' + (shadowDelta >= 0 ? '+' : '') + shadowDelta.toFixed(1) + ')</span>';
        }
        html += '</span>';
        html += '</div>';
      }

      // Pre-freeze reference
      if (preFreeze.reliability !== undefined) {
        html += '<div style="margin-top:0.75rem;padding:0.625rem;background:var(--color-bg);border-radius:var(--radius-md);font-size:0.75rem;color:var(--color-text-tertiary);">';
        html += 'Pre-freeze: R=' + Number(preFreeze.reliability).toFixed(1) +
          ' P=' + Number(preFreeze.performance).toFixed(1) +
          ' C=' + Number(preFreeze.compliance).toFixed(1) +
          ' S=' + Number(preFreeze.security).toFixed(1) +
          ' RF=' + Number(preFreeze.reportingFidelity || 50).toFixed(1) +
          ' (Trust=' + Number(preFreeze.trustScore).toFixed(1) + ')';
        html += '</div>';
      }

      html += '</div>';
      html += '</div>';

      panel.innerHTML = html;
    }

    async function loadReviewAsyncData(agentDid) {
      DAT_API.init();

      // Parallel fetches: signals (timeline), anomaly detection, DVN rounds
      var [signalsRes, anomalyRes, dvnRes] = await Promise.allSettled([
        DAT_API.signals.list(agentDid, { limit: 50 }),
        DAT_API.anomalyDetection.getLatest(agentDid).catch(function() { return null; }),
        DAT_API.dvn.listRounds({ agentDid: agentDid, limit: 3 }).catch(function() { return null; })
      ]);

      // Timeline panel
      if (signalsRes.status === 'fulfilled') {
        var signals = (signalsRes.value && signalsRes.value.signals) ? signalsRes.value.signals : [];
        renderTimelinePanel(signals);
        // Find trigger signal for exoneration
        for (var i = 0; i < signals.length; i++) {
          var s = signals[i];
          if (s.type === 'fraud' || s.type === 'violation' ||
              (s.category || '').indexOf('escrow') !== -1 || (parseFloat(s.weight) || 0) < -3) {
            reviewState.triggerSignalId = s.id;
            break;
          }
        }
      } else {
        var timelinePanel = document.getElementById('panel-timeline');
        if (timelinePanel) timelinePanel.innerHTML = '<p style="color:var(--color-text-tertiary);font-size:0.875rem;">Failed to load signal timeline</p>';
      }

      // Anomaly panel
      var anomalyData = anomalyRes.status === 'fulfilled' ? anomalyRes.value : null;
      renderAnomalyPanel(anomalyData);

      // DVN status
      var dvnData = dvnRes.status === 'fulfilled' ? dvnRes.value : null;
      renderDvnStatus(dvnData);

      // Unwrap envelope for button/polling logic
      var dvnRounds = (dvnData && dvnData.data && dvnData.data.rounds) ? dvnData.data.rounds : (dvnData && dvnData.rounds) ? dvnData.rounds : null;
      // If an active round exists, update button to "Requested" and start polling
      if (dvnRounds && dvnRounds.length > 0) {
        var latestRound = dvnRounds[0];
        var roundStatus = latestRound.status || '';
        var isTerminal = roundStatus === 'approved' || roundStatus === 'rejected' || roundStatus === 'completed' || roundStatus === 'timed_out';
        var btn = document.getElementById('reviewDvnBtn');
        var inline = document.getElementById('reviewDvnInline');
        if (isTerminal && roundStatus === 'timed_out') {
          // Timed out rounds allow re-requesting a new audit
          if (btn) { btn.disabled = false; btn.textContent = 'Request DVN Audit'; }
          if (inline) inline.textContent = 'Previous round timed out — you can request a new audit';
        } else {
          if (btn) { btn.disabled = true; btn.textContent = 'Requested'; }
          if (inline) inline.textContent = isTerminal ? 'DVN round completed' : 'DVN round in progress';
        }
        // Poll for updates if round is still active
        if (!isTerminal) {
          pollDvnStatus(agentDid);
        }
      }
    }

    function renderTimelinePanel(signals) {
      var panel = document.getElementById('panel-timeline');
      if (!panel) return;

      if (!signals || signals.length === 0) {
        panel.innerHTML = '<p style="color:var(--color-text-tertiary);font-size:0.875rem;">No recent signals</p>';
        return;
      }

      // Patience Bonus delta card (if frozen with shadow scores)
      var agent = reviewState.agent;
      var hasShadow = agent && agent.shadowReliability !== null && agent.shadowReliability !== undefined;
      var html = '';

      if (hasShadow && agent.investigationState === 'frozen') {
        var lockedScore = Number(agent.trustScore) || 30;
        var shadowR = Number(agent.shadowReliability) || 0;
        var shadowP = Number(agent.shadowPerformance) || 0;
        var shadowC = Number(agent.shadowCompliance) || 0;
        var shadowS = Number(agent.shadowSecurity) || 0;
        var shadowRF = Number(agent.shadowReportingFidelity || 50);
        var shadowTrust = Math.round((shadowR * 0.25 + shadowP * 0.20 + shadowC * 0.20 + shadowS * 0.15 + shadowRF * 0.20) * 100) / 100;
        var delta = shadowTrust - lockedScore;
        var heldGains = delta > 0 ? delta : 0;
        var penalties = delta < 0 ? delta : 0;
        var patienceBonus = heldGains * 0.5 + penalties;
        var preFreeze = agent.preFreezeScores || {};
        var preTrust = preFreeze.trustScore !== undefined ? Number(preFreeze.trustScore) : null;
        var projectedScore = preTrust !== null ? Math.min(100, Math.max(0, preTrust + patienceBonus)) : null;

        html += '<div class="patience-bonus-card">';
        html += '<div class="patience-title">Shadow Score Tracking</div>';
        html += '<div class="patience-grid">';

        // Locked score
        html += '<div class="patience-item">';
        html += '<span class="patience-label">Locked</span>';
        html += '<span class="patience-value locked">' + lockedScore + '</span>';
        html += '</div>';

        // Shadow score
        html += '<div class="patience-item">';
        html += '<span class="patience-label">Shadow</span>';
        html += '<span class="patience-value shadow">' + shadowTrust.toFixed(1) + '</span>';
        html += '</div>';

        // Delta
        html += '<div class="patience-item">';
        html += '<span class="patience-label">Delta</span>';
        html += '<span class="patience-value ' + (delta >= 0 ? 'positive' : 'negative') + '">' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + '</span>';
        html += '</div>';

        // Patience bonus
        html += '<div class="patience-item">';
        html += '<span class="patience-label">Patience Bonus</span>';
        html += '<span class="patience-value ' + (patienceBonus >= 0 ? 'positive' : 'negative') + '">' + (patienceBonus >= 0 ? '+' : '') + patienceBonus.toFixed(1) + '</span>';
        html += '</div>';

        html += '</div>'; // grid

        // Projected exoneration score
        if (projectedScore !== null) {
          html += '<div class="patience-projected">';
          html += 'If exonerated: <strong>' + Number(preTrust).toFixed(1) + '</strong> (pre-freeze) + <strong>' + (patienceBonus >= 0 ? '+' : '') + patienceBonus.toFixed(1) + '</strong> (bonus) = <strong class="' + (projectedScore >= 50 ? 'positive' : 'negative') + '">' + projectedScore.toFixed(1) + '</strong>';
          html += '</div>';
        }

        html += '<div class="patience-formula">Gains × 0.5 + Penalties × 1.0 = Patience Bonus</div>';
        html += '</div>';
      }

      // Bucket signals into 48 hours for sparkline
      var now = Date.now();
      var h48 = 48 * 60 * 60 * 1000;
      var buckets = new Array(48).fill(0);
      var recent48h = signals.filter(function(s) {
        return s.createdAt && (now - new Date(s.createdAt).getTime()) < h48;
      });

      for (var i = 0; i < recent48h.length; i++) {
        var age = now - new Date(recent48h[i].createdAt).getTime();
        var bucket = 47 - Math.floor(age / (60 * 60 * 1000));
        if (bucket >= 0 && bucket < 48) {
          var w = parseFloat(recent48h[i].weight) || 0;
          buckets[bucket] += w;
        }
      }

      // Sparkline
      if (window.DATCharts && window.DATCharts.createSparkline) {
        html += '<div style="margin-bottom:1rem;">';
        html += '<div style="font-size:0.75rem;color:var(--color-text-tertiary);margin-bottom:0.375rem;">Signal activity (last 48 hours)</div>';
        html += DATCharts.createSparkline(buckets, 400, 60, {
          color: '#6366f1',
          showArea: true
        });
        html += '</div>';
      }

      // Recent signals table
      html += '<div style="font-size:0.75rem;color:var(--color-text-tertiary);margin-bottom:0.375rem;">Recent signals (last 10)</div>';
      html += '<table style="width:100%;border-collapse:collapse;font-size:0.8125rem;">';
      html += '<tr style="border-bottom:1px solid var(--color-border);">' +
        '<th style="text-align:left;padding:0.375rem 0.5rem;color:var(--color-text-tertiary);font-size:0.6875rem;text-transform:uppercase;">Signal</th>' +
        '<th style="text-align:left;padding:0.375rem 0.5rem;color:var(--color-text-tertiary);font-size:0.6875rem;text-transform:uppercase;">Type</th>' +
        '<th style="text-align:left;padding:0.375rem 0.5rem;color:var(--color-text-tertiary);font-size:0.6875rem;text-transform:uppercase;">Weight</th>' +
        '<th style="text-align:left;padding:0.375rem 0.5rem;color:var(--color-text-tertiary);font-size:0.6875rem;text-transform:uppercase;">Time</th>' +
        '</tr>';

      var displaySignals = signals.slice(0, 10);
      for (var j = 0; j < displaySignals.length; j++) {
        var sig = displaySignals[j];
        var sw = parseFloat(sig.weight) || 0;
        var wClass = sw > 0 ? 'positive' : sw < 0 ? 'negative' : '';
        var timeAgo = sig.createdAt ? getTimeAgo(new Date(sig.createdAt)) : '—';

        html += '<tr style="border-bottom:1px solid var(--color-border);">' +
          '<td style="padding:0.375rem 0.5rem;color:var(--color-text-secondary);">' + escapeHtml(sig.signal || sig.description || '—') + '</td>' +
          '<td style="padding:0.375rem 0.5rem;"><span class="signal-type ' + (sig.type || '') + '">' + capitalizeFirst(sig.type || '') + '</span></td>' +
          '<td style="padding:0.375rem 0.5rem;"><span class="signal-weight ' + wClass + '">' + (sw > 0 ? '+' : '') + sw.toFixed(2) + '</span></td>' +
          '<td style="padding:0.375rem 0.5rem;color:var(--color-text-tertiary);font-size:0.75rem;">' + timeAgo + '</td>' +
          '</tr>';
      }
      html += '</table>';

      panel.innerHTML = html;
    }

    function renderAnomalyPanel(data) {
      var panel = document.getElementById('panel-anomaly');
      if (!panel) return;

      if (!data || data.error || (!data.anomalyScore && data.anomalyScore !== 0)) {
        panel.innerHTML = '<div style="padding:1.5rem;text-align:center;">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="32" height="32" style="color:var(--color-text-tertiary);margin-bottom:0.5rem;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>' +
          '<p style="color:var(--color-text-tertiary);font-size:0.875rem;">No ML anomaly data available for this agent</p>' +
          '<p style="color:var(--color-text-tertiary);font-size:0.75rem;margin-top:0.25rem;">Anomaly detection requires sufficient event history</p>' +
          '</div>';
        return;
      }

      var riskLevel = (data.riskLevel || 'low').toLowerCase();
      var anomalyScore = Number(data.anomalyScore) || 0;

      var html = '';

      // Risk level and overall score
      html += '<div style="display:flex;align-items:center;gap:1rem;margin-bottom:1rem;">';
      html += '<span class="risk-badge ' + riskLevel + '">' + capitalizeFirst(riskLevel) + ' Risk</span>';
      html += '<span style="font-size:0.875rem;color:var(--color-text-secondary);">Anomaly Score: <strong style="font-family:\'JetBrains Mono\',monospace;">' + anomalyScore.toFixed(3) + '</strong></span>';
      html += '</div>';

      // Model scores
      var models = [
        { name: 'Isolation Forest', key: 'isolationForest', color: '#6366f1' },
        { name: 'Autoencoder', key: 'autoencoder', color: '#8b5cf6' },
        { name: 'LSTM Predictor', key: 'lstm', color: '#a78bfa' }
      ];

      var modelScores = data.modelScores || data.models || {};
      for (var i = 0; i < models.length; i++) {
        var m = models[i];
        var score = Number(modelScores[m.key]) || 0;
        var pct = Math.min(score * 100, 100);

        html += '<div class="model-score-bar">';
        html += '<span class="model-name">' + m.name + '</span>';
        html += '<div class="model-track"><div class="model-fill" style="width:' + pct + '%;background:' + m.color + ';"></div></div>';
        html += '<span class="model-val">' + score.toFixed(3) + '</span>';
        html += '</div>';
      }

      // Detected anomalies list
      var anomalies = data.anomalies || data.detectedAnomalies || [];
      if (anomalies.length > 0) {
        html += '<div style="margin-top:1rem;font-size:0.75rem;color:var(--color-text-tertiary);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:0.375rem;">Detected Anomalies</div>';
        for (var j = 0; j < Math.min(anomalies.length, 5); j++) {
          var a = anomalies[j];
          html += '<div style="padding:0.375rem 0.5rem;background:var(--color-bg);border-radius:var(--radius-md);margin-bottom:0.375rem;font-size:0.8125rem;color:var(--color-text-secondary);">';
          html += escapeHtml(a.description || a.type || a.feature || 'Unknown anomaly');
          if (a.value !== undefined) {
            html += ' <span style="color:var(--color-text-tertiary);">(value: ' + Number(a.value).toFixed(2) + ')</span>';
          }
          html += '</div>';
        }
      }

      panel.innerHTML = html;
    }

    function renderDvnStatus(data) {
      var el = document.getElementById('reviewDvnStatus');
      if (!el) return;

      // Unwrap { success, data: { rounds } } envelope if present
      if (data && data.data && data.data.rounds) {
        data = data.data;
      }

      if (!data || !data.rounds || data.rounds.length === 0) {
        // If a round was just requested, keep the initial progress bar visible
        // (the round may not have propagated to the API yet)
        if (!dvnRoundRequested) {
          el.style.display = 'none';
        }
        return;
      }

      // Round data received — clear the flag
      dvnRoundRequested = false;

      el.style.display = 'block';
      var latest = data.rounds[0];
      var status = latest.status || 'unknown';
      var votes = latest.votes || [];
      var totalV = latest.assignmentCount || 0;
      var respondedV = latest.voteCount || votes.length;
      var isComplete = status === 'approved' || status === 'rejected' || status === 'completed' || status === 'timed_out';
      var statusBadgeClass = status === 'approved' || status === 'completed' ? 'investigating' : status === 'rejected' ? 'blacklisted' : status === 'timed_out' ? 'frozen' : 'frozen';
      var assignmentCount = latest.assignmentCount || 0;

      var html = '<div class="dvn-row">';
      html += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
      html += '<span style="font-size:0.8125rem;color:var(--color-text-secondary);">DVN Round: </span>';
      // Show "Pending Manual Review" instead of "Submitted" when no verifiers were assigned
      var displayStatus = status;
      if (status === 'submitted' && assignmentCount === 0) {
        displayStatus = 'Pending Manual Review';
        statusBadgeClass = 'frozen'; // amber color
      } else {
        displayStatus = capitalizeFirst(status);
      }
      html += '<span class="inv-state-badge ' + statusBadgeClass + '" style="font-size:0.625rem;">' + displayStatus + '</span>';
      if (latest.verdict) {
        html += '<span style="font-size:0.75rem;color:var(--color-text-secondary);margin-left:0.5rem;">Verdict: ' + capitalizeFirst(latest.verdict) + '</span>';
      }
      html += '</div>';

      // Consensus progress bar (always show when round exists)
      var progressPct = totalV > 0 ? Math.round((respondedV / totalV) * 100) : 0;
      var barColor = isComplete
        ? (status === 'approved' || status === 'completed' ? '#10b981' : '#ef4444')
        : '#6366f1';
      html += '<div class="dvn-consensus-progress">';
      html += '<div class="dvn-progress-header">';
      html += '<span class="dvn-progress-label">Consensus Progress</span>';
      html += '<span class="dvn-progress-count">' + respondedV + ' / ' + totalV + ' verifiers</span>';
      html += '</div>';
      html += '<div class="dvn-progress-track">';
      html += '<div class="dvn-progress-fill" style="width:' + progressPct + '%;background:' + barColor + ';"></div>';
      html += '</div>';
      // Check if round is old enough for force resolve (>60s, no verifiers assigned)
      var roundAge = latest.createdAt ? (Date.now() - new Date(latest.createdAt).getTime()) / 1000 : 0;
      var canForceResolve = !isComplete && assignmentCount === 0 && roundAge > 60;

      // Check for force-resolved metadata
      var wasForceResolved = latest.metadata && latest.metadata.forceResolved;

      if (isComplete) {
        var resultClass = status === 'rejected' ? 'failed' : status === 'timed_out' ? 'timed-out' : 'passed';
        var resultText = status === 'rejected' ? '✗ Verification Failed' : status === 'timed_out' ? '⏱ Round Timed Out (Server)' : '✓ Verification Passed';
        if (wasForceResolved) resultText += ' (Admin Override)';
        var timeoutMeta = status === 'timed_out' && latest.metadata;
        if (timeoutMeta && timeoutMeta.timeoutReason) resultText += ' — ' + timeoutMeta.timeoutReason;
        html += '<div class="dvn-progress-result ' + resultClass + '">' + resultText + '</div>';
      } else if (dvnTimedOut) {
        html += '<div class="dvn-progress-result timed-out">⏱ Consensus Timed Out — No verifier responses received</div>';
      } else if (totalV === 0) {
        html += '<div style="font-size:0.6875rem;color:var(--color-text-tertiary);margin-top:0.25rem;">Round created — waiting for verifiers to respond...</div>';
      } else if (respondedV < totalV) {
        html += '<div style="font-size:0.6875rem;color:var(--color-text-tertiary);margin-top:0.25rem;">Awaiting ' + (totalV - respondedV) + ' more response' + (totalV - respondedV !== 1 ? 's' : '') + '...</div>';
      }
      html += '</div>';

      // Oracle vote cards
      if (votes.length > 0) {
        html += '<div class="dvn-votes-section" style="margin-top:0.75rem;">';
        votes.forEach(function(vote) {
          var isOracle = vote.verifierDid === 'did:dat:internal:oracle' || (vote.evidence && vote.evidence.oracle === true);
          var evidence = vote.evidence || {};
          var decisionColor = vote.decision === 'approve' ? '#10b981' : vote.decision === 'reject' ? '#ef4444' : '#f59e0b';
          var decisionText = capitalizeFirst(vote.decision || 'unknown');

          html += '<div style="padding:0.625rem 0.75rem;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);margin-bottom:0.5rem;">';
          html += '<div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.375rem;">';

          if (isOracle) {
            // Purple ML Oracle badge
            html += '<span style="display:inline-flex;align-items:center;gap:0.25rem;padding:0.125rem 0.5rem;border-radius:9999px;font-size:0.625rem;font-weight:600;background:rgba(147,51,234,0.15);color:#a78bfa;border:1px solid rgba(147,51,234,0.25);">';
            html += '<span style="font-size:0.75rem;">🤖</span> ML Oracle</span>';
          } else {
            html += '<span style="font-size:0.6875rem;color:var(--color-text-secondary);">' + escapeHtml(vote.verifierDid || 'Unknown') + '</span>';
          }

          // Decision badge
          html += '<span style="display:inline-flex;align-items:center;padding:0.125rem 0.5rem;border-radius:9999px;font-size:0.625rem;font-weight:600;background:' + decisionColor + '20;color:' + decisionColor + ';border:1px solid ' + decisionColor + '40;">' + decisionText + '</span>';
          html += '</div>';

          // Oracle-specific: anomaly score and risk level
          if (isOracle && evidence.anomalyScore !== undefined) {
            var score = Number(evidence.anomalyScore);
            var riskLevel = evidence.riskLevel || 'unknown';
            var riskColor = riskLevel === 'low' ? '#10b981' : riskLevel === 'medium' ? '#f59e0b' : riskLevel === 'high' ? '#ef4444' : '#6b7280';
            var riskBg = riskLevel === 'low' ? 'rgba(16,185,129,0.12)' : riskLevel === 'medium' ? 'rgba(245,158,11,0.12)' : riskLevel === 'high' ? 'rgba(239,68,68,0.12)' : 'rgba(107,114,128,0.12)';

            html += '<div style="display:flex;flex-wrap:wrap;gap:0.75rem;align-items:center;margin-bottom:0.375rem;">';
            html += '<div style="font-size:0.6875rem;color:var(--color-text-secondary);">Anomaly Score: <span style="font-weight:600;color:' + riskColor + ';">' + score.toFixed(3) + '</span></div>';
            html += '<span style="display:inline-flex;align-items:center;padding:0.0625rem 0.375rem;border-radius:9999px;font-size:0.5625rem;font-weight:600;background:' + riskBg + ';color:' + riskColor + ';text-transform:uppercase;">' + riskLevel + ' risk</span>';
            html += '</div>';

            // Model breakdown if available
            var models = evidence.modelScores || {};
            if (models.isolationForest !== undefined || models.autoencoder !== undefined || models.lstm !== undefined) {
              html += '<div style="display:flex;gap:0.75rem;flex-wrap:wrap;">';
              if (models.isolationForest !== undefined) {
                html += '<div style="font-size:0.625rem;color:var(--color-text-tertiary);">IF: <span style="font-weight:500;color:var(--color-text-secondary);">' + Number(models.isolationForest).toFixed(3) + '</span></div>';
              }
              if (models.autoencoder !== undefined) {
                html += '<div style="font-size:0.625rem;color:var(--color-text-tertiary);">AE: <span style="font-weight:500;color:var(--color-text-secondary);">' + Number(models.autoencoder).toFixed(3) + '</span></div>';
              }
              if (models.lstm !== undefined) {
                html += '<div style="font-size:0.625rem;color:var(--color-text-tertiary);">LSTM: <span style="font-weight:500;color:var(--color-text-secondary);">' + Number(models.lstm).toFixed(3) + '</span></div>';
              }
              html += '</div>';
            }
          }

          // Reasoning
          if (vote.reasoning) {
            html += '<div style="font-size:0.6875rem;color:var(--color-text-secondary);margin-top:0.25rem;line-height:1.4;">' + escapeHtml(vote.reasoning) + '</div>';
          }

          html += '</div>';
        });
        html += '</div>';
      }

      // Force Resolve buttons (when no verifiers and round is old enough, or timed out)
      if ((canForceResolve || dvnTimedOut) && !isComplete) {
        html += '<div class="dvn-force-resolve">';
        html += '<div class="dvn-force-label">No verifiers available. Admin can force-resolve this round.</div>';
        html += '<div class="dvn-force-reason-group">';
        html += '<label class="dvn-force-reason-label" for="dvnForceReason">Justification <span style="color:var(--color-error);">*</span></label>';
        html += '<textarea id="dvnForceReason" class="dvn-force-reason" placeholder="Enter reason for force resolve (required for audit trail)..." rows="3" minlength="10" maxlength="2000"></textarea>';
        html += '<div class="dvn-force-reason-hint"><span id="dvnReasonCharCount">0</span> / 2000 chars &middot; min 10 required</div>';
        html += '</div>';
        html += '<div class="dvn-force-buttons">';
        html += '<button class="dvn-force-btn pass" data-round-id="' + escapeHtml(latest.id) + '" data-decision="approved" disabled>Force Pass</button>';
        html += '<button class="dvn-force-btn fail" data-round-id="' + escapeHtml(latest.id) + '" data-decision="rejected" disabled>Force Fail</button>';
        html += '</div>';
        html += '</div>';
      }

      el.innerHTML = html;

      // Bind force resolve reason textarea — enable/disable buttons based on length
      var reasonTextarea = el.querySelector('#dvnForceReason');
      var reasonCharCount = el.querySelector('#dvnReasonCharCount');
      var forceButtons = el.querySelectorAll('.dvn-force-btn');
      if (reasonTextarea) {
        reasonTextarea.addEventListener('input', function() {
          var len = reasonTextarea.value.trim().length;
          if (reasonCharCount) reasonCharCount.textContent = len;
          forceButtons.forEach(function(b) { b.disabled = len < 10; });
        });
      }

      // Bind force resolve button handlers
      forceButtons.forEach(function(btn) {
        btn.addEventListener('click', function() {
          var reason = reasonTextarea ? reasonTextarea.value.trim() : '';
          if (reason.length < 10) {
            showNotification('Justification must be at least 10 characters for audit trail.', 'error');
            return;
          }
          var roundId = btn.getAttribute('data-round-id');
          var decision = btn.getAttribute('data-decision');
          forceResolveDvn(roundId, decision, reason);
        });
      });
    }

    function renderGavelGrid(agent) {
      var grid = document.getElementById('reviewGavelGrid');
      if (!grid) return;

      var state = agent.investigationState;
      var html = '';

      // Available actions depend on state
      if (state === 'investigating' || state === 'frozen') {
        // Build tooltip describing the patience bonus formula
        var preFreeze = agent.preFreezeScores || {};
        var shadowR = agent.shadowReliability;
        var hasShadow = shadowR !== null && shadowR !== undefined;
        var exonerateTooltip = 'Restores pre-freeze scores + patience bonus (shadow gains \u00d7 0.5, penalties \u00d7 1.0)';
        if (hasShadow && preFreeze.reliability !== undefined) {
          var sR = agent.shadowReliability, sP = agent.shadowPerformance, sC = agent.shadowCompliance, sS = agent.shadowSecurity;
          var sRF = Number(agent.shadowReportingFidelity || 50);
          var pR = Number(preFreeze.reliability), pP = Number(preFreeze.performance), pC = Number(preFreeze.compliance), pS = Number(preFreeze.security);
          var pRF = Number(preFreeze.reportingFidelity || 50);
          var gR = Math.max(0, sR - pR), gP = Math.max(0, sP - pP), gC = Math.max(0, sC - pC), gS = Math.max(0, sS - pS);
          var gRF = Math.max(0, sRF - pRF);
          var penR = Math.min(0, sR - pR), penP = Math.min(0, sP - pP), penC = Math.min(0, sC - pC), penS = Math.min(0, sS - pS);
          var penRF = Math.min(0, sRF - pRF);
          var fR = Math.min(100, Math.max(0, pR + gR * 0.5 + penR));
          var fP = Math.min(100, Math.max(0, pP + gP * 0.5 + penP));
          var fC = Math.min(100, Math.max(0, pC + gC * 0.5 + penC));
          var fS = Math.min(100, Math.max(0, pS + gS * 0.5 + penS));
          var fRF = Math.min(100, Math.max(0, pRF + gRF * 0.5 + penRF));
          var projectedTrust = (fR * 0.25 + fP * 0.20 + fC * 0.20 + fS * 0.15 + fRF * 0.20).toFixed(1);
          exonerateTooltip += ' | Projected: ~' + projectedTrust;
        }
        html += '<button class="gavel-btn exonerate" data-gavel="exonerate" title="' + escapeHtml(exonerateTooltip) + '">' +
          '<span class="gavel-icon">&#9989;</span>Exonerate' +
          '<span class="gavel-sub">Restore to Active</span></button>';
      }

      if (state === 'investigating') {
        html += '<button class="gavel-btn extend" data-gavel="extend" title="No score change. Keeps the agent in investigating state for further review.">' +
          '<span class="gavel-icon">&#9203;</span>Extend Lock' +
          '<span class="gavel-sub">Keep Investigating</span></button>';
        html += '<button class="gavel-btn convict" data-gavel="convict" title="Locks all pillar scores at 30. Shadow scoring continues in background.">' +
          '<span class="gavel-icon">&#10052;</span>Convict (Freeze)' +
          '<span class="gavel-sub">Lock Score at 30</span></button>';
      }

      if (state === 'investigating' || state === 'frozen') {
        html += '<button class="gavel-btn hardreset" data-gavel="hardreset" title="Resets trust score to 0 and permanently blacklists the agent. This action cannot be reversed.">' +
          '<span class="gavel-icon">&#9760;</span>Hard Reset' +
          '<span class="gavel-sub">Permanent Blacklist</span></button>';
      }

      grid.innerHTML = html;
    }

    async function requestDvnAudit(agentDid) {
      var btn = document.getElementById('reviewDvnBtn');
      var inline = document.getElementById('reviewDvnInline');
      if (btn) { btn.disabled = true; btn.textContent = 'Requesting...'; }

      try {
        DAT_API.init();
        var orgDid = localStorage.getItem('dat_org_did') || 'did:dat:testnet:admin';
        await DAT_API.dvn.createRound({ agentDid: agentDid, requestedLevel: 'standard', requesterDid: orgDid });
        if (inline) inline.textContent = 'DVN round created — verifiers notified';
        if (btn) { btn.textContent = 'Requested'; }
        showNotification('DVN verification round created for ' + truncateDid(agentDid), 'success');

        // Immediately show initial progress bar (don't wait for first poll)
        dvnRoundRequested = true;
        var dvnEl = document.getElementById('reviewDvnStatus');
        if (dvnEl) {
          dvnEl.style.display = 'block';
          var initHtml = '<div class="dvn-row">';
          initHtml += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
          initHtml += '<span style="font-size:0.8125rem;color:var(--color-text-secondary);">DVN Round: </span>';
          initHtml += '<span class="inv-state-badge frozen" style="font-size:0.625rem;">Pending</span>';
          initHtml += '</div>';
          initHtml += '<div class="dvn-consensus-progress">';
          initHtml += '<div class="dvn-progress-header">';
          initHtml += '<span class="dvn-progress-label">Consensus Progress</span>';
          initHtml += '<span class="dvn-progress-count">0 / 0 verifiers</span>';
          initHtml += '</div>';
          initHtml += '<div class="dvn-progress-track">';
          initHtml += '<div class="dvn-progress-fill" style="width:0%;background:#6366f1;"></div>';
          initHtml += '</div>';
          initHtml += '<div style="font-size:0.6875rem;color:var(--color-text-tertiary);margin-top:0.25rem;">Round created — waiting for verifiers to respond...</div>';
          initHtml += '</div>';
          dvnEl.innerHTML = initHtml;
        }

        // Poll for status
        pollDvnStatus(agentDid);
      } catch (error) {
        if (inline) inline.textContent = 'Failed: ' + (error.message || 'Unknown error');
        if (btn) { btn.disabled = false; btn.textContent = 'Request DVN Audit'; }
      }
    }

    var dvnPreviousStatus = null;
    var dvnRoundRequested = false;
    var dvnTimedOut = false;
    var dvnPollTimeoutId = null;
    var dvnPollIntervalId = null;

    function stopDvnPolling() {
      if (dvnPollTimeoutId) { clearTimeout(dvnPollTimeoutId); dvnPollTimeoutId = null; }
      if (dvnPollIntervalId) { clearInterval(dvnPollIntervalId); dvnPollIntervalId = null; }
    }

    function pollDvnStatus(agentDid) {
      // Cancel any previous polling
      stopDvnPolling();
      var polls = 0;
      dvnPreviousStatus = 'pending';

      async function doPoll() {
        try {
          var result = await DAT_API.dvn.listRounds({ agentDid: agentDid, limit: 1 });
          renderDvnStatus(result);
          // Unwrap envelope for poll logic
          var rounds = (result && result.data && result.data.rounds) ? result.data.rounds : (result && result.rounds) ? result.rounds : [];
          if (rounds.length > 0) {
            var roundStatus = rounds[0].status;
            var isComplete = roundStatus === 'approved' || roundStatus === 'rejected' || roundStatus === 'completed' || roundStatus === 'timed_out';
            // Notify admin when round transitions to a final state
            if (isComplete && dvnPreviousStatus !== roundStatus) {
              var verdict = rounds[0].verdict || roundStatus;
              if (roundStatus === 'timed_out') {
                showNotification('DVN Audit Timed Out for ' + truncateDid(agentDid) + '. Round expired without verifier responses. You can request a new audit.', 'warning');
              } else if (roundStatus === 'rejected') {
                showNotification('DVN Audit Complete: Verification FAILED for ' + truncateDid(agentDid) + '. Consider Hard Reset.', 'error');
              } else {
                showNotification('DVN Audit Complete: Verification PASSED for ' + truncateDid(agentDid) + '. Consider Exoneration.', 'success');
              }
              return true; // Signal completion
            }
            dvnPreviousStatus = roundStatus;
          }
        } catch(e) { /* ignore poll errors */ }
        return false;
      }

      // First poll after 1 second (don't wait full 10s interval)
      dvnPollTimeoutId = setTimeout(async function() {
        dvnPollTimeoutId = null;
        var done = await doPoll();
        if (done) return;

        // Continue polling every 10s
        dvnPollIntervalId = setInterval(async function() {
          polls++;
          if (polls > 29) {
            // 5 min elapsed — mark as timed out and do one final render
            dvnTimedOut = true;
            await doPoll(); // Re-render with timeout state
            stopDvnPolling();
            return;
          }
          var complete = await doPoll();
          if (complete) stopDvnPolling();
        }, 10000);
      }, 1000);
    }

    async function forceResolveDvn(roundId, decision, reason) {
      // Disable buttons and textarea immediately
      var buttons = document.querySelectorAll('.dvn-force-btn');
      var reasonTextarea = document.querySelector('#dvnForceReason');
      buttons.forEach(function(b) { b.disabled = true; b.textContent = 'Resolving...'; });
      if (reasonTextarea) reasonTextarea.disabled = true;

      try {
        DAT_API.init();
        var auditReason = (reason || 'Admin force-resolved') + ' (no verifiers available)';
        await DAT_API.dvn.resolveRound(roundId, decision, auditReason);

        var agentDid = reviewState.agentDid;
        var label = decision === 'approved' ? 'PASSED' : 'FAILED';
        var type = decision === 'approved' ? 'success' : 'error';
        var advice = decision === 'approved' ? 'Consider Exoneration.' : 'Consider Hard Reset.';
        showNotification('DVN Audit Complete: Verification ' + label + ' (Admin Override) for ' + truncateDid(agentDid) + '. ' + advice, type);

        // Stop polling and re-fetch to render final state
        stopDvnPolling();
        dvnTimedOut = false;
        var result = await DAT_API.dvn.listRounds({ agentDid: agentDid, limit: 1 });
        renderDvnStatus(result);
      } catch (error) {
        showNotification('Force resolve failed: ' + (error.message || 'Unknown error'), 'error');
        buttons.forEach(function(b) { b.disabled = false; b.textContent = b.getAttribute('data-decision') === 'approved' ? 'Force Pass' : 'Force Fail'; });
        if (reasonTextarea) reasonTextarea.disabled = false;
      }
    }

    function getTimeAgo(date) {
      var diff = Date.now() - date.getTime();
      var mins = Math.floor(diff / 60000);
      if (mins < 1) return 'just now';
      if (mins < 60) return mins + 'm ago';
      var hrs = Math.floor(mins / 60);
      if (hrs < 24) return hrs + 'h ago';
      var days = Math.floor(hrs / 24);
      return days + 'd ago';
    }

    // State change modal state
    var _scModal = { did: null, state: null };

    function confirmStateChange(agentDid, newState) {
      _scModal.did = agentDid;
      _scModal.state = newState;

      var modal = document.getElementById('stateChangeModal');
      var title = document.getElementById('stateChangeTitle');
      var desc = document.getElementById('stateChangeDesc');
      var textarea = document.getElementById('stateChangeReason');
      var errEl = document.getElementById('stateChangeError');
      var confirmBtn = document.getElementById('stateChangeConfirmBtn');

      var label = capitalizeFirst(newState);
      title.textContent = 'Change to ' + label;
      desc.textContent = 'You are changing ' + truncateDid(agentDid) + ' to \u201C' + label + '\u201D. Please provide a reason.';
      textarea.value = '';
      errEl.style.display = 'none';
      textarea.style.borderColor = '';

      // Style confirm button based on target state
      var colors = { active: { bg: 'rgba(16,185,129,0.15)', color: '#34d399', border: 'rgba(16,185,129,0.3)' },
                     frozen: { bg: 'rgba(59,130,246,0.15)', color: '#60a5fa', border: 'rgba(59,130,246,0.3)' },
                     blacklisted: { bg: 'rgba(239,68,68,0.15)', color: '#f87171', border: 'rgba(239,68,68,0.3)' },
                     investigating: { bg: 'rgba(251,191,36,0.15)', color: '#fbbf24', border: 'rgba(251,191,36,0.3)' } };
      var c = colors[newState] || colors.investigating;
      confirmBtn.style.background = c.bg;
      confirmBtn.style.color = c.color;
      confirmBtn.style.borderColor = c.border;
      confirmBtn.textContent = 'Confirm ' + label;
      confirmBtn.disabled = false;

      modal.classList.add('active');
      modal.style.display = '';
      setTimeout(function() { textarea.focus(); }, 100);
    }

    // Wire up state change modal buttons
    (function() {
      var modal = document.getElementById('stateChangeModal');
      var closeBtn = document.getElementById('closeStateChangeModal');
      var cancelBtn = document.getElementById('stateChangeCancelBtn');
      var confirmBtn = document.getElementById('stateChangeConfirmBtn');
      var textarea = document.getElementById('stateChangeReason');
      var errEl = document.getElementById('stateChangeError');

      function closeModal() {
        modal.classList.remove('active');
        _scModal.did = null;
        _scModal.state = null;
      }

      if (closeBtn) closeBtn.addEventListener('click', closeModal);
      if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
      if (modal) modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(); });

      if (confirmBtn) confirmBtn.addEventListener('click', function() {
        var reason = textarea.value.trim();
        if (reason.length < 3) {
          errEl.textContent = 'Reason must be at least 3 characters';
          errEl.style.display = 'block';
          textarea.style.borderColor = '#f87171';
          return;
        }
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Changing...';
        performStateChange(_scModal.did, _scModal.state, reason);
        closeModal();
      });

      if (textarea) textarea.addEventListener('input', function() {
        errEl.style.display = 'none';
        textarea.style.borderColor = '';
      });
    })();

    async function performAction(agentDid, action, reason) {
      try {
        DAT_API.init();
        await DAT_API.reputation.escrowAction(agentDid, action, reason, adminSecret || undefined);
        showNotification(capitalizeFirst(action) + ' action completed for ' + truncateDid(agentDid), 'success');
        await loadInvestigations();
      } catch (error) {
        showNotification('Action failed: ' + error.message, 'error');
      }
    }

    async function performStateChange(agentDid, state, reason) {
      try {
        DAT_API.init();
        await DAT_API.reputation.setInvestigationState(agentDid, state, reason, adminSecret || undefined);
        showNotification('State changed to "' + state + '" for ' + truncateDid(agentDid), 'success');
        await loadInvestigations();
      } catch (error) {
        showNotification('State change failed: ' + error.message, 'error');
      }
    }

    // ========================================================================
    // DISPUTES TAB
    // ========================================================================

    var currentDisputeId = null;

    async function loadDisputes() {
      if (!adminSecret && !isSessionAdmin) return;

      var tbody = document.querySelector('#disputesTable tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:2rem;">Loading disputes...</td></tr>';

      try {
        DAT_API.init();
        var result = await DAT_API.disputes.getPending({ limit: 100 });
        investigationsState.disputes = result.disputes || [];
        setCount('pendingDisputesCount', investigationsState.disputes.length);
        renderDisputesTable(investigationsState.disputes);
      } catch (error) {
        showNotification('Failed to load disputes: ' + error.message, 'error');
        if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:2rem;color:var(--color-error);">Failed to load disputes</td></tr>';
      }
    }

    function renderDisputesTable(disputes) {
      var tbody = document.querySelector('#disputesTable tbody');
      if (!tbody) return;

      if (disputes.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state-healthy">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>' +
          '<span class="empty-title">No active disputes</span>' +
          '<span class="empty-subtitle">All disputes have been resolved — system healthy</span>' +
          '</div></td></tr>';
        return;
      }

      tbody.innerHTML = disputes.map(function(d) {
        var statusClass = d.status || 'open';
        var actions = '';
        if (d.status === 'open') {
          actions = '<button class="inv-action-btn review" data-action="review-dispute" data-id="' + escapeHtml(d.id) + '">Review</button>' +
                    '<button class="inv-action-btn resolve" data-action="resolve-dispute" data-id="' + escapeHtml(d.id) + '">Resolve</button>';
        } else if (d.status === 'reviewing') {
          actions = '<button class="inv-action-btn resolve" data-action="resolve-dispute" data-id="' + escapeHtml(d.id) + '">Resolve</button>';
        }

        return '<tr>' +
          '<td class="did-cell">' + truncateDid(d.agentDid) + '</td>' +
          '<td><span class="reason-text" title="' + escapeHtml(d.reason) + '">' + escapeHtml(d.reason) + '</span></td>' +
          '<td><span class="dispute-status ' + statusClass + '">' + capitalizeFirst(d.status) + '</span></td>' +
          '<td>' + formatDate(d.createdAt) + '</td>' +
          '<td>' + actions + '</td>' +
          '</tr>';
      }).join('');
    }

    function openDisputeModal(disputeId) {
      currentDisputeId = disputeId;
      var dispute = investigationsState.disputes.find(function(d) { return d.id === disputeId; });
      if (!dispute) return;

      var detail = document.getElementById('disputeDetail');
      if (detail) {
        detail.innerHTML =
          '<div class="detail-row"><span class="detail-label">Agent</span><span class="detail-value" style="font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;">' + escapeHtml(dispute.agentDid) + '</span></div>' +
          '<div class="detail-row"><span class="detail-label">Status</span><span class="detail-value"><span class="dispute-status ' + dispute.status + '">' + capitalizeFirst(dispute.status) + '</span></span></div>' +
          '<div class="detail-row"><span class="detail-label">Reason</span><span class="detail-value">' + escapeHtml(dispute.reason) + '</span></div>' +
          (dispute.signalId ? '<div class="detail-row"><span class="detail-label">Signal ID</span><span class="detail-value" style="font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;">' + escapeHtml(dispute.signalId) + '</span></div>' : '') +
          (dispute.evidence ? '<div class="detail-row"><span class="detail-label">Evidence</span><span class="detail-value"><a href="' + escapeHtml(dispute.evidence) + '" target="_blank" rel="noopener" style="color:var(--color-primary-light);">' + escapeHtml(dispute.evidence) + '</a></span></div>' : '') +
          '<div class="detail-row"><span class="detail-label">Filed</span><span class="detail-value">' + formatDate(dispute.createdAt) + '</span></div>';
      }

      document.getElementById('disputeResolutionStatus').value = 'resolved';
      document.getElementById('disputeResolutionText').value = '';

      var modal = document.getElementById('disputeModal');
      if (modal) {
        modal.style.display = 'flex';
        modal.classList.add('active');
      }
    }

    function closeDisputeModal() {
      var modal = document.getElementById('disputeModal');
      if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('active');
      }
      currentDisputeId = null;
    }

    async function submitDisputeResolution() {
      if (!currentDisputeId) return;

      var status = document.getElementById('disputeResolutionStatus').value;
      var resolution = document.getElementById('disputeResolutionText').value.trim();

      if (resolution.length < 10) {
        showNotification('Resolution notes must be at least 10 characters', 'error');
        return;
      }

      var submitBtn = document.getElementById('submitDisputeBtn');
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Submitting...'; }

      try {
        DAT_API.init();
        var userData = null;
        try { userData = JSON.parse(localStorage.getItem('dat_user') || 'null'); } catch(e) {}
        var resolvedBy = (userData && userData.email) || 'admin';

        await DAT_API.disputes.resolve(currentDisputeId, {
          status: status,
          resolution: resolution,
          resolvedBy: resolvedBy
        });

        showNotification('Dispute ' + status + ' successfully', 'success');
        closeDisputeModal();
        await loadDisputes();
      } catch (error) {
        showNotification('Failed to resolve dispute: ' + error.message, 'error');
      } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Submit Resolution'; }
      }
    }

    async function setDisputeStatus(disputeId, status) {
      try {
        DAT_API.init();
        await DAT_API.disputes.updateStatus(disputeId, status);
        showNotification('Dispute status set to ' + status, 'success');
        await loadDisputes();
      } catch (error) {
        showNotification('Failed to update dispute: ' + error.message, 'error');
      }
    }

    // ========================================================================
    // SIGNALS TAB
    // ========================================================================

    async function searchSignals() {
      var agentDid = document.getElementById('signalAgentInput').value.trim();
      if (!agentDid) {
        showNotification('Enter an Agent DID to search', 'error');
        return;
      }

      var tbody = document.querySelector('#signalsTable tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:2rem;">Searching signals...</td></tr>';

      try {
        DAT_API.init();
        var params = {};
        var typeFilter = document.getElementById('signalTypeFilter').value;
        var catFilter = document.getElementById('signalCategoryFilter').value;
        if (typeFilter) params.type = typeFilter;
        if (catFilter) params.category = catFilter;

        var result = await DAT_API.signals.list(agentDid, params);
        var signals = result.signals || [];
        renderSignalsTable(signals);
      } catch (error) {
        showNotification('Failed to search signals: ' + error.message, 'error');
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--color-error);">Failed to load signals</td></tr>';
      }
    }

    function renderSignalsTable(signals) {
      var tbody = document.querySelector('#signalsTable tbody');
      if (!tbody) return;

      if (signals.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No signals found</p></td></tr>';
        return;
      }

      tbody.innerHTML = signals.map(function(s) {
        var w = parseFloat(s.weight) || 0;
        var weightClass = w > 0 ? 'positive' : w < 0 ? 'negative' : '';
        var weightDisplay = w > 0 ? '+' + w.toFixed(2) : w.toFixed(2);

        return '<tr>' +
          '<td style="font-size:0.8125rem;">' + escapeHtml(s.signal || s.description || '—') + '</td>' +
          '<td><span class="signal-type ' + (s.type || '') + '">' + capitalizeFirst(s.type || '') + '</span></td>' +
          '<td style="font-size:0.8125rem;color:var(--color-text-secondary);">' + capitalizeFirst(s.category || '') + '</td>' +
          '<td><span class="signal-weight ' + weightClass + '">' + weightDisplay + '</span></td>' +
          '<td style="font-size:0.8125rem;color:var(--color-text-tertiary);">' + capitalizeFirst(s.source || '') + '</td>' +
          '<td>' + formatDate(s.createdAt) + '</td>' +
          '<td><button class="inv-action-btn delete" data-action="delete-signal" data-id="' + escapeHtml(s.id) + '">Delete</button></td>' +
          '</tr>';
      }).join('');
    }

    async function deleteSignal(signalId) {
      if (!await showConfirmModal({ title: 'Delete Signal', message: 'This will remove the signal from the agent\'s reputation calculation.<br><br>This action cannot be undone.', confirmText: 'Delete', danger: true })) return;

      try {
        DAT_API.init();
        await DAT_API.signals.delete(signalId);
        showNotification('Signal deleted', 'success');
        searchSignals(); // Refresh
      } catch (error) {
        showNotification('Failed to delete signal: ' + error.message, 'error');
      }
    }

    // ========================================================================
    // BADGES TAB
    // ========================================================================

    async function searchBadges() {
      var agentDid = document.getElementById('badgeAgentInput').value.trim();
      if (!agentDid) {
        showNotification('Enter an Agent DID to search', 'error');
        return;
      }

      var tbody = document.querySelector('#badgesTable tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:2rem;">Searching badges...</td></tr>';

      try {
        DAT_API.init();
        var result = await DAT_API.badges.list(agentDid);
        var badges = result.badges || [];
        renderBadgesTable(badges);
      } catch (error) {
        showNotification('Failed to search badges: ' + error.message, 'error');
        if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:2rem;color:var(--color-error);">Failed to load badges</td></tr>';
      }
    }

    function renderBadgesTable(badges) {
      var tbody = document.querySelector('#badgesTable tbody');
      if (!tbody) return;

      if (badges.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No badges found for this agent</p></td></tr>';
        return;
      }

      tbody.innerHTML = badges.map(function(b) {
        var tier = (b.tier || 'bronze').toLowerCase();
        var expires = b.expiresAt ? formatDate(b.expiresAt) : '<span style="color:var(--color-text-tertiary);">Never</span>';

        return '<tr>' +
          '<td style="font-size:0.875rem;">' + escapeHtml(b.name || b.badgeType || '—') + '</td>' +
          '<td><span class="badge-tier ' + tier + '">' + capitalizeFirst(tier) + '</span></td>' +
          '<td>' + formatDate(b.earnedAt) + '</td>' +
          '<td>' + expires + '</td>' +
          '<td><button class="inv-action-btn delete" data-action="revoke-badge" data-id="' + escapeHtml(b.id) + '" data-name="' + escapeHtml(b.name || b.badgeType) + '">Revoke</button></td>' +
          '</tr>';
      }).join('');
    }

    async function revokeBadge(badgeId, badgeName) {
      if (!await showConfirmModal({ title: 'Revoke Badge', message: 'Revoke badge "<strong>' + escapeHtml(badgeName || badgeId) + '</strong>"?<br><br>This will remove the badge from the agent.<br>This action cannot be undone.', confirmText: 'Revoke', danger: true })) return;

      try {
        DAT_API.init();
        await DAT_API.badges.revoke(badgeId);
        showNotification('Badge revoked', 'success');
        searchBadges(); // Refresh
      } catch (error) {
        showNotification('Failed to revoke badge: ' + error.message, 'error');
      }
    }

    // ========================================================================
    // UTILITY FUNCTIONS
    // ========================================================================

    function escapeHtml(text) {
      if (!text) return '';
      var div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    function truncateDid(did) {
      if (!did) return '';
      if (did.length > 35) return did.substring(0, 20) + '...' + did.substring(did.length - 8);
      return did;
    }

    function capitalizeFirst(str) {
      if (!str) return '';
      return str.charAt(0).toUpperCase() + str.slice(1);
    }

    function getTrendArrow(trustScore) {
      var score = Number(trustScore) || 0;
      if (score <= 0) return ' <span class="trend-arrow down" title="Score at floor">▼</span>';
      if (score <= 30) return ' <span class="trend-arrow down" title="Score declining">▼</span>';
      if (score >= 80) return ' <span class="trend-arrow up" title="Score strong">▲</span>';
      if (score >= 50) return ' <span class="trend-arrow flat" title="Score stable">━</span>';
      return ' <span class="trend-arrow down" title="Score below baseline">▼</span>';
    }

    function formatDate(dateStr) {
      if (!dateStr) return '<span style="color:var(--color-text-tertiary);">—</span>';
      try {
        var d = new Date(dateStr);
        return '<span style="font-size:0.8125rem;color:var(--color-text-secondary);">' +
          d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + '</span>';
      } catch(e) {
        return escapeHtml(dateStr);
      }
    }

    function showNotification(message, type) {
      type = type || 'info';
      var existing = document.querySelector('.notification-toast');
      if (existing) existing.remove();

      var notification = document.createElement('div');
      notification.className = 'notification-toast ' + type;
      notification.innerHTML = '<span>' + escapeHtml(message) + '</span><button class="notification-close">&times;</button>';

      if (!document.getElementById('notification-styles')) {
        var style = document.createElement('style');
        style.id = 'notification-styles';
        style.textContent = '.notification-toast{position:fixed;top:1rem;right:1rem;padding:1rem 1.5rem;background:var(--color-surface);border:1px solid var(--color-border);border-radius:0.5rem;display:flex;align-items:center;gap:1rem;z-index:1001;box-shadow:0 4px 12px rgba(0,0,0,0.3);animation:slideIn 0.3s ease;max-width:480px}.notification-toast.warning{border-color:var(--color-warning);background:rgba(245,158,11,0.1)}.notification-toast.error{border-color:var(--color-error);background:rgba(239,68,68,0.1)}.notification-toast.success{border-color:var(--color-success);background:rgba(16,185,129,0.1)}.notification-toast button{background:none;border:none;color:var(--color-text-tertiary);cursor:pointer;font-size:1.25rem}@keyframes slideIn{from{transform:translateX(100%);opacity:0}to{transform:translateX(0);opacity:1}}';
        document.head.appendChild(style);
      }

      document.body.appendChild(notification);
      notification.querySelector('.notification-close').addEventListener('click', function() { notification.remove(); });
      setTimeout(function() { if (notification.parentNode) notification.remove(); }, 5000);
    }

    // ========================================================================
    // INITIALIZE
    // ========================================================================

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initInvestigationsPage);
    } else {
      initInvestigationsPage();
    }

    // Handle bfcache restore: browser restores stale DOM when navigating back.
    // Fire unconditionally on pageshow (not just persisted) to catch all stale scenarios.
    window.addEventListener('pageshow', function(event) {
      resetStatBar();
      if (isSessionAdmin || adminSecret) {
        loadInvestigations();
        loadDisputes();
      }
    });

    // Also reset when tab becomes visible again (Chrome throttles background tabs)
    document.addEventListener('visibilitychange', function() {
      if (document.visibilityState === 'visible' && (isSessionAdmin || adminSecret)) {
        resetStatBar();
        loadInvestigations();
      }
    });

    // Self-healing: continuously detect stale stat values.
    // bfcache can restore stale DOM at any time (theme toggle, back/forward, tab switch).
    // Stale values like "44.4" (decimal) or "294" (>50) are clearly wrong — real counts are small integers.
    var _lastStaleFixTime = 0;
    setInterval(function() {
      if (!(isSessionAdmin || adminSecret)) return;
      var el = document.getElementById('frozenCount');
      if (!el) return;
      var val = el.textContent.trim();
      if (val === '—' || val === '-') return; // still loading, skip
      var isStale = val.indexOf('.') !== -1 || val.indexOf('%') !== -1 || (parseInt(val, 10) > 50);
      if (isStale && (Date.now() - _lastStaleFixTime > 3000)) {
        _lastStaleFixTime = Date.now();
        resetStatBar();
        loadInvestigations();
        loadDisputes();
      }
    }, 1500);

    // ========================================================================
    // ORACLE VERIFICATION
    // ========================================================================

    let oracleCurrentVerificationId = null;
    let oracleCurrentAgentDid = null;

    var oracleDataLoaded = false;
    var oracleAgentsData = []; // stored for client-side search/sort/filter

    async function loadOracleData() {
      var el = function(id) { return document.getElementById(id); };

      // Show loading indicator only on subsequent loads (not first)
      if (oracleDataLoaded) {
        var statIds = ['oraclePending', 'oracleInProgress', 'oraclePassed', 'oracleFailed', 'oracleCoverage', 'oracleExpiringSoon'];
        statIds.forEach(function(id) { if (el(id)) el(id).textContent = '—'; });
      }

      try {
        var [statsRes, pendingRes] = await Promise.allSettled([
          DAT_API.oracle.getStats(),
          DAT_API.oracle.getPending()
        ]);

        if (statsRes.status === 'fulfilled') {
          var stats = statsRes.value;
          if (el('oraclePending')) el('oraclePending').textContent = stats.pending || 0;
          if (el('oracleInProgress')) el('oracleInProgress').textContent = stats.inProgress || 0;
          if (el('oraclePassed')) el('oraclePassed').textContent = stats.passed || 0;
          if (el('oracleFailed')) el('oracleFailed').textContent = stats.failed || 0;
          if (el('oracleCoverage')) el('oracleCoverage').textContent = (stats.coverage?.percent || 0) + '%';
        }

        if (pendingRes.status === 'fulfilled') {
          var data = pendingRes.value;
          oracleAgentsData = data.agents || [];
          applyOracleFilters();
          renderExpiringSoonSection(data.expiringSoon || []);

          // Update expiring soon stat card
          if (el('oracleExpiringSoon')) el('oracleExpiringSoon').textContent = (data.expiringSoon || []).length;
        }

        oracleDataLoaded = true;
      } catch (error) {
        console.warn('Failed to load oracle data:', error.message);
      }
    }

    function renderOracleTable(agents) {
      var tbody = document.querySelector('#oracleTable tbody');
      if (!tbody) return;

      if (!agents || agents.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state-healthy">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>' +
          '<span class="empty-title">All top agents verified</span>' +
          '<span class="empty-subtitle">No pending verifications — oracle coverage is up to date</span>' +
          '</div></td></tr>';
        return;
      }

      tbody.innerHTML = agents.map(function(agent) {
        var shortDid = agent.agentDid.length > 30 ? agent.agentDid.slice(0, 30) + '...' : agent.agentDid;
        var statusClass = agent.oracleVerificationStatus === 'verified' ? 'active'
          : agent.oracleVerificationStatus === 'failed' ? 'blacklisted'
          : agent.oracleVerificationStatus === 'pending' ? 'investigating'
          : agent.oracleVerificationStatus === 'in_progress' ? 'investigating'
          : '';
        var oracleStatusLabels = { pending: 'Pending', in_progress: 'In Progress', verified: 'Verified', failed: 'Failed' };
        var statusLabel = oracleStatusLabels[agent.oracleVerificationStatus] || agent.oracleVerificationStatus || 'Not verified';
        var statusTooltips = {
          pending: 'Awaiting assignment to a verifier',
          in_progress: 'DVN consensus in progress — typically 1–5 min',
          verified: 'Passed oracle verification — badge active for 90 days',
          failed: 'Failed verification — may trigger investigation'
        };
        var tooltip = statusTooltips[agent.oracleVerificationStatus] || '';
        var lastVerified = agent.lastOracleVerifiedAt
          ? new Date(agent.lastOracleVerifiedAt).toLocaleDateString()
          : 'Never';

        // Show "Review" for agents with active verifications, "Assign" for new ones
        var hasActiveVerification = agent.oracleVerificationStatus === 'pending' || agent.oracleVerificationStatus === 'in_progress';
        var btnLabel = hasActiveVerification ? 'Review' : 'Assign';
        var verificationIdAttr = agent.activeVerificationId ? ' data-verification-id="' + agent.activeVerificationId + '"' : '';

        // Mini sparkline for trust trend (7-point gradient)
        var trustVal = agent.trustScore != null ? Number(agent.trustScore) : 50;
        var sparkHtml = '<div style="display:inline-flex;align-items:flex-end;gap:1px;height:18px;vertical-align:middle;margin-left:6px;">';
        for (var si = 0; si < 7; si++) {
          var prog = si / 6;
          var jit = (Math.sin(si * 2.3 + trustVal) * 0.08);
          var sv = Math.max(0.2, Math.min(1, (trustVal / 100) * (0.65 + 0.35 * prog) + jit));
          var sh = Math.max(3, Math.round(sv * 16));
          var sc = trustVal >= 70 ? 'var(--color-success)' : trustVal >= 40 ? '#f59e0b' : 'var(--color-error)';
          sparkHtml += '<div style="width:3px;height:' + sh + 'px;background:' + sc + ';border-radius:1px;opacity:' + (0.4 + 0.6 * prog) + ';"></div>';
        }
        sparkHtml += '</div>';

        // Agent icon — prioritize investigationState, then oracle status
        var _oracleCharts = window.DATCharts;
        var _oracleIcon = '';
        if (_oracleCharts && _oracleCharts.createAgentIcon) {
          var _invSt = agent.investigationState;
          var _oIconSt = _invSt === 'blacklisted' ? 'blacklisted'
            : (_invSt === 'frozen' || _invSt === 'investigating') ? 'quarantine'
            : agent.oracleVerificationStatus === 'verified' ? 'active'
            : agent.oracleVerificationStatus === 'failed' ? 'blacklisted'
            : 'active';
          _oracleIcon = _oracleCharts.createAgentIcon(_oIconSt, 28, { trustScore: trustVal });
        }

        return '<tr>' +
          '<td title="' + agent.agentDid + '"><div style="display:flex;align-items:center;gap:8px;">' + _oracleIcon + '<code class="did-mono" style="font-size:0.8rem;">' + shortDid + '</code></div></td>' +
          '<td style="white-space:nowrap;">' + (agent.trustScore != null ? Number(agent.trustScore).toFixed(2) : '-') + getTrendArrow(agent.trustScore) + sparkHtml + '</td>' +
          '<td>#' + agent.rank + '</td>' +
          '<td title="' + tooltip + '"><span class="inv-state-badge ' + statusClass + '">' + statusLabel + '</span></td>' +
          '<td>' + lastVerified + '</td>' +
          '<td>' +
            '<button class="inv-action-btn review" data-action="oracle-assign" data-did="' + agent.agentDid + '" data-score="' + agent.trustScore + '" data-rank="' + agent.rank + '"' + verificationIdAttr + '>' + btnLabel + '</button>' +
          '</td>' +
        '</tr>';
      }).join('');
    }

    function renderExpiringSoonSection(agents) {
      var section = document.getElementById('expiringSoonSection');
      var emptyState = document.getElementById('expiringEmptyState');

      if (!agents || agents.length === 0) {
        if (section) section.style.display = 'none';
        if (emptyState) emptyState.style.display = 'flex';
        return;
      }

      if (emptyState) emptyState.style.display = 'none';
      if (!section) return;
      section.style.display = 'block';
      var tbody = document.querySelector('#expiringSoonTable tbody');
      if (!tbody) return;

      tbody.innerHTML = agents.map(function(agent) {
        var shortDid = agent.agentDid.length > 30 ? agent.agentDid.slice(0, 30) + '...' : agent.agentDid;
        var days = agent.daysUntilExpiry != null ? agent.daysUntilExpiry : '?';
        var urgencyClass = days <= 3 ? 'urgent' : 'soon';
        var urgencyLabel = days <= 1 ? 'EXPIRES TODAY' : days + ' days';
        var expiresDate = agent.badgeExpiresAt ? new Date(agent.badgeExpiresAt).toLocaleDateString() : '-';

        return '<tr>' +
          '<td title="' + agent.agentDid + '"><code style="font-size:0.8rem;">' + shortDid + '</code></td>' +
          '<td>' + (agent.trustScore != null ? Number(agent.trustScore).toFixed(2) : '-') + '</td>' +
          '<td><span class="expiry-badge ' + urgencyClass + '">' + urgencyLabel + '</span></td>' +
          '<td>' + expiresDate + '</td>' +
          '<td>' +
            '<button class="btn btn-sm btn-primary" data-action="oracle-assign" data-did="' + agent.agentDid + '" data-score="' + (agent.trustScore || 0) + '" data-rank="' + (agent.rank || '?') + '">Re-verify</button>' +
          '</td>' +
        '</tr>';
      }).join('');
    }

    // ========================================================================
    // ORACLE SEARCH / SORT / FILTER
    // ========================================================================

    function applyOracleFilters() {
      var searchInput = document.getElementById('oracleSearchInput');
      var statusFilter = document.getElementById('oracleStatusFilter');
      var sortSelect = document.getElementById('oracleSortSelect');

      var query = searchInput ? searchInput.value.trim().toLowerCase() : '';
      var statusVal = statusFilter ? statusFilter.value : '';
      var sortVal = sortSelect ? sortSelect.value : 'rank-asc';

      // Filter
      var filtered = oracleAgentsData.filter(function(a) {
        if (query && a.agentDid.toLowerCase().indexOf(query) === -1) return false;
        if (statusVal) {
          if (statusVal === 'stalled') {
            // Stalled = pending or in_progress (blocked due to no DVN verifiers)
            if (a.oracleVerificationStatus !== 'pending' && a.oracleVerificationStatus !== 'in_progress') return false;
          } else if (statusVal === 'never') {
            // Never verified = no lastOracleVerifiedAt and not currently in a verification
            if (a.lastOracleVerifiedAt || a.oracleVerificationStatus === 'pending' || a.oracleVerificationStatus === 'in_progress') return false;
          } else {
            if ((a.oracleVerificationStatus || '') !== statusVal) return false;
          }
        }
        return true;
      });

      // Sort
      var parts = sortVal.split('-');
      var sortKey = parts[0];
      var sortDir = parts[1] === 'desc' ? -1 : 1;

      filtered.sort(function(a, b) {
        var va, vb;
        if (sortKey === 'rank') {
          va = a.rank || 9999;
          vb = b.rank || 9999;
        } else if (sortKey === 'trust') {
          va = a.trustScore != null ? Number(a.trustScore) : 0;
          vb = b.trustScore != null ? Number(b.trustScore) : 0;
        } else if (sortKey === 'verified') {
          va = a.lastOracleVerifiedAt ? new Date(a.lastOracleVerifiedAt).getTime() : 0;
          vb = b.lastOracleVerifiedAt ? new Date(b.lastOracleVerifiedAt).getTime() : 0;
        } else {
          return 0;
        }
        return (va - vb) * sortDir;
      });

      // Update active sort header indicator
      document.querySelectorAll('#oracleTable .sortable-th').forEach(function(th) {
        th.classList.remove('active');
        if (th.dataset.sort === sortKey) th.classList.add('active');
      });

      renderOracleTable(filtered);

      // Update results count
      var countEl = document.getElementById('oracleResultsCount');
      if (countEl) {
        var hasFilter = query || statusVal;
        countEl.textContent = hasFilter
          ? 'Showing ' + filtered.length + ' of ' + oracleAgentsData.length
          : filtered.length + ' agents';
      }
    }

    // Bind search/filter/sort controls
    (function() {
      var debounceTimer;
      var searchInput = document.getElementById('oracleSearchInput');
      if (searchInput) {
        searchInput.addEventListener('input', function() {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(applyOracleFilters, 200);
        });
      }
      var statusFilter = document.getElementById('oracleStatusFilter');
      if (statusFilter) statusFilter.addEventListener('change', applyOracleFilters);
      var sortSelect = document.getElementById('oracleSortSelect');
      if (sortSelect) sortSelect.addEventListener('change', applyOracleFilters);

      // Clickable sort headers
      document.querySelectorAll('#oracleTable .sortable-th').forEach(function(th) {
        th.addEventListener('click', function() {
          var key = th.dataset.sort;
          if (!sortSelect) return;
          var current = sortSelect.value;
          // Toggle direction if same key, else switch to this key ascending
          if (current.startsWith(key + '-')) {
            sortSelect.value = current.endsWith('asc') ? key + '-desc' : key + '-asc';
          } else {
            // Default directions: rank→asc, trust→desc, verified→desc
            sortSelect.value = key === 'rank' ? 'rank-asc' : key + '-desc';
          }
          applyOracleFilters();
        });
      });
    })();

    // Oracle event delegation
    document.addEventListener('click', function(e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.dataset.action;

      if (action === 'oracle-assign') {
        var existingVerificationId = btn.dataset.verificationId || null;
        oracleAssignVerification(btn.dataset.did, btn.dataset.score, btn.dataset.rank, existingVerificationId);
      }
    });

    async function oracleAssignVerification(agentDid, trustScore, rank, existingVerificationId) {
      // If we already have a verification ID (Review button), skip assign() entirely
      if (existingVerificationId) {
        oracleCurrentVerificationId = existingVerificationId;
        oracleCurrentAgentDid = agentDid;
        openOracleModal(agentDid, trustScore, rank);
        return;
      }

      // New assignment flow
      var userData = null;
      try { userData = JSON.parse(localStorage.getItem('dat_user') || 'null'); } catch(e) {}
      var verifierDid = userData?.did || userData?.id || 'admin';
      var verifierName = userData?.email || userData?.name || 'Admin';

      try {
        var result = await DAT_API.oracle.assign({
          agentDid: agentDid,
          verifierDid: verifierDid,
          verifierName: verifierName,
          expiresInDays: 14
        });

        // Handle 409 conflict — resume existing verification (fallback)
        if (result.conflict) {
          var existingId = result.existingVerificationId;
          if (existingId) {
            oracleCurrentVerificationId = existingId;
            oracleCurrentAgentDid = agentDid;
            openOracleModal(agentDid, trustScore, rank);
            return;
          }
          showNotification(result.message || 'Agent already has an active verification', 'warning');
          return;
        }

        if (result.verification) {
          var vid = result.verification.id;
          // Auto-start and show completion modal
          await DAT_API.oracle.start(vid);
          oracleCurrentVerificationId = vid;
          oracleCurrentAgentDid = agentDid;

          // Update table row to show in_progress status
          updateOracleTableRow(agentDid, 'in_progress');

          openOracleModal(agentDid, trustScore, rank);
        } else {
          showNotification(result.message || 'Failed to assign verification', 'error');
        }
      } catch (error) {
        showNotification(error.message || 'Failed to assign verification', 'error');
      }
    }

    function openOracleModal(agentDid, trustScore, rank) {
      var modal = document.getElementById('oracleModal');
      var info = document.getElementById('oracleAgentInfo');
      if (info) {
        var currentScore = Number(trustScore).toFixed(2);
        var infoHtml = '<strong>Agent:</strong> ' + agentDid + '<br>' +
          '<strong>Trust Score:</strong> ' + currentScore +
          ' | <strong>Rank:</strong> #' + rank;
        info.innerHTML = infoHtml;

        // Fetch consensus history and verification history in parallel
        Promise.allSettled([
          DAT_API.oracle.getConsensus(agentDid),
          DAT_API.oracle.getHistory(agentDid)
        ]).then(function(results) {
          var consensusHtml = '';
          var deltaHtml = '';

          // Consensus summary
          if (results[0].status === 'fulfilled') {
            var consensusData = results[0].value;
            if (consensusData && consensusData.consensus && consensusData.consensus.total > 0) {
              var c = consensusData.consensus;
              consensusHtml = '<div class="consensus-summary">' +
                '<span>History: ' + c.passed + ' passed, ' + c.failed + ' failed, ' + c.uniqueVerifiers + ' verifier' + (c.uniqueVerifiers !== 1 ? 's' : '') + '</span>' +
                '<span class="verdict ' + c.verdict + '">' + c.verdict + '</span>' +
              '</div>';
            }
          }

          // Trust score delta from last verification
          if (results[1].status === 'fulfilled') {
            var historyData = results[1].value;
            if (historyData && historyData.verifications && historyData.verifications.length > 0) {
              var lastVerification = historyData.verifications[0];
              var scoreAtVerification = Number(lastVerification.trustScoreAtVerification);
              var delta = Number(trustScore) - scoreAtVerification;
              var deltaSign = delta >= 0 ? '+' : '';
              var deltaColor = delta > 0 ? '#22c55e' : delta < 0 ? '#ef4444' : '#9ca3af';
              deltaHtml = '<div style="margin-top:6px;font-size:0.8rem;color:var(--color-text-tertiary);">' +
                'Score at last verification: ' + scoreAtVerification.toFixed(2) +
                ' <span style="color:' + deltaColor + ';font-weight:600;">(' + deltaSign + delta.toFixed(2) + ')</span>' +
              '</div>';
            }
          }

          info.innerHTML = infoHtml + deltaHtml + consensusHtml;
        });
      }

      // Reset form
      var findingsEl = document.getElementById('oracleFindings');
      if (findingsEl) findingsEl.value = '';
      var triggerEl = document.getElementById('oracleTriggerInvestigation');
      if (triggerEl) triggerEl.checked = true;
      var triggerGroup = document.getElementById('oracleTriggerGroup');
      if (triggerGroup) triggerGroup.style.display = 'none';
      var resultEl = document.getElementById('oracleResult');
      if (resultEl) resultEl.value = 'passed';

      var oracleModalEl = document.getElementById('oracleModal');
      oracleModalEl.style.display = 'flex';
      oracleModalEl.classList.add('active');
    }

    function updateOracleTableRow(agentDid, newStatus) {
      var rows = document.querySelectorAll('#oracleTable tbody tr');
      rows.forEach(function(row) {
        var btn = row.querySelector('[data-action="oracle-assign"]');
        if (btn && btn.dataset.did === agentDid) {
          // Update status badge
          var statusTd = row.querySelectorAll('td')[3]; // 4th column = Oracle Status
          if (statusTd) {
            var label = newStatus === 'in_progress' ? 'In Progress' : newStatus;
            var badgeClass = newStatus === 'in_progress' ? 'badge-investigating' : '';
            statusTd.innerHTML = '<span class="investigation-badge ' + badgeClass + '">' + label + '</span>';
          }
          // Change button to "Review"
          btn.textContent = 'Review';
        }
      });
    }

    // Show/hide trigger investigation checkbox based on result selection
    (function() {
      var resultSelect = document.getElementById('oracleResult');
      if (resultSelect) {
        resultSelect.addEventListener('change', function() {
          var triggerGroup = document.getElementById('oracleTriggerGroup');
          var triggerCheckbox = document.getElementById('oracleTriggerInvestigation');
          if (this.value === 'failed') {
            if (triggerGroup) triggerGroup.style.display = 'block';
            if (triggerCheckbox) triggerCheckbox.checked = true;
          } else {
            if (triggerGroup) triggerGroup.style.display = 'none';
            if (triggerCheckbox) triggerCheckbox.checked = false;
          }
        });
      }
    })();

    // Oracle modal event listeners
    (function() {
      var closeBtn = document.getElementById('closeOracleModal');
      var cancelBtn = document.getElementById('cancelOracleBtn');
      var submitBtn = document.getElementById('submitOracleBtn');

      function closeOracleModal() {
        var m = document.getElementById('oracleModal');
        m.style.display = 'none';
        m.classList.remove('active');
      }
      if (closeBtn) closeBtn.addEventListener('click', closeOracleModal);
      if (cancelBtn) cancelBtn.addEventListener('click', closeOracleModal);
      var oracleOverlay = document.getElementById('oracleModal');
      if (oracleOverlay) {
        oracleOverlay.addEventListener('click', function(e) {
          if (e.target === oracleOverlay) closeOracleModal();
        });
      }
      if (submitBtn) submitBtn.addEventListener('click', async function() {
        if (!oracleCurrentVerificationId) return;

        var resultEl = document.getElementById('oracleResult');
        var findingsEl = document.getElementById('oracleFindings');
        var triggerEl = document.getElementById('oracleTriggerInvestigation');

        var result = resultEl ? resultEl.value : 'passed';
        var findings = findingsEl ? findingsEl.value.trim() : '';
        var triggerInvestigation = triggerEl ? triggerEl.checked : false;

        if (findings.length < 5) {
          showNotification('Findings must be at least 5 characters', 'error');
          return;
        }

        try {
          var response = await DAT_API.oracle.complete(oracleCurrentVerificationId, {
            result: result,
            findings: findings,
            triggerInvestigation: triggerInvestigation
          });

          closeOracleModal();

          if (result === 'passed') {
            showNotification('Verification passed — Oracle Verified badge awarded', 'success');
          } else {
            showNotification('Verification failed' + (triggerInvestigation ? ' — investigation triggered' : ''), 'info');
          }

          // Refresh oracle data
          loadOracleData();
          // Also refresh investigations if investigation was triggered
          if (triggerInvestigation) loadInvestigations();

        } catch (error) {
          showNotification(error.message || 'Failed to complete verification', 'error');
        }
      });
    })();

    // Review modal event listeners
    (function() {
      var closeBtn = document.getElementById('closeReviewModal');
      var overlay = document.getElementById('reviewModal');

      function closeReviewModal() {
        var modal = document.getElementById('reviewModal');
        if (modal) { modal.classList.remove('active'); modal.style.display = 'none'; }
        reviewState = { agentDid: null, agent: null, selectedAction: null, triggerSignalId: null };
        stopDvnPolling();
      }

      if (closeBtn) closeBtn.addEventListener('click', closeReviewModal);
      if (overlay) {
        overlay.addEventListener('click', function(e) {
          if (e.target === overlay) closeReviewModal();
        });
      }

      // Sub-tab switching
      document.querySelectorAll('.review-subtab').forEach(function(tab) {
        tab.addEventListener('click', function() {
          document.querySelectorAll('.review-subtab').forEach(function(t) { t.classList.remove('active'); });
          document.querySelectorAll('.review-panel').forEach(function(p) { p.classList.remove('active'); });
          tab.classList.add('active');
          var panelId = 'panel-' + tab.dataset.panel;
          var panel = document.getElementById(panelId);
          if (panel) panel.classList.add('active');
        });
      });

      // Gavel button click delegation
      var gavelGrid = document.getElementById('reviewGavelGrid');
      if (gavelGrid) {
        gavelGrid.addEventListener('click', function(e) {
          var btn = e.target.closest('.gavel-btn');
          if (!btn) return;
          var action = btn.dataset.gavel;

          // Hard Reset: show intermediate consequences warning before audit form
          if (action === 'hardreset') {
            showHardResetConfirmation(function() {
              proceedToAuditForm(action, btn, gavelGrid);
            });
            return;
          }

          proceedToAuditForm(action, btn, gavelGrid);
        });
      }

      function showHardResetConfirmation(onConfirm) {
        // Build agent context for the warning
        var agent = investigationsState.agents.find(function(a) { return a.agentDid === reviewState.agentDid; });
        var did = reviewState.agentDid || '';
        var shortDid = truncateDid(did);
        var preFreezeScores = (agent && agent.preFreezeScores) || {};
        var hasBond = agent && agent.bondAmount && Number(agent.bondAmount) > 0;
        var bondAmount = hasBond ? Number(agent.bondAmount) : 0;

        var overlay = document.createElement('div');
        overlay.className = 'hardreset-confirm-overlay';
        overlay.innerHTML =
          '<div class="hardreset-confirm-box">' +
            '<div class="hardreset-confirm-icon">&#9760;</div>' +
            '<div class="hardreset-confirm-title">Permanent Hard Reset</div>' +
            '<div class="hardreset-confirm-agent">' + escapeHtml(shortDid) + '</div>' +
            '<div class="hardreset-confirm-warning">This action is <strong>irreversible</strong>. The following consequences will take immediate effect:</div>' +
            '<ul class="hardreset-consequences">' +
              '<li><span class="consequence-icon">&#128308;</span>Trust score reset to <strong>0</strong>' +
                (preFreezeScores.trustScore ? ' (was ' + Number(preFreezeScores.trustScore).toFixed(1) + ' pre-freeze)' : '') + '</li>' +
              '<li><span class="consequence-icon">&#128308;</span>All pillar scores (R/P/C/S) reset to <strong>0</strong></li>' +
              '<li><span class="consequence-icon">&#128308;</span>Agent permanently <strong>blacklisted</strong> — cannot earn trust again</li>' +
              '<li><span class="consequence-icon">&#128308;</span>Excluded from leaderboard, badges, and verification</li>' +
              '<li><span class="consequence-icon">&#128308;</span>Shadow scores and pre-freeze data permanently cleared</li>' +
              (hasBond ? '<li><span class="consequence-icon">&#128308;</span>Active bond of <strong>' + bondAmount.toLocaleString() + '</strong> will be subject to slash</li>' : '') +
            '</ul>' +
            '<div class="hardreset-confirm-actions">' +
              '<button class="hardreset-cancel-btn">Cancel</button>' +
              '<button class="hardreset-proceed-btn">I Understand — Proceed</button>' +
            '</div>' +
          '</div>';

        document.body.appendChild(overlay);

        // Fade in
        requestAnimationFrame(function() { overlay.classList.add('visible'); });

        overlay.querySelector('.hardreset-cancel-btn').addEventListener('click', function() {
          overlay.classList.remove('visible');
          setTimeout(function() { overlay.remove(); }, 200);
        });

        overlay.querySelector('.hardreset-proceed-btn').addEventListener('click', function() {
          overlay.classList.remove('visible');
          setTimeout(function() { overlay.remove(); }, 200);
          onConfirm();
        });

        overlay.addEventListener('click', function(ev) {
          if (ev.target === overlay) {
            overlay.classList.remove('visible');
            setTimeout(function() { overlay.remove(); }, 200);
          }
        });
      }

      function proceedToAuditForm(action, btn, gavelGrid) {
        reviewState.selectedAction = action;

        // Highlight selected button
        gavelGrid.querySelectorAll('.gavel-btn').forEach(function(b) { b.classList.remove('selected'); });
        btn.classList.add('selected');

        // Show audit form
        var auditForm = document.getElementById('reviewAuditForm');
        if (auditForm) auditForm.style.display = 'block';

        // Style confirm button based on action
        var confirmBtn = document.getElementById('confirmReviewAction');
        if (confirmBtn) {
          if (action === 'exonerate') {
            confirmBtn.textContent = 'Confirm Exoneration';
            confirmBtn.style.background = '#059669';
            confirmBtn.style.borderColor = '#059669';
          } else if (action === 'extend') {
            confirmBtn.textContent = 'Confirm Extension';
            confirmBtn.style.background = '';
            confirmBtn.style.borderColor = '';
          } else if (action === 'convict') {
            confirmBtn.textContent = 'Confirm Freeze';
            confirmBtn.style.background = '#2563eb';
            confirmBtn.style.borderColor = '#2563eb';
          } else if (action === 'hardreset') {
            confirmBtn.textContent = 'Confirm Hard Reset';
            confirmBtn.style.background = '#dc2626';
            confirmBtn.style.borderColor = '#dc2626';
          }
        }

        // Focus the resolution textarea
        var resEl = document.getElementById('reviewResolution');
        if (resEl) setTimeout(function() { resEl.focus(); }, 100);
      }

      // Cancel action (back to gavel selection)
      var cancelActionBtn = document.getElementById('cancelReviewAction');
      if (cancelActionBtn) {
        cancelActionBtn.addEventListener('click', function() {
          var auditForm = document.getElementById('reviewAuditForm');
          if (auditForm) auditForm.style.display = 'none';
          reviewState.selectedAction = null;
          if (gavelGrid) {
            gavelGrid.querySelectorAll('.gavel-btn').forEach(function(b) { b.classList.remove('selected'); });
          }
        });
      }

      // Confirm action
      var confirmBtn = document.getElementById('confirmReviewAction');
      if (confirmBtn) {
        confirmBtn.addEventListener('click', async function() {
          if (!reviewState.agentDid || !reviewState.selectedAction) return;

          var resolutionEl = document.getElementById('reviewResolution');
          var evidenceEl = document.getElementById('reviewEvidenceUrl');
          var resolution = resolutionEl ? resolutionEl.value.trim() : '';
          var evidence = evidenceEl ? evidenceEl.value.trim() : '';

          if (resolution.length < 10) {
            showNotification('Resolution must be at least 10 characters', 'error');
            if (resolutionEl) resolutionEl.focus();
            return;
          }

          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Processing...';

          try {
            DAT_API.init();
            var action = reviewState.selectedAction;
            var agentDid = reviewState.agentDid;

            if (action === 'exonerate') {
              var exonerateData = { reason: resolution };
              if (evidence) exonerateData.evidence = evidence;
              if (reviewState.triggerSignalId) exonerateData.neutralizeSignalId = reviewState.triggerSignalId;
              var result = await DAT_API.reputation.exonerate(agentDid, exonerateData, adminSecret || undefined);
              showNotification('Agent exonerated — Trust restored to ' + (result.finalTrustScore || '?').toFixed ? result.finalTrustScore.toFixed(2) : result.finalTrustScore, 'success');
            } else if (action === 'extend') {
              await DAT_API.reputation.setInvestigationState(agentDid, 'investigating', resolution, adminSecret || undefined);
              showNotification('Investigation extended for ' + truncateDid(agentDid), 'success');
            } else if (action === 'convict') {
              await DAT_API.reputation.escrowAction(agentDid, 'freeze', resolution, adminSecret || undefined);
              showNotification('Agent frozen — score locked at 30', 'success');
            } else if (action === 'hardreset') {
              await DAT_API.reputation.escrowAction(agentDid, 'blacklist', resolution, adminSecret || undefined);
              showNotification('Agent blacklisted — permanent ban', 'warning');
            }

            closeReviewModal();
            await loadInvestigations();
          } catch (error) {
            showNotification('Action failed: ' + (error.message || 'Unknown error'), 'error');
          } finally {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm Action';
          }
        });
      }

      // Character counter for resolution textarea
      var resolutionEl = document.getElementById('reviewResolution');
      var counterEl = document.getElementById('resolutionCounter');
      if (resolutionEl && counterEl) {
        resolutionEl.addEventListener('input', function() {
          counterEl.textContent = resolutionEl.value.length + ' / 2000';
        });
      }
    })();

    // ========================================================================
    // BODY-LEVEL TOOLTIPS (avoids overflow:hidden clipping on stat-cards)
    // ========================================================================
    (function() {
      var tip = document.createElement('div');
      tip.className = 'dat-tooltip';
      document.body.appendChild(tip);

      var hideTimer = null;

      document.addEventListener('mouseenter', function(e) {
        if (!e.target || !e.target.closest) return;
        var target = e.target.closest('[data-tooltip]');
        if (!target) return;
        clearTimeout(hideTimer);
        tip.textContent = target.dataset.tooltip;
        tip.classList.add('visible');
        positionTooltip(target);
      }, true);

      document.addEventListener('mouseleave', function(e) {
        if (!e.target || !e.target.closest) return;
        var target = e.target.closest('[data-tooltip]');
        if (!target) return;
        hideTimer = setTimeout(function() {
          tip.classList.remove('visible');
        }, 80);
      }, true);

      function positionTooltip(el) {
        var rect = el.getBoundingClientRect();
        // Measure tooltip size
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
        if (top < 8) {
          // Show below if no room above
          top = rect.bottom + 8;
        }

        tip.style.left = left + 'px';
        tip.style.top = top + 'px';
      }
    })();

    // ========================================================================
    // API KEYS (TaaS) TAB
    // ========================================================================

    var apiKeysLoaded = false;
    var apiKeysData = [];

    async function loadApiKeys() {
      try {
        var result = await DAT_API.taas.listKeys();
        apiKeysData = result.keys || [];
        renderApiKeysTable(apiKeysData);
        renderApiKeyStats(apiKeysData);
        apiKeysLoaded = true;
      } catch (error) {
        console.error('Failed to load API keys:', error);
        var tbody = document.getElementById('apiKeysTableBody');
        if (tbody) {
          tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--color-text-tertiary);">Failed to load API keys: ' + (error.message || 'Unknown error') + '</td></tr>';
        }
      }
    }

    function renderApiKeyStats(keys) {
      var total = keys.length;
      var active = keys.filter(function(k) { return k.enabled; }).length;
      var disabled = total - active;
      var usage = keys.reduce(function(sum, k) { return sum + (k.currentMonthUsage || 0); }, 0);

      var statTotal = document.getElementById('apiKeyStatTotal');
      var statActive = document.getElementById('apiKeyStatActive');
      var statDisabled = document.getElementById('apiKeyStatDisabled');
      var statUsage = document.getElementById('apiKeyStatUsage');

      if (statTotal) statTotal.textContent = total;
      if (statActive) statActive.textContent = active;
      if (statDisabled) statDisabled.textContent = disabled;
      if (statUsage) statUsage.textContent = usage.toLocaleString();
    }

    function renderApiKeysTable(keys) {
      var tbody = document.getElementById('apiKeysTableBody');
      if (!tbody) return;

      if (keys.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No API keys created yet.</p><p style="color:var(--color-text-tertiary);font-size:0.75rem;margin-top:0.5rem;">Click "Create Key" to generate a TaaS API key.</p></td></tr>';
        return;
      }

      var rows = keys.map(function(key) {
        var tierColors = { free: '#94a3b8', starter: '#22c55e', pro: '#818cf8', enterprise: '#f59e0b' };
        var tierColor = tierColors[key.tier] || '#94a3b8';
        var quotaDisplay = key.monthlyQuota >= 999999999 ? 'unlimited' : key.monthlyQuota.toLocaleString();
        var usageDisplay = (key.currentMonthUsage || 0).toLocaleString() + ' / ' + quotaDisplay;
        var lastUsed = key.lastUsedAt ? timeAgo(new Date(key.lastUsedAt)) : 'Never';
        var statusBadge = key.enabled
          ? '<span class="inv-state-badge active" style="font-size:0.625rem;">Active</span>'
          : '<span class="inv-state-badge blacklisted" style="font-size:0.625rem;">Disabled</span>';

        return '<tr>' +
          '<td style="font-family:\'JetBrains Mono\',monospace;font-size:0.75rem;color:#22d3ee;">' + escapeHtml(key.keyPrefix) + '...</td>' +
          '<td>' + escapeHtml(key.ownerName) + '<div style="font-size:0.625rem;color:var(--color-text-tertiary);">' + escapeHtml(key.ownerEmail || '') + '</div></td>' +
          '<td><span style="color:' + tierColor + ';font-size:0.75rem;font-weight:600;text-transform:uppercase;">' + key.tier + '</span></td>' +
          '<td style="font-size:0.75rem;">' + usageDisplay + '</td>' +
          '<td style="font-size:0.75rem;color:var(--color-text-tertiary);">' + lastUsed + '</td>' +
          '<td>' + statusBadge + '</td>' +
          '<td>' +
            '<button onclick="toggleApiKey(\'' + key.id + '\', ' + !key.enabled + ')" style="background:none;border:1px solid var(--color-border);color:var(--color-text-secondary);padding:0.25rem 0.5rem;border-radius:var(--radius-sm);cursor:pointer;font-size:0.6875rem;margin-right:0.25rem;">' + (key.enabled ? 'Disable' : 'Enable') + '</button>' +
            '<button onclick="deleteApiKey(\'' + key.id + '\', \'' + escapeHtml(key.keyPrefix) + '\')" style="background:none;border:1px solid rgba(239,68,68,0.3);color:#ef4444;padding:0.25rem 0.5rem;border-radius:var(--radius-sm);cursor:pointer;font-size:0.6875rem;">Revoke</button>' +
          '</td>' +
        '</tr>';
      });

      tbody.innerHTML = rows.join('');
    }

    function timeAgo(date) {
      var now = new Date();
      var diff = Math.floor((now - date) / 1000);
      if (diff < 60) return diff + 's ago';
      if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
      if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
      return Math.floor(diff / 86400) + 'd ago';
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // Expose global functions for inline onclick handlers
    window.openCreateKeyModal = function() {
      var modal = document.getElementById('createKeyModal');
      modal.style.display = 'flex';
      modal.classList.add('active');
      document.getElementById('createKeyOwnerName').value = '';
      document.getElementById('createKeyOwnerEmail').value = '';
      document.getElementById('createKeyOrgDid').value = '';
      document.getElementById('createKeyTier').value = 'free';
    };

    window.submitCreateKey = async function() {
      var ownerName = document.getElementById('createKeyOwnerName').value.trim();
      var ownerEmail = document.getElementById('createKeyOwnerEmail').value.trim();
      var orgDid = document.getElementById('createKeyOrgDid').value.trim();
      var tier = document.getElementById('createKeyTier').value;

      if (!ownerName || ownerName.length < 2) {
        showNotification('Owner name must be at least 2 characters', 'error');
        return;
      }
      if (!ownerEmail || !ownerEmail.includes('@')) {
        showNotification('Valid email required', 'error');
        return;
      }

      try {
        var data = { ownerName: ownerName, ownerEmail: ownerEmail, tier: tier };
        if (orgDid) data.organizationDid = orgDid;

        var result = await DAT_API.taas.createKey(data);

        // Close create modal
        var createModal = document.getElementById('createKeyModal');
        createModal.classList.remove('active');
        createModal.style.display = 'none';

        // Show the created key
        document.getElementById('createdKeyDisplay').textContent = result.apiKey;
        var keyModal = document.getElementById('keyCreatedModal');
        keyModal.style.display = 'flex';
        keyModal.classList.add('active');

        showNotification('API key created: ' + result.keyPrefix + '...', 'success');
        loadApiKeys(); // Refresh the table
      } catch (error) {
        showNotification('Failed to create key: ' + (error.message || 'Unknown error'), 'error');
      }
    };

    window.copyCreatedKey = function() {
      var keyText = document.getElementById('createdKeyDisplay').textContent;
      navigator.clipboard.writeText(keyText).then(function() {
        showNotification('API key copied to clipboard', 'success');
      }).catch(function() {
        // Fallback for older browsers
        var textarea = document.createElement('textarea');
        textarea.value = keyText;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        showNotification('API key copied to clipboard', 'success');
      });
    };

    window.toggleApiKey = async function(id, enable) {
      try {
        await DAT_API.taas.updateKey(id, { enabled: enable });
        showNotification('API key ' + (enable ? 'enabled' : 'disabled'), 'success');
        loadApiKeys();
      } catch (error) {
        showNotification('Failed to update key: ' + (error.message || 'Unknown error'), 'error');
      }
    };

    window.deleteApiKey = async function(id, prefix) {
      if (!confirm('Revoke API key ' + prefix + '...? This cannot be undone.')) return;

      try {
        await DAT_API.taas.deleteKey(id);
        showNotification('API key revoked', 'success');
        loadApiKeys();
      } catch (error) {
        showNotification('Failed to revoke key: ' + (error.message || 'Unknown error'), 'error');
      }
    };

    // ========================================================================
    // SILENT AGENTS TAB
    // ========================================================================

    async function loadSilentAgents() {
      if (!adminSecret && !isSessionAdmin) return;

      try {
        DAT_API.init();
        var tierFilter = document.getElementById('silentTierFilter');
        var params = { minDaysSilent: 1, limit: 200 };
        if (tierFilter && tierFilter.value !== 'all') {
          params.tier = tierFilter.value;
        }
        var result = await DAT_API.reputation.getSilent(params);
        var agents = result.agents || result.data?.agents || [];
        var summary = result.summary || result.data?.summary || {};

        // Update stat cards
        var warningCount = 0, penalizedCount = 0, dormantCount = 0;
        for (var i = 0; i < agents.length; i++) {
          var t = agents[i].activityTier;
          if (t === 'warning') warningCount++;
          else if (t === 'penalized') penalizedCount++;
          else if (t === 'dormant') dormantCount++;
        }
        var wEl = document.getElementById('silentWarningCount');
        var pEl = document.getElementById('silentPenalizedCount');
        var dEl = document.getElementById('silentDormantCount');
        var lsEl = document.getElementById('silentLastScan');
        if (wEl) wEl.textContent = warningCount;
        if (pEl) pEl.textContent = penalizedCount;
        if (dEl) dEl.textContent = dormantCount;
        if (lsEl && summary.lastWatchdogRun) {
          var scanTime = summary.lastWatchdogRun.timestamp ? new Date(summary.lastWatchdogRun.timestamp) : null;
          lsEl.textContent = scanTime ? getTimeAgo(scanTime) : '\u2014';
          if (summary.lastWatchdogRun.durationMs) {
            lsEl.title = 'Duration: ' + summary.lastWatchdogRun.durationMs + 'ms, Scanned: ' + (summary.lastWatchdogRun.scannedCount || 0) + ' agents';
          }
        }

        // Update tab badge
        var silentCountEl = document.getElementById('silentCount');
        if (silentCountEl) {
          silentCountEl.textContent = agents.length;
          if (agents.length > 0) silentCountEl.removeAttribute('data-zero');
          else silentCountEl.setAttribute('data-zero', '');
        }

        renderSilentTable(agents);
      } catch (error) {
        console.error('Failed to load silent agents:', error);
        var tbody = document.getElementById('silentTableBody');
        if (tbody) {
          tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:3rem;color:var(--color-text-tertiary);">Failed to load silent agents: ' + escapeHtml(error.message || 'Unknown error') + '</td></tr>';
        }
      }
    }

    function renderSilentTable(agents) {
      var tbody = document.getElementById('silentTableBody');
      if (!tbody) return;

      if (agents.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No silent agents found</p><p style="color:var(--color-text-tertiary);font-size:0.875rem;margin-top:0.5rem;">All agents are reporting within expected intervals</p></td></tr>';
        return;
      }

      var _charts = window.DATCharts;
      tbody.innerHTML = agents.map(function(agent) {
        var did = agent.agentDid;
        var tier = agent.activityTier || 'warning';
        var trustScore = Number(agent.trustScore) || 0;
        var daysSilent = agent.daysSilent || 0;
        var expectedDays = agent.expectedActivityDays || 7;
        var lastActivity = agent.lastActivity ? new Date(agent.lastActivity) : null;
        var invState = agent.investigationState || 'active';

        // Agent icon
        var iconHtml = '';
        if (_charts && _charts.createAgentIcon) {
          var iconState = invState === 'blacklisted' ? 'blacklisted' : (invState !== 'active' ? 'quarantine' : (tier === 'dormant' ? 'quarantine' : 'active'));
          iconHtml = _charts.createAgentIcon(iconState, 28, { trustScore: trustScore });
        }

        // Tier badge
        var tierLabel = tier.charAt(0).toUpperCase() + tier.slice(1);
        var tierBadge = '<span class="inv-tier-badge ' + tier + '">' + tierLabel + '</span>';

        // Trust score
        var trustClass = trustScore >= 70 ? 'high' : trustScore >= 40 ? 'medium' : 'low';
        var trustCell = '<span class="trust-score ' + trustClass + '">' + trustScore.toFixed(1) + '</span>';

        // Days silent — color coded
        var dayColor = daysSilent >= expectedDays * 4 ? '#ef4444' : daysSilent >= expectedDays * 2 ? '#f97316' : '#f59e0b';
        var daysCell = '<span style="color:' + dayColor + ';font-weight:600;">' + Math.round(daysSilent) + '</span>';

        // Last activity
        var activityCell = lastActivity ? getTimeAgo(lastActivity) : '\u2014';

        // Investigation state badge
        var invBadge = '';
        if (invState === 'frozen') invBadge = '<span class="inv-state-badge frozen">Frozen</span>';
        else if (invState === 'blacklisted') invBadge = '<span class="inv-state-badge blacklisted">Blacklisted</span>';
        else if (invState === 'investigating') invBadge = '<span class="inv-state-badge investigating">Investigating</span>';
        else invBadge = '<span class="inv-state-badge active">Active</span>';

        // Action buttons
        var actions = '';
        if (invState !== 'blacklisted') {
          if (invState === 'investigating') {
            actions += '<button class="inv-action-btn escalate" disabled title="Already under investigation">Investigating</button>';
          } else {
            actions += '<button class="inv-action-btn escalate" data-action="escalate" data-did="' + escapeHtml(did) + '" title="Escalate to investigation state">Escalate</button>';
          }
          actions += ' <button class="inv-action-btn dvn-audit" data-action="dvn-audit" data-did="' + escapeHtml(did) + '" data-tier="' + tier + '" data-days="' + Math.round(daysSilent) + '" title="Request DVN silence audit — verifiers will ping the agent">DVN Audit</button>';
        } else {
          actions = '<span class="inv-permanent">Blacklisted</span>';
        }

        return '<tr>' +
          '<td class="did-cell"><div style="display:flex;align-items:center;gap:8px;">' + iconHtml + truncateDid(did) + '</div></td>' +
          '<td>' + tierBadge + '</td>' +
          '<td>' + trustCell + '</td>' +
          '<td style="text-align:center;">' + daysCell + '</td>' +
          '<td style="text-align:center;">' + expectedDays + '</td>' +
          '<td style="color:var(--color-text-tertiary);font-size:0.8125rem;">' + activityCell + '</td>' +
          '<td>' + invBadge + '</td>' +
          '<td style="white-space:nowrap;">' + actions + '</td>' +
          '</tr>';
      }).join('');
    }

    async function escalateSilentAgent(agentDid) {
      try {
        DAT_API.init();
        await DAT_API.reputation.setInvestigationState(agentDid, 'investigating', 'Silent agent escalation — admin watchdog');
        showNotification('Escalated ' + truncateDid(agentDid) + ' to investigation', 'success');
        loadSilentAgents();
        loadInvestigations(); // Refresh investigations tab too
      } catch (error) {
        showNotification('Escalation failed: ' + (error.message || 'Unknown error'), 'error');
      }
    }

    async function requestSilenceDvnAudit(agentDid, tier, daysSilent) {
      try {
        DAT_API.init();
        var orgDid = localStorage.getItem('dat_org_did') || 'did:dat:testnet:admin';
        await DAT_API.dvn.createRound({
          agentDid: agentDid,
          requestedLevel: 'standard',
          requesterDid: orgDid,
          metadata: {
            type: 'silence_audit',
            activityTier: tier || 'unknown',
            daysSilent: parseInt(daysSilent) || 0,
            trigger: 'admin_watchdog'
          }
        });
        showNotification('DVN silence audit requested for ' + truncateDid(agentDid), 'success');
        loadSilentAgents();
      } catch (error) {
        showNotification('DVN audit request failed: ' + (error.message || 'Unknown error'), 'error');
      }
    }

  // ============================================================================
  // x402 Payments Tab
  // ============================================================================

  async function loadX402Data() {
    try {
      const [statsRes, paymentsRes, configRes] = await Promise.allSettled([
        DAT_API.x402.getStats(),
        DAT_API.x402.getPayments({ limit: 50 }),
        DAT_API.x402.getConfig(),
      ]);

      if (statsRes.status === 'fulfilled' && statsRes.value?.data) {
        renderX402Stats(statsRes.value.data);
      }
      if (paymentsRes.status === 'fulfilled' && paymentsRes.value?.data) {
        renderX402Payments(paymentsRes.value.data.payments || []);
      }
      if (configRes.status === 'fulfilled' && configRes.value?.data) {
        renderX402Config(configRes.value.data.tiers || []);
      }

      // Load spend data in parallel (admin-only, non-fatal)
      loadX402SpendData();
    } catch (err) {
      console.error('Failed to load x402 data:', err);
    }
  }

  function renderX402Stats(stats) {
    const el = (id) => document.getElementById(id);
    if (el('x402-total-revenue')) el('x402-total-revenue').textContent = '$' + parseFloat(stats.totalRevenue || 0).toFixed(4);
    if (el('x402-total-payments')) el('x402-total-payments').textContent = stats.totalPayments || 0;
    if (el('x402-avg-price')) el('x402-avg-price').textContent = '$' + parseFloat(stats.averagePrice || 0).toFixed(4);
    if (el('x402-network')) {
      const network = stats.network || '—';
      const label = network === 'eip155:84532' ? 'Base Sepolia' : network === 'eip155:8453' ? 'Base' : network;
      el('x402-network').textContent = label;
    }
  }

  function renderX402Config(tiers) {
    const container = document.getElementById('x402-pricing-badges');
    if (!container) return;
    if (!tiers.length) return;
    // Keep the "Tiers" label, append badge chips
    var label = container.querySelector('span');
    container.innerHTML = '';
    if (label) container.appendChild(label);
    tiers.forEach(function(t) {
      var isFree = parseFloat(t.priceUSD) === 0;
      var colors = {
        trusted: { bg: 'rgba(34,197,94,0.12)', border: 'rgba(34,197,94,0.3)', text: '#22c55e' },
        minimal: { bg: 'rgba(99,102,241,0.12)', border: 'rgba(99,102,241,0.3)', text: '#a5b4fc' },
        standard: { bg: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.3)', text: '#fbbf24' },
        elevated: { bg: 'rgba(96,165,250,0.12)', border: 'rgba(96,165,250,0.3)', text: '#60a5fa' },
        untrusted: { bg: 'rgba(248,113,113,0.12)', border: 'rgba(248,113,113,0.3)', text: '#f87171' }
      };
      var c = colors[t.label] || colors.standard;
      var chip = document.createElement('span');
      chip.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:6px;font-size:0.7rem;font-weight:600;background:' + c.bg + ';border:1px solid ' + c.border + ';color:' + c.text + ';';
      chip.innerHTML = '<span style="opacity:0.7;">' + t.minTrust + '-' + t.maxTrust + '</span> ' + (isFree ? 'Free' : '$' + t.priceUSD);
      chip.title = t.label + ' tier: trust ' + t.minTrust + '–' + t.maxTrust;
      container.appendChild(chip);
    });
  }

  function renderX402Payments(payments) {
    const tbody = document.getElementById('x402-payments-tbody');
    if (!tbody) return;
    if (!payments.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:2rem;"><p style="color:var(--color-text-tertiary);">No payments recorded yet</p></td></tr>';
      return;
    }
    tbody.innerHTML = payments.map(p => {
      const shortDid = p.agentDid.length > 30 ? p.agentDid.slice(0, 20) + '...' + p.agentDid.slice(-8) : p.agentDid;
      const time = new Date(p.timestamp).toLocaleString();
      const isFree = parseFloat(p.amount) === 0;
      const amount = isFree ? 'Free' : '$' + p.amount;
      return `
        <tr>
          <td title="${p.agentDid}" style="font-family:var(--font-mono,monospace);font-size:0.75rem;">${shortDid}</td>
          <td style="font-weight:600;${isFree ? 'color:var(--color-success);' : ''}">${amount}</td>
          <td style="font-variant-numeric:tabular-nums;">${p.trustScore}</td>
          <td><span class="agent-status investigating" style="font-size:0.7rem;">${p.priceTier}</span></td>
          <td style="font-size:0.75rem;color:var(--color-text-tertiary);">${time}</td>
        </tr>
      `;
    }).join('');
  }

  // ========================================================================
  // x402 SPEND AGGREGATION
  // ========================================================================

  async function loadX402SpendData() {
    var orgDid = '';
    try {
      var stored = localStorage.getItem('dat_org');
      if (stored) orgDid = JSON.parse(stored).did || '';
    } catch (_) {}
    if (!orgDid) return;

    try {
      var [topRes, threshRes, alertsRes, spend7Res, spend30Res] = await Promise.allSettled([
        DAT_API.x402.getTopSpenders(7, 10),
        DAT_API.x402.getThresholds(orgDid),
        DAT_API.x402.getAlerts(orgDid, 20),
        DAT_API.x402.getOrgSpend(orgDid, 7),
        DAT_API.x402.getOrgSpend(orgDid, 30),
      ]);

      // Spend overview cards
      if (spend7Res.status === 'fulfilled' && spend7Res.value?.data) {
        renderSpendOverview(spend7Res.value.data, spend30Res.status === 'fulfilled' ? spend30Res.value?.data : null);
      }

      // Top spenders table
      if (topRes.status === 'fulfilled' && topRes.value?.data) {
        renderTopSpenders(topRes.value.data.topAgents || []);
      }

      // Threshold config
      if (threshRes.status === 'fulfilled' && threshRes.value?.data) {
        renderThresholdForm(threshRes.value.data);
      }

      // Alert history
      if (alertsRes.status === 'fulfilled' && alertsRes.value?.data) {
        renderAlertHistory(alertsRes.value.data.alerts || []);
      }
    } catch (err) {
      console.error('Failed to load x402 spend data:', err);
    }
  }

  function renderSpendOverview(data7d, data30d) {
    var el = function(id) { return document.getElementById(id); };
    var breakdown = data7d.dailyBreakdown || [];

    // Today = last entry in 7-day breakdown
    var todaySpend = breakdown.length > 0 ? breakdown[breakdown.length - 1].spend : 0;
    if (el('x402-spend-today')) el('x402-spend-today').textContent = '$' + todaySpend.toFixed(4);

    // 7-day total
    var total7d = breakdown.reduce(function(s, d) { return s + d.spend; }, 0);
    if (el('x402-spend-7d')) el('x402-spend-7d').textContent = '$' + total7d.toFixed(4);

    // 30-day total
    if (data30d && data30d.dailyBreakdown) {
      var total30d = data30d.dailyBreakdown.reduce(function(s, d) { return s + d.spend; }, 0);
      if (el('x402-spend-30d')) el('x402-spend-30d').textContent = '$' + total30d.toFixed(4);
    }

    // Sparkline for 7-day trend
    if (el('x402-spend-sparkline') && typeof DATCharts !== 'undefined' && breakdown.length > 1) {
      var values = breakdown.map(function(d) { return d.spend; });
      el('x402-spend-sparkline').innerHTML = DATCharts.createSparkline(values, 120, 24, { color: '#a5b4fc' });
    }
  }

  function renderTopSpenders(agents) {
    var tbody = document.getElementById('x402-top-spenders-tbody');
    if (!tbody) return;
    if (!agents.length) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:1.5rem;"><p style="color:var(--color-text-tertiary);font-size:0.8rem;">No spend data yet</p></td></tr>';
      return;
    }
    tbody.innerHTML = agents.map(function(a) {
      var shortDid = a.agentDid.length > 30 ? a.agentDid.slice(0, 16) + '...' + a.agentDid.slice(-6) : a.agentDid;
      var shortOrg = a.orgDid ? (a.orgDid.length > 20 ? a.orgDid.slice(0, 12) + '...' + a.orgDid.slice(-4) : a.orgDid) : '—';
      return '<tr>' +
        '<td title="' + a.agentDid + '" style="font-family:var(--font-mono,monospace);font-size:0.75rem;">' + shortDid + '</td>' +
        '<td title="' + (a.orgDid || '') + '" style="font-size:0.75rem;color:var(--color-text-secondary);">' + shortOrg + '</td>' +
        '<td style="font-weight:600;color:#a5b4fc;">$' + a.totalSpend.toFixed(4) + '</td>' +
        '<td style="font-variant-numeric:tabular-nums;">' + a.paymentCount + '</td>' +
        '</tr>';
    }).join('');
  }

  function renderThresholdForm(config) {
    var el = function(id) { return document.getElementById(id); };
    if (el('x402-threshold-agent-daily')) el('x402-threshold-agent-daily').value = config.agentDailyLimit || 0;
    if (el('x402-threshold-org-daily')) el('x402-threshold-org-daily').value = config.orgDailyLimit || 0;
    if (el('x402-threshold-org-monthly')) el('x402-threshold-org-monthly').value = config.orgMonthlyLimit || 0;
    if (el('x402-threshold-enabled')) el('x402-threshold-enabled').checked = !!config.enabled;
    var channels = config.alertChannels || [];
    if (el('x402-channel-telegram')) el('x402-channel-telegram').checked = channels.indexOf('telegram') >= 0;
    if (el('x402-channel-slack')) el('x402-channel-slack').checked = channels.indexOf('slack') >= 0;
    if (el('x402-channel-siem')) el('x402-channel-siem').checked = channels.indexOf('siem') >= 0;
  }

  function renderAlertHistory(alerts) {
    var container = document.getElementById('x402-alerts-container');
    if (!container) return;
    if (!alerts.length) {
      container.innerHTML = '<p style="color:var(--color-text-tertiary);font-size:0.8rem;text-align:center;padding:0.75rem;">No alerts yet</p>';
      return;
    }

    // Update alerts stat card
    var alertsEl = document.getElementById('x402-active-alerts');
    if (alertsEl) {
      alertsEl.textContent = alerts.length;
      alertsEl.style.color = alerts.length > 0 ? '#f87171' : '';
    }

    container.innerHTML = alerts.map(function(a) {
      var icon = a.alertType === 'agent_daily' ? '🔴' : a.alertType === 'org_daily' ? '🟠' : '🟡';
      var label = a.alertType.replace(/_/g, ' ');
      var time = relativeTime(a.timestamp);
      var spend = '$' + parseFloat(a.currentSpend).toFixed(4);
      var limit = '$' + parseFloat(a.limit).toFixed(4);
      return '<div style="display:flex;align-items:center;gap:0.5rem;padding:0.4rem 0;border-bottom:1px solid var(--color-border);font-size:0.8rem;">' +
        '<span>' + icon + '</span>' +
        '<span style="font-weight:600;min-width:70px;">' + label + '</span>' +
        '<span style="color:var(--color-text-secondary);">' + spend + '/' + limit + '</span>' +
        '<span style="margin-left:auto;color:var(--color-text-tertiary);font-size:0.7rem;">' + time + '</span>' +
        '</div>';
    }).join('');
  }

  function relativeTime(ts) {
    var diff = Date.now() - new Date(ts).getTime();
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + 'm ago';
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'h ago';
    var days = Math.floor(hours / 24);
    return days + 'd ago';
  }

  // Global: called by onclick on date range buttons
  window.loadX402TopSpenders = async function(days) {
    // Update button active states
    var btn7 = document.getElementById('x402-top-7d-btn');
    var btn30 = document.getElementById('x402-top-30d-btn');
    if (btn7 && btn30) {
      if (days === 7) {
        btn7.style.background = 'rgba(165,180,252,0.15)';
        btn7.style.borderColor = 'rgba(165,180,252,0.3)';
        btn7.style.color = '#a5b4fc';
        btn30.style.background = 'transparent';
        btn30.style.borderColor = 'var(--color-border)';
        btn30.style.color = 'var(--color-text-secondary)';
      } else {
        btn30.style.background = 'rgba(165,180,252,0.15)';
        btn30.style.borderColor = 'rgba(165,180,252,0.3)';
        btn30.style.color = '#a5b4fc';
        btn7.style.background = 'transparent';
        btn7.style.borderColor = 'var(--color-border)';
        btn7.style.color = 'var(--color-text-secondary)';
      }
    }
    try {
      var res = await DAT_API.x402.getTopSpenders(days, 10);
      if (res && res.data) {
        renderTopSpenders(res.data.topAgents || []);
      }
    } catch (err) {
      console.error('Failed to load top spenders:', err);
    }
  };

  // Global: called by onclick on save button
  // ========================================================================
  // USER APPROVALS TAB (9th tab)
  // ========================================================================

  var currentApprovalFilter = 'pending';

  async function loadPendingUsers(status) {
    if (!adminSecret && !isSessionAdmin) return;
    if (status) currentApprovalFilter = status;
    else status = currentApprovalFilter;

    var tbody = document.getElementById('approvals-table-body');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:3rem;color:var(--color-text-tertiary);">Loading users...</td></tr>';
    }

    try {
      DAT_API.init();
      // Fetch all statuses for stat cards
      var [pendingRes, approvedRes, rejectedRes] = await Promise.all([
        DAT_API.admin.pendingUsers('pending'),
        DAT_API.admin.pendingUsers('approved'),
        DAT_API.admin.pendingUsers('rejected'),
      ]);

      var pendingData = pendingRes.data || pendingRes;
      var approvedData = approvedRes.data || approvedRes;
      var rejectedData = rejectedRes.data || rejectedRes;

      var pendingCount = pendingData.counts?.pending || (pendingData.users || []).length || 0;
      var approvedCount = approvedData.counts?.approved || (approvedData.users || []).length || 0;
      var rejectedCount = rejectedData.counts?.rejected || (rejectedData.users || []).length || 0;

      // Update stat cards
      var pStat = document.getElementById('approvals-pending-stat');
      var aStat = document.getElementById('approvals-approved-stat');
      var rStat = document.getElementById('approvals-rejected-stat');
      if (pStat) pStat.textContent = pendingCount;
      if (aStat) aStat.textContent = approvedCount;
      if (rStat) rStat.textContent = rejectedCount;

      // Update tab badge
      var badgeEl = document.getElementById('approvalsPendingCount');
      if (badgeEl) {
        badgeEl.textContent = pendingCount;
        if (pendingCount > 0) badgeEl.removeAttribute('data-zero');
        else badgeEl.setAttribute('data-zero', '');
      }

      // Render the table for the active filter
      var activeData = status === 'pending' ? pendingData :
                       status === 'approved' ? approvedData : rejectedData;
      var users = activeData.users || [];
      renderApprovalsTable(users, status);
    } catch (error) {
      console.error('Failed to load pending users:', error);
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:3rem;color:var(--color-text-tertiary);">Failed to load users: ' + escapeHtml(error.message || 'Unknown error') + '</td></tr>';
      }
    }
  }

  function renderApprovalsTable(users, status) {
    var tbody = document.getElementById('approvals-table-body');
    if (!tbody) return;

    if (users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:3rem;"><p style="color:var(--color-text-tertiary);">No ' + status + ' users found</p></td></tr>';
      return;
    }

    var html = '';
    for (var i = 0; i < users.length; i++) {
      var u = users[i];
      var name = escapeHtml((u.firstName || '') + ' ' + (u.lastName || '')).trim() || '\u2014';
      var email = escapeHtml(u.email || '');
      var org = escapeHtml(u.organization?.name || u.organizationName || '\u2014');
      var emailVerified = u.emailVerified ? '<span style="color:#22c55e;">✓ Verified</span>' : '<span style="color:#ef4444;">✗ Unverified</span>';
      var createdAt = u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '\u2014';

      var actions = '';
      if (status === 'pending') {
        actions = '<button class="action-btn" style="background:rgba(34,197,94,0.15);color:#22c55e;border:1px solid rgba(34,197,94,0.3);padding:0.375rem 0.75rem;border-radius:0.375rem;cursor:pointer;font-size:0.8125rem;margin-right:0.5rem;" onclick="window.approveUser(\'' + u.id + '\')">✓ Approve</button>';
        actions += '<button class="action-btn" style="background:rgba(239,68,68,0.15);color:#ef4444;border:1px solid rgba(239,68,68,0.3);padding:0.375rem 0.75rem;border-radius:0.375rem;cursor:pointer;font-size:0.8125rem;" onclick="window.rejectUser(\'' + u.id + '\')">✗ Reject</button>';
      } else if (status === 'approved') {
        actions = '<span style="color:#22c55e;font-size:0.8125rem;">✓ Approved</span>';
      } else if (status === 'rejected') {
        actions = '<span style="color:#ef4444;font-size:0.8125rem;">✗ Rejected</span>';
      }

      html += '<tr>';
      html += '<td>' + name + '</td>';
      html += '<td>' + email + '</td>';
      html += '<td>' + org + '</td>';
      html += '<td>' + emailVerified + '</td>';
      html += '<td>' + createdAt + '</td>';
      html += '<td>' + actions + '</td>';
      html += '</tr>';
    }

    tbody.innerHTML = html;
  }

  window.filterApprovalUsers = function(status) {
    currentApprovalFilter = status;

    // Toggle active state on filter buttons
    var btns = ['filter-pending', 'filter-approved', 'filter-rejected'];
    for (var i = 0; i < btns.length; i++) {
      var btn = document.getElementById(btns[i]);
      if (btn) {
        if (btns[i] === 'filter-' + status) btn.classList.add('active');
        else btn.classList.remove('active');
      }
    }

    loadPendingUsers(status);
  };

  window.approveUser = async function(userId) {
    if (!confirm('Are you sure you want to approve this user? They will receive an email and gain full dashboard access.')) return;

    try {
      DAT_API.init();
      await DAT_API.admin.approveUser(userId);
      showNotification('User approved successfully', 'success');
      loadPendingUsers();
    } catch (error) {
      showNotification('Failed to approve user: ' + (error.message || 'Unknown error'), 'error');
    }
  };

  window.rejectUser = async function(userId) {
    var reason = prompt('Optional: Provide a reason for rejection (leave blank to skip):');
    if (reason === null) return; // user pressed Cancel

    try {
      DAT_API.init();
      await DAT_API.admin.rejectUser(userId, reason || undefined);
      showNotification('User rejected', 'success');
      loadPendingUsers();
    } catch (error) {
      showNotification('Failed to reject user: ' + (error.message || 'Unknown error'), 'error');
    }
  };

  window.saveX402Thresholds = async function() {
    var orgDid = '';
    try {
      var stored = localStorage.getItem('dat_org');
      if (stored) orgDid = JSON.parse(stored).did || '';
    } catch (_) {}
    if (!orgDid) {
      showNotification('Cannot save: organization not found', 'error');
      return;
    }

    var channels = [];
    if (document.getElementById('x402-channel-telegram')?.checked) channels.push('telegram');
    if (document.getElementById('x402-channel-slack')?.checked) channels.push('slack');
    if (document.getElementById('x402-channel-siem')?.checked) channels.push('siem');

    var config = {
      agentDailyLimit: parseFloat(document.getElementById('x402-threshold-agent-daily')?.value) || 0,
      orgDailyLimit: parseFloat(document.getElementById('x402-threshold-org-daily')?.value) || 0,
      orgMonthlyLimit: parseFloat(document.getElementById('x402-threshold-org-monthly')?.value) || 0,
      alertChannels: channels,
      enabled: !!document.getElementById('x402-threshold-enabled')?.checked,
    };

    try {
      await DAT_API.x402.saveThresholds(orgDid, config);
      showNotification('Spend thresholds saved', 'success');
    } catch (err) {
      showNotification('Failed to save thresholds: ' + (err.message || 'Unknown error'), 'error');
    }
  };
