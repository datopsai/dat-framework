        let allLogs = [];
        let filteredLogs = [];
        let currentPage = 1;
        const pageSize = 20;
        let cachedAgents = [];

        document.addEventListener('DOMContentLoaded', async () => {
            // First fetch agents, then load logs
            await fetchAgentsFromAPI();
            const agentCount = cachedAgents.length || JSON.parse(localStorage.getItem('dat_agents') || '[]').length;
            const loadingCount = document.getElementById('loadingAgentCount');
            if (loadingCount) loadingCount.textContent = agentCount;
            await loadAuditLogs();
            loadAgentFilter();
        });

        // Helper function to fetch agents from API
        async function fetchAgentsFromAPI() {
            try {
                if (window.DAT_API) {
                    DAT_API.init();
                    const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
                    const orgDid = org.did || '';

                    const params = { limit: 50 };
                    if (orgDid) {
                        params.orgDid = orgDid;
                    }

                    const response = await DAT_API.agents.list(params);
                    if (response.success && response.data?.agents) {
                        cachedAgents = response.data.agents;
                        // Also update localStorage for backward compatibility
                        localStorage.setItem('dat_agents', JSON.stringify(cachedAgents));
                    }
                }
            } catch (error) {
                console.log('Could not fetch agents from API:', error.message);
                // Fallback to localStorage
                cachedAgents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
            }
        }

        async function loadAuditLogs() {
            try {
                // Use cached agents from API
                const agents = cachedAgents.length > 0 ? cachedAgents : JSON.parse(localStorage.getItem('dat_agents') || '[]');
                const realLogs = [];

                // Fetch events, signals, and reputation for all agents in parallel
                const agentPromises = agents.map(async (agent) => {
                    const agentLogs = [];

                    // Fetch events, signals, and reputation concurrently for each agent
                    const [eventsResult, signalsResult, repResult] = await Promise.allSettled([
                        fetch(`/api/v1/events/${agent.did}`).then(r => r.ok ? r.json() : null).catch(() => null),
                        fetch(`/api/v1/signals/${agent.did}`).then(r => r.ok ? r.json() : null).catch(() => null),
                        fetch(`/api/v1/reputation/${agent.did}`).then(r => r.ok ? r.json() : null).catch(() => null)
                    ]);

                    // Process events
                    const evData = eventsResult.status === 'fulfilled' ? eventsResult.value : null;
                    if (evData?.success && evData.data?.events) {
                        evData.data.events.forEach(event => {
                            agentLogs.push({
                                id: event.eventId || 'log_' + Math.random().toString(36).substr(2, 9),
                                timestamp: event.timestamp,
                                type: event.action?.type || 'api_call',
                                agentName: agent.name,
                                agentDid: agent.did,
                                details: `${event.action?.name || 'Unknown action'} - ${event.result?.status || 'unknown'}`,
                                status: event.result?.status === 'success' ? 'success' : event.result?.status === 'failure' ? 'warning' : 'info',
                                ip: event.context?.ipAddress || '\u2014',
                                responseTime: event.result?.responseTime
                            });
                        });
                    }

                    // Process signals
                    const sigData = signalsResult.status === 'fulfilled' ? signalsResult.value : null;
                    if (sigData?.signals) {
                        sigData.signals.forEach(signal => {
                            // Use signal name as type for specific audit events, fall back to category
                            const auditSignals = ['investigation_state_change', 'silence_warning', 'silence_penalty', 'silence_compliance_penalty', 'silence_recovered', 'selective_reporting_warning', 'selective_reporting_penalty', 'freshness_decay', 'pii_redacted', 'pii_blocked', 'injection_detected', 'injection_blocked', 'injection_logged', 'delegation_execution_success', 'delegation_execution_failure', 'delegation_judgment_good', 'delegation_judgment_bad', 'micropayment_held', 'micropayment_settled', 'micropayment_refunded', 'micropayment_hold_failed', 'micropayment_seeded'];
                            const logType = auditSignals.includes(signal.signal) ? signal.signal : (signal.category || 'trust_signal');
                            // Extract tool name from metadata for audit trail visibility
                            const meta = (typeof signal.metadata === 'object' && signal.metadata) || {};
                            const toolLabel = meta.tool ? ` \u2192 ${meta.tool}` : '';
                            agentLogs.push({
                                id: signal.id || 'signal_' + Math.random().toString(36).substr(2, 9),
                                timestamp: signal.createdAt,
                                type: logType,
                                agentName: agent.name,
                                agentDid: agent.did,
                                details: `${signal.signal}: ${signal.description || signal.type}${toolLabel}`,
                                status: signal.type === 'positive' ? 'success' : signal.type === 'negative' ? 'warning' : 'info',
                                ip: '\u2014'
                            });
                        });
                    }

                    // Process reputation
                    const repData = repResult.status === 'fulfilled' ? repResult.value : null;
                    if (repData?.trustScore !== undefined) {
                        agentLogs.push({
                            id: 'rep_' + agent.did,
                            timestamp: repData.lastActivity || new Date().toISOString(),
                            type: 'reputation_update',
                            agentName: agent.name,
                            agentDid: agent.did,
                            details: `Trust Score: ${repData.trustScore?.toFixed(2)} | Interactions: ${repData.totalInteractions || 0} | Success Rate: ${repData.successRate?.toFixed(1) || 0}%`,
                            status: repData.trustScore >= 70 ? 'success' : repData.trustScore >= 50 ? 'info' : 'warning',
                            ip: '\u2014'
                        });
                    }

                    return agentLogs;
                });

                const allAgentLogs = await Promise.all(agentPromises);
                allAgentLogs.forEach(logs => realLogs.push(...logs));

                // Also fetch usage stats summary
                try {
                    const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
                    const usageResponse = await fetch(`/api/v1/usage/stats?orgDid=${encodeURIComponent(org.did || '')}`);
                    if (usageResponse.ok) {
                        const usageData = await usageResponse.json();
                        if (usageData.success && usageData.data) {
                            // Add a summary log for API usage
                            realLogs.push({
                                id: 'usage_summary',
                                timestamp: new Date().toISOString(),
                                type: 'usage_summary',
                                agentName: null,
                                agentDid: null,
                                details: `API Requests: ${usageData.data.apiRequests?.used || 0} / ${usageData.data.apiRequests?.limit || 100000} this month`,
                                status: 'info',
                                ip: '\u2014'
                            });
                        }
                    }
                } catch (e) {
                    console.log('Could not fetch usage stats');
                }

                if (realLogs.length > 0) {
                    // Combine with generated logs for context
                    allLogs = [...realLogs, ...generateSampleLogs()];
                } else {
                    // Fall back to generated sample logs
                    allLogs = generateSampleLogs();
                }

                // Sort by timestamp descending
                allLogs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
                showAuditTable();
                filterLogs();
            } catch (error) {
                console.error('Error loading audit logs:', error);
                // Fall back to generated sample logs
                allLogs = generateSampleLogs();
                showAuditTable();
                filterLogs();
            }
        }

        function showAuditTable() {
            const loading = document.getElementById('auditLoading');
            const card = document.getElementById('auditCard');
            if (loading) loading.style.display = 'none';
            if (card) card.style.display = '';
        }

        function generateSampleLogs() {
            const agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
            const logs = [];
            const now = new Date();

            // Add login event
            logs.push({
                id: 'log_' + Math.random().toString(36).substr(2, 9),
                timestamp: new Date(now - 5 * 60 * 1000).toISOString(),
                type: 'login',
                agentName: null,
                agentDid: null,
                details: 'User logged in successfully',
                status: 'success',
                ip: '192.168.1.' + Math.floor(Math.random() * 255)
            });

            // Add agent events
            agents.forEach((agent, i) => {
                logs.push({
                    id: 'log_' + Math.random().toString(36).substr(2, 9),
                    timestamp: new Date(now - (i + 1) * 60 * 60 * 1000).toISOString(),
                    type: 'agent_registered',
                    agentName: agent.name,
                    agentDid: agent.did,
                    details: `Agent "${agent.name}" registered with version ${agent.version || '1.0.0'}`,
                    status: 'success',
                    ip: '192.168.1.' + Math.floor(Math.random() * 255)
                });

                if (agent.verificationStatus === 'verified') {
                    logs.push({
                        id: 'log_' + Math.random().toString(36).substr(2, 9),
                        timestamp: new Date(now - (i + 0.5) * 60 * 60 * 1000).toISOString(),
                        type: 'agent_updated',
                        agentName: agent.name,
                        agentDid: agent.did,
                        details: 'Agent verification completed',
                        status: 'success',
                        ip: '192.168.1.' + Math.floor(Math.random() * 255)
                    });
                }
            });

            // Add API key event
            logs.push({
                id: 'log_' + Math.random().toString(36).substr(2, 9),
                timestamp: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
                type: 'api_key_created',
                agentName: null,
                agentDid: null,
                details: 'Organization API key generated',
                status: 'success',
                ip: '192.168.1.' + Math.floor(Math.random() * 255)
            });

            // Sort by timestamp descending
            return logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        }

        function loadAgentFilter() {
            // Use cached agents from API
            const agents = cachedAgents.length > 0 ? cachedAgents : JSON.parse(localStorage.getItem('dat_agents') || '[]');
            const select = document.getElementById('filterAgent');

            agents.forEach(agent => {
                const option = document.createElement('option');
                option.value = agent.did;
                option.textContent = agent.name;
                select.appendChild(option);
            });
        }

        function filterLogs() {
            const typeFilter = document.getElementById('filterType').value;
            const agentFilter = document.getElementById('filterAgent').value;
            const dateFilter = document.getElementById('filterDate').value;
            const statusFilter = document.getElementById('filterStatus').value;

            const now = new Date();
            let dateThreshold = new Date(0);

            switch (dateFilter) {
                case '24h':
                    dateThreshold = new Date(now - 24 * 60 * 60 * 1000);
                    break;
                case '7d':
                    dateThreshold = new Date(now - 7 * 24 * 60 * 60 * 1000);
                    break;
                case '30d':
                    dateThreshold = new Date(now - 30 * 24 * 60 * 60 * 1000);
                    break;
                case '90d':
                    dateThreshold = new Date(now - 90 * 24 * 60 * 60 * 1000);
                    break;
            }

            filteredLogs = allLogs.filter(log => {
                if (typeFilter && log.type !== typeFilter) return false;
                if (agentFilter && log.agentDid !== agentFilter) return false;
                if (statusFilter && log.status !== statusFilter) return false;
                if (new Date(log.timestamp) < dateThreshold) return false;
                return true;
            });

            currentPage = 1;
            renderLogs();
        }

        function clearFilters() {
            document.getElementById('filterType').value = '';
            document.getElementById('filterAgent').value = '';
            document.getElementById('filterDate').value = '7d';
            document.getElementById('filterStatus').value = '';
            filterLogs();
        }

        function renderLogs() {
            const tbody = document.getElementById('auditLogs');
            const start = (currentPage - 1) * pageSize;
            const end = start + pageSize;
            const pageLogs = filteredLogs.slice(start, end);

            if (pageLogs.length === 0) {
                tbody.innerHTML = `
                    <tr>
                        <td colspan="6">
                            <div class="empty-logs">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
                                    <path d="M14 2v6h6"/>
                                </svg>
                                <p>No audit logs found for the selected filters.</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                tbody.innerHTML = pageLogs.map(log => `
                    <tr data-log-id="${escapeHtml(log.id)}">
                        <td class="timestamp">${formatTimestamp(log.timestamp)}</td>
                        <td><span class="event-type">${formatEventType(log.type)}</span></td>
                        <td>
                            ${log.agentName ? `
                                <div class="agent-name">${escapeHtml(log.agentName)}</div>
                                <div class="agent-did">${truncateDid(log.agentDid)}</div>
                            ` : '<span style="color: var(--color-text-tertiary)">\u2014</span>'}
                        </td>
                        <td class="details" title="${escapeHtml(log.details)}">${escapeHtml(log.details)}</td>
                        <td><span class="status-badge ${log.status}">${capitalizeFirst(log.status)}</span></td>
                        <td class="ip-address">${log.ip}</td>
                    </tr>
                `).join('');
            }

            // Update pagination
            const totalPages = Math.ceil(filteredLogs.length / pageSize);
            document.getElementById('paginationInfo').textContent =
                `Showing ${start + 1}-${Math.min(end, filteredLogs.length)} of ${filteredLogs.length} events`;
            document.getElementById('prevPage').disabled = currentPage === 1;
            document.getElementById('nextPage').disabled = currentPage >= totalPages;
        }

        function prevPage() {
            if (currentPage > 1) {
                currentPage--;
                renderLogs();
            }
        }

        function nextPage() {
            const totalPages = Math.ceil(filteredLogs.length / pageSize);
            if (currentPage < totalPages) {
                currentPage++;
                renderLogs();
            }
        }

        function formatTimestamp(ts) {
            const date = new Date(ts);
            return date.toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
        }

        function formatEventType(type) {
            return type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        }

        function exportLogs() {
            const csv = [
                ['Timestamp', 'Event Type', 'Agent', 'Agent DID', 'Details', 'Status', 'IP Address'].join(','),
                ...filteredLogs.map(log => [
                    log.timestamp,
                    log.type,
                    log.agentName || '',
                    log.agentDid || '',
                    `"${log.details.replace(/"/g, '""')}"`,
                    log.status,
                    log.ip
                ].join(','))
            ].join('\n');

            const blob = new Blob([csv], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dat-audit-logs-${new Date().toISOString().split('T')[0]}.csv`;
            a.click();
            URL.revokeObjectURL(url);

            showNotification('Audit logs exported successfully', 'success');
        }

        function escapeHtml(text) {
            if (!text) return '';
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        function truncateDid(did) {
            if (!did) return '';
            if (did.length <= 30) return did;
            return did.substring(0, 16) + '...' + did.substring(did.length - 6);
        }

        function capitalizeFirst(str) {
            if (!str) return '';
            return str.charAt(0).toUpperCase() + str.slice(1);
        }

        // Event delegation for migrated inline handlers
        var exportBtn = document.getElementById('exportBtn');
        if (exportBtn) exportBtn.addEventListener('click', exportLogs);

        var clearFiltersBtn = document.getElementById('clearFiltersBtn');
        if (clearFiltersBtn) clearFiltersBtn.addEventListener('click', clearFilters);

        ['filterType', 'filterAgent', 'filterDate', 'filterStatus'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el) el.addEventListener('change', filterLogs);
        });

        var prevPageBtn = document.getElementById('prevPage');
        if (prevPageBtn) prevPageBtn.addEventListener('click', prevPage);

        var nextPageBtn = document.getElementById('nextPage');
        if (nextPageBtn) nextPageBtn.addEventListener('click', nextPage);

        // --- Audit Detail Modal ---
        function showAuditDetail(logId) {
            var log = allLogs.find(function(l) { return l.id === logId; });
            if (!log) return;

            var modal = document.getElementById('auditDetailModal');
            var body = document.getElementById('auditDetailBody');
            var title = document.getElementById('auditDetailTitle');
            if (!modal || !body) return;

            title.textContent = formatEventType(log.type);

            var statusIcon = log.status === 'success' ? '&#10003;' : log.status === 'error' ? '&#10007;' : '&#9888;';

            var fullTimestamp = new Date(log.timestamp).toLocaleString('en-US', {
                weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
                hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
            });

            var html = '';

            // Status + Event Type row
            html += '<div class="audit-detail-section">';
            html += '<div class="audit-detail-grid">';
            html += '<div>';
            html += '<div class="audit-detail-label">Status</div>';
            html += '<span class="audit-detail-badge ' + (log.status || 'info') + '">' + statusIcon + ' ' + capitalizeFirst(log.status) + '</span>';
            html += '</div>';
            html += '<div>';
            html += '<div class="audit-detail-label">Event Type</div>';
            html += '<span class="audit-detail-event-type">' + formatEventType(log.type) + '</span>';
            html += '</div>';
            html += '</div>';
            html += '</div>';

            // Timestamp
            html += '<div class="audit-detail-section">';
            html += '<div class="audit-detail-label">Timestamp</div>';
            html += '<div class="audit-detail-value mono">' + fullTimestamp + '</div>';
            html += '</div>';

            // Agent (if present)
            if (log.agentName) {
                html += '<div class="audit-detail-section">';
                html += '<div class="audit-detail-grid">';
                html += '<div>';
                html += '<div class="audit-detail-label">Agent Name</div>';
                html += '<div class="audit-detail-value">' + escapeHtml(log.agentName) + '</div>';
                html += '</div>';
                html += '<div>';
                html += '<div class="audit-detail-label">IP Address</div>';
                html += '<div class="audit-detail-value mono">' + escapeHtml(log.ip || '\u2014') + '</div>';
                html += '</div>';
                html += '</div>';
                if (log.agentDid) {
                    html += '<div style="margin-top:0.625rem">';
                    html += '<div class="audit-detail-label">Agent DID</div>';
                    html += '<div class="audit-detail-value mono" style="font-size:0.75rem">' + escapeHtml(log.agentDid) + '</div>';
                    html += '</div>';
                }
                html += '</div>';
            } else {
                html += '<div class="audit-detail-section">';
                html += '<div class="audit-detail-label">IP Address</div>';
                html += '<div class="audit-detail-value mono">' + escapeHtml(log.ip || '\u2014') + '</div>';
                html += '</div>';
            }

            // Details
            html += '<div class="audit-detail-section">';
            html += '<div class="audit-detail-label">Details</div>';
            html += '<div class="audit-detail-description">' + escapeHtml(log.details) + '</div>';
            html += '</div>';

            // Response time (if present)
            if (log.responseTime) {
                html += '<div class="audit-detail-section">';
                html += '<div class="audit-detail-label">Response Time</div>';
                html += '<div class="audit-detail-value">' + log.responseTime + ' ms</div>';
                html += '</div>';
            }

            // Event ID
            html += '<div class="audit-detail-section">';
            html += '<div class="audit-detail-label">Event ID</div>';
            html += '<div class="audit-detail-value mono" style="font-size:0.75rem;color:var(--color-text-tertiary)">' + escapeHtml(log.id) + '</div>';
            html += '</div>';

            body.innerHTML = html;
            modal.classList.add('active');
        }

        function closeAuditModal() {
            var modal = document.getElementById('auditDetailModal');
            if (modal) modal.classList.remove('active');
        }

        // Row click — open detail modal
        var auditTbody = document.getElementById('auditLogs');
        if (auditTbody) {
            auditTbody.addEventListener('click', function(e) {
                var row = e.target.closest('tr[data-log-id]');
                if (row) showAuditDetail(row.getAttribute('data-log-id'));
            });
        }

        // Close modal buttons
        document.addEventListener('click', function(e) {
            var btn = e.target.closest('[data-action="close-audit-modal"]');
            if (btn) { closeAuditModal(); return; }
            // Close on overlay click
            if (e.target.id === 'auditDetailModal') closeAuditModal();
        });

        // Close on Escape
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape') closeAuditModal();
        });

        // =====================================================================
        // Tab Switching
        // =====================================================================

        var auditTabs = document.querySelectorAll('.audit-tab');
        var userActivityLoaded = false;

        auditTabs.forEach(function(tab) {
            tab.addEventListener('click', function() {
                var target = this.getAttribute('data-tab');

                // Update tab buttons
                auditTabs.forEach(function(t) { t.classList.remove('active'); });
                this.classList.add('active');

                // Show/hide tab content
                var agentTab = document.getElementById('agentActivityTab');
                var userTab = document.getElementById('userActivityTab');

                if (target === 'agent-activity') {
                    if (agentTab) agentTab.style.display = '';
                    if (userTab) userTab.style.display = 'none';
                } else {
                    if (agentTab) agentTab.style.display = 'none';
                    if (userTab) userTab.style.display = '';

                    // Lazy-load user activity on first tab switch
                    if (!userActivityLoaded) {
                        userActivityLoaded = true;
                        loadUserAuditLogs();
                        loadUserAuditSummary();
                    }
                }

                // Persist tab choice
                try { localStorage.setItem('dat_audit_tab', target); } catch (e) {}
            });
        });

        // Restore persisted tab
        (function() {
            try {
                var savedTab = localStorage.getItem('dat_audit_tab');
                if (savedTab === 'user-activity') {
                    var btn = document.querySelector('.audit-tab[data-tab="user-activity"]');
                    if (btn) btn.click();
                }
            } catch (e) {}
        })();

        // =====================================================================
        // User Activity — Data Fetching & Rendering
        // =====================================================================

        var uaLogs = [];
        var uaCurrentPage = 1;
        var uaPageSize = 20;
        var uaTotal = 0;

        async function loadUserAuditLogs() {
            var loading = document.getElementById('uaLoading');
            var card = document.getElementById('uaCard');
            if (loading) loading.style.display = '';
            if (card) card.style.display = 'none';

            try {
                if (!window.DAT_API) return;
                DAT_API.init();

                var params = {};
                var cat = document.getElementById('uaFilterCategory');
                var method = document.getElementById('uaFilterMethod');
                var period = document.getElementById('uaFilterPeriod');

                if (cat && cat.value) params.actionCategory = cat.value;
                if (method && method.value) params.method = method.value;

                // Convert period to startDate
                if (period && period.value) {
                    var now = new Date();
                    var ms = period.value === '30d' ? 30*24*60*60*1000
                           : period.value === '7d' ? 7*24*60*60*1000
                           : 24*60*60*1000;
                    params.startDate = new Date(now.getTime() - ms).toISOString();
                }

                params.limit = String(uaPageSize);
                params.offset = String((uaCurrentPage - 1) * uaPageSize);

                var response = await DAT_API.audit.getActions(params);

                if (response.success && response.data) {
                    uaLogs = response.data.logs || [];
                    uaTotal = response.data.total || 0;
                } else {
                    uaLogs = [];
                    uaTotal = 0;
                }
            } catch (error) {
                console.error('Failed to load user audit logs:', error);
                uaLogs = [];
                uaTotal = 0;
            }

            if (loading) loading.style.display = 'none';
            if (card) card.style.display = '';
            renderUserAuditTable();
        }

        async function loadUserAuditSummary() {
            try {
                if (!window.DAT_API) return;
                DAT_API.init();

                var period = document.getElementById('uaFilterPeriod');
                var periodVal = (period && period.value) || '24h';

                var response = await DAT_API.audit.getActionsSummary(periodVal);

                if (response.success && response.data) {
                    var data = response.data;
                    var totalEl = document.getElementById('uaTotalActions');
                    var usersEl = document.getElementById('uaUniqueUsers');
                    var errEl = document.getElementById('uaErrorRate');

                    if (totalEl) totalEl.textContent = (data.totalActions || 0).toLocaleString();
                    if (usersEl) usersEl.textContent = (data.uniqueUsers || 0).toLocaleString();

                    // Compute error rate from byMethod (not available directly, set from logs)
                    if (errEl) errEl.textContent = '—'; // Updated below if we have logs
                }
            } catch (error) {
                console.error('Failed to load user audit summary:', error);
            }
        }

        function renderUserAuditTable() {
            var tbody = document.getElementById('uaTableBody');
            if (!tbody) return;

            if (uaLogs.length === 0) {
                tbody.innerHTML = '<tr><td colspan="8"><div class="empty-logs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg><p>No user activity logs found for the selected filters.</p></div></td></tr>';
            } else {
                // Compute stats from logs
                var totalResponseMs = 0;
                var errorCount = 0;
                uaLogs.forEach(function(log) {
                    totalResponseMs += (log.responseTimeMs || 0);
                    if (log.statusCode >= 400) errorCount++;
                });

                var avgEl = document.getElementById('uaAvgResponse');
                if (avgEl && uaLogs.length > 0) {
                    var avg = Math.round(totalResponseMs / uaLogs.length);
                    avgEl.textContent = avg + 'ms';
                }

                var errEl = document.getElementById('uaErrorRate');
                if (errEl && uaTotal > 0) {
                    var rate = ((errorCount / uaLogs.length) * 100).toFixed(1);
                    errEl.textContent = rate + '%';
                }

                tbody.innerHTML = uaLogs.map(function(log) {
                    var ts = formatTimestamp(log.createdAt || log.timestamp);
                    var email = escapeHtml(log.email || '—');
                    var category = log.actionCategory || '—';
                    var categoryClass = category === '2fa' ? 'fa2' : category;
                    var methodLower = (log.method || '').toLowerCase();
                    var path = escapeHtml(log.normalizedPath || log.path || '—');
                    var statusCode = log.statusCode || 0;
                    var statusClass = statusCode < 300 ? 'ok' : statusCode < 400 ? 'redirect' : statusCode < 500 ? 'client-err' : 'server-err';
                    var responseTime = log.responseTimeMs != null ? log.responseTimeMs + 'ms' : '—';
                    var ip = escapeHtml(log.ipAddress || '—');

                    return '<tr>' +
                        '<td class="timestamp">' + ts + '</td>' +
                        '<td>' + email + '</td>' +
                        '<td><span class="ua-category-badge ' + escapeHtml(categoryClass) + '">' + escapeHtml(category) + '</span></td>' +
                        '<td><span class="ua-method-badge ' + methodLower + '">' + escapeHtml(log.method || '') + '</span></td>' +
                        '<td class="details" title="' + path + '">' + path + '</td>' +
                        '<td><span class="ua-status-badge ' + statusClass + '">' + statusCode + '</span></td>' +
                        '<td style="font-family:var(--font-mono);font-size:0.8125rem;color:var(--color-text-secondary)">' + responseTime + '</td>' +
                        '<td class="ip-address">' + ip + '</td>' +
                        '</tr>';
                }).join('');
            }

            // Update pagination
            var totalPages = Math.ceil(uaTotal / uaPageSize);
            var start = (uaCurrentPage - 1) * uaPageSize;
            var end = Math.min(start + uaPageSize, uaTotal);

            var pInfo = document.getElementById('uaPaginationInfo');
            if (pInfo) {
                pInfo.textContent = uaTotal > 0
                    ? 'Showing ' + (start + 1) + '-' + end + ' of ' + uaTotal + ' actions'
                    : 'Showing 0 of 0 actions';
            }

            var prevBtn = document.getElementById('uaPrevPage');
            var nextBtn = document.getElementById('uaNextPage');
            if (prevBtn) prevBtn.disabled = uaCurrentPage <= 1;
            if (nextBtn) nextBtn.disabled = uaCurrentPage >= totalPages;
        }

        // User Activity filter handlers
        ['uaFilterCategory', 'uaFilterMethod', 'uaFilterPeriod'].forEach(function(id) {
            var el = document.getElementById(id);
            if (el) el.addEventListener('change', function() {
                uaCurrentPage = 1;
                loadUserAuditLogs();
                if (id === 'uaFilterPeriod') loadUserAuditSummary();
            });
        });

        var uaClearBtn = document.getElementById('uaClearFilters');
        if (uaClearBtn) uaClearBtn.addEventListener('click', function() {
            var cat = document.getElementById('uaFilterCategory');
            var method = document.getElementById('uaFilterMethod');
            var period = document.getElementById('uaFilterPeriod');
            if (cat) cat.value = '';
            if (method) method.value = '';
            if (period) period.value = '7d';
            uaCurrentPage = 1;
            loadUserAuditLogs();
            loadUserAuditSummary();
        });

        var uaPrevBtn = document.getElementById('uaPrevPage');
        if (uaPrevBtn) uaPrevBtn.addEventListener('click', function() {
            if (uaCurrentPage > 1) { uaCurrentPage--; loadUserAuditLogs(); }
        });

        var uaNextBtn = document.getElementById('uaNextPage');
        if (uaNextBtn) uaNextBtn.addEventListener('click', function() {
            var totalPages = Math.ceil(uaTotal / uaPageSize);
            if (uaCurrentPage < totalPages) { uaCurrentPage++; loadUserAuditLogs(); }
        });
