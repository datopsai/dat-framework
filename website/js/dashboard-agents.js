    // State
    let agentsState = {
      agents: [],
      loading: true,
      filters: {
        search: '',
        status: '',
        type: ''
      },
      pagination: {
        page: 1,
        limit: 10,
        total: 0
      }
    };

    // Initialize page
    async function initAgentsPage() {
      initFilters();
      await loadAgents();

      // Check for action parameter
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('action') === 'register') {
        openRegisterModal();
      }
    }

    // Handle both cases: DOM already ready or waiting for DOMContentLoaded
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initAgentsPage);
    } else {
      // DOM is already ready, run initialization immediately
      initAgentsPage();
    }

    // Initialize filter listeners
    function initFilters() {
      const searchInput = document.querySelector('.search-input input');
      const statusSelect = document.querySelectorAll('.filter-select')[0];
      const typeSelect = document.querySelectorAll('.filter-select')[1];

      if (searchInput) {
        searchInput.addEventListener('input', debounce((e) => {
          agentsState.filters.search = e.target.value;
          agentsState.pagination.page = 1;
          renderAgentsTable();
        }, 300));
      }

      if (statusSelect) {
        statusSelect.addEventListener('change', (e) => {
          agentsState.filters.status = e.target.value;
          agentsState.pagination.page = 1;
          renderAgentsTable();
        });
      }

      if (typeSelect) {
        typeSelect.addEventListener('change', (e) => {
          agentsState.filters.type = e.target.value;
          agentsState.pagination.page = 1;
          renderAgentsTable();
        });
      }
    }

    // Load agents from API or localStorage
    async function loadAgents() {
      const tableBody = document.querySelector('.agents-table tbody');
      if (!tableBody) return;

      tableBody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 2rem;">Loading agents...</td></tr>';

      try {
        // Always try to load from API first
        if (window.DAT_API) {
          DAT_API.init();

          // Get organization DID to filter agents
          const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
          const orgDid = org.did || '';

          const params = {
            limit: agentsState.pagination.limit,
            offset: (agentsState.pagination.page - 1) * agentsState.pagination.limit
          };

          // Include orgDid to get the organization's agents
          if (orgDid) {
            params.orgDid = orgDid;
          }

          // Only pass verification statuses to API; investigation states are filtered client-side
          var verificationStatuses = ['verified', 'pending', 'revoked'];
          if (agentsState.filters.status && verificationStatuses.includes(agentsState.filters.status)) {
            params.status = agentsState.filters.status;
          }

          const response = await DAT_API.agents.list(params);

          // Load locally stored agents first
          const storedAgents = JSON.parse(localStorage.getItem('dat_agents') || '[]');

          if (response.success && response.data) {
            const apiAgents = response.data.agents || [];
            agentsState.pagination.total = response.data.total || apiAgents.length;

            const storedMap = new Map(storedAgents.map(a => [a.did, a]));

            // Merge API data with local updates
            agentsState.agents = apiAgents.map(apiAgent => {
              const localAgent = storedMap.get(apiAgent.did);

              // Extract reputation from agentCard if available
              let reputation = { trustScore: parseFloat(apiAgent.trustScore) || 0 };
              if (apiAgent.agentCard?.reputation) {
                reputation = apiAgent.agentCard.reputation;
              }

              // Use local reputation if available (for cases where API doesn't return it)
              if (localAgent?.reputation?.trustScore) {
                reputation = localAgent.reputation;
              }

              // Extract agentType from agentCard if not on top-level
              const agentType = apiAgent.agentType || apiAgent.agentCard?.agentType || localAgent?.agentType || 'autonomous';

              return { ...apiAgent, agentType, reputation };
            });

            // Also include any locally-created agents not in API response
            for (const localAgent of storedAgents) {
              if (!apiAgents.find(a => a.did === localAgent.did)) {
                agentsState.agents.push(localAgent);
              }
            }

            // Render immediately with cached data
            saveAgentsToStorage();
            renderAgentsTable();

            // Fetch reputation scores in parallel (non-blocking update)
            var agentsWithDid = agentsState.agents.filter(a => a.did && window.DAT_API);
            if (agentsWithDid.length > 0) {
              var results = await Promise.allSettled(
                agentsWithDid.map(agent =>
                  DAT_API.reputation.get(agent.did).then(scoreData => ({ agent, scoreData }))
                )
              );
              var updated = false;
              for (var r of results) {
                if (r.status === 'fulfilled' && r.value.scoreData && r.value.scoreData.trustScore !== undefined) {
                  var agent = r.value.agent;
                  var scoreData = r.value.scoreData;
                  agent.reputation = {
                    trustScore: scoreData.trustScore,
                    totalInteractions: scoreData.totalInteractions || 0,
                    successRate: scoreData.successRate || 100,
                    investigationState: scoreData.investigationState || 'active',
                    activityTier: scoreData.activityTier || 'active'
                  };
                  updated = true;
                }
              }
              if (updated) {
                saveAgentsToStorage();
                renderAgentsTable();
              }
            }
            return;
          }
        }

        // Fallback to localStorage (API returned no data or failed)
        loadAgentsFromStorage();
        renderAgentsTable();
      } catch (error) {
        console.error('Error loading agents:', error);
        loadAgentsFromStorage();
        renderAgentsTable();
        if (agentsState.agents.length === 0) {
          showNotification('Could not connect to backend services', 'warning');
        }
      }
    }

    // Save agents to localStorage for persistence
    function saveAgentsToStorage() {
      // Only save if we have agents (prevent accidental data loss)
      if (agentsState.agents.length > 0) {
        localStorage.setItem('dat_agents', JSON.stringify(agentsState.agents));
      }
    }

    // Load agents from localStorage
    function loadAgentsFromStorage() {
      const stored = localStorage.getItem('dat_agents');
      if (stored) {
        try {
          agentsState.agents = JSON.parse(stored);
          agentsState.pagination.total = agentsState.agents.length;
        } catch (e) {
          console.error('Failed to parse stored agents:', e);
          agentsState.agents = [];
          agentsState.pagination.total = 0;
        }
      } else {
        agentsState.agents = [];
        agentsState.pagination.total = 0;
      }
    }

    // Load mock agents for demo
    function loadMockAgents() {
      agentsState.agents = [
        {
          did: 'did:dat:agent:7f3a8c2b9e4d1a5f',
          name: 'Customer Support Bot',
          description: 'Handles customer support inquiries',
          agentType: 'assistant',
          verificationStatus: 'verified',
          reputation: { trustScore: 94 },
          createdAt: '2025-01-15T10:00:00Z'
        },
        {
          did: 'did:dat:agent:9e4d1a7f3c8b2e5d',
          name: 'Data Processor Alpha',
          description: 'Processes and analyzes data',
          agentType: 'autonomous',
          verificationStatus: 'verified',
          reputation: { trustScore: 98 },
          createdAt: '2025-01-12T08:30:00Z'
        },
        {
          did: 'did:dat:agent:3c8e5b9a1d4f7c2e',
          name: 'Trading Bot v2',
          description: 'Automated trading assistant',
          agentType: 'autonomous',
          verificationStatus: 'pending',
          reputation: { trustScore: 72 },
          createdAt: '2025-01-18T14:20:00Z'
        },
        {
          did: 'did:dat:agent:6a2f4d8c9b1e3f5a',
          name: 'Content Moderator',
          description: 'Moderates user content',
          agentType: 'service',
          verificationStatus: 'verified',
          reputation: { trustScore: 91 },
          createdAt: '2025-01-10T09:15:00Z'
        },
        {
          did: 'did:dat:agent:1b5e9f3d2a4c6e8b',
          name: 'Legacy Bot (Deprecated)',
          description: 'Old assistant bot',
          agentType: 'assistant',
          verificationStatus: 'revoked',
          reputation: { trustScore: 0 },
          createdAt: '2024-12-05T11:00:00Z'
        }
      ];
      agentsState.pagination.total = agentsState.agents.length;
    }

    // Render agents table
    function renderAgentsTable() {
      const tableBody = document.querySelector('.agents-table tbody');
      if (!tableBody) return;

      // Update sidebar badge FIRST (before any early returns)
      const badge = document.getElementById('agents-badge');
      const agentCount = agentsState.agents.length;
      if (badge) {
        badge.textContent = agentCount;
        agentsState.pagination.total = agentCount;
      }

      // Apply filters
      let filtered = agentsState.agents;
      if (agentsState.filters.search) {
        const search = agentsState.filters.search.toLowerCase();
        filtered = filtered.filter(a =>
          a.name.toLowerCase().includes(search) ||
          a.did.toLowerCase().includes(search)
        );
      }
      if (agentsState.filters.status) {
        filtered = filtered.filter(a =>
          getEffectiveStatus(a).cssClass === agentsState.filters.status
        );
      }
      if (agentsState.filters.type) {
        filtered = filtered.filter(a =>
          (a.agentType || '').toLowerCase() === agentsState.filters.type.toLowerCase()
        );
      }

      if (filtered.length === 0) {
        tableBody.innerHTML = `
          <tr>
            <td colspan="6" style="text-align: center; padding: 3rem;">
              <p style="color: var(--color-text-tertiary);">No agents found</p>
              <a href="dashboard-register" class="btn btn-primary btn-sm" style="margin-top: 1rem; text-decoration: none;">
                Register Your First Agent
              </a>
            </td>
          </tr>
        `;
        return;
      }

      tableBody.innerHTML = filtered.map(agent => {
        const trustScore = agent.reputation?.trustScore || 0;
        const trustClass = trustScore >= 90 ? 'high' : trustScore >= 70 ? 'medium' : 'low';
        const statusClass = agent.verificationStatus || 'pending';
        const effStatus = getEffectiveStatus(agent);
        const actTier = agent.reputation?.activityTier;
        const tierBadgeHtml = (actTier && actTier !== 'active')
          ? ` <span class="status-badge ${actTier}" style="font-size:0.6rem;padding:0.1rem 0.4rem;">${getStatusBadgeIcon(actTier)} ${capitalizeFirst(actTier)}</span>`
          : '';
        const createdDate = new Date(agent.createdAt).toLocaleDateString('en-US', {
          month: 'short', day: 'numeric', year: 'numeric'
        });

        return `
          <tr data-did="${agent.did}">
            <td>
              <div class="agent-cell">
                <div class="agent-avatar">${
                  window.DATCharts && window.DATCharts.createAgentIcon
                    ? window.DATCharts.createAgentIcon(window.DATCharts.agentIconState(agent), 48, { trustScore: trustScore })
                    : '<svg viewBox="0 0 32 32" fill="none" style="width:32px;height:32px;"><line x1="16" y1="16" x2="6" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="6" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><circle cx="6" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="26" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="6" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><circle cx="26" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><polygon points="16,11 20,13.5 20,18.5 16,21 12,18.5 12,13.5" fill="rgba(255,255,255,0.1)" stroke="white" stroke-width="1"/><circle cx="16" cy="16" r="2.2" fill="white" opacity="0.9"/></svg>'
                }</div>
                <div class="agent-details">
                  <span class="agent-name">${escapeHtml(agent.name)}</span>
                  <span class="agent-type">${capitalizeFirst(agent.agentType || 'Agent')}</span>
                </div>
              </div>
            </td>
            <td class="did-cell">${truncateDid(agent.did)}</td>
            <td><span class="status-badge ${effStatus.cssClass}">${getStatusBadgeIcon(effStatus.cssClass)} ${effStatus.label}</span>${tierBadgeHtml}</td>
            <td><div style="display:flex;align-items:center;gap:8px">${window.DATCharts ? window.DATCharts.createProgressRing(trustScore, 100, 36, 3, { showValue: true, animated: true }) : ''}<span class="trust-score ${trustClass}">${!window.DATCharts ? (trustScore || '--') : ''}</span></div></td>
            <td>${createdDate}</td>
            <td>
              <div class="actions-cell">
                <button class="action-btn" title="View Details" data-action="view-agent" data-did="${agent.did}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                    <circle cx="12" cy="12" r="3"/>
                  </svg>
                </button>
                ${statusClass === 'pending' ? `
                <button class="action-btn verify-btn" title="Verify & Generate Score" data-action="verify-agent" data-did="${agent.did}" data-name="${escapeHtml(agent.name)}" style="color: var(--color-success);">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                    <polyline points="22 4 12 14.01 9 11.01"/>
                  </svg>
                </button>
                ` : ''}
                <button class="action-btn" title="Edit" data-action="edit-agent" data-did="${agent.did}" ${statusClass === 'revoked' ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                  </svg>
                </button>
                <button class="action-btn" title="${statusClass === 'revoked' ? 'Restore' : 'Revoke'}" data-action="${statusClass === 'revoked' ? 'restore-agent' : 'revoke-agent'}" data-did="${agent.did}" data-name="${escapeHtml(agent.name)}">
                  ${statusClass === 'revoked' ? `
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <polyline points="1,4 1,10 7,10"/>
                      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>
                    </svg>
                  ` : `
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <circle cx="12" cy="12" r="10"/>
                      <line x1="15" y1="9" x2="9" y2="15"/>
                      <line x1="9" y1="9" x2="15" y2="15"/>
                    </svg>
                  `}
                </button>
              </div>
            </td>
          </tr>
        `;
      }).join('');

      // Update pagination info
      const tableInfo = document.querySelector('.table-info');
      if (tableInfo) {
        if (agentsState.pagination.total === 0) {
          tableInfo.textContent = 'Showing 0 agents';
        } else {
          const start = (agentsState.pagination.page - 1) * agentsState.pagination.limit + 1;
          const end = Math.min(start + filtered.length - 1, agentsState.pagination.total);
          tableInfo.textContent = `Showing ${start}-${end} of ${agentsState.pagination.total} agents`;
        }
      }

    }

    // Modal functions
    function openRegisterModal() {
      document.getElementById('registerModal').classList.add('active');
    }

    function closeRegisterModal() {
      document.getElementById('registerModal').classList.remove('active');
      document.getElementById('registerAgentForm').reset();
    }

    // Submit agent registration
    async function submitAgentRegistration() {
      const name = document.getElementById('agentName').value;
      const type = document.getElementById('agentType').value;
      const description = document.getElementById('agentDescription').value;
      const endpoint = document.getElementById('agentEndpoint').value;

      if (!name || !type) {
        showNotification('Please fill in all required fields', 'error');
        return;
      }

      const submitBtn = document.querySelector('.modal-footer .btn-primary');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Registering...';

      try {
        // Always try to register with the backend API first
        if (window.DAT_API) {
          // Initialize API if not already done
          DAT_API.init();

          // Get or create organization
          let org = JSON.parse(localStorage.getItem('dat_org') || '{}');

          if (!org.did) {
            // Auto-create a default organization
            try {
              const orgResponse = await DAT_API.organizations.register({
                name: 'My Organization',
                domain: 'localhost',
                contactEmail: 'user@example.com'
              });

              if (orgResponse.success && orgResponse.data) {
                org = {
                  did: orgResponse.data.organization.did,
                  name: orgResponse.data.organization.name,
                  apiKey: orgResponse.data.apiKey
                };
                localStorage.setItem('dat_org', JSON.stringify(org));
                // Re-initialize API with the new API key
                DAT_API.authToken = org.apiKey;
                DAT_API.currentOrg = org;
              }
            } catch (e) {
              console.error('Failed to create organization:', e);
            }
          }

          const response = await DAT_API.agents.register({
            name,
            description: description || `${name} agent`,
            version: '1.0.0',
            agentType: type,
            providerOrgDid: org.did,
            capabilities: {
              protocols: ['mcp-1.0'],
              actions: [],
              dataAccess: [],
              externalServices: []
            },
            endpoints: {
              primary: endpoint || `https://example.com/agents/${name.toLowerCase().replace(/\s+/g, '-')}`,
              healthCheck: endpoint ? `${endpoint}/health` : undefined
            }
          });

          if (response.success && response.data) {
            showNotification(`Agent "${name}" registered successfully!`, 'success');
            closeRegisterModal();

            // Show API key modal
            if (response.data.apiKey) {
              await showAlertModal({
                title: 'API Key Created',
                message: '<div style="margin-bottom:0.75rem;color:#f59e0b;font-weight:500;">Save your API key now — it won\'t be shown again!</div>' +
                  '<div style="margin-bottom:0.5rem;font-size:0.8125rem;color:var(--color-text-tertiary);">API Key</div>' +
                  '<div style="padding:0.625rem;background:var(--color-bg);border-radius:var(--radius-md);font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;word-break:break-all;user-select:all;">' + response.data.apiKey + '</div>' +
                  '<div style="margin-top:0.75rem;margin-bottom:0.5rem;font-size:0.8125rem;color:var(--color-text-tertiary);">Agent DID</div>' +
                  '<div style="padding:0.625rem;background:var(--color-bg);border-radius:var(--radius-md);font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;word-break:break-all;user-select:all;">' + response.data.agentDid + '</div>',
                type: 'warning'
              });
            }

            await loadAgents();
            return;
          }
        }

        // Fallback to local registration if API fails
        const localDid = 'did:dat:agent:' + Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 6);
        showNotification(`Agent "${name}" registered locally. DID: ${localDid}`, 'success');
        closeRegisterModal();

        // Add to local agents
        const newAgent = {
          did: localDid,
          name,
          description,
          agentType: type,
          verificationStatus: 'pending',
          reputation: { trustScore: 0 },
          createdAt: new Date().toISOString()
        };
        agentsState.agents.unshift(newAgent);
        agentsState.pagination.total = agentsState.agents.length;

        // Save to localStorage for persistence
        saveAgentsToStorage();
        renderAgentsTable();
      } catch (error) {
        console.error('Registration error:', error);
        showNotification('Failed to register agent: ' + error.message, 'error');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Register Agent';
      }
    }

    // Agent actions
    async function viewAgent(did) {

      // Open modal immediately with loading state
      openViewModal();
      document.getElementById('viewModalBody').innerHTML = '<div class="view-loading">Loading agent details...</div>';

      // Find the agent in local state
      var agent = agentsState.agents.find(function(a) { return a.did === did; });
      if (!agent) {
        document.getElementById('viewModalBody').innerHTML = '<div class="view-loading">Agent not found</div>';
        return;
      }

      // Set modal title
      document.getElementById('viewModalTitle').textContent = agent.name || 'Agent Details';

      // Fetch fresh data in parallel
      var reputation = null;
      var card = null;
      var verification = null;

      try {
        if (window.DAT_API) {
          var results = await Promise.allSettled([
            DAT_API.reputation.get(did),
            DAT_API.agents.getCard(did),
            DAT_API.verification.getStatus(did)
          ]);
          reputation = results[0].status === 'fulfilled' ? results[0].value : null;
          card = results[1].status === 'fulfilled' ? results[1].value : null;
          verification = results[2].status === 'fulfilled' ? results[2].value : null;
        }
      } catch (e) {
        // Non-critical — render with whatever data we have
      }

      // Render the detail view
      renderAgentDetails(agent, reputation, card, verification);
    }

    function renderAgentDetails(agent, reputation, card, verification) {
      // Merge fresh reputation data into agent object so getEffectiveStatus() sees investigationState
      if (reputation && reputation.investigationState) {
        agent.reputation = { ...(agent.reputation || {}), investigationState: reputation.investigationState, trustScore: reputation.trustScore, activityTier: reputation.activityTier || 'active' };
      }

      var html = '';

      // === Section 1: Overview ===
      var statusClass = agent.verificationStatus || 'pending';
      var createdDate = agent.createdAt ? new Date(agent.createdAt).toLocaleDateString('en-US', {
        month: 'long', day: 'numeric', year: 'numeric'
      }) : 'Unknown';

      // Verification level
      var verLevel = '';
      if (verification && verification.data) {
        verLevel = verification.data.level || verification.data.verificationLevel || '';
      }
      if (!verLevel) {
        verLevel = agent.verificationLevel || '';
      }

      html += '<div class="view-section">';
      html += '<div class="view-header">';
      var _Charts = window.DATCharts;
      var _modalIconHtml = (_Charts && _Charts.createAgentIcon)
        ? _Charts.createAgentIcon(_Charts.agentIconState(agent), 56, { trustScore: agent.reputation ? agent.reputation.trustScore : undefined })
        : '<svg viewBox="0 0 32 32" fill="none" style="width:40px;height:40px;"><line x1="16" y1="16" x2="6" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="7" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="6" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><line x1="16" y1="16" x2="26" y2="25" stroke="rgba(255,255,255,0.3)" stroke-width="1"/><circle cx="6" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="26" cy="7" r="2" fill="rgba(255,255,255,0.2)" stroke="rgba(255,255,255,0.5)" stroke-width="0.7"/><circle cx="6" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><circle cx="26" cy="25" r="1.8" fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.4)" stroke-width="0.7"/><polygon points="16,11 20,13.5 20,18.5 16,21 12,18.5 12,13.5" fill="rgba(255,255,255,0.1)" stroke="white" stroke-width="1"/><circle cx="16" cy="16" r="2.2" fill="white" opacity="0.9"/></svg>';
      html += '<div class="view-header-avatar">' + _modalIconHtml + '</div>';
      html += '<div class="view-header-info">';
      html += '<div class="view-header-name">' + escapeHtml(agent.name || 'Unnamed Agent') + '</div>';
      html += '<div class="view-header-type">' + capitalizeFirst(agent.agentType || 'Agent');
      if (agent.version) html += ' &middot; v' + escapeHtml(agent.version);
      html += '</div>';
      html += '</div>';
      var effStatus = getEffectiveStatus(agent);
      html += '<span class="status-badge ' + effStatus.cssClass + '">' + getStatusBadgeIcon(effStatus.cssClass) + ' ' + effStatus.label + '</span>';
      var modalActTier = agent.reputation?.activityTier;
      if (modalActTier && modalActTier !== 'active') {
        html += ' <span class="status-badge ' + modalActTier + '" style="font-size:0.65rem;padding:0.15rem 0.5rem;">' + getStatusBadgeIcon(modalActTier) + ' ' + capitalizeFirst(modalActTier) + '</span>';
      }
      html += '</div>';

      // DID
      html += '<div class="view-did" onclick="navigator.clipboard.writeText(\'' + escapeHtml(agent.did) + '\').then(function(){var el=event.target.closest(\'.view-did\');var hint=el.querySelector(\'.view-did-hint\');if(hint)hint.textContent=\'Copied!\';setTimeout(function(){if(hint)hint.textContent=\'Click to copy\'},1500)})" title="Click to copy DID">';
      html += escapeHtml(agent.did);
      html += '<span class="view-did-hint">Click to copy</span>';
      html += '</div>';

      // Description
      if (agent.description) {
        html += '<div class="view-description">' + escapeHtml(agent.description) + '</div>';
      }

      // Meta row
      html += '<div class="view-meta-row">';
      html += '<div class="view-meta-item"><strong>Created:</strong> ' + createdDate + '</div>';
      if (verLevel) {
        html += '<div class="view-meta-item"><strong>Verification Level:</strong> ' + capitalizeFirst(verLevel) + '</div>';
      }
      html += '</div>';
      html += '</div>';

      // === Section 2: Trust & Reputation ===
      html += '<div class="view-section">';
      html += '<div class="view-section-title">Trust & Reputation</div>';

      var trustScore = 0;
      var hasReputation = false;
      var reliabilityScore = 0, performanceScore = 0, complianceScore = 0, securityScore = 0, reportingFidelityScore = 0;
      var totalInteractions = 0, successRate = 0, avgResponseTime = null, fraudIncidents = 0;

      if (reputation && reputation.trustScore !== undefined) {
        hasReputation = true;
        trustScore = Math.round(reputation.trustScore * 100) / 100;
        reliabilityScore = Math.round((reputation.reliabilityScore || 0) * 100) / 100;
        performanceScore = Math.round((reputation.performanceScore || 0) * 100) / 100;
        complianceScore = Math.round((reputation.complianceScore || 0) * 100) / 100;
        securityScore = Math.round((reputation.securityScore || 0) * 100) / 100;
        reportingFidelityScore = Math.round((reputation.reportingFidelityScore || 0) * 100) / 100;
        totalInteractions = reputation.totalInteractions || 0;
        successRate = Math.round((reputation.successRate || 0) * 100) / 100;
        avgResponseTime = reputation.avgResponseTime || null;
        fraudIncidents = reputation.fraudIncidents || 0;
      } else if (agent.reputation && agent.reputation.trustScore) {
        hasReputation = true;
        trustScore = Math.round(agent.reputation.trustScore * 100) / 100;
        totalInteractions = agent.reputation.totalInteractions || 0;
        successRate = Math.round((agent.reputation.successRate || 0) * 100) / 100;
      }

      if (hasReputation) {
        // Investigation state banner
        var invState = (reputation && reputation.investigationState) ? reputation.investigationState : 'active';
        if (invState !== 'active') {
          var invDescriptions = {
            investigating: 'This agent is under review. Score updates are still allowed.',
            frozen: 'This agent is frozen. Trust score locked at 30. Shadow scoring active in background.',
            blacklisted: 'This agent is permanently blacklisted. No recovery possible.'
          };
          html += '<div class="investigation-banner ' + invState + '">';
          html += '<strong>' + capitalizeFirst(invState) + '</strong>';
          html += ' &mdash; ' + (invDescriptions[invState] || '');
          html += '</div>';
        }

        // Open trust block container
        html += '<div class="view-trust-block">';

        var trustClass = trustScore >= 70 ? 'high' : trustScore >= 40 ? 'medium' : 'low';
        var Charts = window.DATCharts;

        // Main trust score — large progress ring
        html += '<div class="view-trust-main">';
        if (Charts) {
          html += '<div class="view-trust-ring">';
          html += Charts.createProgressRing(trustScore, 100, 120, 8, { label: 'Trust', showValue: true, animated: true });
          html += '</div>';
        } else {
          html += '<div class="view-trust-number ' + trustClass + '">' + trustScore + '</div>';
          html += '<div style="flex:1">';
          html += '<div class="view-trust-bar"><div class="view-trust-bar-fill ' + trustClass + '" style="width:' + Math.min(trustScore, 100) + '%"></div></div>';
          html += '<div class="view-trust-label" style="margin-top:0.25rem">out of 100</div>';
          html += '</div>';
        }
        html += '</div>';

        // Component scores (only if we have detailed data)
        if (reputation && reputation.reliabilityScore !== undefined) {
          html += '<div class="view-scores-grid">';
          var components = [
            { label: 'Reliability', value: reliabilityScore, weight: '25%' },
            { label: 'Performance', value: performanceScore, weight: '20%' },
            { label: 'Compliance', value: complianceScore, weight: '20%' },
            { label: 'Security', value: securityScore, weight: '15%' },
            { label: 'Reporting Fidelity', value: reportingFidelityScore, weight: '20%' }
          ];
          for (var i = 0; i < components.length; i++) {
            var comp = components[i];
            var compColor = comp.value >= 70 ? '#10b981' : comp.value >= 40 ? '#f59e0b' : '#ef4444';
            html += '<div class="view-score-card">';
            if (Charts) {
              html += '<div style="display:flex;align-items:center;gap:12px">';
              html += Charts.createProgressRing(comp.value, 100, 56, 4, { showValue: true, animated: true, color: compColor });
              html += '<div>';
              html += '<div class="view-score-card-label">' + comp.label + '</div>';
              html += '<div style="font-size:0.7rem;color:var(--color-text-tertiary)">Weight: ' + comp.weight + '</div>';
              html += '</div>';
              html += '</div>';
            } else {
              html += '<div class="view-score-card-label">' + comp.label + ' (' + comp.weight + ')</div>';
              html += '<div class="view-score-card-value">' + comp.value + '</div>';
              html += '<div class="view-score-card-bar"><div class="view-score-card-bar-fill" style="width:' + Math.min(comp.value, 100) + '%;background:' + compColor + '"></div></div>';
            }
            html += '</div>';
          }
          html += '</div>';
        }

        // Metrics row
        html += '<div class="view-metrics-row">';
        html += '<div class="view-metric"><span class="view-metric-value">' + totalInteractions.toLocaleString() + '</span> interactions</div>';
        if (Charts) {
          html += '<div class="view-metric"><span class="view-metric-value">' + successRate + '%</span> success rate ';
          html += Charts.createGradientBar(successRate, 100, { height: 4, colorStart: '#10b981', colorEnd: '#34d399', animated: true });
          html += '</div>';
        } else {
          html += '<div class="view-metric"><span class="view-metric-value">' + successRate + '%</span> success rate</div>';
        }
        if (avgResponseTime !== null) {
          html += '<div class="view-metric"><span class="view-metric-value">' + avgResponseTime + 'ms</span> avg response</div>';
        }
        if (fraudIncidents > 0) {
          html += '<div class="view-metric" style="color:var(--color-error)"><span class="view-metric-value">' + fraudIncidents + '</span> fraud incident' + (fraudIncidents !== 1 ? 's' : '') + '</div>';
        }
        html += '</div>';
        // Close trust block container
        html += '</div>';
      } else {
        html += '<div class="view-empty">No reputation data available. Agent may not be verified yet.</div>';
      }

      html += '</div>';

      // === Section 3: Capabilities ===
      var capabilities = agent.capabilities || (card && card.data ? card.data.capabilities : null) || (agent.agentCard ? agent.agentCard.capabilities : null);
      if (capabilities) {
        html += '<div class="view-section">';
        html += '<div class="view-section-title">Capabilities</div>';

        // Protocols
        var protocols = capabilities.protocols || [];
        if (protocols.length > 0) {
          html += '<div style="margin-bottom:0.75rem"><div style="font-size:0.75rem;color:var(--color-text-tertiary);margin-bottom:0.375rem">Protocols</div>';
          html += '<div class="view-tags">';
          for (var p = 0; p < protocols.length; p++) {
            html += '<span class="view-tag">' + escapeHtml(protocols[p]) + '</span>';
          }
          html += '</div></div>';
        }

        // Actions
        var actions = capabilities.actions || [];
        if (actions.length > 0) {
          html += '<div style="margin-bottom:0.75rem"><div style="font-size:0.75rem;color:var(--color-text-tertiary);margin-bottom:0.375rem">Actions</div>';
          html += '<div class="view-tags">';
          for (var a = 0; a < actions.length; a++) {
            var actionItem = actions[a];
            var actionName = typeof actionItem === 'string' ? actionItem : actionItem.name;
            var actionRisk = typeof actionItem === 'object' ? (actionItem.riskLevel || actionItem.risk || 'low') : 'low';
            html += '<span class="view-tag risk-' + actionRisk + '">' + escapeHtml(actionName) + '</span>';
          }
          html += '</div></div>';
        }

        // Data Access
        var dataAccess = capabilities.dataAccess || [];
        if (dataAccess.length > 0) {
          html += '<div><div style="font-size:0.75rem;color:var(--color-text-tertiary);margin-bottom:0.375rem">Data Access</div>';
          html += '<div class="view-tags">';
          for (var d = 0; d < dataAccess.length; d++) {
            var accessItem = dataAccess[d];
            var accessName = typeof accessItem === 'string' ? accessItem : accessItem.name;
            var accessSensitivity = typeof accessItem === 'object' ? (accessItem.sensitivityLevel || accessItem.sensitivity || 'low') : 'low';
            html += '<span class="view-tag risk-' + accessSensitivity + '">' + escapeHtml(accessName) + '</span>';
          }
          html += '</div></div>';
        }

        if (protocols.length === 0 && actions.length === 0 && dataAccess.length === 0) {
          html += '<div class="view-empty">No capabilities configured</div>';
        }

        html += '</div>';
      }

      // === Section 4: Endpoints ===
      var endpoints = agent.endpoints || (card && card.data ? card.data.endpoints : null) || (agent.agentCard ? agent.agentCard.endpoints : null) || {};
      var hasSomeEndpoint = endpoints.primary || endpoints.healthCheck || endpoints.webhook || agent.endpoint;

      if (hasSomeEndpoint) {
        html += '<div class="view-section">';
        html += '<div class="view-section-title">Endpoints</div>';

        var epList = [
          { label: 'Primary', value: endpoints.primary || agent.endpoint },
          { label: 'Health Check', value: endpoints.healthCheck },
          { label: 'Webhook', value: endpoints.webhook }
        ];

        for (var ep = 0; ep < epList.length; ep++) {
          if (epList[ep].value) {
            html += '<div class="view-endpoint">';
            html += '<div class="view-endpoint-label">' + epList[ep].label + '</div>';
            html += '<div class="view-endpoint-value">' + escapeHtml(epList[ep].value) + '</div>';
            html += '</div>';
          }
        }

        html += '</div>';
      }

      document.getElementById('viewModalBody').innerHTML = html;
    }

    function openViewModal() {
      document.getElementById('viewModal').classList.add('active');
    }

    function closeViewModal() {
      document.getElementById('viewModal').classList.remove('active');
    }

    function editAgent(did) {

      // Find the agent in state
      const agent = agentsState.agents.find(a => a.did === did);
      if (!agent) {
        showNotification('Agent not found', 'error');
        return;
      }

      // Populate the edit form
      document.getElementById('editAgentDid').value = agent.did;
      document.getElementById('editAgentName').value = agent.name || '';
      document.getElementById('editAgentType').value = agent.agentType || '';
      document.getElementById('editAgentDescription').value = agent.description || '';
      document.getElementById('editAgentDidDisplay').textContent = agent.did;

      // Populate endpoints - check multiple possible locations for endpoint data
      const endpoints = agent.endpoints || agent.agentCard?.endpoints || {};
      document.getElementById('editPrimaryEndpoint').value = endpoints.primary || agent.endpoint || '';
      document.getElementById('editHealthEndpoint').value = endpoints.healthCheck || '';
      document.getElementById('editWebhookEndpoint').value = endpoints.webhook || '';

      // Clear and populate protocols
      clearEditProtocols();
      const protocols = agent.capabilities?.protocols || agent.agentCard?.capabilities?.protocols || [];
      protocols.forEach(protocol => {
        const option = document.querySelector(`#editProtocolList .protocol-option[data-value="${protocol}"]`);
        if (option) {
          option.classList.add('selected');
          const name = option.querySelector('.protocol-name').textContent;
          addEditProtocolTag(protocol, name);
        }
      });
      updateEditProtocolsHidden();

      // Clear and populate actions
      clearEditActions();
      const actions = agent.capabilities?.actions || agent.agentCard?.capabilities?.actions || [];
      actions.forEach(action => {
        const actionName = typeof action === 'string' ? action : action.name;
        const actionRisk = typeof action === 'object' ? (action.riskLevel || action.risk || 'low') : 'low';
        const option = document.querySelector(`#editActionList .action-option[data-value="${actionName}"]`);
        if (option) {
          option.classList.add('selected');
          addEditActionTag(actionName, actionName, actionRisk);
        }
      });
      updateEditActionsHidden();

      // Clear and populate data access
      clearEditDataAccess();
      const dataAccess = agent.capabilities?.dataAccess || agent.agentCard?.capabilities?.dataAccess || [];
      dataAccess.forEach(access => {
        const accessName = typeof access === 'string' ? access : access.name;
        const accessSensitivity = typeof access === 'object' ? (access.sensitivityLevel || access.sensitivity || 'low') : 'low';
        const option = document.querySelector(`#editDataAccessList .data-access-option[data-value="${accessName}"]`);
        if (option) {
          option.classList.add('selected');
          addEditDataAccessTag(accessName, accessName, accessSensitivity);
        }
      });
      updateEditDataAccessHidden();

      // Open the modal
      openEditModal();
    }

    function openEditModal() {
      document.getElementById('editModal').classList.add('active');
    }

    function closeEditModal() {
      document.getElementById('editModal').classList.remove('active');
      document.getElementById('editAgentForm').reset();
    }

    async function saveAgentEdit() {
      const did = document.getElementById('editAgentDid').value;
      const name = document.getElementById('editAgentName').value;
      const type = document.getElementById('editAgentType').value;
      const description = document.getElementById('editAgentDescription').value;

      // Get all endpoint values
      const primaryEndpoint = document.getElementById('editPrimaryEndpoint').value;
      const healthEndpoint = document.getElementById('editHealthEndpoint').value;
      const webhookEndpoint = document.getElementById('editWebhookEndpoint').value;

      // Get protocols, actions, and data access
      const protocolsValue = document.getElementById('editProtocolsHidden').value;
      const protocols = protocolsValue ? protocolsValue.split(',').filter(p => p) : [];

      const actionsValue = document.getElementById('editActionsHidden').value;
      const actionsData = actionsValue ? JSON.parse(actionsValue) : [];
      const actions = actionsData.map(a => ({
        name: a.name,
        riskLevel: a.risk || 'low'
      }));

      const dataAccessValue = document.getElementById('editDataAccessHidden').value;
      const dataAccessData = dataAccessValue ? JSON.parse(dataAccessValue) : [];
      const dataAccess = dataAccessData.map(d => ({
        name: d.name,
        sensitivityLevel: d.sensitivity || 'low'
      }));

      if (!name || !type) {
        showNotification('Please fill in all required fields', 'error');
        return;
      }

      const saveBtn = document.getElementById('saveEditBtn');
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';

      let apiSuccess = false;

      try {
        // Try to update via API first
        if (window.DAT_API) {
          try {
            const response = await DAT_API.agents.update(did, {
              name,
              description,
              agentType: type,
              capabilities: {
                protocols,
                actions,
                dataAccess
              },
              endpoints: {
                primary: primaryEndpoint || undefined,
                healthCheck: healthEndpoint || undefined,
                webhook: webhookEndpoint || undefined
              }
            });

            if (response.success) {
              apiSuccess = true;
            }
          } catch (apiError) {
            console.warn('API update failed:', apiError.message);
            // Continue to update local state
          }
        }

        // Update local state
        const agentIndex = agentsState.agents.findIndex(a => a.did === did);
        if (agentIndex !== -1) {
          agentsState.agents[agentIndex] = {
            ...agentsState.agents[agentIndex],
            name,
            description,
            agentType: type,
            capabilities: {
              ...agentsState.agents[agentIndex].capabilities,
              protocols,
              actions,
              dataAccess
            },
            endpoints: {
              ...agentsState.agents[agentIndex].endpoints,
              primary: primaryEndpoint || undefined,
              healthCheck: healthEndpoint || undefined,
              webhook: webhookEndpoint || undefined
            },
            endpoint: primaryEndpoint || undefined
          };
          // Also update agentCard if present
          if (agentsState.agents[agentIndex].agentCard) {
            agentsState.agents[agentIndex].agentCard.capabilities = {
              ...agentsState.agents[agentIndex].agentCard.capabilities,
              protocols,
              actions,
              dataAccess
            };
          }
        }

        // Save to localStorage
        saveAgentsToStorage();

        // Re-render table
        renderAgentsTable();

        // Close modal and show success
        closeEditModal();

        if (apiSuccess) {
          showNotification(`Agent "${name}" updated successfully!`, 'success');
        } else {
          showNotification(`Agent "${name}" updated locally.`, 'success');
        }
      } catch (error) {
        console.error('Error saving agent:', error);
        showNotification('Failed to save changes: ' + error.message, 'error');
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Changes';
      }
    }

    async function revokeAgent(did, name) {
      if (!await showConfirmModal({ title: 'Revoke Agent', message: 'Are you sure you want to revoke "<strong>' + (typeof escapeHtml === 'function' ? escapeHtml(name) : name) + '</strong>"?<br><br>This will disable the agent.', confirmText: 'Revoke', danger: true })) {
        return;
      }

      let apiSuccess = false;
      try {
        if (window.DAT_API) {
          await DAT_API.agents.disable(did);
          apiSuccess = true;
        }
      } catch (error) {
        console.warn('API disable failed:', error.message);
        // Check if it's an auth error
        if (error.message.includes('Authentication') || error.message.includes('Authorization')) {
          showNotification('Please log out and log back in to get a valid API key for managing agents.', 'error');
          return;
        }
      }

      // Update local state regardless of API result
      const agent = agentsState.agents.find(a => a.did === did);
      if (agent) {
        agent.verificationStatus = 'revoked';
        agent.reputation = { trustScore: 0 };
      }
      saveAgentsToStorage();
      renderAgentsTable();

      if (apiSuccess) {
        showNotification(`Agent "${name}" has been revoked`, 'success');
      } else {
        showNotification(`Agent "${name}" marked as revoked locally.`, 'warning');
      }
    }

    async function restoreAgent(did) {
      let apiSuccess = false;
      try {
        if (window.DAT_API) {
          await DAT_API.agents.enable(did);
          apiSuccess = true;
        }
      } catch (error) {
        console.warn('API enable failed (may require auth):', error.message);
        // Continue to update local state even if API fails
      }

      // Update local state regardless of API result
      const agent = agentsState.agents.find(a => a.did === did);
      if (agent) {
        agent.verificationStatus = 'pending';
      }
      saveAgentsToStorage();
      renderAgentsTable();

      if (apiSuccess) {
        showNotification('Agent restored successfully', 'success');
      } else {
        showNotification('Agent restored locally. Backend update requires API key.', 'warning');
      }
    }

    // Verify agent and generate trust score
    async function verifyAgent(did, name) {
      if (!await showConfirmModal({
        title: 'Verify Agent',
        message: 'Verify agent "<strong>' + (typeof escapeHtml === 'function' ? escapeHtml(name) : name) + '</strong>"?<br><br>This will:<ul style="margin:0.5rem 0 0 1.25rem;line-height:1.8;"><li>Mark the agent as verified and trusted</li><li>Set initial trust score to 50 (neutral)</li><li>Enable the agent for authorization requests</li><li>Create an audit trail record</li></ul>',
        confirmText: 'Verify'
      })) {
        return;
      }

      showNotification('Verifying agent...', 'info');

      let apiSuccess = false;
      let initialScore = 50; // Default starting score - matches reputation service (neutral)
      let errorMessage = '';

      try {
        if (window.DAT_API) {
          DAT_API.init();

          // Get organization info for ownership verification
          const org = JSON.parse(localStorage.getItem('dat_org') || '{}');

          if (!org.did) {
            throw new Error('Organization DID not found. Please log in again.');
          }

          // Step 1: Use direct verification endpoint (no API key required)
          // This endpoint verifies org ownership and updates the database directly
          const verifyResponse = await DAT_API.verification.verifyDirect(did, {
            orgDid: org.did,
            level: 'basic',
            notes: 'Verified via dashboard'
          });

          if (verifyResponse.success) {
            apiSuccess = true;
            // Step 2: Initialize reputation score (only if verification succeeded)
            try {
              const reputationResponse = await DAT_API.reputation.initialize(did);
              if (reputationResponse.success && reputationResponse.data) {
                initialScore = reputationResponse.data.trustScore || 50;
              }
            } catch (e) {
              // If 409 conflict, score already exists - fetch it instead
              if (e.message.includes('409') || e.message.includes('Conflict') || e.message.includes('already exists')) {
                try {
                  const existingScore = await DAT_API.reputation.get(did);
                  if (existingScore && existingScore.trustScore !== undefined) {
                    initialScore = existingScore.trustScore;
                  } else if (existingScore.success && existingScore.data) {
                    initialScore = existingScore.data.trustScore || 50;
                  }
                } catch (fetchErr) {
                  // Non-critical — score will default to 50
                }
              }
              // Reputation init failure is not critical - verification still succeeded
            }
          } else {
            errorMessage = verifyResponse.error?.message || 'Verification failed';
          }
        } else {
          errorMessage = 'API client not available';
        }
      } catch (error) {
        console.error('Verification error:', error);
        errorMessage = error.message || 'Verification failed';
      }

      // Only update local state if API call succeeded
      if (apiSuccess) {
        const agent = agentsState.agents.find(a => a.did === did);
        if (agent) {
          agent.verificationStatus = 'verified';
          agent.verificationLevel = 'basic';
          agent.reputation = {
            trustScore: initialScore,
            totalInteractions: 0,
            successRate: 100
          };
          // Also update agentCard if present
          if (agent.agentCard) {
            agent.agentCard.reputation = agent.reputation;
            if (agent.agentCard.verification) {
              agent.agentCard.verification.status = 'verified';
              agent.agentCard.verification.level = 'basic';
            }
          }
        }

        // Save and re-render
        saveAgentsToStorage();
        renderAgentsTable();

        showNotification(`Agent "${name}" verified successfully! Trust score: ${initialScore}`, 'success');
      } else {
        // Show error - don't update local state
        showNotification(`Failed to verify agent: ${errorMessage}`, 'error');
      }
    }

    // Utility functions
    function escapeHtml(text) {
      if (!text) return '';
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    function truncateDid(did) {
      if (!did) return '';
      const parts = did.split(':');
      if (parts.length >= 4) {
        const id = parts[parts.length - 1];
        return `did:dat:agent:${id.substring(0, 4)}...${id.substring(id.length - 4)}`;
      }
      return did.length > 25 ? did.substring(0, 15) + '...' + did.substring(did.length - 6) : did;
    }

    function capitalizeFirst(str) {
      if (!str) return '';
      return str.charAt(0).toUpperCase() + str.slice(1);
    }

    // Status badge inline icon (replaces generic dot for all statuses)
    function getStatusBadgeIcon(cssClass) {
      var svgAttrs = 'class="status-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"';
      switch (cssClass) {
        case 'investigating':
          // Magnifying glass — under review / investigation
          return '<svg ' + svgAttrs + '><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/></svg>';
        case 'frozen':
          // Pause icon — frozen
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10" opacity="0.4"/><rect x="9" y="8" width="2.5" height="8" rx="0.5" fill="currentColor" stroke="none"/><rect x="13" y="8" width="2.5" height="8" rx="0.5" fill="currentColor" stroke="none"/></svg>';
        case 'blacklisted':
          // Ban / no-entry — blacklisted
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>';
        case 'verified':
          // Checkmark circle — verified
          return '<svg ' + svgAttrs + '><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>';
        case 'pending':
          // Clock — pending
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
        case 'revoked':
          // X circle — revoked
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
        case 'warning':
          // Clock with exclamation — warning (silent agent)
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/><line x1="12" y1="16" x2="12" y2="16" stroke-width="3" stroke-linecap="round"/></svg>';
        case 'dormant':
          // Moon — dormant / sleeping agent
          return '<svg ' + svgAttrs + '><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
        default:
          // Info circle — unverified / unknown
          return '<svg ' + svgAttrs + '><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
      }
    }

    // Effective display status: investigation state overrides verification status
    function getEffectiveStatus(agent) {
      var invState = agent.reputation?.investigationState;
      if (invState === 'blacklisted') return { label: 'Blacklisted', cssClass: 'blacklisted' };
      if (invState === 'frozen') return { label: 'Frozen', cssClass: 'frozen' };
      if (invState === 'investigating') return { label: 'Under Review', cssClass: 'investigating' };
      // Guard: if reputation data hasn't loaded yet and trust is 0, don't show "Verified"
      if (!invState && agent.reputation?.trustScore === 0) {
        return { label: 'Unknown', cssClass: 'pending' };
      }
      var status = agent.verificationStatus || 'pending';
      return { label: capitalizeFirst(status), cssClass: status };
    }

    function debounce(func, wait) {
      let timeout;
      return function executedFunction(...args) {
        const later = () => {
          clearTimeout(timeout);
          func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
      };
    }

    function showNotification(message, type = 'info') {
      const existing = document.querySelector('.notification-toast');
      if (existing) existing.remove();

      const notification = document.createElement('div');
      notification.className = `notification-toast ${type}`;
      notification.innerHTML = `<span>${escapeHtml(message)}</span><button class="notification-close">&times;</button>`;

      if (!document.getElementById('notification-styles')) {
        const style = document.createElement('style');
        style.id = 'notification-styles';
        style.textContent = `
          .notification-toast{position:fixed;top:1rem;right:1rem;padding:1rem 1.5rem;background:var(--color-surface);border:1px solid var(--color-border);border-radius:0.5rem;display:flex;align-items:center;gap:1rem;z-index:1000;box-shadow:0 4px 12px rgba(0,0,0,0.3);animation:slideIn 0.3s ease}
          .notification-toast.warning{border-color:var(--color-warning);background:rgba(245,158,11,0.1)}
          .notification-toast.error{border-color:var(--color-error);background:rgba(239,68,68,0.1)}
          .notification-toast.success{border-color:var(--color-success);background:rgba(16,185,129,0.1)}
          .notification-toast button{background:none;border:none;color:var(--color-text-tertiary);cursor:pointer;font-size:1.25rem}
          @keyframes slideIn{from{transform:translateX(100%);opacity:0}to{transform:translateX(0);opacity:1}}
        `;
        document.head.appendChild(style);
      }

      document.body.appendChild(notification);
      setTimeout(() => notification.remove(), 5000);
    }

    // ==========================================
    // Edit Modal - Protocol Selector Functions
    // ==========================================
    function toggleEditProtocolDropdown() {
      const dropdown = document.getElementById('editProtocolDropdown');
      dropdown.classList.toggle('show');
      if (dropdown.classList.contains('show')) {
        document.getElementById('editProtocolSearch').focus();
      }
    }

    function toggleEditProtocol(element) {
      const value = element.dataset.value;
      const isSelected = element.classList.contains('selected');

      if (isSelected) {
        element.classList.remove('selected');
        removeEditProtocolTag(value);
      } else {
        element.classList.add('selected');
        addEditProtocolTag(value, element.querySelector('.protocol-name').textContent);
      }

      updateEditProtocolsHidden();
    }

    function addEditProtocolTag(value, name) {
      const container = document.getElementById('editSelectedProtocols');
      const input = document.getElementById('editProtocolInput');

      if (container.querySelector(`[data-value="${value}"]`)) return;

      const tag = document.createElement('span');
      tag.className = 'protocol-tag';
      tag.dataset.value = value;
      tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-edit-protocol-btn">&times;</button>`;

      container.insertBefore(tag, input);
    }

    function removeEditProtocol(button) {
      const tag = button.closest('.protocol-tag');
      const value = tag.dataset.value;

      tag.remove();

      const option = document.querySelector(`#editProtocolList .protocol-option[data-value="${value}"]`);
      if (option) {
        option.classList.remove('selected');
      }

      updateEditProtocolsHidden();
    }

    function removeEditProtocolTag(value) {
      const tag = document.querySelector(`#editSelectedProtocols .protocol-tag[data-value="${value}"]`);
      if (tag) {
        tag.remove();
      }
    }

    function updateEditProtocolsHidden() {
      const tags = document.querySelectorAll('#editSelectedProtocols .protocol-tag');
      const values = Array.from(tags).map(tag => tag.dataset.value);
      document.getElementById('editProtocolsHidden').value = values.join(',');
    }

    function filterEditProtocols() {
      const search = document.getElementById('editProtocolSearch').value.toLowerCase();
      const options = document.querySelectorAll('#editProtocolList .protocol-option');

      options.forEach(option => {
        const name = option.querySelector('.protocol-name').textContent.toLowerCase();
        const desc = option.querySelector('.protocol-desc').textContent.toLowerCase();

        if (name.includes(search) || desc.includes(search)) {
          option.classList.remove('hidden');
        } else {
          option.classList.add('hidden');
        }
      });
    }

    function clearEditProtocols() {
      // Remove all protocol tags
      const container = document.getElementById('editSelectedProtocols');
      const tags = container.querySelectorAll('.protocol-tag');
      tags.forEach(tag => tag.remove());

      // Deselect all options
      const options = document.querySelectorAll('#editProtocolList .protocol-option');
      options.forEach(option => option.classList.remove('selected'));

      // Clear hidden field
      document.getElementById('editProtocolsHidden').value = '';
    }

    // ==========================================
    // Edit Modal - Action Selector Functions
    // ==========================================
    function toggleEditActionDropdown() {
      const dropdown = document.getElementById('editActionDropdown');
      dropdown.classList.toggle('show');
      if (dropdown.classList.contains('show')) {
        document.getElementById('editActionSearch').focus();
      }
    }

    function toggleEditAction(element) {
      const value = element.dataset.value;
      const risk = element.dataset.risk;
      const isSelected = element.classList.contains('selected');

      if (isSelected) {
        element.classList.remove('selected');
        removeEditActionTag(value);
      } else {
        element.classList.add('selected');
        addEditActionTag(value, element.querySelector('.action-name').textContent, risk);
      }

      updateEditActionsHidden();
    }

    function addEditActionTag(value, name, risk) {
      const container = document.getElementById('editSelectedActions');
      const input = document.getElementById('editActionInput');

      if (container.querySelector(`[data-value="${value}"]`)) return;

      const tag = document.createElement('span');
      tag.className = `action-tag ${risk}`;
      tag.dataset.value = value;
      tag.dataset.risk = risk;
      tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-edit-action-btn">&times;</button>`;

      container.insertBefore(tag, input);
    }

    function removeEditActionByButton(button) {
      const tag = button.closest('.action-tag');
      const value = tag.dataset.value;

      tag.remove();

      const option = document.querySelector(`#editActionList .action-option[data-value="${value}"]`);
      if (option) {
        option.classList.remove('selected');
      }

      updateEditActionsHidden();
    }

    function removeEditActionTag(value) {
      const tag = document.querySelector(`#editSelectedActions .action-tag[data-value="${value}"]`);
      if (tag) {
        tag.remove();
      }
    }

    function updateEditActionsHidden() {
      const tags = document.querySelectorAll('#editSelectedActions .action-tag');
      const actionsData = Array.from(tags).map(tag => ({
        name: tag.dataset.value,
        risk: tag.dataset.risk
      }));
      document.getElementById('editActionsHidden').value = JSON.stringify(actionsData);
    }

    function filterEditActions() {
      const search = document.getElementById('editActionSearch').value.toLowerCase();
      const options = document.querySelectorAll('#editActionList .action-option');

      options.forEach(option => {
        const name = option.querySelector('.action-name').textContent.toLowerCase();
        const desc = option.querySelector('.action-desc').textContent.toLowerCase();

        if (name.includes(search) || desc.includes(search)) {
          option.classList.remove('hidden');
        } else {
          option.classList.add('hidden');
        }
      });
    }

    function clearEditActions() {
      // Remove all action tags
      const container = document.getElementById('editSelectedActions');
      const tags = container.querySelectorAll('.action-tag');
      tags.forEach(tag => tag.remove());

      // Deselect all options
      const options = document.querySelectorAll('#editActionList .action-option');
      options.forEach(option => option.classList.remove('selected'));

      // Clear hidden field
      document.getElementById('editActionsHidden').value = '';
    }

    // ==========================================
    // Edit Modal - Data Access Selector Functions
    // ==========================================
    function toggleEditDataAccessDropdown() {
      const dropdown = document.getElementById('editDataAccessDropdown');
      dropdown.classList.toggle('show');
      if (dropdown.classList.contains('show')) {
        document.getElementById('editDataAccessSearch').focus();
      }
    }

    function toggleEditDataAccess(element) {
      const value = element.dataset.value;
      const sensitivity = element.dataset.sensitivity;
      const isSelected = element.classList.contains('selected');

      if (isSelected) {
        element.classList.remove('selected');
        removeEditDataAccessTag(value);
      } else {
        element.classList.add('selected');
        addEditDataAccessTag(value, element.querySelector('.data-access-name').textContent, sensitivity);
      }

      updateEditDataAccessHidden();
    }

    function addEditDataAccessTag(value, name, sensitivity) {
      const container = document.getElementById('editSelectedDataAccess');
      const input = document.getElementById('editDataAccessInput');

      if (container.querySelector(`[data-value="${value}"]`)) return;

      const tag = document.createElement('span');
      tag.className = `data-access-tag ${sensitivity}`;
      tag.dataset.value = value;
      tag.dataset.sensitivity = sensitivity;
      tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-edit-data-access-btn">&times;</button>`;

      container.insertBefore(tag, input);
    }

    function removeEditDataAccessByButton(button) {
      const tag = button.closest('.data-access-tag');
      const value = tag.dataset.value;

      tag.remove();

      const option = document.querySelector(`#editDataAccessList .data-access-option[data-value="${value}"]`);
      if (option) {
        option.classList.remove('selected');
      }

      updateEditDataAccessHidden();
    }

    function removeEditDataAccessTag(value) {
      const tag = document.querySelector(`#editSelectedDataAccess .data-access-tag[data-value="${value}"]`);
      if (tag) {
        tag.remove();
      }
    }

    function updateEditDataAccessHidden() {
      const tags = document.querySelectorAll('#editSelectedDataAccess .data-access-tag');
      const dataAccessData = Array.from(tags).map(tag => ({
        name: tag.dataset.value,
        sensitivity: tag.dataset.sensitivity
      }));
      document.getElementById('editDataAccessHidden').value = JSON.stringify(dataAccessData);
    }

    function filterEditDataAccess() {
      const search = document.getElementById('editDataAccessSearch').value.toLowerCase();
      const options = document.querySelectorAll('#editDataAccessList .data-access-option');

      options.forEach(option => {
        const name = option.querySelector('.data-access-name').textContent.toLowerCase();
        const desc = option.querySelector('.data-access-desc').textContent.toLowerCase();

        if (name.includes(search) || desc.includes(search)) {
          option.classList.remove('hidden');
        } else {
          option.classList.add('hidden');
        }
      });
    }

    function clearEditDataAccess() {
      // Remove all data access tags
      const container = document.getElementById('editSelectedDataAccess');
      const tags = container.querySelectorAll('.data-access-tag');
      tags.forEach(tag => tag.remove());

      // Deselect all options
      const options = document.querySelectorAll('#editDataAccessList .data-access-option');
      options.forEach(option => option.classList.remove('selected'));

      // Clear hidden field
      document.getElementById('editDataAccessHidden').value = '';
    }

    // Close dropdowns when clicking outside
    document.addEventListener('click', function(e) {
      const protocolSelector = document.querySelector('#editModal .protocol-selector');
      const protocolDropdown = document.getElementById('editProtocolDropdown');
      if (protocolSelector && !protocolSelector.contains(e.target)) {
        protocolDropdown.classList.remove('show');
      }

      const actionSelector = document.querySelector('#editModal .action-selector');
      const actionDropdown = document.getElementById('editActionDropdown');
      if (actionSelector && !actionSelector.contains(e.target)) {
        actionDropdown.classList.remove('show');
      }

      const dataAccessSelector = document.querySelector('#editModal .data-access-selector');
      const dataAccessDropdown = document.getElementById('editDataAccessDropdown');
      if (dataAccessSelector && !dataAccessSelector.contains(e.target)) {
        dataAccessDropdown.classList.remove('show');
      }
    });

    // Close modal on outside click
    document.getElementById('registerModal').addEventListener('click', (e) => {
      if (e.target.id === 'registerModal') {
        closeRegisterModal();
      }
    });

    document.getElementById('editModal').addEventListener('click', (e) => {
      if (e.target.id === 'editModal') {
        closeEditModal();
      }
    });

    document.getElementById('viewModal').addEventListener('click', (e) => {
      if (e.target.id === 'viewModal') {
        closeViewModal();
      }
    });

    // Close modals on Escape key
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeRegisterModal();
        closeEditModal();
        closeViewModal();
      }
    });

    // Event delegation for inline handler migration
    // Modal close buttons
    document.querySelectorAll('.modal-close').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var registerModal = this.closest('#registerModal');
        var editModal = this.closest('#editModal');
        var viewModal = this.closest('#viewModal');
        if (registerModal) closeRegisterModal();
        else if (editModal) closeEditModal();
        else if (viewModal) closeViewModal();
      });
    });

    // Save edit button
    var saveEditBtn = document.getElementById('saveEditBtn');
    if (saveEditBtn) saveEditBtn.addEventListener('click', saveAgentEdit);

    // Agent action buttons (event delegation on agents table)
    var agentsTable = document.querySelector('.agents-table');
    if (agentsTable) {
      agentsTable.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-action]');
        if (!btn) return;
        var action = btn.dataset.action;
        var did = btn.dataset.did;
        var name = btn.dataset.name;
        if (action === 'view-agent') viewAgent(did);
        else if (action === 'verify-agent') verifyAgent(did, name);
        else if (action === 'edit-agent') editAgent(did);
        else if (action === 'revoke-agent') revokeAgent(did, name);
        else if (action === 'restore-agent') restoreAgent(did);
      });
    }

    // Notification close buttons
    document.addEventListener('click', function(e) {
      if (e.target.closest('.notification-close')) {
        e.target.closest('.notification-toast').remove();
      }
    });

    // Edit modal protocol dropdown
    var editProtocolInput = document.getElementById('editProtocolInput');
    if (editProtocolInput) editProtocolInput.addEventListener('click', toggleEditProtocolDropdown);

    var editProtocolSearch = document.getElementById('editProtocolSearch');
    if (editProtocolSearch) editProtocolSearch.addEventListener('input', filterEditProtocols);

    var editProtocolList = document.getElementById('editProtocolList');
    if (editProtocolList) {
      editProtocolList.addEventListener('click', function(e) {
        var option = e.target.closest('.protocol-option');
        if (option) toggleEditProtocol(option);
      });
    }

    var editSelectedProtocols = document.getElementById('editSelectedProtocols');
    if (editSelectedProtocols) {
      editSelectedProtocols.addEventListener('click', function(e) {
        var btn = e.target.closest('.remove-edit-protocol-btn') || e.target.closest('button');
        if (btn && btn.closest('.protocol-tag')) removeEditProtocol(btn);
      });
    }

    // Edit modal action dropdown
    var editActionInput = document.getElementById('editActionInput');
    if (editActionInput) editActionInput.addEventListener('click', toggleEditActionDropdown);

    var editActionSearch = document.getElementById('editActionSearch');
    if (editActionSearch) editActionSearch.addEventListener('input', filterEditActions);

    var editActionList = document.getElementById('editActionList');
    if (editActionList) {
      editActionList.addEventListener('click', function(e) {
        var option = e.target.closest('.action-option');
        if (option) toggleEditAction(option);
      });
    }

    var editSelectedActions = document.getElementById('editSelectedActions');
    if (editSelectedActions) {
      editSelectedActions.addEventListener('click', function(e) {
        var btn = e.target.closest('.remove-edit-action-btn') || e.target.closest('button');
        if (btn && btn.closest('.action-tag')) removeEditActionByButton(btn);
      });
    }

    // Edit modal data access dropdown
    var editDataAccessInput = document.getElementById('editDataAccessInput');
    if (editDataAccessInput) editDataAccessInput.addEventListener('click', toggleEditDataAccessDropdown);

    var editDataAccessSearch = document.getElementById('editDataAccessSearch');
    if (editDataAccessSearch) editDataAccessSearch.addEventListener('input', filterEditDataAccess);

    var editDataAccessList = document.getElementById('editDataAccessList');
    if (editDataAccessList) {
      editDataAccessList.addEventListener('click', function(e) {
        var option = e.target.closest('.data-access-option');
        if (option) toggleEditDataAccess(option);
      });
    }

    var editSelectedDataAccess = document.getElementById('editSelectedDataAccess');
    if (editSelectedDataAccess) {
      editSelectedDataAccess.addEventListener('click', function(e) {
        var btn = e.target.closest('.remove-edit-data-access-btn') || e.target.closest('button');
        if (btn && btn.closest('.data-access-tag')) removeEditDataAccessByButton(btn);
      });
    }
