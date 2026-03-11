        let credentials = [];
        let cachedAgents = [];

        document.addEventListener('DOMContentLoaded', async () => {
            await fetchAgentsFromAPI();
            await loadCredentials();
            loadAgentsForDropdown();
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
                        localStorage.setItem('dat_agents', JSON.stringify(cachedAgents));
                    }
                }
            } catch (error) {
                // API unavailable, fall back to localStorage
                cachedAgents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
            }
        }

        async function loadCredentials() {
            credentials = [];
            const agents = cachedAgents.length > 0 ? cachedAgents : JSON.parse(localStorage.getItem('dat_agents') || '[]');

            if (agents.length === 0) {
                renderCredentials();
                updateStats();
                return;
            }

            // Fetch credentials for all agents in parallel
            const results = await Promise.allSettled(
                agents.map(agent =>
                    DAT_API.credentials.list(agent.did, { limit: 100 })
                        .then(res => {
                            if (res.success && res.data?.credentials) {
                                // Attach agent name to each credential for display
                                return res.data.credentials.map(c => ({
                                    ...c,
                                    agentName: agent.name,
                                    agentDid: agent.did
                                }));
                            }
                            return [];
                        })
                )
            );

            for (const result of results) {
                if (result.status === 'fulfilled' && result.value) {
                    credentials = credentials.concat(result.value);
                }
            }

            renderCredentials();
            updateStats();
        }

        function updateStats() {
            const now = new Date();
            const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

            const active = credentials.filter(c => c.status === 'active' && (!c.expiresAt || new Date(c.expiresAt) > now));
            const expiringSoon = credentials.filter(c => c.status === 'active' && c.expiresAt && new Date(c.expiresAt) <= thirtyDaysFromNow && new Date(c.expiresAt) > now);
            const revoked = credentials.filter(c => c.status === 'revoked');

            document.getElementById('totalCredentials').textContent = credentials.length;
            document.getElementById('activeCredentials').textContent = active.length;
            document.getElementById('expiringSoon').textContent = expiringSoon.length;
            document.getElementById('revokedCredentials').textContent = revoked.length;
        }

        function renderCredentials() {
            const container = document.getElementById('credentialsList');
            const filter = document.getElementById('credentialFilter').value;

            let filteredCredentials = credentials;
            if (filter !== 'all') {
                filteredCredentials = credentials.filter(c => {
                    if (filter === 'active') return c.status === 'active';
                    if (filter === 'expired') return c.status === 'expired' || (c.expiresAt && new Date(c.expiresAt) < new Date());
                    if (filter === 'revoked') return c.status === 'revoked';
                    return true;
                });
            }

            if (filteredCredentials.length === 0) {
                container.innerHTML = `
                    <div class="empty-state">
                        <div class="empty-icon">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                                <path d="M7 11V7a5 5 0 0110 0v4"/>
                            </svg>
                        </div>
                        <h4>No Credentials ${filter !== 'all' ? '(' + filter + ')' : ''}</h4>
                        <p>Issue verifiable credentials to your agents to establish trust and permissions.</p>
                        <button class="btn btn-primary" data-action="show-issue-modal">Issue First Credential</button>
                    </div>
                `;
                return;
            }

            container.innerHTML = filteredCredentials.map(credential => {
                const expiryInfo = getExpiryInfo(credential);
                const scopesHtml = (credential.scopes && credential.scopes.length > 0)
                    ? `<div class="credential-scopes">${credential.scopes.map(s => `<span class="scope-tag">${escapeHtml(s)}</span>`).join('')}</div>`
                    : '';
                const typeIcon = TYPE_ICONS[credential.type] || TYPE_ICONS.api_key;
                const typeColor = TYPE_COLORS[credential.type] || TYPE_COLORS.api_key;

                return `
                <div class="credential-item">
                    <div class="credential-info">
                        <div class="credential-icon" style="background:${typeColor.bg}; color:${typeColor.color};">
                            ${typeIcon}
                        </div>
                        <div class="credential-details">
                            <h4>${escapeHtml(credential.name)}</h4>
                            <span class="credential-meta">${capitalizeFirst(credential.type)} - ${escapeHtml(credential.agentName || 'Unknown Agent')}</span>
                            ${scopesHtml}
                            <div class="credential-expiry ${expiryInfo.class}">${expiryInfo.text}</div>
                        </div>
                    </div>
                    <div class="credential-actions">
                        <span class="credential-status ${credential.status}">${getStatusIcon(credential.status)}${capitalizeFirst(credential.status)}</span>
                        <button class="view-btn" data-action="view-credential" data-id="${credential.id}" data-agent-did="${credential.agentDid}" title="View Details">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18">
                                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                                <circle cx="12" cy="12" r="3"/>
                            </svg>
                        </button>
                        ${credential.status === 'active' ? `<button class="btn btn-sm btn-outline" data-action="revoke-credential" data-id="${credential.id}" data-agent-did="${credential.agentDid}">Revoke</button>` : ''}
                    </div>
                </div>
            `}).join('');
        }

        function filterCredentials() {
            renderCredentials();
        }

        function loadAgentsForDropdown() {
            // Use cached agents from API
            const agents = cachedAgents.length > 0 ? cachedAgents : JSON.parse(localStorage.getItem('dat_agents') || '[]');
            const select = document.getElementById('credentialAgent');

            agents.forEach(agent => {
                const option = document.createElement('option');
                option.value = agent.did;
                option.textContent = agent.name;
                option.dataset.agentName = agent.name;
                select.appendChild(option);
            });
        }

        function showIssueCredentialModal() {
            var modal = document.getElementById('issueCredentialModal');
            modal.style.display = 'flex';
            modal.classList.add('active');
        }

        function closeModal() {
            var modal = document.getElementById('issueCredentialModal');
            modal.style.display = 'none';
            modal.classList.remove('active');
            document.getElementById('issueCredentialForm').reset();
        }

        async function issueCredential(event) {
            event.preventDefault();

            const agentSelect = document.getElementById('credentialAgent');
            const agentDid = agentSelect.value;
            const agentName = agentSelect.options[agentSelect.selectedIndex].dataset.agentName || 'Unknown Agent';
            const type = document.getElementById('credentialType').value;
            const name = document.getElementById('credentialName').value;
            const expiryDays = parseInt(document.getElementById('credentialExpiry').value);
            const description = document.getElementById('credentialDescription').value;

            // Get selected scopes
            const scopeCheckboxes = document.querySelectorAll('input[name="scopes"]:checked');
            const scopes = Array.from(scopeCheckboxes).map(cb => cb.value);

            const data = {
                type,
                name,
                description: description || undefined,
                scopes,
                expiresAt: expiryDays > 0 ? new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString() : undefined
            };

            try {
                const response = await DAT_API.credentials.create(agentDid, data);
                if (response.success) {
                    // Add to local list with agent name for display
                    const newCred = {
                        ...response.data,
                        agentName,
                        agentDid
                    };
                    credentials.unshift(newCred);
                    renderCredentials();
                    updateStats();
                    closeModal();

                    // Show the credential value if returned (only shown once)
                    if (response.data.credential) {
                        showNotification('Credential issued! Value: ' + response.data.credential + ' — save it now, it won\'t be shown again.', 'success');
                    } else {
                        showNotification('Credential issued successfully!', 'success');
                    }
                } else {
                    showNotification(response.error?.message || 'Failed to issue credential', 'error');
                }
            } catch (error) {
                showNotification(error.message || 'Failed to issue credential', 'error');
            }
        }

        // Get expiry info with styling class
        function getExpiryInfo(credential) {
            if (!credential.expiresAt) {
                return { text: 'Never expires', class: '' };
            }

            const now = new Date();
            const expiresAt = new Date(credential.expiresAt);
            const daysUntilExpiry = Math.ceil((expiresAt - now) / (1000 * 60 * 60 * 24));

            if (daysUntilExpiry < 0) {
                return { text: `Expired ${formatDate(credential.expiresAt)}`, class: 'expired' };
            } else if (daysUntilExpiry <= 30) {
                return { text: `Expires in ${daysUntilExpiry} days`, class: 'expiring-soon' };
            } else {
                return { text: `Expires ${formatDate(credential.expiresAt)}`, class: '' };
            }
        }

        // Status icon SVGs (inline, used in badges)
        var STATUS_ICONS = {
            active: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 11-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
            revoked: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
            expired: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>'
        };

        function getStatusIcon(status) {
            return STATUS_ICONS[status] || STATUS_ICONS.expired;
        }

        // Credential type icon SVGs (for list rows)
        var TYPE_ICONS = {
            api_key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 11-7.778 7.778 5.5 5.5 0 017.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>',
            oauth_client: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
            oauth_token: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>',
            webhook_secret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22,12 18,12 15,21 9,3 6,12 2,12"/></svg>',
            certificate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
            jwt_signing_key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>'
        };

        var TYPE_COLORS = {
            api_key: { bg: 'rgba(99, 102, 241, 0.1)', color: '#818cf8' },
            oauth_client: { bg: 'rgba(16, 185, 129, 0.1)', color: '#34d399' },
            oauth_token: { bg: 'rgba(59, 130, 246, 0.1)', color: '#60a5fa' },
            webhook_secret: { bg: 'rgba(245, 158, 11, 0.1)', color: '#fbbf24' },
            certificate: { bg: 'rgba(139, 92, 246, 0.1)', color: '#a78bfa' },
            jwt_signing_key: { bg: 'rgba(236, 72, 153, 0.1)', color: '#f472b6' }
        };

        // Display name for credential types
        var TYPE_LABELS = {
            api_key: 'API Key',
            oauth_client: 'OAuth Client',
            oauth_token: 'OAuth Token',
            webhook_secret: 'Webhook Secret',
            certificate: 'Certificate',
            jwt_signing_key: 'JWT Signing Key'
        };

        // Capitalize first letter (fallback for unknown types)
        function capitalizeFirst(str) {
            if (!str) return '';
            if (TYPE_LABELS[str]) return TYPE_LABELS[str];
            return str.charAt(0).toUpperCase() + str.slice(1);
        }

        async function revokeCredential(credentialId, agentDid) {
            if (!await showConfirmModal({ title: 'Revoke Credential', message: 'Are you sure you want to revoke this credential?<br><br>This action cannot be undone.', confirmText: 'Revoke', danger: true })) {
                return;
            }

            // Find agentDid from credential if not passed
            if (!agentDid) {
                const cred = credentials.find(c => c.id === credentialId);
                if (!cred) return;
                agentDid = cred.agentDid;
            }

            try {
                const response = await DAT_API.credentials.revoke(agentDid, credentialId, { reason: 'Revoked by user' });
                if (response.success) {
                    // Update local state
                    const index = credentials.findIndex(c => c.id === credentialId);
                    if (index !== -1) {
                        credentials[index].status = 'revoked';
                    }
                    renderCredentials();
                    updateStats();
                    showNotification('Credential revoked', 'info');
                } else {
                    showNotification(response.error?.message || 'Failed to revoke credential', 'error');
                }
            } catch (error) {
                showNotification(error.message || 'Failed to revoke credential', 'error');
            }
        }

        // View credential details
        let currentViewingCredentialId = null;
        let currentViewingAgentDid = null;

        function viewCredential(credentialId) {
            const credential = credentials.find(c => c.id === credentialId);
            if (!credential) return;

            currentViewingCredentialId = credentialId;
            currentViewingAgentDid = credential.agentDid;

            // Header info
            document.getElementById('detailCredentialName').textContent = credential.name;
            document.getElementById('detailCredentialType').textContent = capitalizeFirst(credential.type);

            // Credential ID bar
            document.getElementById('detailCredentialId').textContent = credential.id;

            // Color the header icon based on type
            var iconContainer = document.getElementById('detailIconContainer');
            var typeGradients = {
                api_key: 'linear-gradient(135deg, #6366f1, #818cf8)',
                oauth_client: 'linear-gradient(135deg, #10b981, #34d399)',
                oauth_token: 'linear-gradient(135deg, #3b82f6, #60a5fa)',
                webhook_secret: 'linear-gradient(135deg, #f59e0b, #fbbf24)',
                certificate: 'linear-gradient(135deg, #8b5cf6, #a78bfa)',
                jwt_signing_key: 'linear-gradient(135deg, #ec4899, #f472b6)'
            };
            iconContainer.style.background = typeGradients[credential.type] || typeGradients.api_key;

            // Agent info
            document.getElementById('detailAgentName').textContent = credential.agentName || 'Unknown Agent';
            document.getElementById('detailAgentDid').textContent = credential.agentDid;

            // Scopes
            const scopesContainer = document.getElementById('detailScopes');
            if (credential.scopes && credential.scopes.length > 0) {
                scopesContainer.innerHTML = credential.scopes.map(s => `<span class="scope-tag">${escapeHtml(s)}</span>`).join('');
            } else {
                scopesContainer.innerHTML = '<span style="color: var(--color-text-tertiary); font-size: 0.8125rem;">No scopes defined</span>';
            }

            // Status
            const statusEl = document.getElementById('detailStatus');
            statusEl.innerHTML = getStatusIcon(credential.status) + capitalizeFirst(credential.status);
            statusEl.className = `credential-status ${credential.status}`;

            // Dates
            document.getElementById('detailIssuedAt').textContent = credential.createdAt
                ? formatDateTime(credential.createdAt)
                : '-';

            var expiresEl = document.getElementById('detailExpiresAt');
            if (credential.expiresAt) {
                expiresEl.textContent = formatDateTime(credential.expiresAt);
                // Color expiry if close
                var daysLeft = Math.ceil((new Date(credential.expiresAt) - new Date()) / (1000 * 60 * 60 * 24));
                if (daysLeft < 0) {
                    expiresEl.style.color = 'var(--color-error)';
                } else if (daysLeft <= 30) {
                    expiresEl.style.color = 'var(--color-warning)';
                } else {
                    expiresEl.style.color = '';
                }
            } else {
                expiresEl.textContent = 'Never';
                expiresEl.style.color = 'var(--color-success)';
            }

            // Signature — backend doesn't expose hash, show credential ID instead
            document.getElementById('detailSignature').textContent = credential.id || 'Not available';

            // Description
            const descSection = document.getElementById('detailDescriptionSection');
            if (credential.description) {
                descSection.style.display = 'block';
                document.getElementById('detailDescription').textContent = credential.description;
            } else {
                descSection.style.display = 'none';
            }

            // Show/hide revoke button
            document.getElementById('detailRevokeBtn').style.display =
                credential.status === 'active' ? 'inline-flex' : 'none';

            var modal = document.getElementById('viewCredentialModal');
            modal.style.display = 'flex';
            modal.classList.add('active');
        }

        function closeViewModal() {
            var modal = document.getElementById('viewCredentialModal');
            modal.style.display = 'none';
            modal.classList.remove('active');
            currentViewingCredentialId = null;
            currentViewingAgentDid = null;
        }

        function revokeFromModal() {
            if (currentViewingCredentialId) {
                revokeCredential(currentViewingCredentialId, currentViewingAgentDid);
                closeViewModal();
            }
        }

        function escapeHtml(text) {
            if (!text) return '';
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        function formatDate(dateString) {
            return new Date(dateString).toLocaleDateString();
        }

        function formatDateTime(dateString) {
            const date = new Date(dateString);
            return date.toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit'
            });
        }

        // Event delegation for migrated inline handlers
        document.addEventListener('click', function(e) {
            var btn = e.target.closest('[data-action]');
            if (!btn) return;
            var action = btn.dataset.action;
            if (action === 'show-issue-modal') showIssueCredentialModal();
            else if (action === 'close-modal') closeModal();
            else if (action === 'close-view-modal') closeViewModal();
            else if (action === 'view-credential') viewCredential(btn.dataset.id);
            else if (action === 'revoke-credential') revokeCredential(btn.dataset.id, btn.dataset.agentDid);
        });

        // Close modals on overlay click
        var viewOverlay = document.getElementById('viewCredentialModal');
        if (viewOverlay) viewOverlay.addEventListener('click', function(e) { if (e.target === viewOverlay) closeViewModal(); });
        var issueOverlay = document.getElementById('issueCredentialModal');
        if (issueOverlay) issueOverlay.addEventListener('click', function(e) { if (e.target === issueOverlay) closeModal(); });

        var credentialFilter = document.getElementById('credentialFilter');
        if (credentialFilter) credentialFilter.addEventListener('change', filterCredentials);

        var issueForm = document.getElementById('issueCredentialForm');
        if (issueForm) issueForm.addEventListener('submit', function(e) { issueCredential(e); });

        var detailRevokeBtn = document.getElementById('detailRevokeBtn');
        if (detailRevokeBtn) detailRevokeBtn.addEventListener('click', revokeFromModal);
