        // Default settings (single source of truth, matching backend)
        const DEFAULT_SETTINGS = {
            emailNotifications: true,
            securityAlerts: true,
            weeklyReports: false,
            rateLimiting: true,
            requestLogging: true,
            webhookEvents: false,
            twoFactor: false,
            sessionTimeout: '60',
            ipWhitelist: false,
            theme: 'dark',
            compactMode: false,
            showDids: false,
        };

        document.addEventListener('DOMContentLoaded', () => {
            initSettingsTabs();
            loadSettings();
            initLLMConfig();
            initConnectedApps();
            renderCommunityConnectors();
            initEmailIntegrations();
            initGovernance();
            initRetention();
            initSiemConfig();
            initSamlConfig();
            initScimConfig();
            initSiwaWallet();
        });

        // ====================================================================
        // Settings Tabs
        // ====================================================================

        function initSettingsTabs() {
            var tabBar = document.getElementById('settingsTabBar');
            if (!tabBar) return;

            // Check user role — hide admin-only tabs for non-admins
            var isAdmin = false;
            try {
                var userData = JSON.parse(localStorage.getItem('dat_user') || 'null');
                isAdmin = userData && userData.role === 'admin';
            } catch(e) {}

            if (!isAdmin) {
                var adminTabs = tabBar.querySelectorAll('[data-admin-only]');
                for (var i = 0; i < adminTabs.length; i++) {
                    adminTabs[i].style.display = 'none';
                }
                // Also hide the integrations panel
                var intPanel = document.getElementById('settings-tab-integrations');
                if (intPanel) intPanel.style.display = 'none';
            }

            // Wire tab click listeners
            var tabs = tabBar.querySelectorAll('.settings-tab');
            tabs.forEach(function(tab) {
                tab.addEventListener('click', function() {
                    var tabName = tab.getAttribute('data-tab');
                    if (tabName) switchSettingsTab(tabName);
                });
            });

            // Check how many tabs are visible (non-admin users won't see Integrations tab)
            var visibleTabs = tabBar.querySelectorAll('.settings-tab:not([style*="display: none"])');
            if (visibleTabs.length <= 1) {
                tabBar.classList.add('single-tab');
            }

            // Check URL hash for auto-switching (e.g. #integrations, #governance)
            var hash = window.location.hash.replace('#', '');
            if (hash === 'integrations' && isAdmin) {
                switchSettingsTab('integrations');
            } else if (hash === 'governance' && isAdmin) {
                switchSettingsTab('governance');
            }

            // Listen for hash changes
            window.addEventListener('hashchange', function() {
                var h = window.location.hash.replace('#', '');
                if (h === 'general') {
                    switchSettingsTab(h);
                } else if (h === 'integrations' && isAdmin) {
                    switchSettingsTab(h);
                } else if (h === 'governance' && isAdmin) {
                    switchSettingsTab(h);
                }
            });
        }

        function switchSettingsTab(tabName) {
            // Deactivate all tabs
            document.querySelectorAll('.settings-tab').forEach(function(t) { t.classList.remove('active'); });
            document.querySelectorAll('.settings-tab-panel').forEach(function(p) { p.classList.remove('active'); });

            // Activate selected tab + panel
            var tab = document.querySelector('.settings-tab[data-tab="' + tabName + '"]');
            var panel = document.getElementById('settings-tab-' + tabName);
            if (tab) tab.classList.add('active');
            if (panel) panel.classList.add('active');

            // Update sidebar nav active state
            var navItems = document.querySelectorAll('.sidebar-nav .nav-item');
            navItems.forEach(function(item) {
                var href = item.getAttribute('href') || '';
                if (tabName === 'integrations' && href === 'dashboard-settings#integrations') {
                    item.classList.add('active');
                } else if (tabName === 'governance' && href === 'dashboard-settings#governance') {
                    item.classList.add('active');
                } else if (tabName === 'general' && href === 'dashboard-settings') {
                    item.classList.add('active');
                } else if (href === 'dashboard-settings' || href === 'dashboard-settings#integrations' || href === 'dashboard-settings#governance') {
                    item.classList.remove('active');
                }
            });

            // Update URL hash without scrolling
            if (tabName !== 'general') {
                history.replaceState(null, '', '#' + tabName);
            } else {
                history.replaceState(null, '', window.location.pathname);
            }

            // Load default governance sub-tab on first switch
            if (tabName === 'governance') {
                if (!_govTabLoaded['security']) {
                    switchGovTab('security');
                }
            }
        }

        // ====================================================================
        // Governance Sub-Tab Switching + Lazy Loading
        // ====================================================================

        var _govTabLoaded = {};

        function switchGovTab(tabName) {
            document.querySelectorAll('.gov-subtab').forEach(function(t) { t.classList.remove('active'); });
            var activeBtn = document.querySelector('.gov-subtab[data-govtab="' + tabName + '"]');
            if (activeBtn) activeBtn.classList.add('active');

            document.querySelectorAll('.gov-subtab-panel').forEach(function(p) { p.classList.remove('active'); });
            var panel = document.getElementById('gov-tab-' + tabName);
            if (panel) panel.classList.add('active');

            // Lazy-load each sub-tab's data on first visit
            if (!_govTabLoaded[tabName]) {
                _govTabLoaded[tabName] = true;
                if (tabName === 'security') {
                    loadGovernancePolicy();
                    loadDlpPolicy();
                    loadCognitivePolicy();
                } else if (tabName === 'cost') {
                    loadBudgetConfig();
                    loadMicropayments();
                } else if (tabName === 'compliance') {
                    loadSiemConfig();
                    loadRetentionData();
                } else if (tabName === 'identity') {
                    loadSamlConfig();
                    loadScimConfig();
                    loadZkApprovalPolicy();
                } else if (tabName === 'agent') {
                    loadPersonality();
                } else if (tabName === 'autotune') {
                    loadAutoTuneStatus();
                }
            }
        }

        // Wire governance sub-tab click handlers
        document.addEventListener('DOMContentLoaded', function() {
            document.querySelectorAll('.gov-subtab').forEach(function(tab) {
                tab.addEventListener('click', function() { switchGovTab(this.dataset.govtab); });
            });
        });

        async function loadSettings() {
            // 1. Immediately apply localStorage cache for instant rendering
            const cached = JSON.parse(localStorage.getItem('dat_settings') || '{}');
            applySettingsToForm({ ...DEFAULT_SETTINGS, ...cached });

            // 2. Try to load from backend (authoritative source)
            try {
                const token = localStorage.getItem('dat_auth_token');
                if (window.DAT_API && token && token.startsWith('dat_')) {
                    const response = await DAT_API.preferences.get();
                    if (response.success && response.data && response.data.preferences) {
                        const backendSettings = response.data.preferences;
                        applySettingsToForm(backendSettings);
                        localStorage.setItem('dat_settings', JSON.stringify(backendSettings));
                    }
                }
            } catch (error) {
                const msg = error.message || '';
                if (msg.includes('Session expired') || msg.includes('Authentication required')) {
                    console.warn('Session expired during settings load');
                    return; // api.js handles redirect
                }
                console.log('Could not load settings from backend, using cached values:', msg);
            }
        }

        function applySettingsToForm(settings) {
            const booleanFields = [
                'emailNotifications', 'securityAlerts', 'weeklyReports',
                'rateLimiting', 'requestLogging', 'webhookEvents',
                'twoFactor', 'ipWhitelist', 'compactMode', 'showDids'
            ];
            for (const field of booleanFields) {
                const el = document.getElementById(field);
                if (el && settings[field] !== undefined) {
                    el.checked = settings[field];
                }
            }
            const selectFields = ['sessionTimeout', 'theme'];
            for (const field of selectFields) {
                const el = document.getElementById(field);
                if (el && settings[field] !== undefined) {
                    el.value = settings[field];
                }
            }

            // Sync theme dropdown with live theme state
            const themeSelect = document.getElementById('theme');
            if (themeSelect && window.DAT_THEME) {
                themeSelect.value = window.DAT_THEME.get();
                themeSelect.addEventListener('change', function () {
                    window.DAT_THEME.apply(themeSelect.value);
                    localStorage.setItem('dat_theme', themeSelect.value);
                });
            }
        }

        function gatherSettingsFromForm() {
            return {
                emailNotifications: document.getElementById('emailNotifications').checked,
                securityAlerts: document.getElementById('securityAlerts').checked,
                weeklyReports: document.getElementById('weeklyReports').checked,
                rateLimiting: document.getElementById('rateLimiting').checked,
                requestLogging: document.getElementById('requestLogging').checked,
                webhookEvents: document.getElementById('webhookEvents').checked,
                twoFactor: document.getElementById('twoFactor').checked,
                sessionTimeout: document.getElementById('sessionTimeout').value,
                ipWhitelist: document.getElementById('ipWhitelist').checked,
                theme: document.getElementById('theme').value,
                compactMode: document.getElementById('compactMode').checked,
                showDids: document.getElementById('showDids').checked,
            };
        }

        async function saveSettings() {
            const settings = gatherSettingsFromForm();

            // Save to localStorage immediately (optimistic)
            localStorage.setItem('dat_settings', JSON.stringify(settings));

            // Try to save to backend
            try {
                const token = localStorage.getItem('dat_auth_token');
                if (window.DAT_API && token && token.startsWith('dat_')) {
                    const response = await DAT_API.preferences.update(settings);
                    if (response.success) {
                        showNotification('Settings saved successfully!', 'success');
                        return;
                    }
                }
                showNotification('Settings saved locally (sign in to sync)', 'warning');
            } catch (error) {
                const msg = error.message || '';
                if (msg.includes('Session expired') || msg.includes('Authentication required')) {
                    showNotification('Session expired. Please sign in again.', 'warning');
                    return; // api.js handles redirect
                }
                console.error('Failed to save settings to backend:', error);
                showNotification('Settings saved locally. Backend sync failed.', 'warning');
            }
        }

        async function resetSettings() {
            if (!await showConfirmModal({ title: 'Reset Settings', message: 'Reset all settings to defaults?' })) return;

            // Apply defaults to form
            applySettingsToForm(DEFAULT_SETTINGS);

            // Clear localStorage
            localStorage.removeItem('dat_settings');

            // Try to reset on backend
            try {
                const token = localStorage.getItem('dat_auth_token');
                if (window.DAT_API && token && token.startsWith('dat_')) {
                    await DAT_API.preferences.reset();
                }
            } catch (error) {
                console.error('Failed to reset settings on backend:', error);
            }

            showNotification('Settings reset to defaults', 'info');
        }

        // Event delegation for migrated inline handlers
        var saveSettingsBtn = document.getElementById('saveSettingsBtn');
        if (saveSettingsBtn) saveSettingsBtn.addEventListener('click', saveSettings);

        var resetSettingsBtn = document.getElementById('resetSettingsBtn');
        if (resetSettingsBtn) resetSettingsBtn.addEventListener('click', resetSettings);

        // ====================================================================
        // LLM Config (BYOK) — Admin Only
        // ====================================================================

        const LLM_MODELS = {
            anthropic: [
                { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (Recommended)' },
                { value: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
                { value: 'claude-opus-4-20250514', label: 'Claude Opus 4' },
            ],
            openai: [
                { value: 'gpt-4o', label: 'GPT-4o' },
                { value: 'gpt-4o-mini', label: 'GPT-4o Mini' },
                { value: 'gpt-4-turbo', label: 'GPT-4 Turbo' },
                { value: 'o3-mini', label: 'o3 Mini' },
            ],
            google: [
                { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite (Recommended)' },
                { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
                { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
            ],
        };

        function initLLMConfig() {
            var providerSelect = document.getElementById('llmProvider');
            var modelSelect = document.getElementById('llmModel');
            var keyRow = document.getElementById('llmKeyRow');
            var actionsRow = document.getElementById('llmConfigActions');
            var keyToggle = document.getElementById('llmKeyToggle');
            var validateBtn = document.getElementById('llmValidateBtn');
            var saveBtn = document.getElementById('llmSaveBtn');
            var removeBtn = document.getElementById('llmRemoveBtn');

            if (!providerSelect) return; // not admin — card hidden

            // Provider change → update model list
            providerSelect.addEventListener('change', function () {
                var provider = providerSelect.value;
                updateModelOptions(provider);
                if (provider) {
                    keyRow.style.display = 'flex';
                    actionsRow.style.display = 'flex';
                } else {
                    keyRow.style.display = 'none';
                    actionsRow.style.display = 'none';
                }
            });

            // Key toggle visibility
            if (keyToggle) {
                keyToggle.addEventListener('click', function () {
                    var input = document.getElementById('llmApiKey');
                    if (input.type === 'password') {
                        input.type = 'text';
                    } else {
                        input.type = 'password';
                    }
                });
            }

            // Button handlers
            if (validateBtn) validateBtn.addEventListener('click', validateLLMKey);
            if (saveBtn) saveBtn.addEventListener('click', saveLLMConfig);
            if (removeBtn) removeBtn.addEventListener('click', removeLLMConfig);

            // Load current config
            loadLLMConfig();
        }

        function updateModelOptions(provider) {
            var modelSelect = document.getElementById('llmModel');
            if (!modelSelect) return;

            modelSelect.innerHTML = '';
            if (!provider || !LLM_MODELS[provider]) {
                modelSelect.innerHTML = '<option value="">Select provider first</option>';
                modelSelect.disabled = true;
                return;
            }

            var models = LLM_MODELS[provider];
            for (var i = 0; i < models.length; i++) {
                var opt = document.createElement('option');
                opt.value = models[i].value;
                opt.textContent = models[i].label;
                modelSelect.appendChild(opt);
            }
            modelSelect.disabled = false;
        }

        async function loadLLMConfig() {
            var statusEl = document.getElementById('llmConfigStatus');
            var infoSection = document.getElementById('llmConfigInfo');
            var removeBtn = document.getElementById('llmRemoveBtn');

            try {
                if (!window.DAT_API || !DAT_API.llmConfig) return;
                var response = await DAT_API.llmConfig.get();
                if (!response.success || !response.data) return;

                var data = response.data;
                if (data.configured) {
                    // Show current config
                    var providerSelect = document.getElementById('llmProvider');
                    var keyRow = document.getElementById('llmKeyRow');
                    var actionsRow = document.getElementById('llmConfigActions');

                    providerSelect.value = data.provider;
                    updateModelOptions(data.provider);

                    var modelSelect = document.getElementById('llmModel');
                    if (modelSelect) modelSelect.value = data.model;

                    if (data.endpointUrl) {
                        document.getElementById('llmEndpointUrl').value = data.endpointUrl;
                    }

                    keyRow.style.display = 'flex';
                    actionsRow.style.display = 'flex';

                    // Show placeholder for existing key
                    document.getElementById('llmApiKey').placeholder = 'Key configured (enter new key to replace)';

                    // Status badge
                    if (statusEl) {
                        statusEl.textContent = data.enabled ? 'BYOK Active' : 'Disabled';
                        statusEl.className = 'llm-config-status ' + (data.enabled ? 'configured' : 'default');
                    }

                    // Show info section
                    if (infoSection) {
                        infoSection.style.display = 'block';
                        var infoStatus = document.getElementById('llmInfoStatus');
                        var infoValidated = document.getElementById('llmInfoValidated');
                        if (infoStatus) infoStatus.textContent = data.enabled ? 'Active — using your key' : 'Disabled';
                        if (infoValidated && data.lastValidatedAt) {
                            infoValidated.textContent = new Date(data.lastValidatedAt).toLocaleString();
                        }
                    }

                    // Show remove button
                    if (removeBtn) removeBtn.style.display = 'inline-flex';
                } else {
                    // No config — platform default
                    if (statusEl) {
                        statusEl.textContent = 'Platform Default';
                        statusEl.className = 'llm-config-status default';
                    }
                }
            } catch (error) {
                console.log('Could not load LLM config:', error.message);
                if (statusEl) {
                    statusEl.textContent = 'Platform Default';
                    statusEl.className = 'llm-config-status default';
                }
            }
        }

        async function validateLLMKey() {
            var validateBtn = document.getElementById('llmValidateBtn');
            var apiKey = document.getElementById('llmApiKey').value;
            var provider = document.getElementById('llmProvider').value;
            var model = document.getElementById('llmModel').value;

            // If no new key entered, validate stored key
            if (!apiKey) {
                validateBtn.textContent = 'Validating...';
                validateBtn.disabled = true;
                try {
                    var response = await DAT_API.llmConfig.validate();
                    if (response.success && response.data) {
                        if (response.data.valid) {
                            showNotification('API key is valid', 'success');
                        } else {
                            showNotification('Validation failed: ' + (response.data.error || 'Unknown error'), 'error');
                        }
                    }
                } catch (error) {
                    showNotification('Validation failed: ' + error.message, 'error');
                } finally {
                    validateBtn.textContent = 'Validate Key';
                    validateBtn.disabled = false;
                }
                return;
            }

            // Validate by doing a save dry-run (the PUT endpoint validates before saving)
            if (!provider || !model) {
                showNotification('Select a provider and model first', 'warning');
                return;
            }

            validateBtn.textContent = 'Validating...';
            validateBtn.disabled = true;
            try {
                var endpointUrl = document.getElementById('llmEndpointUrl').value || null;
                var response = await DAT_API.llmConfig.update({
                    provider: provider,
                    model: model,
                    apiKey: apiKey,
                    endpointUrl: endpointUrl,
                });
                if (response.success) {
                    showNotification('API key validated and saved', 'success');
                    loadLLMConfig(); // Refresh state
                } else {
                    showNotification('Validation failed: ' + (response.error || 'Unknown error'), 'error');
                }
            } catch (error) {
                showNotification('Validation failed: ' + error.message, 'error');
            } finally {
                validateBtn.textContent = 'Validate Key';
                validateBtn.disabled = false;
            }
        }

        async function saveLLMConfig() {
            var provider = document.getElementById('llmProvider').value;
            var model = document.getElementById('llmModel').value;
            var apiKey = document.getElementById('llmApiKey').value;
            var endpointUrl = document.getElementById('llmEndpointUrl').value || null;

            if (!provider) {
                showNotification('Select a provider', 'warning');
                return;
            }
            if (!model) {
                showNotification('Select a model', 'warning');
                return;
            }
            if (!apiKey) {
                showNotification('Enter your API key', 'warning');
                return;
            }

            var saveBtn = document.getElementById('llmSaveBtn');
            saveBtn.textContent = 'Saving...';
            saveBtn.disabled = true;

            try {
                var response = await DAT_API.llmConfig.update({
                    provider: provider,
                    model: model,
                    apiKey: apiKey,
                    endpointUrl: endpointUrl,
                });
                if (response.success) {
                    showNotification('LLM configuration saved. Agent tasks will use your key.', 'success');
                    document.getElementById('llmApiKey').value = '';
                    loadLLMConfig(); // Refresh state
                } else {
                    showNotification(response.error || 'Failed to save configuration', 'error');
                }
            } catch (error) {
                showNotification('Failed to save: ' + error.message, 'error');
            } finally {
                saveBtn.textContent = 'Save Configuration';
                saveBtn.disabled = false;
            }
        }

        async function removeLLMConfig() {
            if (!await showConfirmModal({
                title: 'Remove LLM Configuration',
                message: 'Remove your custom LLM provider? Agent tasks will revert to the platform default (Claude).'
            })) return;

            try {
                var response = await DAT_API.llmConfig.remove();
                if (response.success) {
                    showNotification('LLM config removed. Using platform default.', 'success');
                    // Reset form
                    document.getElementById('llmProvider').value = '';
                    document.getElementById('llmModel').innerHTML = '<option value="">Select provider first</option>';
                    document.getElementById('llmModel').disabled = true;
                    document.getElementById('llmApiKey').value = '';
                    document.getElementById('llmApiKey').placeholder = 'Enter your API key...';
                    document.getElementById('llmEndpointUrl').value = '';
                    document.getElementById('llmKeyRow').style.display = 'none';
                    document.getElementById('llmConfigActions').style.display = 'none';
                    document.getElementById('llmConfigInfo').style.display = 'none';
                    document.getElementById('llmRemoveBtn').style.display = 'none';
                    loadLLMConfig(); // Refresh status badge
                } else {
                    showNotification(response.error || 'Failed to remove configuration', 'error');
                }
            } catch (error) {
                showNotification('Failed to remove: ' + error.message, 'error');
            }
        }

        // ====================================================================
        // Connected Apps — Admin Only
        // ====================================================================

        function initConnectedApps() {
            var addBtn = document.getElementById('addCustomAppBtn');
            var closeBtn = document.getElementById('closeAddAppModal');
            var cancelBtn = document.getElementById('cancelAddApp');
            var submitBtn = document.getElementById('submitAddApp');

            if (!addBtn) return; // Not admin — card hidden

            addBtn.addEventListener('click', function () {
                var modal = document.getElementById('addAppModal');
                if (modal) { modal.style.display = 'flex'; modal.classList.add('active'); }
            });

            if (closeBtn) closeBtn.addEventListener('click', closeAddAppModal);
            if (cancelBtn) cancelBtn.addEventListener('click', closeAddAppModal);
            if (submitBtn) submitBtn.addEventListener('click', submitNewApp);

            loadConnectedApps();
        }

        function closeAddAppModal() {
            var modal = document.getElementById('addAppModal');
            if (modal) { modal.classList.remove('active'); modal.style.display = 'none'; }
            // Clear form
            var fields = ['appName', 'appDisplayName', 'appServerUrl', 'appAuthHeader'];
            fields.forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.value = '';
            });
            var levelEl = document.getElementById('appSandboxLevel');
            if (levelEl) levelEl.value = 'ADAPTIVE';
        }

        async function loadConnectedApps() {
            try {
                if (!window.DAT_API || !DAT_API.connectedApps) return;
                var response = await DAT_API.connectedApps.list();
                if (response.success && response.data) {
                    // Update connected app names set for community connector badges
                    connectedAppNames.clear();
                    response.data.forEach(function (app) { connectedAppNames.add(app.name); });
                    renderConnectedApps(response.data);
                    renderCommunityConnectors(); // Re-render to show "Connected" badges
                }
            } catch (error) {
                console.log('Could not load connected apps:', error.message);
            }
        }

        function renderConnectedApps(apps) {
            var countEl = document.getElementById('connectedAppsCount');
            var tableWrapper = document.getElementById('connectedAppsTableWrapper');
            var tableBody = document.getElementById('connectedAppsTableBody');
            var emptyEl = document.getElementById('connectedAppsEmpty');

            if (countEl) countEl.textContent = apps.length + ' app' + (apps.length !== 1 ? 's' : '');

            if (apps.length === 0) {
                if (tableWrapper) tableWrapper.style.display = 'none';
                if (emptyEl) emptyEl.style.display = 'flex';
                return;
            }

            if (tableWrapper) tableWrapper.style.display = 'block';
            if (emptyEl) emptyEl.style.display = 'none';

            if (!tableBody) return;
            tableBody.innerHTML = '';

            apps.forEach(function (app) {
                var tr = document.createElement('tr');
                var lastDiscovered = app.lastDiscoveredAt
                    ? new Date(app.lastDiscoveredAt).toLocaleString()
                    : 'Never';

                tr.innerHTML =
                    '<td>' +
                        '<div class="app-name-cell">' +
                            '<div class="app-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/></svg></div>' +
                            '<div class="app-details">' +
                                '<span class="app-display-name">' + escapeHtml(app.displayName) + '</span>' +
                                '<span class="app-slug">' + escapeHtml(app.name) + '</span>' +
                            '</div>' +
                        '</div>' +
                    '</td>' +
                    '<td><span class="app-tool-count">' + app.toolCount + ' tool' + (app.toolCount !== 1 ? 's' : '') +
                        (app.allowedTools && app.allowedTools.length > 0 ? ' <span style="color:var(--color-warning);font-size:0.7rem;">(' + app.allowedTools.length + ' allowed)</span>' : '') +
                    '</span></td>' +
                    '<td><span class="app-status-badge ' + (app.enabled ? 'enabled' : 'disabled') + '">' + (app.enabled ? 'Enabled' : 'Disabled') + '</span></td>' +
                    '<td style="font-size:0.75rem; color: var(--color-text-tertiary);">' + lastDiscovered + '</td>' +
                    '<td>' +
                        '<div class="app-actions">' +
                            '<button class="app-actions-trigger" onclick="toggleAppDropdown(event, \'' + app.id + '\')" title="Actions">⋮</button>' +
                            '<div class="app-actions-dropdown" id="appDropdown_' + app.id + '">' +
                                '<button onclick="openToolWhitelistModal(\'' + app.id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg> Tool Access</button>' +
                                '<button onclick="discoverAppTools(\'' + app.id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/></svg> Refresh Tools</button>' +
                                '<button onclick="testApp(\'' + app.id + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg> Test Connection</button>' +
                                '<button onclick="toggleApp(\'' + app.id + '\', ' + !app.enabled + ')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' + (app.enabled ? '<path d="M18.36 6.64A9 9 0 1 1 5.64 18.36 9 9 0 0 1 18.36 6.64z"/><line x1="12" y1="2" x2="12" y2="6"/>' : '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>') + '</svg> ' + (app.enabled ? 'Disable' : 'Enable') + '</button>' +
                                '<div class="dropdown-divider"></div>' +
                                '<button class="danger" onclick="removeApp(\'' + app.id + '\', \'' + escapeHtml(app.displayName) + '\')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg> Remove</button>' +
                            '</div>' +
                        '</div>' +
                    '</td>';
                tableBody.appendChild(tr);
            });
        }

        function escapeHtml(str) {
            var div = document.createElement('div');
            div.textContent = str;
            return div.innerHTML;
        }

        async function submitNewApp() {
            var name = (document.getElementById('appName').value || '').trim();
            var displayName = (document.getElementById('appDisplayName').value || '').trim();
            var serverUrl = (document.getElementById('appServerUrl').value || '').trim();
            var authHeader = (document.getElementById('appAuthHeader').value || '').trim();
            var minSandboxLevel = document.getElementById('appSandboxLevel').value;

            if (!name || !displayName || !serverUrl) {
                showNotification('Name, display name, and server URL are required', 'warning');
                return;
            }

            var submitBtn = document.getElementById('submitAddApp');
            submitBtn.textContent = 'Connecting...';
            submitBtn.disabled = true;

            try {
                var config = { name: name, displayName: displayName, serverUrl: serverUrl, minSandboxLevel: minSandboxLevel };
                if (authHeader) config.authHeader = authHeader;

                var response = await DAT_API.connectedApps.register(config);
                if (response.success) {
                    var toolCount = response.data.toolCount || 0;
                    var msg = 'Connected "' + displayName + '"';
                    if (response.discovery && response.discovery.status === 'ok') {
                        msg += ' with ' + toolCount + ' tool' + (toolCount !== 1 ? 's' : '');
                    } else if (response.discovery && response.discovery.status === 'failed') {
                        msg += ' (tool discovery failed: ' + response.discovery.error + ')';
                    }
                    showNotification(msg, response.discovery && response.discovery.status === 'ok' ? 'success' : 'warning');

                    // Store auth + URL for SSE live activity stream
                    var appId = response.data.id || response.data.appId;
                    if (appId && authHeader && serverUrl) {
                        try {
                            localStorage.setItem('dat_bridge_auth_' + appId, authHeader);
                            localStorage.setItem('dat_bridge_url_' + appId, serverUrl);
                        } catch (e) { /* localStorage full or disabled */ }
                    }

                    closeAddAppModal();
                    loadConnectedApps();
                } else {
                    showNotification(response.error || 'Failed to connect app', 'error');
                }
            } catch (error) {
                // 409 — app already exists. Update its URL and re-discover tools
                if (error.message && error.message.includes('already connected')) {
                    submitBtn.textContent = 'Updating...';
                    try {
                        var apps = await DAT_API.connectedApps.list();
                        var existing = (apps.data || []).find(function(a) { return a.name === name; });
                        if (existing) {
                            var updateConfig = { serverUrl: serverUrl };
                            if (authHeader) updateConfig.authHeader = authHeader;
                            var updateResp = await DAT_API.connectedApps.update(existing.id, updateConfig);
                            if (updateResp.success) {
                                var discoverResp = await DAT_API.connectedApps.discover(existing.id);
                                var tc = discoverResp.success ? (discoverResp.data.toolCount || 0) : 0;
                                showNotification('Updated "' + displayName + '" — ' + tc + ' tool' + (tc !== 1 ? 's' : '') + ' discovered', tc > 0 ? 'success' : 'warning');
                                closeAddAppModal();
                                loadConnectedApps();
                            } else {
                                showNotification(updateResp.error || 'Failed to update existing app', 'error');
                            }
                        } else {
                            showNotification('App exists but could not be found for update', 'error');
                        }
                    } catch (updateErr) {
                        showNotification('Failed to update existing app: ' + updateErr.message, 'error');
                    }
                } else {
                    showNotification('Failed to connect: ' + error.message, 'error');
                }
            } finally {
                submitBtn.textContent = 'Connect & Discover Tools';
                submitBtn.disabled = false;
            }
        }

        async function discoverAppTools(appId) {
            try {
                showNotification('Discovering tools...', 'info');
                var response = await DAT_API.connectedApps.discover(appId);
                if (response.success) {
                    showNotification('Found ' + response.data.toolCount + ' tool(s)', 'success');
                    loadConnectedApps();
                } else {
                    showNotification(response.error || 'Discovery failed', 'error');
                }
            } catch (error) {
                showNotification('Discovery failed: ' + error.message, 'error');
            }
        }

        async function testApp(appId) {
            try {
                showNotification('Testing connection...', 'info');
                var response = await DAT_API.connectedApps.test(appId);
                if (response.success && response.data) {
                    if (response.data.connectivity) {
                        showNotification('Connection OK (' + response.data.latencyMs + 'ms, ' + response.data.discovery.toolCount + ' tools)', 'success');
                    } else {
                        showNotification('Connection failed: ' + (response.data.error || response.data.discovery.error), 'error');
                    }
                }
            } catch (error) {
                showNotification('Test failed: ' + error.message, 'error');
            }
        }

        async function toggleApp(appId, enabled) {
            try {
                var response = await DAT_API.connectedApps.update(appId, { enabled: enabled });
                if (response.success) {
                    showNotification(enabled ? 'App enabled' : 'App disabled', 'success');
                    loadConnectedApps();
                } else {
                    showNotification(response.error || 'Update failed', 'error');
                }
            } catch (error) {
                showNotification('Update failed: ' + error.message, 'error');
            }
        }

        async function removeApp(appId, displayName) {
            if (!await showConfirmModal({ title: 'Remove App', message: 'Disconnect "' + displayName + '"? The agent will no longer have access to its tools.' })) return;

            try {
                var response = await DAT_API.connectedApps.remove(appId);
                if (response.success) {
                    showNotification('"' + displayName + '" disconnected', 'success');
                    // Clean up bridge activity stream data from localStorage
                    try {
                        localStorage.removeItem('dat_bridge_auth_' + appId);
                        localStorage.removeItem('dat_bridge_url_' + appId);
                    } catch (e) { /* ignore */ }
                    loadConnectedApps();
                } else {
                    showNotification(response.error || 'Failed to remove', 'error');
                }
            } catch (error) {
                showNotification('Failed to remove: ' + error.message, 'error');
            }
        }

        // ====================================================================
        // Tool Whitelist Modal
        // ====================================================================

        var cachedConnectedApps = [];

        async function openToolWhitelistModal(appId) {
            // Find the app from cached list
            try {
                var response = await DAT_API.connectedApps.list();
                if (!response.success || !response.data) {
                    showNotification('Failed to load app details', 'error');
                    return;
                }
                cachedConnectedApps = response.data;
            } catch (error) {
                showNotification('Failed to load apps: ' + error.message, 'error');
                return;
            }

            var app = cachedConnectedApps.find(function (a) { return a.id === appId; });
            if (!app) {
                showNotification('App not found', 'error');
                return;
            }

            var allTools = Array.isArray(app.tools) ? app.tools : [];
            var allowedTools = Array.isArray(app.allowedTools) ? app.allowedTools : [];
            var isWhitelistMode = allowedTools.length > 0;

            // Build modal content
            var modal = document.getElementById('toolWhitelistModal');
            if (!modal) {
                // Create modal dynamically
                modal = document.createElement('div');
                modal.id = 'toolWhitelistModal';
                modal.className = 'modal-overlay';
                modal.innerHTML =
                    '<div class="modal" style="max-width:520px;">' +
                        '<div class="modal-header">' +
                            '<h2 id="toolWhitelistTitle">Tool Access</h2>' +
                            '<button class="modal-close-btn" onclick="closeToolWhitelistModal()">&times;</button>' +
                        '</div>' +
                        '<div class="modal-body" style="max-height:60vh;overflow-y:auto;">' +
                            '<div id="toolWhitelistControls" style="margin-bottom:12px;">' +
                                '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:0.85rem;">' +
                                    '<input type="checkbox" id="toolWhitelistToggle" onchange="toggleWhitelistMode()">' +
                                    '<span>Restrict to selected tools only</span>' +
                                '</label>' +
                                '<p id="toolWhitelistHint" style="font-size:0.75rem;color:var(--color-text-tertiary);margin:6px 0 0 26px;">When enabled, only checked tools can be used by the agent.</p>' +
                            '</div>' +
                            '<div id="toolWhitelistList"></div>' +
                        '</div>' +
                        '<div class="modal-footer">' +
                            '<button class="btn btn-outline" onclick="closeToolWhitelistModal()">Cancel</button>' +
                            '<button class="btn btn-primary" id="saveToolWhitelistBtn" onclick="saveToolWhitelist()">Save</button>' +
                        '</div>' +
                    '</div>';
                document.body.appendChild(modal);
            }

            // Store appId on modal
            modal.dataset.appId = appId;

            // Set title
            var titleEl = document.getElementById('toolWhitelistTitle');
            if (titleEl) titleEl.textContent = 'Tool Access — ' + escapeHtml(app.displayName);

            // Set toggle state
            var toggleEl = document.getElementById('toolWhitelistToggle');
            if (toggleEl) toggleEl.checked = isWhitelistMode;

            // Render tool list
            var listEl = document.getElementById('toolWhitelistList');
            if (listEl) {
                if (allTools.length === 0) {
                    listEl.innerHTML = '<p style="color:var(--color-text-tertiary);font-size:0.85rem;text-align:center;padding:16px 0;">No tools discovered. Click "Refresh" to discover tools first.</p>';
                } else {
                    var html = '';
                    allTools.forEach(function (tool) {
                        var toolName = tool.name || tool;
                        var toolDesc = tool.description || '';
                        var isAllowed = !isWhitelistMode || allowedTools.includes(toolName);
                        html +=
                            '<label class="tool-whitelist-item" style="display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:8px;cursor:pointer;border:1px solid rgba(255,255,255,0.06);margin-bottom:4px;' + (!isWhitelistMode ? 'opacity:0.6;' : '') + '">' +
                                '<input type="checkbox" class="tool-whitelist-cb" data-tool="' + escapeHtml(toolName) + '" ' + (isAllowed ? 'checked' : '') + ' ' + (!isWhitelistMode ? 'disabled' : '') + ' style="margin-top:3px;">' +
                                '<div style="flex:1;min-width:0;">' +
                                    '<div style="font-size:0.85rem;font-weight:500;color:var(--color-text-primary);">' + escapeHtml(toolName) + '</div>' +
                                    (toolDesc ? '<div style="font-size:0.72rem;color:var(--color-text-tertiary);margin-top:2px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(toolDesc.slice(0, 100)) + '</div>' : '') +
                                '</div>' +
                            '</label>';
                    });
                    listEl.innerHTML = html;
                }
            }

            // Show modal
            modal.classList.add('active');
        }

        function toggleWhitelistMode() {
            var toggleEl = document.getElementById('toolWhitelistToggle');
            var checkboxes = document.querySelectorAll('.tool-whitelist-cb');
            var labels = document.querySelectorAll('.tool-whitelist-item');
            var isEnabled = toggleEl && toggleEl.checked;

            checkboxes.forEach(function (cb) {
                cb.disabled = !isEnabled;
                if (!isEnabled) cb.checked = true;
            });
            labels.forEach(function (label) {
                label.style.opacity = isEnabled ? '1' : '0.6';
            });
        }

        async function saveToolWhitelist() {
            var modal = document.getElementById('toolWhitelistModal');
            if (!modal) return;
            var appId = modal.dataset.appId;
            if (!appId) return;

            var toggleEl = document.getElementById('toolWhitelistToggle');
            var isEnabled = toggleEl && toggleEl.checked;

            var allowedTools = [];
            if (isEnabled) {
                var checkboxes = document.querySelectorAll('.tool-whitelist-cb:checked');
                checkboxes.forEach(function (cb) {
                    allowedTools.push(cb.dataset.tool);
                });
                if (allowedTools.length === 0) {
                    showNotification('Select at least one tool or disable the whitelist', 'warning');
                    return;
                }
            }

            var saveBtn = document.getElementById('saveToolWhitelistBtn');
            if (saveBtn) { saveBtn.textContent = 'Saving...'; saveBtn.disabled = true; }

            try {
                var response = await DAT_API.connectedApps.update(appId, { allowedTools: allowedTools });
                if (response.success) {
                    showNotification(isEnabled ? allowedTools.length + ' tool(s) whitelisted' : 'All tools allowed', 'success');
                    closeToolWhitelistModal();
                    loadConnectedApps();
                } else {
                    showNotification(response.error || 'Failed to update', 'error');
                }
            } catch (error) {
                showNotification('Failed to save: ' + error.message, 'error');
            } finally {
                if (saveBtn) { saveBtn.textContent = 'Save'; saveBtn.disabled = false; }
            }
        }

        function closeToolWhitelistModal() {
            var modal = document.getElementById('toolWhitelistModal');
            if (modal) modal.classList.remove('active');
        }

        // ====================================================================
        // App Actions Dropdown (kebab menu)
        // ====================================================================

        function toggleAppDropdown(event, appId) {
            event.stopPropagation();
            var dropdown = document.getElementById('appDropdown_' + appId);
            var trigger = event.currentTarget;
            var wasOpen = dropdown.classList.contains('open');

            // Close all open dropdowns first
            closeAllAppDropdowns();

            if (!wasOpen) {
                dropdown.classList.add('open');
                trigger.classList.add('active');
                // Allow dropdown to overflow table wrapper
                var wrapper = document.getElementById('connectedAppsTableWrapper');
                if (wrapper) wrapper.classList.add('dropdown-open');
            }
        }

        function closeAllAppDropdowns() {
            var dropdowns = document.querySelectorAll('.app-actions-dropdown.open');
            dropdowns.forEach(function(d) { d.classList.remove('open'); });
            var triggers = document.querySelectorAll('.app-actions-trigger.active');
            triggers.forEach(function(t) { t.classList.remove('active'); });
            var wrapper = document.getElementById('connectedAppsTableWrapper');
            if (wrapper) wrapper.classList.remove('dropdown-open');
        }

        // Close dropdown on outside click
        document.addEventListener('click', function(e) {
            if (!e.target.closest('.app-actions')) {
                closeAllAppDropdowns();
            }
        });

        // Close dropdown when any action inside is clicked
        document.addEventListener('click', function(e) {
            if (e.target.closest('.app-actions-dropdown button')) {
                closeAllAppDropdowns();
            }
        });

        // ====================================================================
        // Community Connectors Catalog
        // ====================================================================

        var COMMUNITY_CONNECTORS = [
            {
                name: 'github',
                displayName: 'GitHub',
                icon: '🐙',
                description: 'Repos, issues, PRs, actions, code search',
                serverCommand: 'npx @modelcontextprotocol/server-github',
                setupGuide: 'Create a GitHub Personal Access Token at <code>github.com/settings/tokens</code> (classic, repo + read:org scopes). Run: <code>GITHUB_TOKEN=ghp_xxx npx @modelcontextprotocol/server-github --port 8100</code>. Then register the server URL below.',
                serverUrlHint: 'http://localhost:8100',
            },
            {
                name: 'postgres',
                displayName: 'PostgreSQL',
                icon: '🐘',
                description: 'Query databases, inspect schemas, run SQL',
                serverCommand: 'npx @modelcontextprotocol/server-postgres',
                setupGuide: 'Run: <code>DATABASE_URL=postgresql://user:pass@host:5432/db npx @modelcontextprotocol/server-postgres --port 8101</code>. The server exposes read-only query tools by default.',
                serverUrlHint: 'http://localhost:8101',
            },
            {
                name: 'slack',
                displayName: 'Slack',
                icon: '💬',
                description: 'Send/read messages, list channels, search',
                serverCommand: 'npx @modelcontextprotocol/server-slack',
                setupGuide: 'Create a Slack App at <code>api.slack.com/apps</code> with Bot Token Scopes (chat:write, channels:read, channels:history). Install to workspace. Run: <code>SLACK_BOT_TOKEN=xoxb-xxx npx @modelcontextprotocol/server-slack --port 8102</code>.',
                serverUrlHint: 'http://localhost:8102',
            },
            {
                name: 'notion',
                displayName: 'Notion',
                icon: '📝',
                description: 'Pages, databases, search, create content',
                serverCommand: 'npx @anthropics/notion-mcp',
                setupGuide: 'Create an Internal Integration at <code>notion.so/my-integrations</code>. Share target pages with the integration. Run: <code>NOTION_TOKEN=ntn_xxx npx @anthropics/notion-mcp --port 8103</code>.',
                serverUrlHint: 'http://localhost:8103',
            },
            {
                name: 'google-drive',
                displayName: 'Google Drive',
                icon: '📁',
                description: 'Files, folders, search, permissions',
                serverCommand: 'npx @anthropics/gdrive-mcp',
                setupGuide: 'Create OAuth credentials in Google Cloud Console (Desktop app type). Download <code>credentials.json</code>. Run: <code>npx @anthropics/gdrive-mcp --port 8104</code> and complete the browser auth flow on first run.',
                serverUrlHint: 'http://localhost:8104',
            },
            {
                name: 'linear',
                displayName: 'Linear',
                icon: '📐',
                description: 'Issues, projects, cycles, team management',
                serverCommand: 'npx @modelcontextprotocol/server-linear',
                setupGuide: 'Create a Linear API key at <code>linear.app/settings/api</code>. Run: <code>LINEAR_API_KEY=lin_xxx npx @modelcontextprotocol/server-linear --port 8105</code>.',
                serverUrlHint: 'http://localhost:8105',
            },
            {
                name: 'dat-desktop',
                displayName: 'DAT Desktop (All-in-One)',
                icon: '🖥️',
                description: '35 local + browser tools in one package. File access, git, shell, Chrome automation. Replaces Local Bridge + Browser Connector.',
                serverCommand: 'npx @datplatform/dat-desktop',
                setupGuide: '<strong>Step 1:</strong> Create a directory and <code>.env</code> file: <code>mkdir dat-desktop && cd dat-desktop && cp node_modules/@datplatform/dat-desktop/.env.example .env</code>. Edit <code>.env</code> with your ngrok token, org DID, and admin secret.<br><br>' +
                    '<strong>Step 2:</strong> Run: <code>npx @datplatform/dat-desktop</code>. Auto-registers 35 tools as a Connected App.<br><br>' +
                    '<strong>Step 3:</strong> For browser tools: install the Chrome Extension from <code>tools/dat-browser-extension/</code> (Developer mode → Load unpacked), then click the icon — should show green "Connected" dot.<br><br>' +
                    '<em>19 local tools (filesystem, git, shell) + 16 browser tools (navigate, screenshot, click, type). One ngrok tunnel, one process.</em>',
                serverUrlHint: '',
            },
        ];

        // Track connected app names for community connector status
        var connectedAppNames = new Set();

        function renderCommunityConnectors() {
            var grid = document.getElementById('communityConnectorsGrid');
            if (!grid) return;

            grid.innerHTML = '';

            COMMUNITY_CONNECTORS.forEach(function (connector) {
                var card = document.createElement('div');
                var isConnected = connectedAppNames.has(connector.name);
                card.className = 'connector-card' + (isConnected ? ' connected' : '');
                var guideId = 'guide-' + connector.name;

                var footerHtml = isConnected
                    ? '<span class="connector-connected-badge">Connected</span>' +
                      '<button class="connector-guide-btn" data-guide="' + guideId + '">Setup Guide</button>'
                    : '<button class="connector-register-btn" data-connector="' + connector.name + '">Register</button>' +
                      '<button class="connector-guide-btn" data-guide="' + guideId + '">Setup Guide</button>';

                card.innerHTML =
                    '<div class="connector-card-header">' +
                        '<div class="connector-card-icon">' + connector.icon + '</div>' +
                        '<h4>' + connector.displayName + '</h4>' +
                    '</div>' +
                    '<p>' + connector.description + '</p>' +
                    '<div class="connector-card-footer">' +
                        footerHtml +
                    '</div>' +
                    '<div class="connector-setup-guide" id="' + guideId + '">' +
                        '<strong>1.</strong> Install &amp; run the server:<br>' +
                        '<code>' + connector.serverCommand + '</code><br><br>' +
                        connector.setupGuide + '<br><br>' +
                        '<strong>Note:</strong> Most community MCP servers use stdio transport. You may need an HTTP adapter like ' +
                        '<code>mcp-proxy</code> or <code>supergateway</code> to wrap them as HTTP for DAT.' +
                    '</div>';

                // Wire register button
                var registerBtn = card.querySelector('.connector-register-btn');
                if (registerBtn) {
                    registerBtn.addEventListener('click', function () {
                        openRegisterConnectorModal(connector);
                    });
                }

                // Wire guide toggle
                var guideBtn = card.querySelector('.connector-guide-btn');
                if (guideBtn) {
                    guideBtn.addEventListener('click', function () {
                        var guideEl = document.getElementById(guideId);
                        if (guideEl) {
                            guideEl.classList.toggle('expanded');
                            guideBtn.textContent = guideEl.classList.contains('expanded') ? 'Hide Guide' : 'Setup Guide';
                        }
                    });
                }

                grid.appendChild(card);
            });
        }

        function openRegisterConnectorModal(connector) {
            // Pre-fill the existing Add App modal
            var nameEl = document.getElementById('appName');
            var displayEl = document.getElementById('appDisplayName');
            var urlEl = document.getElementById('appServerUrl');
            var levelEl = document.getElementById('appSandboxLevel');

            if (nameEl) nameEl.value = connector.name;
            if (displayEl) displayEl.value = connector.displayName;
            if (urlEl) urlEl.value = connector.serverUrlHint || '';
            if (levelEl) levelEl.value = 'ADAPTIVE';

            // Open the modal
            var modal = document.getElementById('addAppModal');
            if (modal) { modal.style.display = 'flex'; modal.classList.add('active'); }
        }

        // ====================================================================
        // Email & Calendar Integrations
        // ====================================================================

        function initEmailIntegrations() {
            loadEmailStatus();

            // IMAP modal events
            var closeBtn = document.getElementById('closeImapModal');
            if (closeBtn) closeBtn.addEventListener('click', closeImapModalFn);

            // Listen for OAuth popup completion
            window.addEventListener('message', function(event) {
                if (!event.data || !event.data.type) return;
                if (event.data.type === 'email-connected') {
                    showNotification(event.data.provider + ' connected: ' + (event.data.email || ''), 'success');
                    loadEmailStatus();
                } else if (event.data.type === 'email-error') {
                    showNotification(event.data.error || 'Connection failed', 'error');
                }
            });
        }

        async function loadEmailStatus() {
            if (!window.DAT_API || !DAT_API.emailIntegration) return;
            try {
                var response = await DAT_API.emailIntegration.getStatus();
                if (response.success && response.data) {
                    renderEmailCard('microsoft', response.data.microsoft);
                    renderEmailCard('google', response.data.google);
                    renderEmailCard('imap', response.data.imap);
                }
            } catch (err) {
                // API not available yet — leave cards in disconnected state
            }
        }

        function renderEmailCard(provider, status) {
            var card = document.getElementById('emailCard-' + provider);
            var statusEl = document.getElementById('emailStatus-' + provider);
            var setupBtn = document.getElementById('emailSetup-' + provider);
            var connectBtn = document.getElementById('emailConnect-' + provider);
            var disconnectBtn = document.getElementById('emailDisconnect-' + provider);
            if (!card || !statusEl || !connectBtn || !disconnectBtn) return;

            // For OAuth providers (microsoft/google): 3 states
            // 1. No OAuth config → show "Setup" button
            // 2. OAuth configured but not connected → show "Connect" button
            // 3. Connected → show email + "Disconnect" button
            var isOAuthProvider = (provider === 'microsoft' || provider === 'google');
            var oauthConfigured = status && status.oauthConfigured;

            if (status && status.connected) {
                // State 3: Connected
                card.classList.add('connected');
                var email = status.email || '';
                statusEl.innerHTML = '<span class="email-status-badge connected">' + email + '</span>';
                if (setupBtn) setupBtn.style.display = 'none';
                connectBtn.style.display = 'none';
                disconnectBtn.style.display = '';
            } else if (status && status.status === 'error') {
                card.classList.remove('connected');
                statusEl.innerHTML = '<span class="email-status-badge error">Error: ' + (status.lastError || 'unknown') + '</span>';
                if (setupBtn) setupBtn.style.display = isOAuthProvider ? '' : 'none';
                connectBtn.style.display = oauthConfigured || !isOAuthProvider ? '' : 'none';
                disconnectBtn.style.display = 'none';
            } else if (isOAuthProvider && !oauthConfigured) {
                // State 1: No OAuth credentials configured → show Setup
                card.classList.remove('connected');
                statusEl.innerHTML = '<span class="email-status-badge disconnected">Setup required</span>';
                if (setupBtn) setupBtn.style.display = '';
                connectBtn.style.display = 'none';
                disconnectBtn.style.display = 'none';
            } else {
                // State 2: OAuth configured but not connected (or IMAP not connected)
                card.classList.remove('connected');
                statusEl.innerHTML = '<span class="email-status-badge disconnected">Not connected</span>';
                if (setupBtn) setupBtn.style.display = isOAuthProvider ? '' : 'none';
                connectBtn.style.display = '';
                disconnectBtn.style.display = 'none';
            }
        }

        function connectEmailProvider(provider) {
            // Open OAuth popup
            var width = 600, height = 700;
            var left = (screen.width - width) / 2;
            var top = (screen.height - height) / 2;
            var url = '/api/v1/email/auth/connect/' + provider;
            window.open(url, 'emailConnect', 'width=' + width + ',height=' + height + ',left=' + left + ',top=' + top);
        }

        async function disconnectEmailProvider(provider) {
            var names = { microsoft: 'Microsoft Outlook', google: 'Gmail', imap: 'IMAP/SMTP' };
            if (!confirm('Disconnect ' + (names[provider] || provider) + '? The agent will lose access to email tools.')) return;

            try {
                var response = await DAT_API.emailIntegration.disconnect(provider);
                if (response.success) {
                    showNotification(names[provider] + ' disconnected', 'success');
                    loadEmailStatus();
                } else {
                    showNotification(response.error || 'Disconnect failed', 'error');
                }
            } catch (error) {
                showNotification('Disconnect failed: ' + error.message, 'error');
            }
        }

        function openImapModal() {
            var modal = document.getElementById('imapModal');
            if (modal) {
                modal.style.display = 'flex';
                modal.classList.add('active');
            }
        }

        function closeImapModalFn() {
            var modal = document.getElementById('imapModal');
            if (modal) {
                modal.classList.remove('active');
                modal.style.display = 'none';
            }
        }

        async function submitImapConfig() {
            var host = document.getElementById('imapHost').value.trim();
            var port = parseInt(document.getElementById('imapPort').value) || 993;
            var smtpHost = document.getElementById('smtpHost').value.trim();
            var smtpPort = parseInt(document.getElementById('smtpPort').value) || 587;
            var user = document.getElementById('imapUser').value.trim();
            var password = document.getElementById('imapPassword').value;

            if (!host || !smtpHost || !user || !password) {
                showNotification('All fields are required', 'error');
                return;
            }

            var btn = document.getElementById('imapSubmitBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Testing...'; }

            try {
                var response = await DAT_API.emailIntegration.connectImap({
                    imapHost: host, imapPort: port,
                    smtpHost: smtpHost, smtpPort: smtpPort,
                    user: user, password: password,
                });

                if (response.success) {
                    showNotification('IMAP connected: ' + user, 'success');
                    closeImapModalFn();
                    loadEmailStatus();
                } else {
                    showNotification(response.error || 'Connection failed', 'error');
                }
            } catch (error) {
                showNotification('Failed: ' + error.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Test & Connect'; }
            }
        }

        // ====================================================================
        // OAuth Setup Modal (Microsoft / Google)
        // ====================================================================

        var _oauthSetupProvider = null;

        function openOAuthSetupModal(provider) {
            _oauthSetupProvider = provider;
            var modal = document.getElementById('oauthSetupModal');
            var titleEl = document.getElementById('oauthSetupTitle');
            var instructionsEl = document.getElementById('oauthSetupInstructions');
            var tenantGroup = document.getElementById('oauthTenantGroup');
            var removeBtn = document.getElementById('oauthRemoveBtn');
            if (!modal) return;

            // Clear fields
            document.getElementById('oauthClientId').value = '';
            document.getElementById('oauthClientSecret').value = '';
            document.getElementById('oauthTenantId').value = '';

            if (provider === 'microsoft') {
                titleEl.textContent = 'Setup Microsoft OAuth';
                tenantGroup.style.display = '';
                instructionsEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>' +
                    '<div><strong>Azure App Registration required:</strong><ol style="margin:8px 0 0 0;padding-left:18px;line-height:1.7;">' +
                    '<li>Go to <a href="https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" style="color:#818cf8;">Azure Portal &rarr; App Registrations</a></li>' +
                    '<li>Click <strong>New registration</strong>, name it (e.g. "DAT Email"), set redirect URI to:<br><code style="background:rgba(255,255,255,0.08);padding:2px 6px;border-radius:4px;font-size:0.85em;">https://www.datops.ai/api/v1/email/auth/callback/microsoft</code></li>' +
                    '<li>Copy the <strong>Application (client) ID</strong></li>' +
                    '<li>Go to <strong>Certificates &amp; Secrets</strong> &rarr; <strong>New client secret</strong> &rarr; copy the <strong>Value</strong></li>' +
                    '<li>Go to <strong>API permissions</strong> &rarr; Add: <code>Mail.ReadWrite</code>, <code>Mail.Send</code>, <code>Calendars.ReadWrite</code>, <code>User.Read</code>, <code>offline_access</code></li>' +
                    '</ol></div>';
            } else {
                titleEl.textContent = 'Setup Google OAuth';
                tenantGroup.style.display = 'none';
                instructionsEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>' +
                    '<div><strong>Google Cloud OAuth required:</strong><ol style="margin:8px 0 0 0;padding-left:18px;line-height:1.7;">' +
                    '<li>Go to <a href="https://console.cloud.google.com/apis/credentials" target="_blank" style="color:#818cf8;">Google Cloud Console &rarr; Credentials</a></li>' +
                    '<li>Click <strong>Create Credentials</strong> &rarr; <strong>OAuth client ID</strong> &rarr; Web application</li>' +
                    '<li>Add authorized redirect URI:<br><code style="background:rgba(255,255,255,0.08);padding:2px 6px;border-radius:4px;font-size:0.85em;">https://www.datops.ai/api/v1/email/auth/callback/google</code></li>' +
                    '<li>Copy <strong>Client ID</strong> and <strong>Client Secret</strong></li>' +
                    '<li>Enable <strong>Gmail API</strong> and <strong>Google Calendar API</strong> in APIs &amp; Services</li>' +
                    '</ol></div>';
            }

            // Check if config already exists
            if (window.DAT_API && DAT_API.emailIntegration) {
                DAT_API.emailIntegration.getOAuthConfig(provider).then(function(resp) {
                    if (resp.success && resp.data && resp.data.configured && resp.data.source === 'database') {
                        if (removeBtn) removeBtn.style.display = '';
                    } else {
                        if (removeBtn) removeBtn.style.display = 'none';
                    }
                }).catch(function() {
                    if (removeBtn) removeBtn.style.display = 'none';
                });
            }

            modal.style.display = 'flex';
            modal.classList.add('active');
        }

        function closeOAuthSetupModal() {
            var modal = document.getElementById('oauthSetupModal');
            if (modal) {
                modal.classList.remove('active');
                modal.style.display = 'none';
            }
            _oauthSetupProvider = null;
        }

        async function saveOAuthSetup() {
            if (!_oauthSetupProvider) return;
            var clientId = document.getElementById('oauthClientId').value.trim();
            var clientSecret = document.getElementById('oauthClientSecret').value.trim();
            var tenantId = document.getElementById('oauthTenantId').value.trim();

            if (!clientId || !clientSecret) {
                showNotification('Client ID and Client Secret are required', 'error');
                return;
            }

            var btn = document.getElementById('oauthSaveBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var config = { clientId: clientId, clientSecret: clientSecret };
                if (_oauthSetupProvider === 'microsoft' && tenantId) {
                    config.tenantId = tenantId;
                }

                var response = await DAT_API.emailIntegration.saveOAuthConfig(_oauthSetupProvider, config);
                if (response.success) {
                    var names = { microsoft: 'Microsoft', google: 'Google' };
                    showNotification((names[_oauthSetupProvider] || _oauthSetupProvider) + ' OAuth credentials saved', 'success');
                    closeOAuthSetupModal();
                    loadEmailStatus();
                } else {
                    showNotification(response.error || 'Save failed', 'error');
                }
            } catch (error) {
                showNotification('Save failed: ' + error.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save Credentials'; }
            }
        }

        async function removeOAuthConfig() {
            if (!_oauthSetupProvider) return;
            var names = { microsoft: 'Microsoft', google: 'Google' };
            if (!confirm('Remove ' + (names[_oauthSetupProvider] || _oauthSetupProvider) + ' OAuth credentials? You will need to re-enter them to connect.')) return;

            try {
                var response = await DAT_API.emailIntegration.removeOAuthConfig(_oauthSetupProvider);
                if (response.success) {
                    showNotification('OAuth credentials removed', 'success');
                    closeOAuthSetupModal();
                    loadEmailStatus();
                } else {
                    showNotification(response.error || 'Remove failed', 'error');
                }
            } catch (error) {
                showNotification('Remove failed: ' + error.message, 'error');
            }
        }

        // ====================================================================
        // Governance Tab — Threshold Approval Policies
        // ====================================================================

        function initGovernance() {
            // Wire change listeners to show save button
            var governancePanel = document.getElementById('settings-tab-governance');
            if (!governancePanel) return;
            var selects = governancePanel.querySelectorAll('select');
            selects.forEach(function(sel) {
                sel.addEventListener('change', onGovernanceChange);
            });
            var selfApproveToggle = document.getElementById('govSelfApprove');
            if (selfApproveToggle) {
                selfApproveToggle.addEventListener('change', onGovernanceChange);
            }
        }

        function onGovernanceChange() {
            var saveBtn = document.getElementById('btnSaveGovernance');
            if (saveBtn) saveBtn.style.display = '';
            var saveStatus = document.getElementById('govSaveStatus');
            if (saveStatus) saveStatus.textContent = '';
        }

        async function loadGovernancePolicy() {
            var loadingEl = document.getElementById('governanceLoading');
            var formEl = document.getElementById('governanceForm');
            try {
                var response = await DAT_API.governance.getPolicy();
                if (response.success && response.data) {
                    var p = response.data;
                    setSelectValue('govHigh', p.highThreshold);
                    setSelectValue('govMedium', p.mediumThreshold);
                    setSelectValue('govLow', p.lowThreshold);
                    setSelectValue('govTimeout', p.timeoutMinutes);
                    var toggle = document.getElementById('govSelfApprove');
                    if (toggle) toggle.checked = p.allowSelfApprove !== false;
                }
            } catch (error) {
                console.error('Failed to load governance policy:', error);
                // Show form with defaults on error (selects already have default values in HTML)
            }
            // Hide loading, show form
            if (loadingEl) loadingEl.style.display = 'none';
            if (formEl) formEl.style.display = 'block';
            // Hide save button initially (no changes yet)
            var saveBtn = document.getElementById('btnSaveGovernance');
            if (saveBtn) saveBtn.style.display = 'none';
        }

        function setSelectValue(id, value) {
            var el = document.getElementById(id);
            if (el && value !== undefined && value !== null) {
                el.value = String(value);
            }
        }

        async function saveGovernancePolicy() {
            var btn = document.getElementById('btnSaveGovernance');
            var status = document.getElementById('govSaveStatus');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
            if (status) { status.textContent = ''; status.className = 'gov-save-status'; }

            var highVal = parseInt(document.getElementById('govHigh').value, 10);
            var medVal = parseInt(document.getElementById('govMedium').value, 10);
            var lowVal = parseInt(document.getElementById('govLow').value, 10);
            var timeVal = parseInt(document.getElementById('govTimeout').value, 10);
            var data = {};
            if (!isNaN(highVal)) data.highThreshold = highVal;
            if (!isNaN(medVal)) data.mediumThreshold = medVal;
            if (!isNaN(lowVal)) data.lowThreshold = lowVal;
            if (!isNaN(timeVal)) data.timeoutMinutes = timeVal;
            data.allowSelfApprove = document.getElementById('govSelfApprove').checked;

            try {
                var response = await DAT_API.governance.savePolicy(data);
                if (response.success) {
                    showNotification('Approval policy saved', 'success');
                    if (status) { status.textContent = 'Saved'; status.className = 'gov-save-status success'; }
                    // Hide save button after short delay
                    setTimeout(function() {
                        var saveBtn = document.getElementById('btnSaveGovernance');
                        if (saveBtn) saveBtn.style.display = 'none';
                    }, 2000);
                } else {
                    showNotification(response.error || 'Save failed', 'error');
                    if (status) { status.textContent = 'Error'; status.className = 'gov-save-status error'; }
                }
            } catch (error) {
                showNotification('Save failed: ' + error.message, 'error');
                if (status) { status.textContent = 'Error'; status.className = 'gov-save-status error'; }
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save Policy'; }
            }
        }

        // ====================================================================
        // ZK Approval Binding
        // ====================================================================

        async function loadZkApprovalPolicy() {
            try {
                var response = await DAT_API.zkApproval.get();
                if (response.success && response.data) {
                    var toggle = document.getElementById('zkApprovalEnabled');
                    if (toggle) toggle.checked = response.data.enabled === true;
                    updateZkApprovalBadge(response.data.enabled);
                }
            } catch (error) {
                console.error('Failed to load ZK approval policy:', error);
            }
            // Hide save button initially
            var saveBtn = document.getElementById('btnSaveZkApproval');
            if (saveBtn) saveBtn.style.display = 'none';
        }

        function onZkApprovalFormChange() {
            var saveBtn = document.getElementById('btnSaveZkApproval');
            if (saveBtn) saveBtn.style.display = '';
            var statusEl = document.getElementById('zkApprovalSaveStatus');
            if (statusEl) statusEl.textContent = '';
        }

        async function saveZkApprovalPolicy() {
            var btn = document.getElementById('btnSaveZkApproval');
            var statusEl = document.getElementById('zkApprovalSaveStatus');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
            if (statusEl) statusEl.textContent = '';

            var enabled = document.getElementById('zkApprovalEnabled').checked;

            try {
                var response = await DAT_API.zkApproval.update({ enabled: enabled });
                if (response.success) {
                    showNotification('ZK approval binding ' + (enabled ? 'enabled' : 'disabled'), 'success');
                    updateZkApprovalBadge(enabled);
                    if (statusEl) { statusEl.textContent = 'Saved'; statusEl.style.color = '#10b981'; }
                    setTimeout(function() {
                        var saveBtn = document.getElementById('btnSaveZkApproval');
                        if (saveBtn) saveBtn.style.display = 'none';
                    }, 2000);
                } else {
                    showNotification(response.error || 'Save failed', 'error');
                    if (statusEl) { statusEl.textContent = 'Error'; statusEl.style.color = '#ef4444'; }
                }
            } catch (error) {
                showNotification('Save failed: ' + error.message, 'error');
                if (statusEl) { statusEl.textContent = 'Error'; statusEl.style.color = '#ef4444'; }
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
            }
        }

        function updateZkApprovalBadge(enabled) {
            var badge = document.getElementById('zkApprovalStatusBadge');
            if (!badge) return;
            if (enabled) {
                badge.textContent = 'Enabled';
                badge.style.background = 'rgba(16,185,129,0.15)';
                badge.style.color = '#10b981';
            } else {
                badge.textContent = 'Disabled';
                badge.style.background = 'rgba(107,114,128,0.15)';
                badge.style.color = '#9ca3af';
            }
        }

        // ====================================================================
        // Agent Personality Configuration
        // ====================================================================

        async function loadPersonality() {
            try {
                var response = await DAT_API.personality.get();
                if (response.success && response.data) {
                    var d = response.data;
                    var enabledEl = document.getElementById('personalityEnabled');
                    var nameEl = document.getElementById('personalityAgentName');
                    var toneEl = document.getElementById('personalityTone');
                    var verbEl = document.getElementById('personalityVerbosity');
                    var instrEl = document.getElementById('personalityInstructions');
                    if (enabledEl) enabledEl.checked = !!d.enabled;
                    if (nameEl) nameEl.value = d.agentName || 'DAT Agent';
                    if (toneEl) toneEl.value = d.tone || 'professional';
                    if (verbEl) verbEl.value = d.verbosity || 'balanced';
                    if (instrEl) instrEl.value = d.customInstructions || '';
                }
            } catch (error) {
                console.error('[Settings] Failed to load personality:', error);
            }
        }

        async function savePersonality() {
            var config = {
                enabled: document.getElementById('personalityEnabled')?.checked || false,
                agentName: document.getElementById('personalityAgentName')?.value?.trim() || 'DAT Agent',
                tone: document.getElementById('personalityTone')?.value || 'professional',
                verbosity: document.getElementById('personalityVerbosity')?.value || 'balanced',
                customInstructions: document.getElementById('personalityInstructions')?.value?.trim() || '',
            };

            try {
                var response = await DAT_API.personality.update(config);
                if (response.success) {
                    showNotification('Agent personality saved', 'success');
                } else {
                    showNotification(response.error || 'Save failed', 'error');
                }
            } catch (error) {
                showNotification('Save failed: ' + error.message, 'error');
            }
        }

        async function removePersonality() {
            if (!confirm('Reset agent personality to defaults?')) return;
            try {
                var response = await DAT_API.personality.remove();
                if (response.success) {
                    showNotification('Personality reset to defaults', 'success');
                    loadPersonality();
                } else {
                    showNotification(response.error || 'Reset failed', 'error');
                }
            } catch (error) {
                showNotification('Reset failed: ' + error.message, 'error');
            }
        }

        // ====================================================================
        // Micropayments (Phase 3C)
        // ====================================================================

        async function loadMicropayments() {
            var fmt = function(v) { return Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
            var truncDid = function(did) {
                if (!did) return '—';
                // Show last segment after last underscore or colon
                var parts = did.split(/[_:]/);
                var short = parts[parts.length - 1] || did;
                return short.length > 10 ? short.slice(0, 10) + '…' : short;
            };

            // Load all agent balances (admin view)
            try {
                var balancesRes = await DAT_API.micropayments.getAllBalances();
                if (balancesRes && balancesRes.success && balancesRes.data && balancesRes.data.length > 0) {
                    // Aggregate totals across all agents
                    var totals = { available: 0, held: 0, lifetimeEarned: 0, lifetimeSpent: 0 };
                    balancesRes.data.forEach(function(b) {
                        totals.available += Number(b.available || 0);
                        totals.held += Number(b.held || 0);
                        totals.lifetimeEarned += Number(b.lifetimeEarned || 0);
                        totals.lifetimeSpent += Number(b.lifetimeSpent || 0);
                    });
                    var el;
                    el = document.getElementById('micropayAvailable'); if (el) el.textContent = fmt(totals.available);
                    el = document.getElementById('micropayHeld'); if (el) el.textContent = fmt(totals.held);
                    el = document.getElementById('micropayEarned'); if (el) el.textContent = fmt(totals.lifetimeEarned);
                    el = document.getElementById('micropaySpent'); if (el) el.textContent = fmt(totals.lifetimeSpent);

                    // Render per-agent balance breakdown below stats
                    var balContainer = document.getElementById('micropayBalanceBreakdown');
                    if (balContainer) {
                        var bhtml = '<table style="width: 100%; font-size: 0.8rem; border-collapse: collapse; margin-top: 4px;">';
                        bhtml += '<thead><tr style="color: rgba(255,255,255,0.5); text-align: left;">';
                        bhtml += '<th style="padding: 4px 8px;">Agent</th><th style="padding: 4px 8px;">Available</th><th style="padding: 4px 8px;">Held</th><th style="padding: 4px 8px;">Earned</th><th style="padding: 4px 8px;">Spent</th></tr></thead><tbody>';
                        balancesRes.data.forEach(function(b) {
                            bhtml += '<tr style="border-top: 1px solid rgba(255,255,255,0.05);">';
                            bhtml += '<td style="padding: 4px 8px; color: rgba(255,255,255,0.7);" title="' + (b.agentDid || '') + '">' + truncDid(b.agentDid) + '</td>';
                            bhtml += '<td style="padding: 4px 8px;">' + fmt(b.available) + '</td>';
                            bhtml += '<td style="padding: 4px 8px;">' + fmt(b.held) + '</td>';
                            bhtml += '<td style="padding: 4px 8px; color: #22c55e;">' + fmt(b.lifetimeEarned) + '</td>';
                            bhtml += '<td style="padding: 4px 8px; color: #eab308;">' + fmt(b.lifetimeSpent) + '</td>';
                            bhtml += '</tr>';
                        });
                        bhtml += '</tbody></table>';
                        balContainer.innerHTML = bhtml;
                    }
                } else {
                    // Fallback: single balance for own agent
                    var balanceRes = await DAT_API.micropayments.getBalance();
                    if (balanceRes && balanceRes.success && balanceRes.data) {
                        var d = balanceRes.data;
                        var el2;
                        el2 = document.getElementById('micropayAvailable'); if (el2) el2.textContent = fmt(d.available);
                        el2 = document.getElementById('micropayHeld'); if (el2) el2.textContent = fmt(d.held);
                        el2 = document.getElementById('micropayEarned'); if (el2) el2.textContent = fmt(d.lifetimeEarned);
                        el2 = document.getElementById('micropaySpent'); if (el2) el2.textContent = fmt(d.lifetimeSpent);
                    }
                }
            } catch (err) {
                console.error('[Settings] Failed to load micropayment balances:', err);
                // Fallback: try single balance
                try {
                    var fallbackRes = await DAT_API.micropayments.getBalance();
                    if (fallbackRes && fallbackRes.success && fallbackRes.data) {
                        var fb = fallbackRes.data;
                        var el3;
                        el3 = document.getElementById('micropayAvailable'); if (el3) el3.textContent = fmt(fb.available);
                        el3 = document.getElementById('micropayHeld'); if (el3) el3.textContent = fmt(fb.held);
                        el3 = document.getElementById('micropayEarned'); if (el3) el3.textContent = fmt(fb.lifetimeEarned);
                        el3 = document.getElementById('micropaySpent'); if (el3) el3.textContent = fmt(fb.lifetimeSpent);
                    }
                } catch (e2) { console.error('[Settings] Fallback balance failed:', e2); }
            }

            // Load recent transactions
            try {
                var txRes = await DAT_API.micropayments.listTransactions({ limit: 10 });
                var container = document.getElementById('micropayTransactions');
                if (!container) return;

                // API returns { data: { transactions: [...], total: N } }
                var txList = (txRes && txRes.success && txRes.data && txRes.data.transactions) ? txRes.data.transactions : [];

                if (txList.length === 0) {
                    container.innerHTML = '<div style="text-align: center; color: rgba(255,255,255,0.4); padding: 16px; font-size: 0.85rem;">No transactions yet</div>';
                    return;
                }

                var html = '<table style="width: 100%; font-size: 0.8rem; border-collapse: collapse;">';
                html += '<thead><tr style="color: rgba(255,255,255,0.5); text-align: left;"><th style="padding: 6px 8px;">Payer</th><th style="padding: 6px 8px;">Payee</th><th style="padding: 6px 8px;">Amount</th><th style="padding: 6px 8px;">Status</th><th style="padding: 6px 8px;">Date</th></tr></thead><tbody>';

                txList.forEach(function(tx) {
                    var statusColors = { held: '#eab308', settled: '#22c55e', refunded: '#3b82f6', failed: '#ef4444' };
                    var statusColor = statusColors[tx.status] || '#94a3b8';
                    var payer = truncDid(tx.payerDid);
                    var payee = truncDid(tx.payeeDid);
                    var date = tx.holdAt ? new Date(tx.holdAt).toLocaleDateString() : '—';

                    html += '<tr style="border-top: 1px solid rgba(255,255,255,0.05);">';
                    html += '<td style="padding: 6px 8px; color: rgba(255,255,255,0.7);" title="' + (tx.payerDid || '') + '">' + payer + '</td>';
                    html += '<td style="padding: 6px 8px; color: rgba(255,255,255,0.7);" title="' + (tx.payeeDid || '') + '">' + payee + '</td>';
                    html += '<td style="padding: 6px 8px; font-weight: 500;">' + Number(tx.amount || 0).toFixed(2) + '</td>';
                    html += '<td style="padding: 6px 8px;"><span style="background: ' + statusColor + '22; color: ' + statusColor + '; padding: 2px 8px; border-radius: 4px; font-size: 0.75rem;">' + tx.status + '</span></td>';
                    html += '<td style="padding: 6px 8px; color: rgba(255,255,255,0.5);">' + date + '</td>';
                    html += '</tr>';
                });

                html += '</tbody></table>';
                container.innerHTML = html;
            } catch (err) {
                console.error('[Settings] Failed to load micropayment transactions:', err);
                var container2 = document.getElementById('micropayTransactions');
                if (container2) container2.innerHTML = '<div style="text-align: center; color: rgba(255,255,255,0.4); padding: 16px; font-size: 0.85rem;">Failed to load transactions</div>';
            }
        }

        async function seedCredits() {
            var agentDid = (document.getElementById('seedAgentDid')?.value || '').trim();
            var amount = parseFloat(document.getElementById('seedAmount')?.value || '0');

            if (!agentDid) {
                showNotification('Agent DID is required', 'error');
                return;
            }
            if (!amount || amount <= 0 || amount > 1000000) {
                showNotification('Amount must be between 1 and 1,000,000', 'error');
                return;
            }

            try {
                var response = await DAT_API.micropayments.seed(agentDid, amount, 'Admin seed via dashboard');
                if (response.success) {
                    showNotification('Seeded ' + amount.toLocaleString() + ' credits to agent', 'success');
                    document.getElementById('seedAgentDid').value = '';
                    document.getElementById('seedAmount').value = '';
                    loadMicropayments(); // Refresh
                } else {
                    showNotification(response.error || 'Seed failed', 'error');
                }
            } catch (error) {
                showNotification('Seed failed: ' + error.message, 'error');
            }
        }

        // Expose globally for onclick handlers
        window.seedCredits = seedCredits;

        // ====================================================================
        // SIEM Export Configuration
        // ====================================================================

        async function initSiemConfig() {
            // Auth type toggle: show/hide header name field
            var authTypeSelect = document.getElementById('siemAuthType');
            if (authTypeSelect) {
                authTypeSelect.addEventListener('change', function() {
                    var val = this.value;
                    var headerGroup = document.getElementById('siemHeaderNameGroup');
                    var tokenGroup = document.getElementById('siemTokenGroup');
                    var authRow = document.getElementById('siemAuthRow');
                    if (val === 'header') {
                        if (headerGroup) headerGroup.style.display = '';
                        if (tokenGroup) tokenGroup.style.flex = '2';
                        if (authRow) authRow.style.display = '';
                    } else if (val === 'none') {
                        if (authRow) authRow.style.display = 'none';
                    } else {
                        if (headerGroup) headerGroup.style.display = 'none';
                        if (tokenGroup) tokenGroup.style.flex = '2';
                        if (authRow) authRow.style.display = '';
                    }
                });
            }

            // Toggle token visibility
            var siemKeyToggle = document.getElementById('siemKeyToggle');
            if (siemKeyToggle) {
                siemKeyToggle.addEventListener('click', function() {
                    var input = document.getElementById('siemAuthToken');
                    if (input) input.type = input.type === 'password' ? 'text' : 'password';
                });
            }

            // Data is lazy-loaded via switchGovTab('compliance')
        }

        async function loadSiemConfig() {
            try {
                var result = await DAT_API.siem.getConfig();
                if (!result || !result.success) return;
                var config = result.data;

                var badge = document.getElementById('siemStatusBadge');
                var testBtn = document.getElementById('siemTestBtn');
                var removeBtn = document.getElementById('siemRemoveBtn');
                var deliveryStatus = document.getElementById('siemDeliveryStatus');

                if (!config) {
                    // Not configured
                    if (badge) { badge.textContent = 'Not configured'; badge.className = 'siem-status-badge'; }
                    if (testBtn) testBtn.style.display = 'none';
                    if (removeBtn) removeBtn.style.display = 'none';
                    return;
                }

                // Populate form
                var urlInput = document.getElementById('siemEndpointUrl');
                if (urlInput) urlInput.value = config.endpointUrl || '';

                var authSelect = document.getElementById('siemAuthType');
                if (authSelect) {
                    authSelect.value = config.authType || 'bearer';
                    authSelect.dispatchEvent(new Event('change'));
                }

                var headerNameInput = document.getElementById('siemHeaderName');
                if (headerNameInput) headerNameInput.value = config.authHeaderName || '';

                // Token field — show placeholder if has token
                var tokenInput = document.getElementById('siemAuthToken');
                if (tokenInput && config.hasAuthToken) {
                    tokenInput.placeholder = '(configured — enter new value to change)';
                }

                // Event types checkboxes
                var eventTypes = config.eventTypes || [];
                document.getElementById('siemEvtTrust').checked = eventTypes.includes('trust_signal');
                document.getElementById('siemEvtSecurity').checked = eventTypes.includes('security_event');
                document.getElementById('siemEvtInvestigation').checked = eventTypes.includes('investigation');
                document.getElementById('siemEvtApproval').checked = eventTypes.includes('approval');
                var uaCheckbox = document.getElementById('siemEvtUserAction');
                if (uaCheckbox) uaCheckbox.checked = eventTypes.includes('user_action');
                var crCheckbox = document.getElementById('siemEvtCompliance');
                if (crCheckbox) crCheckbox.checked = eventTypes.includes('compliance_report');

                // Status badge
                if (badge) {
                    if (!config.enabled) {
                        badge.textContent = 'Disabled';
                        badge.className = 'siem-status-badge';
                    } else if (config.consecutiveFailures >= 10) {
                        badge.textContent = 'Auto-disabled (' + config.consecutiveFailures + ' failures)';
                        badge.className = 'siem-status-badge error';
                    } else if (config.lastDeliveryStatus === 'failed') {
                        badge.textContent = 'Last delivery failed';
                        badge.className = 'siem-status-badge error';
                    } else {
                        badge.textContent = 'Active';
                        badge.className = 'siem-status-badge active';
                    }
                }

                // Show test/remove buttons
                if (testBtn) testBtn.style.display = '';
                if (removeBtn) removeBtn.style.display = '';

                // Delivery status
                if (deliveryStatus && config.lastDeliveryAt) {
                    var ago = formatRelativeTime(config.lastDeliveryAt);
                    deliveryStatus.textContent = 'Last delivery: ' + ago + ' (' + (config.lastDeliveryStatus || 'unknown') + ')';
                }
            } catch (err) {
                console.error('Failed to load SIEM config:', err);
            }
        }

        function formatRelativeTime(dateStr) {
            if (!dateStr) return '';
            var now = Date.now();
            var then = new Date(dateStr).getTime();
            var diff = Math.floor((now - then) / 1000);
            if (diff < 60) return diff + 's ago';
            if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
            if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
            return Math.floor(diff / 86400) + 'd ago';
        }

        async function saveSiemConfig() {
            var btn = document.getElementById('siemSaveBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var eventTypes = [];
                if (document.getElementById('siemEvtTrust').checked) eventTypes.push('trust_signal');
                if (document.getElementById('siemEvtSecurity').checked) eventTypes.push('security_event');
                if (document.getElementById('siemEvtInvestigation').checked) eventTypes.push('investigation');
                if (document.getElementById('siemEvtApproval').checked) eventTypes.push('approval');
                var uaCheck = document.getElementById('siemEvtUserAction');
                if (uaCheck && uaCheck.checked) eventTypes.push('user_action');
                var crCheck = document.getElementById('siemEvtCompliance');
                if (crCheck && crCheck.checked) eventTypes.push('compliance_report');

                if (eventTypes.length === 0) {
                    showNotification('Select at least one event category', 'warning');
                    return;
                }

                var endpointUrl = (document.getElementById('siemEndpointUrl').value || '').trim();
                if (!endpointUrl) {
                    showNotification('Endpoint URL is required', 'warning');
                    return;
                }

                var data = {
                    endpointUrl: endpointUrl,
                    authType: document.getElementById('siemAuthType').value,
                    eventTypes: eventTypes,
                    enabled: true,
                };

                var tokenVal = (document.getElementById('siemAuthToken').value || '').trim();
                if (tokenVal) data.authToken = tokenVal;

                if (data.authType === 'header') {
                    data.authHeaderName = (document.getElementById('siemHeaderName').value || '').trim();
                }

                var result = await DAT_API.siem.saveConfig(data);
                if (result && result.success) {
                    showNotification('SIEM configuration saved', 'success');
                    // Clear token field
                    var tokenInput = document.getElementById('siemAuthToken');
                    if (tokenInput) { tokenInput.value = ''; tokenInput.placeholder = '(configured — enter new value to change)'; }
                    await loadSiemConfig();
                } else {
                    showNotification(result.error || 'Save failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
            }
        }

        async function testSiemConnection() {
            var btn = document.getElementById('siemTestBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Testing...'; }

            try {
                var result = await DAT_API.siem.test();
                if (result && result.success) {
                    var status = result.data?.lastDeliveryStatus;
                    if (status === 'success') {
                        showNotification('Test event delivered successfully', 'success');
                    } else {
                        showNotification('Test event sent but delivery ' + (status || 'status unknown'), 'warning');
                    }
                    await loadSiemConfig();
                } else {
                    showNotification(result.error || 'Test failed', 'error');
                }
            } catch (err) {
                showNotification('Test error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Test'; }
            }
        }

        async function removeSiemConfig() {
            if (!confirm('Remove SIEM export configuration? Events will no longer be forwarded.')) return;

            try {
                var result = await DAT_API.siem.removeConfig();
                if (result && result.success) {
                    showNotification('SIEM configuration removed', 'success');
                    // Reset form
                    document.getElementById('siemEndpointUrl').value = '';
                    document.getElementById('siemAuthToken').value = '';
                    document.getElementById('siemAuthToken').placeholder = 'Enter auth token...';
                    document.getElementById('siemHeaderName').value = '';
                    document.getElementById('siemAuthType').value = 'bearer';
                    document.getElementById('siemAuthType').dispatchEvent(new Event('change'));
                    document.getElementById('siemEvtTrust').checked = true;
                    document.getElementById('siemEvtSecurity').checked = true;
                    document.getElementById('siemEvtInvestigation').checked = true;
                    document.getElementById('siemEvtApproval').checked = true;
                    var crReset = document.getElementById('siemEvtCompliance');
                    if (crReset) crReset.checked = true;
                    await loadSiemConfig();
                } else {
                    showNotification(result.error || 'Remove failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            }
        }

        // ====================================================================
        // SAML SSO Configuration
        // ====================================================================

        function initSamlConfig() {
            var idpTypeSelect = document.getElementById('samlIdpType');
            if (!idpTypeSelect) return;

            // IdP type presets
            idpTypeSelect.addEventListener('change', function() {
                var entityInput = document.getElementById('samlIdpEntityId');
                var ssoUrlInput = document.getElementById('samlIdpSsoUrl');
                if (idpTypeSelect.value === 'okta') {
                    if (entityInput && !entityInput.value) entityInput.placeholder = 'http://www.okta.com/exk...';
                    if (ssoUrlInput && !ssoUrlInput.value) ssoUrlInput.placeholder = 'https://your-org.okta.com/app/.../sso/saml';
                } else if (idpTypeSelect.value === 'azure') {
                    if (entityInput && !entityInput.value) entityInput.placeholder = 'https://sts.windows.net/{tenant-id}/';
                    if (ssoUrlInput && !ssoUrlInput.value) ssoUrlInput.placeholder = 'https://login.microsoftonline.com/{tenant-id}/saml2';
                } else {
                    if (entityInput && !entityInput.value) entityInput.placeholder = 'https://idp.example.com/entity';
                    if (ssoUrlInput && !ssoUrlInput.value) ssoUrlInput.placeholder = 'https://idp.example.com/sso/saml';
                }
            });

            // Data is lazy-loaded via switchGovTab('identity')
        }

        async function loadSamlConfig() {
            var badge = document.getElementById('samlStatusBadge');
            var testBtn = document.getElementById('samlTestBtn');
            var removeBtn = document.getElementById('samlRemoveBtn');
            var metadataUrlInput = document.getElementById('samlSpMetadataUrl');
            var statusText = document.getElementById('samlConfigStatus');

            try {
                var result = await DAT_API.saml.getConfig();

                if (result && result.success && result.data) {
                    var config = result.data;

                    // Populate form
                    document.getElementById('samlIdpType').value = config.idpType || 'okta';
                    document.getElementById('samlEmailDomain').value = config.emailDomain || '';
                    document.getElementById('samlIdpEntityId').value = config.idpEntityId || '';
                    document.getElementById('samlIdpSsoUrl').value = config.idpSsoUrl || '';
                    document.getElementById('samlIdpCertificate').value = config.idpCertificate || '';
                    document.getElementById('samlEnabled').checked = !!config.enabled;
                    document.getElementById('samlEnforceSSO').checked = !!config.enforceSSO;
                    document.getElementById('samlJitProvisioning').checked = config.jitProvisioning !== false;
                    document.getElementById('samlDefaultRole').value = config.defaultRole || 'member';

                    // SP metadata URL
                    if (metadataUrlInput && config.spEntityId) {
                        var orgId = config.organizationId || '';
                        var baseUrl = window.location.origin;
                        metadataUrlInput.value = baseUrl + '/api/v1/auth/saml/metadata/' + orgId;
                    }

                    // Status badge
                    if (badge) {
                        if (config.enabled) {
                            badge.textContent = 'Active';
                            badge.className = 'saml-status-badge active';
                        } else {
                            badge.textContent = 'Disabled';
                            badge.className = 'saml-status-badge';
                        }
                    }

                    if (statusText) {
                        statusText.textContent = 'Last updated ' + formatRelativeTime(config.updatedAt);
                    }

                    // Show test/remove buttons
                    if (testBtn) testBtn.style.display = '';
                    if (removeBtn) removeBtn.style.display = '';
                } else {
                    // Not configured
                    if (badge) {
                        badge.textContent = 'Not configured';
                        badge.className = 'saml-status-badge';
                    }
                    if (testBtn) testBtn.style.display = 'none';
                    if (removeBtn) removeBtn.style.display = 'none';
                    if (metadataUrlInput) metadataUrlInput.value = '';
                    if (statusText) statusText.textContent = '';
                }
            } catch (err) {
                if (badge) {
                    badge.textContent = 'Not configured';
                    badge.className = 'saml-status-badge';
                }
            }
        }

        async function saveSamlConfig() {
            var idpType = document.getElementById('samlIdpType').value;
            var emailDomain = document.getElementById('samlEmailDomain').value.trim();
            var idpEntityId = document.getElementById('samlIdpEntityId').value.trim();
            var idpSsoUrl = document.getElementById('samlIdpSsoUrl').value.trim();
            var idpCertificate = document.getElementById('samlIdpCertificate').value.trim();
            var enabled = document.getElementById('samlEnabled').checked;
            var enforceSSO = document.getElementById('samlEnforceSSO').checked;
            var jitProvisioning = document.getElementById('samlJitProvisioning').checked;
            var defaultRole = document.getElementById('samlDefaultRole').value;

            // Validate required fields
            if (!emailDomain) { showNotification('Email domain is required', 'error'); return; }
            if (!idpEntityId) { showNotification('IdP Entity ID is required', 'error'); return; }
            if (!idpSsoUrl) { showNotification('IdP SSO URL is required', 'error'); return; }
            if (!idpCertificate) { showNotification('IdP Certificate is required', 'error'); return; }

            var btn = document.getElementById('samlSaveBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var result = await DAT_API.saml.saveConfig({
                    idpType: idpType,
                    emailDomain: emailDomain,
                    idpEntityId: idpEntityId,
                    idpSsoUrl: idpSsoUrl,
                    idpCertificate: idpCertificate,
                    enabled: enabled,
                    enforceSSO: enforceSSO,
                    jitProvisioning: jitProvisioning,
                    defaultRole: defaultRole,
                });

                if (result && result.success) {
                    showNotification('SAML SSO configuration saved', 'success');
                    await loadSamlConfig();
                } else {
                    showNotification(result.error?.message || result.error || 'Save failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
            }
        }

        async function testSamlConfig() {
            var btn = document.getElementById('samlTestBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Testing...'; }

            try {
                // Test by initiating SSO with a test email
                var emailDomain = document.getElementById('samlEmailDomain').value.trim();
                if (!emailDomain) {
                    showNotification('Save configuration first', 'error');
                    return;
                }
                // Open SP metadata URL in new tab as a simple test
                var metadataUrl = document.getElementById('samlSpMetadataUrl').value;
                if (metadataUrl) {
                    window.open(metadataUrl, '_blank');
                    showNotification('SP Metadata opened in new tab — copy and paste into your IdP', 'success');
                } else {
                    showNotification('Save configuration first to generate SP metadata', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Test'; }
            }
        }

        async function removeSamlConfig() {
            if (!confirm('Remove SAML SSO configuration? Users will no longer be able to sign in with SSO.')) return;

            try {
                var result = await DAT_API.saml.removeConfig();
                if (result && result.success) {
                    showNotification('SAML configuration removed', 'success');
                    // Reset form
                    document.getElementById('samlIdpType').value = 'okta';
                    document.getElementById('samlEmailDomain').value = '';
                    document.getElementById('samlIdpEntityId').value = '';
                    document.getElementById('samlIdpSsoUrl').value = '';
                    document.getElementById('samlIdpCertificate').value = '';
                    document.getElementById('samlEnabled').checked = false;
                    document.getElementById('samlEnforceSSO').checked = false;
                    document.getElementById('samlJitProvisioning').checked = true;
                    document.getElementById('samlDefaultRole').value = 'member';
                    await loadSamlConfig();
                } else {
                    showNotification(result.error || 'Remove failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            }
        }

        function copySamlMetadataUrl() {
            var input = document.getElementById('samlSpMetadataUrl');
            if (input && input.value) {
                navigator.clipboard.writeText(input.value).then(function() {
                    showNotification('SP Metadata URL copied to clipboard', 'success');
                });
            }
        }

        // ====================================================================
        // SCIM Provisioning
        // ====================================================================

        function initScimConfig() {
            var baseUrlInput = document.getElementById('scimBaseUrl');
            if (baseUrlInput) {
                baseUrlInput.value = window.location.origin + '/api/v1/scim/v2';
            }
            // Data is lazy-loaded via switchGovTab('identity')
        }

        async function loadScimConfig() {
            var badge = document.getElementById('scimStatusBadge');
            var rotateBtn = document.getElementById('scimRotateBtn');
            var removeBtn = document.getElementById('scimRemoveBtn');
            var statusText = document.getElementById('scimConfigStatus');
            var syncStatusDiv = document.getElementById('scimSyncStatus');

            try {
                var result = await DAT_API.scim.getConfig();

                if (result && result.success && result.data) {
                    var config = result.data;

                    // Populate form
                    var idpEl = document.getElementById('scimIdpType');
                    var roleEl = document.getElementById('scimDefaultRole');
                    var enabledEl = document.getElementById('scimEnabled');
                    var autoActivateEl = document.getElementById('scimAutoActivate');
                    if (idpEl) idpEl.value = config.idpType || 'generic';
                    if (roleEl) roleEl.value = config.defaultRole || 'member';
                    if (enabledEl) enabledEl.checked = !!config.enabled;
                    if (autoActivateEl) autoActivateEl.checked = config.autoActivate !== false;

                    // Status badge
                    if (badge) {
                        if (config.enabled) {
                            badge.textContent = 'Active';
                            badge.className = 'saml-status-badge active';
                        } else {
                            badge.textContent = 'Disabled';
                            badge.className = 'saml-status-badge';
                        }
                    }

                    if (statusText) {
                        statusText.textContent = 'Last updated ' + formatRelativeTime(config.updatedAt);
                    }

                    // Show action buttons
                    if (rotateBtn) rotateBtn.style.display = '';
                    if (removeBtn) removeBtn.style.display = '';

                    // Load sync status
                    loadScimStatus();
                } else {
                    // Not configured
                    if (badge) {
                        badge.textContent = 'Not configured';
                        badge.className = 'saml-status-badge';
                    }
                    if (rotateBtn) rotateBtn.style.display = 'none';
                    if (removeBtn) removeBtn.style.display = 'none';
                    if (syncStatusDiv) syncStatusDiv.style.display = 'none';
                    if (statusText) statusText.textContent = '';
                }
            } catch (err) {
                if (badge) {
                    badge.textContent = 'Not configured';
                    badge.className = 'saml-status-badge';
                }
            }
        }

        async function loadScimStatus() {
            var syncStatusDiv = document.getElementById('scimSyncStatus');
            try {
                var result = await DAT_API.scim.getStatus();
                if (result && result.success && result.data && result.data.configured) {
                    var d = result.data;
                    if (syncStatusDiv) syncStatusDiv.style.display = '';
                    var lastSyncEl = document.getElementById('scimLastSync');
                    var provisionedEl = document.getElementById('scimTotalProvisioned');
                    var activeEl = document.getElementById('scimActiveUsers');
                    var managedEl = document.getElementById('scimManagedUsers');
                    var groupsEl = document.getElementById('scimTotalGroups');
                    if (lastSyncEl) lastSyncEl.textContent = d.lastSyncAt ? formatRelativeTime(d.lastSyncAt) : 'Never';
                    if (provisionedEl) provisionedEl.textContent = d.totalProvisioned || 0;
                    if (activeEl) activeEl.textContent = d.activeUsers || 0;
                    if (managedEl) managedEl.textContent = d.scimManagedUsers || 0;
                    if (groupsEl) groupsEl.textContent = d.totalGroups || 0;
                }
            } catch (err) {
                // Silently fail — status is informational
            }
        }

        async function saveScimConfig() {
            var idpType = document.getElementById('scimIdpType').value;
            var defaultRole = document.getElementById('scimDefaultRole').value;
            var enabled = document.getElementById('scimEnabled').checked;
            var autoActivate = document.getElementById('scimAutoActivate').checked;

            var btn = document.getElementById('scimSaveBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var result = await DAT_API.scim.saveConfig({
                    idpType: idpType,
                    defaultRole: defaultRole,
                    enabled: enabled,
                    autoActivate: autoActivate,
                });

                if (result && result.success) {
                    // If a token was returned (first creation), show the token modal
                    if (result.token) {
                        showScimTokenModal(result.token);
                    }
                    showNotification('SCIM configuration saved', 'success');
                    await loadScimConfig();
                } else {
                    showNotification(result.error?.message || result.error || 'Save failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
            }
        }

        async function rotateScimToken() {
            if (!confirm('Rotate SCIM token? The old token will stop working immediately. You will need to update your IdP configuration.')) return;

            var btn = document.getElementById('scimRotateBtn');
            if (btn) { btn.disabled = true; btn.textContent = 'Rotating...'; }

            try {
                var result = await DAT_API.scim.rotateToken();
                if (result && result.success && result.token) {
                    showScimTokenModal(result.token);
                    showNotification('SCIM token rotated. Update your IdP configuration.', 'success');
                } else {
                    showNotification(result.error?.message || result.error || 'Rotation failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Rotate Token'; }
            }
        }

        async function removeScimConfig() {
            if (!confirm('Remove SCIM configuration? All provisioned users will remain but automatic sync will stop.')) return;

            try {
                var result = await DAT_API.scim.removeConfig();
                if (result && result.success) {
                    showNotification('SCIM configuration removed', 'success');
                    // Reset form
                    document.getElementById('scimIdpType').value = 'generic';
                    document.getElementById('scimDefaultRole').value = 'member';
                    document.getElementById('scimEnabled').checked = true;
                    document.getElementById('scimAutoActivate').checked = true;
                    await loadScimConfig();
                } else {
                    showNotification(result.error || 'Remove failed', 'error');
                }
            } catch (err) {
                showNotification('Error: ' + err.message, 'error');
            }
        }

        function showScimTokenModal(token) {
            var modal = document.getElementById('scimTokenModal');
            var tokenInput = document.getElementById('scimTokenValue');
            if (modal && tokenInput) {
                tokenInput.value = token;
                modal.classList.add('active');
            }
        }

        function closeScimTokenModal() {
            var modal = document.getElementById('scimTokenModal');
            if (modal) modal.classList.remove('active');
        }

        function copyScimToken() {
            var input = document.getElementById('scimTokenValue');
            if (input && input.value) {
                navigator.clipboard.writeText(input.value).then(function() {
                    showNotification('SCIM token copied to clipboard', 'success');
                });
            }
        }

        function copyScimBaseUrl() {
            var input = document.getElementById('scimBaseUrl');
            if (input && input.value) {
                navigator.clipboard.writeText(input.value).then(function() {
                    showNotification('SCIM Base URL copied to clipboard', 'success');
                });
            }
        }

        // ====================================================================
        // DATA RETENTION
        // ====================================================================

        function initRetention() {
            // Retention data now lazy-loaded via switchGovTab('compliance')
        }

        async function loadRetentionData() {
            try {
                var [statsRes, configRes] = await Promise.allSettled([
                    DAT_API.retention.getStats(),
                    DAT_API.retention.getConfig(),
                ]);

                var statsLoaded = false;
                if (statsRes.status === 'fulfilled' && statsRes.value && statsRes.value.data) {
                    statsLoaded = true;
                    var stats = statsRes.value.data;
                    var sigEl = document.getElementById('retentionSignalCount');
                    var histEl = document.getElementById('retentionHistoryCount');
                    var eligEl = document.getElementById('retentionEligible');
                    var archEl = document.getElementById('retentionArchiveSize');
                    var lastEl = document.getElementById('retentionLastRun');

                    if (sigEl) sigEl.textContent = formatNumber(stats.signalCount || 0);
                    if (histEl) histEl.textContent = formatNumber(stats.historyCount || 0);
                    if (eligEl) eligEl.textContent = formatNumber((stats.eligibleSignals || 0) + (stats.eligibleHistory || 0));

                    if (archEl) {
                        if (stats.archiveStats && stats.archiveStats.totalSizeBytes > 0) {
                            archEl.textContent = formatBytes(stats.archiveStats.totalSizeBytes);
                        } else {
                            archEl.textContent = '0 B';
                        }
                    }

                    if (lastEl && stats.lastRun) {
                        var ago = formatTimeAgo(stats.lastRun.completedAt);
                        var status = stats.lastRun.errors && stats.lastRun.errors.length > 0 ? ' (errors)' : '';
                        var runText = 'Last run: ' + ago + status;
                        if (stats.lastRun.purgedSignals > 0 || stats.lastRun.purgedHistory > 0) {
                            runText += ' \u2014 purged ' + (stats.lastRun.purgedSignals + stats.lastRun.purgedHistory) + ' records';
                        }
                        // Preserve the SVG icon, update text only
                        var svgIcon = lastEl.querySelector('svg');
                        if (svgIcon) {
                            lastEl.childNodes.forEach(function(n) { if (n.nodeType === 3) lastEl.removeChild(n); });
                            lastEl.appendChild(document.createTextNode(runText));
                        } else {
                            lastEl.textContent = runText;
                        }
                    }
                }

                if (configRes.status === 'fulfilled' && configRes.value && configRes.value.data) {
                    var config = configRes.value.data;
                    var select = document.getElementById('retentionDaysSelect');
                    if (select) select.value = String(config.retentionDays || 90);
                }

                // Show error if both API calls failed (likely auth issue)
                if (statsRes.status === 'rejected' && configRes.status === 'rejected') {
                    var lastEl = document.getElementById('retentionLastRun');
                    if (lastEl) {
                        var svgIcon2 = lastEl.querySelector('svg');
                        if (svgIcon2) {
                            lastEl.childNodes.forEach(function(n) { if (n.nodeType === 3) lastEl.removeChild(n); });
                            lastEl.appendChild(document.createTextNode('Unable to load \u2014 admin auth required'));
                        } else {
                            lastEl.textContent = 'Unable to load \u2014 admin auth required';
                        }
                    }
                    console.error('Retention API failed:', statsRes.reason?.message || statsRes.reason);
                } else if (!statsLoaded && statsRes.status === 'rejected') {
                    console.error('Retention stats failed:', statsRes.reason?.message || statsRes.reason);
                }
            } catch (err) {
                console.error('Failed to load retention data:', err);
            }
        }

        async function saveRetentionConfig() {
            var select = document.getElementById('retentionDaysSelect');
            if (!select) return;
            var days = parseInt(select.value, 10);
            try {
                await DAT_API.retention.setConfig(days);
                showNotification('Retention period updated to ' + days + ' days', 'success');
            } catch (err) {
                showNotification('Failed to update retention config', 'error');
            }
        }

        async function triggerRetention() {
            var btn = document.getElementById('retentionTriggerBtn');
            if (btn) {
                btn.disabled = true;
                btn.textContent = 'Running...';
            }
            try {
                await DAT_API.retention.trigger();
                showNotification('Retention cycle started. Results will appear shortly.', 'success');
                // Refresh stats after a delay
                setTimeout(function() { loadRetentionData(); }, 5000);
            } catch (err) {
                if (err.message && err.message.includes('already running')) {
                    showNotification('Retention cycle is already running', 'info');
                } else {
                    showNotification('Failed to trigger retention cycle', 'error');
                }
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = 'Run Now';
                }
            }
        }

        function formatNumber(n) {
            if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
            if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
            return String(n);
        }

        function formatBytes(bytes) {
            if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
            if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
            if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
            return bytes + ' B';
        }

        function formatTimeAgo(isoStr) {
            if (!isoStr) return 'never';
            var diff = Date.now() - new Date(isoStr).getTime();
            var mins = Math.floor(diff / 60000);
            if (mins < 1) return 'just now';
            if (mins < 60) return mins + 'm ago';
            var hours = Math.floor(mins / 60);
            if (hours < 24) return hours + 'h ago';
            var days = Math.floor(hours / 24);
            return days + 'd ago';
        }

        // ====================================================================
        // DLP (Data Loss Prevention) Configuration
        // ====================================================================

        async function loadDlpPolicy() {
            try {
                var res = await DAT_API.dlp.get();
                if (res && res.success && res.data) {
                    var p = res.data;
                    var enabledEl = document.getElementById('dlpEnabled');
                    var modeEl = document.getElementById('dlpMode');
                    var allowlistEl = document.getElementById('dlpAllowlist');
                    var badge = document.getElementById('dlpStatusBadge');

                    if (enabledEl) enabledEl.checked = p.enabled;
                    if (modeEl) modeEl.value = p.mode || 'redact';
                    if (allowlistEl) allowlistEl.value = (p.allowlist || []).join('\n');

                    // Set category checkboxes
                    var cats = new Set(p.categories || []);
                    var boxes = document.querySelectorAll('#dlpCategoryCheckboxes input[type="checkbox"]');
                    boxes.forEach(function(cb) { cb.checked = cats.has(cb.value); });

                    // Update badge
                    if (badge) {
                        if (p.enabled) {
                            badge.textContent = p.mode === 'block' ? 'Blocking' : 'Redacting';
                            badge.style.background = p.mode === 'block' ? 'rgba(239,68,68,0.15)' : 'rgba(34,197,94,0.15)';
                            badge.style.color = p.mode === 'block' ? '#ef4444' : '#22c55e';
                        } else {
                            badge.textContent = 'Disabled';
                            badge.style.background = 'rgba(156,163,175,0.15)';
                            badge.style.color = '#9ca3af';
                        }
                    }
                    // Hide save button after load
                    var btn = document.getElementById('btnSaveDlp');
                    if (btn) btn.style.display = 'none';
                }
            } catch (err) {
                console.warn('Failed to load DLP policy:', err.message);
            }
        }

        function onDlpFormChange() {
            var btn = document.getElementById('btnSaveDlp');
            if (btn) btn.style.display = '';
        }

        async function saveDlpPolicy() {
            var btn = document.getElementById('btnSaveDlp');
            var status = document.getElementById('dlpSaveStatus');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var enabledEl = document.getElementById('dlpEnabled');
                var modeEl = document.getElementById('dlpMode');
                var allowlistEl = document.getElementById('dlpAllowlist');

                var categories = [];
                var boxes = document.querySelectorAll('#dlpCategoryCheckboxes input[type="checkbox"]');
                boxes.forEach(function(cb) { if (cb.checked) categories.push(cb.value); });

                var allowlist = (allowlistEl ? allowlistEl.value : '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);

                var config = {
                    enabled: enabledEl ? enabledEl.checked : true,
                    mode: modeEl ? modeEl.value : 'redact',
                    categories: categories,
                    allowlist: allowlist,
                };

                var res = await DAT_API.dlp.update(config);
                if (res && res.success) {
                    if (status) { status.textContent = 'Saved'; status.style.color = '#22c55e'; }
                    showNotification('DLP policy saved', 'success');
                    loadDlpPolicy(); // Refresh badge
                } else {
                    if (status) { status.textContent = res.error || 'Failed'; status.style.color = '#ef4444'; }
                }
            } catch (err) {
                if (status) { status.textContent = err.message; status.style.color = '#ef4444'; }
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
                setTimeout(function() { if (status) status.textContent = ''; }, 3000);
            }
        }

        async function resetDlpPolicy() {
            if (!confirm('Reset DLP policy to defaults? This will re-enable all default PII categories with redact mode.')) return;
            try {
                await DAT_API.dlp.remove();
                showNotification('DLP policy reset to defaults', 'success');
                loadDlpPolicy();
            } catch (err) {
                showNotification('Failed to reset: ' + err.message, 'error');
            }
        }

        function openDlpTest() {
            var panel = document.getElementById('dlpTestPanel');
            if (panel) panel.style.display = '';
        }

        function closeDlpTest() {
            var panel = document.getElementById('dlpTestPanel');
            if (panel) panel.style.display = 'none';
        }

        async function runDlpTest() {
            var input = document.getElementById('dlpTestInput');
            var resultDiv = document.getElementById('dlpTestResult');
            var outputPre = document.getElementById('dlpTestOutput');
            var findingsDiv = document.getElementById('dlpTestFindings');
            if (!input || !input.value.trim()) {
                showNotification('Enter some sample text to scan', 'info');
                return;
            }
            try {
                // Build current form policy for preview (test unsaved changes)
                var enabledEl = document.getElementById('dlpEnabled');
                var modeEl = document.getElementById('dlpMode');
                var allowlistEl = document.getElementById('dlpAllowlist');
                var categories = [];
                var boxes = document.querySelectorAll('#dlpCategoryCheckboxes input[type="checkbox"]');
                boxes.forEach(function(cb) { if (cb.checked) categories.push(cb.value); });
                var allowlist = (allowlistEl ? allowlistEl.value : '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
                var formPolicy = {
                    enabled: enabledEl ? enabledEl.checked : true,
                    mode: modeEl ? modeEl.value : 'redact',
                    categories: categories,
                    allowlist: allowlist,
                };
                var res = await DAT_API.dlp.test(input.value, formPolicy);
                if (res && res.success && res.data) {
                    if (resultDiv) resultDiv.style.display = '';
                    if (outputPre) outputPre.textContent = res.data.redactedText;
                    if (findingsDiv) {
                        if (res.data.findings.length === 0) {
                            findingsDiv.innerHTML = '<span style="color:#22c55e;">No PII detected</span>';
                        } else {
                            var cats = {};
                            res.data.findings.forEach(function(f) { cats[f.category] = (cats[f.category] || 0) + 1; });
                            var parts = Object.entries(cats).map(function(e) { return '<strong>' + e[0] + '</strong>: ' + e[1]; });
                            findingsDiv.innerHTML = (res.data.blocked ? '<span style="color:#ef4444;">BLOCKED</span> — ' : '') +
                                'Found ' + res.data.findings.length + ' PII match(es): ' + parts.join(', ');
                        }
                    }
                }
            } catch (err) {
                showNotification('Scan failed: ' + err.message, 'error');
            }
        }

        // ====================================================================
        // Cognitive Security (Prompt Injection Defense) Configuration
        // ====================================================================

        async function loadCognitivePolicy() {
            try {
                var res = await DAT_API.cognitiveSecurity.get();
                if (res && res.success && res.data) {
                    var p = res.data;
                    var enabledEl = document.getElementById('cognitiveEnabled');
                    var modeEl = document.getElementById('cognitiveMode');
                    var sensitivityEl = document.getElementById('cognitiveSensitivity');
                    var allowlistEl = document.getElementById('cognitiveAllowlist');
                    var badge = document.getElementById('cognitiveStatusBadge');

                    if (enabledEl) enabledEl.checked = p.enabled;
                    if (modeEl) modeEl.value = p.mode || 'sanitize';
                    if (sensitivityEl) sensitivityEl.value = p.sensitivity || 'medium';
                    if (allowlistEl) allowlistEl.value = (p.allowlist || []).join('\n');

                    // Set category checkboxes
                    var cats = new Set(p.categories || []);
                    var boxes = document.querySelectorAll('#cognitiveCategoryCheckboxes input[type="checkbox"]');
                    boxes.forEach(function(cb) { cb.checked = cats.has(cb.value); });

                    // Update badge
                    if (badge) {
                        if (p.enabled) {
                            var labels = { log: 'Logging', sanitize: 'Sanitizing', block: 'Blocking' };
                            badge.textContent = labels[p.mode] || 'Enabled';
                            if (p.mode === 'block') {
                                badge.style.background = 'rgba(239,68,68,0.15)';
                                badge.style.color = '#ef4444';
                            } else if (p.mode === 'log') {
                                badge.style.background = 'rgba(234,179,8,0.15)';
                                badge.style.color = '#eab308';
                            } else {
                                badge.style.background = 'rgba(6,182,212,0.15)';
                                badge.style.color = '#06b6d4';
                            }
                        } else {
                            badge.textContent = 'Disabled';
                            badge.style.background = 'rgba(156,163,175,0.15)';
                            badge.style.color = '#9ca3af';
                        }
                    }
                    // Hide save button after load
                    var btn = document.getElementById('btnSaveCognitive');
                    if (btn) btn.style.display = 'none';
                }
            } catch (err) {
                console.warn('Failed to load cognitive security policy:', err.message);
            }
        }

        function onCognitiveFormChange() {
            var btn = document.getElementById('btnSaveCognitive');
            if (btn) btn.style.display = '';
        }

        async function saveCognitivePolicy() {
            var btn = document.getElementById('btnSaveCognitive');
            var status = document.getElementById('cognitiveSaveStatus');
            if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }

            try {
                var enabledEl = document.getElementById('cognitiveEnabled');
                var modeEl = document.getElementById('cognitiveMode');
                var sensitivityEl = document.getElementById('cognitiveSensitivity');
                var allowlistEl = document.getElementById('cognitiveAllowlist');

                var categories = [];
                var boxes = document.querySelectorAll('#cognitiveCategoryCheckboxes input[type="checkbox"]');
                boxes.forEach(function(cb) { if (cb.checked) categories.push(cb.value); });

                var allowlist = (allowlistEl ? allowlistEl.value : '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);

                var config = {
                    enabled: enabledEl ? enabledEl.checked : true,
                    mode: modeEl ? modeEl.value : 'sanitize',
                    sensitivity: sensitivityEl ? sensitivityEl.value : 'medium',
                    categories: categories,
                    allowlist: allowlist,
                };

                var res = await DAT_API.cognitiveSecurity.update(config);
                if (res && res.success) {
                    if (status) { status.textContent = 'Saved'; status.style.color = '#22c55e'; }
                    showNotification('Cognitive security policy saved', 'success');
                    loadCognitivePolicy(); // Refresh badge
                } else {
                    if (status) { status.textContent = res.error || 'Failed'; status.style.color = '#ef4444'; }
                }
            } catch (err) {
                if (status) { status.textContent = err.message; status.style.color = '#ef4444'; }
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
                setTimeout(function() { if (status) status.textContent = ''; }, 3000);
            }
        }

        async function resetCognitivePolicy() {
            if (!confirm('Reset cognitive security policy to defaults? This will restore default categories (role_hijack, privilege_escalation, prompt_leak) with sanitize mode at medium sensitivity.')) return;
            try {
                await DAT_API.cognitiveSecurity.remove();
                showNotification('Cognitive security policy reset to defaults', 'success');
                loadCognitivePolicy();
            } catch (err) {
                showNotification('Failed to reset: ' + err.message, 'error');
            }
        }

        function openCognitiveTest() {
            var panel = document.getElementById('cognitiveTestPanel');
            if (panel) panel.style.display = '';
        }

        function closeCognitiveTest() {
            var panel = document.getElementById('cognitiveTestPanel');
            if (panel) panel.style.display = 'none';
        }

        async function runCognitiveTest() {
            var input = document.getElementById('cognitiveTestInput');
            var resultDiv = document.getElementById('cognitiveTestResult');
            var outputPre = document.getElementById('cognitiveTestOutput');
            var findingsDiv = document.getElementById('cognitiveTestFindings');
            if (!input || !input.value.trim()) {
                showNotification('Enter some sample text to scan', 'info');
                return;
            }
            try {
                // Build current form policy for preview (test unsaved changes)
                var enabledEl = document.getElementById('cognitiveEnabled');
                var modeEl = document.getElementById('cognitiveMode');
                var sensitivityEl = document.getElementById('cognitiveSensitivity');
                var allowlistEl = document.getElementById('cognitiveAllowlist');
                var categories = [];
                var boxes = document.querySelectorAll('#cognitiveCategoryCheckboxes input[type="checkbox"]');
                boxes.forEach(function(cb) { if (cb.checked) categories.push(cb.value); });
                var allowlist = (allowlistEl ? allowlistEl.value : '').split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
                var formPolicy = {
                    enabled: enabledEl ? enabledEl.checked : true,
                    mode: modeEl ? modeEl.value : 'sanitize',
                    sensitivity: sensitivityEl ? sensitivityEl.value : 'medium',
                    categories: categories,
                    allowlist: allowlist,
                };
                var res = await DAT_API.cognitiveSecurity.test(input.value, formPolicy);
                if (res && res.success && res.data) {
                    if (resultDiv) resultDiv.style.display = '';
                    if (outputPre) outputPre.textContent = res.data.sanitizedText;
                    if (findingsDiv) {
                        if (res.data.findings.length === 0) {
                            findingsDiv.innerHTML = '<span style="color:#22c55e;">No injection patterns detected</span>';
                        } else {
                            var cats = {};
                            res.data.findings.forEach(function(f) {
                                cats[f.category] = (cats[f.category] || 0) + 1;
                            });
                            var parts = Object.entries(cats).map(function(e) {
                                return '<strong>' + e[0] + '</strong>: ' + e[1];
                            });
                            var confidences = res.data.findings.map(function(f) { return f.confidence; });
                            var highest = confidences.includes('high') ? 'high' : confidences.includes('medium') ? 'medium' : 'low';
                            findingsDiv.innerHTML = (res.data.blocked ? '<span style="color:#ef4444;">BLOCKED</span> — ' : '') +
                                'Found ' + res.data.findings.length + ' injection pattern(s) [' + highest + ' confidence]: ' + parts.join(', ');
                        }
                    }
                }
            } catch (err) {
                showNotification('Scan failed: ' + err.message, 'error');
            }
        }

        // ============================================================================
        // LLM Token Budget — Cost Governance
        // ============================================================================

        async function loadBudgetConfig() {
            try {
                var results = await Promise.all([
                    DAT_API.tokenBudget.get(),
                    DAT_API.tokenBudget.getSpend().catch(function() { return { success: false }; }),
                    DAT_API.tokenBudget.getAlerts(10).catch(function() { return { success: false }; }),
                ]);
                var budgetRes = results[0];
                var spendRes = results[1];
                var alertsRes = results[2];

                if (budgetRes && budgetRes.success && budgetRes.data) {
                    var d = budgetRes.data;
                    var enabledEl = document.getElementById('budgetEnabled');
                    var agentDailyEl = document.getElementById('budgetAgentDaily');
                    var orgDailyEl = document.getElementById('budgetOrgDaily');
                    var orgMonthlyEl = document.getElementById('budgetOrgMonthly');
                    var hardLimitEl = document.getElementById('budgetHardLimit');

                    if (enabledEl) enabledEl.checked = d.enabled;
                    if (agentDailyEl) agentDailyEl.value = d.agentDailyLimit || 0;
                    if (orgDailyEl) orgDailyEl.value = d.orgDailyLimit || 0;
                    if (orgMonthlyEl) orgMonthlyEl.value = d.orgMonthlyLimit || 0;
                    if (hardLimitEl) hardLimitEl.checked = d.hardLimit;

                    // Set alert channel checkboxes
                    var channelBoxes = document.querySelectorAll('#budgetAlertChannels input[type="checkbox"]');
                    channelBoxes.forEach(function(cb) {
                        cb.checked = (d.alertChannels || []).includes(cb.value);
                    });

                    // Update status badge
                    var badge = document.getElementById('budgetStatusBadge');
                    if (badge) {
                        if (d.enabled) {
                            badge.textContent = d.hardLimit ? 'Hard Limit' : 'Alert Only';
                            badge.style.background = d.hardLimit ? 'rgba(239,68,68,0.15)' : 'rgba(234,179,8,0.15)';
                            badge.style.color = d.hardLimit ? '#f87171' : '#eab308';
                        } else {
                            badge.textContent = 'Disabled';
                            badge.style.background = 'rgba(107,114,128,0.15)';
                            badge.style.color = '#9ca3af';
                        }
                    }
                }

                // Populate spend stats
                if (spendRes && spendRes.success && spendRes.data) {
                    var s = spendRes.data;
                    var todayEl = document.getElementById('budgetSpendToday');
                    var monthEl = document.getElementById('budgetSpendMonth');
                    var callsEl = document.getElementById('budgetTotalCalls');
                    var lifetimeEl = document.getElementById('budgetSpendLifetime');
                    if (todayEl) todayEl.textContent = '$' + (s.todayCost || 0).toFixed(4);
                    if (monthEl) monthEl.textContent = '$' + (s.thisMonthCost || 0).toFixed(4);
                    if (callsEl) callsEl.textContent = (s.totalCalls || 0).toLocaleString();
                    if (lifetimeEl) lifetimeEl.textContent = '$' + (s.totalCost || 0).toFixed(4);
                }

                // Populate recent alerts
                var alertsPanel = document.getElementById('budgetAlertsPanel');
                var alertsList = document.getElementById('budgetAlertsList');
                if (alertsRes && alertsRes.success && alertsRes.data && alertsRes.data.length > 0) {
                    if (alertsPanel) alertsPanel.style.display = '';
                    if (alertsList) {
                        var html = alertsRes.data.map(function(a) {
                            var typeLabels = {
                                llm_agent_daily: 'Agent Daily',
                                llm_org_daily: 'Org Daily',
                                llm_org_monthly: 'Org Monthly',
                            };
                            var label = typeLabels[a.alertType] || a.alertType;
                            var time = a.timestamp ? new Date(a.timestamp).toLocaleString() : '';
                            return '<div style="padding:4px 0; border-bottom:1px solid rgba(255,255,255,0.06);">' +
                                '<span style="color:#eab308; font-weight:500;">' + label + '</span> — ' +
                                '$' + (a.currentCost || 0).toFixed(4) + ' / $' + (a.limit || 0).toFixed(4) +
                                '<span style="float:right; color:var(--color-text-secondary);">' + time + '</span></div>';
                        }).join('');
                        alertsList.innerHTML = html;
                    }
                } else {
                    if (alertsPanel) alertsPanel.style.display = 'none';
                }

                // Hide save button (no changes yet)
                var saveBtn = document.getElementById('btnSaveBudget');
                if (saveBtn) saveBtn.style.display = 'none';
            } catch (err) {
                console.error('Failed to load budget config:', err);
            }
        }

        function onBudgetFormChange() {
            var saveBtn = document.getElementById('btnSaveBudget');
            if (saveBtn) saveBtn.style.display = '';
        }

        async function saveBudgetConfig() {
            try {
                var enabledEl = document.getElementById('budgetEnabled');
                var agentDailyEl = document.getElementById('budgetAgentDaily');
                var orgDailyEl = document.getElementById('budgetOrgDaily');
                var orgMonthlyEl = document.getElementById('budgetOrgMonthly');
                var hardLimitEl = document.getElementById('budgetHardLimit');

                var channels = [];
                var channelBoxes = document.querySelectorAll('#budgetAlertChannels input[type="checkbox"]');
                channelBoxes.forEach(function(cb) { if (cb.checked) channels.push(cb.value); });

                var config = {
                    enabled: enabledEl ? enabledEl.checked : false,
                    agentDailyLimit: agentDailyEl ? parseFloat(agentDailyEl.value) || 0 : 0,
                    orgDailyLimit: orgDailyEl ? parseFloat(orgDailyEl.value) || 0 : 0,
                    orgMonthlyLimit: orgMonthlyEl ? parseFloat(orgMonthlyEl.value) || 0 : 0,
                    alertChannels: channels,
                    hardLimit: hardLimitEl ? hardLimitEl.checked : false,
                };

                var res = await DAT_API.tokenBudget.update(config);
                if (res && res.success) {
                    showNotification('LLM budget saved', 'success');
                    var statusEl = document.getElementById('budgetSaveStatus');
                    if (statusEl) {
                        statusEl.textContent = 'Saved';
                        statusEl.style.color = '#22c55e';
                        setTimeout(function() { statusEl.textContent = ''; }, 3000);
                    }
                    loadBudgetConfig(); // Refresh badge and stats
                } else {
                    showNotification('Failed to save: ' + ((res && res.error) || 'Unknown error'), 'error');
                }
            } catch (err) {
                showNotification('Failed to save budget: ' + err.message, 'error');
            }
        }

        async function resetBudgetConfig() {
            if (!confirm('Reset LLM budget to defaults? This will disable budget enforcement and clear all limits.')) return;
            try {
                await DAT_API.tokenBudget.remove();
                showNotification('LLM budget reset to defaults', 'success');
                loadBudgetConfig();
            } catch (err) {
                showNotification('Failed to reset: ' + err.message, 'error');
            }
        }

        // ====================================================================
        // SIWA (Sign In With Agent) — Wallet Connection
        // ====================================================================

        function initSiwaWallet() {
            loadWalletStatus();
        }

        async function loadWalletStatus() {
            var badge = document.getElementById('siwaStatusBadge');
            var linkedInfo = document.getElementById('siwaLinkedInfo');
            var connectBtn = document.getElementById('siwaConnectBtn');
            var connectHint = document.getElementById('siwaConnectHint');

            if (!badge) return;

            // Check if MetaMask is available
            if (typeof window.ethereum === 'undefined') {
                if (connectHint) connectHint.textContent = 'MetaMask not detected. Install MetaMask to use SIWA.';
                return;
            }

            // Try to get the currently connected account without prompting
            try {
                var accounts = await window.ethereum.request({ method: 'eth_accounts' });
                if (accounts && accounts.length > 0) {
                    var address = accounts[0];
                    // Check if this address is linked to an agent
                    var res = await DAT_API.siwa.status(address);
                    if (res && res.success && res.data && res.data.linked) {
                        badge.textContent = 'Connected';
                        badge.classList.add('connected');
                        if (linkedInfo) linkedInfo.style.display = '';
                        if (connectBtn) {
                            connectBtn.textContent = 'Reconnect Wallet';
                            connectBtn.classList.remove('btn-primary');
                            connectBtn.classList.add('btn-outline');
                        }
                        if (connectHint) connectHint.style.display = 'none';

                        // Populate linked info
                        var addrDisplay = document.getElementById('siwaAddressDisplay');
                        var etherscanLink = document.getElementById('siwaEtherscanLink');
                        var agentDidEl = document.getElementById('siwaAgentDid');
                        var verifiedAtEl = document.getElementById('siwaVerifiedAt');

                        if (addrDisplay) addrDisplay.textContent = address;
                        if (etherscanLink) etherscanLink.href = 'https://sepolia.etherscan.io/address/' + address;
                        if (agentDidEl) agentDidEl.textContent = res.data.agentDid;
                        if (verifiedAtEl && res.data.walletVerifiedAt) {
                            verifiedAtEl.textContent = new Date(res.data.walletVerifiedAt).toLocaleDateString();
                        }
                        return;
                    }
                }
            } catch (err) {
                // Silent — MetaMask may not have permissions yet
            }

            // Not connected
            badge.textContent = 'Not connected';
            badge.classList.remove('connected');
            if (linkedInfo) linkedInfo.style.display = 'none';
        }

        async function connectWallet() {
            // 1. Check if MetaMask is available
            if (typeof window.ethereum === 'undefined') {
                showNotification('MetaMask not detected. Please install MetaMask to use SIWA.', 'error');
                return;
            }

            try {
                // 2. Request accounts from MetaMask
                var accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
                if (!accounts || accounts.length === 0) {
                    showNotification('No account selected in MetaMask.', 'error');
                    return;
                }
                var address = accounts[0];

                // 3. Get challenge from backend
                var challengeRes = await DAT_API.siwa.challenge(address);
                if (!challengeRes || !challengeRes.success) {
                    showNotification('Failed to get challenge: ' + ((challengeRes && challengeRes.error) || 'Unknown error'), 'error');
                    return;
                }

                var message = challengeRes.data.message;

                // 4. Sign message with MetaMask
                var signature;
                try {
                    signature = await window.ethereum.request({
                        method: 'personal_sign',
                        params: [message, address],
                    });
                } catch (signErr) {
                    if (signErr.code === 4001) {
                        showNotification('Signature request was rejected.', 'warning');
                    } else {
                        showNotification('Failed to sign message: ' + signErr.message, 'error');
                    }
                    return;
                }

                // 5. Verify with backend
                var verifyRes = await DAT_API.siwa.verify({ address: address, signature: signature });
                if (!verifyRes || !verifyRes.success) {
                    showNotification('Verification failed: ' + ((verifyRes && verifyRes.error) || 'Unknown error'), 'error');
                    return;
                }

                // 6. Show success notification
                var data = verifyRes.data;
                if (data.isNewAgent) {
                    showNotification('SIWA agent registered! DID: ' + data.agentDid + '. Starting at trust 0 (STRICT sandbox).', 'success');
                } else {
                    showNotification('Wallet connected successfully! Agent: ' + data.agentDid, 'success');
                }

                // 7. Refresh wallet status
                loadWalletStatus();
            } catch (err) {
                showNotification('Wallet connection failed: ' + err.message, 'error');
            }
        }

        // ====================================================================
        // AutoTune — Karpathy-inspired parameter optimization
        // ====================================================================

        var _autotuneRefreshTimer = null;
        var _autotuneFeatureMap = {
            anomaly_tuner: { card: 'autotuneCardAnomaly', status: 'autotuneStatusAnomaly', toggle: 'autotuneEnabledAnomaly', lastRun: 'autotuneLastRunAnomaly', improvement: 'autotuneImprovementAnomaly', overrides: 'autotuneOverridesAnomaly', interval: 'autotuneIntervalAnomaly' },
            trust_params: { card: 'autotuneCardTrust', status: 'autotuneStatusTrust', toggle: 'autotuneEnabledTrust', lastRun: 'autotuneLastRunTrust', improvement: 'autotuneImprovementTrust', overrides: 'autotuneOverridesTrust', interval: 'autotuneIntervalTrust' },
            skill_optimizer: { card: 'autotuneCardSkill', status: 'autotuneStatusSkill', toggle: 'autotuneEnabledSkill', lastRun: 'autotuneLastRunSkill', improvement: 'autotuneImprovementSkill', overrides: 'autotuneOverridesSkill', interval: 'autotuneIntervalSkill' },
            gov_calibrator: { card: 'autotuneCardGov', status: 'autotuneStatusGov', toggle: 'autotuneEnabledGov', lastRun: 'autotuneLastRunGov', improvement: 'autotuneImprovementGov', overrides: 'autotuneOverridesGov', interval: 'autotuneIntervalGov' }
        };

        async function loadAutoTuneStatus() {
            try {
                var res = await DAT_API.autotune.getFeatures();
                if (!res || !res.success) return;
                var features = res.data || res.features || [];
                if (Array.isArray(features)) {
                    features.forEach(function(f) { renderAutotuneFeature(f); });
                }
            } catch (err) {
                console.error('Failed to load autotune status:', err);
            }
            // Auto-refresh every 30s while on autotune tab
            clearInterval(_autotuneRefreshTimer);
            _autotuneRefreshTimer = setInterval(function() {
                var panel = document.getElementById('gov-tab-autotune');
                if (panel && panel.classList.contains('active')) {
                    loadAutoTuneStatus();
                } else {
                    clearInterval(_autotuneRefreshTimer);
                }
            }, 30000);
        }

        function renderAutotuneFeature(f) {
            var ids = _autotuneFeatureMap[f.featureId];
            if (!ids) return;

            // Status badge
            var statusEl = document.getElementById(ids.status);
            if (statusEl) {
                var status = f.lastRunStatus || 'idle';
                statusEl.textContent = status;
                statusEl.className = 'autotune-status-badge ' + status;
            }

            // Toggle
            var toggleEl = document.getElementById(ids.toggle);
            if (toggleEl) toggleEl.checked = !!f.enabled;

            // Last run
            var lastRunEl = document.getElementById(ids.lastRun);
            if (lastRunEl) {
                lastRunEl.textContent = f.lastRunAt ? formatRelativeTime(new Date(f.lastRunAt)) : 'Never';
            }

            // Improvement (from last experiment)
            var improvEl = document.getElementById(ids.improvement);
            if (improvEl) {
                if (f.lastImprovementPct !== undefined && f.lastImprovementPct !== null) {
                    var pct = parseFloat(f.lastImprovementPct);
                    improvEl.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
                    improvEl.style.color = pct >= 0 ? '#22c55e' : '#f87171';
                } else {
                    improvEl.textContent = '—';
                    improvEl.style.color = '';
                }
            }

            // Active overrides
            var overridesEl = document.getElementById(ids.overrides);
            if (overridesEl) {
                overridesEl.textContent = f.activeOverrideCount !== undefined ? f.activeOverrideCount : '0';
            }

            // Interval
            var intervalEl = document.getElementById(ids.interval);
            if (intervalEl && f.interval) {
                var hrs = Math.floor(f.interval / 3600);
                var mins = Math.floor((f.interval % 3600) / 60);
                intervalEl.textContent = hrs > 0 ? hrs + 'h' : mins + 'm';
            }
        }

        function formatRelativeTime(date) {
            var now = new Date();
            var diffMs = now - date;
            var diffMin = Math.floor(diffMs / 60000);
            if (diffMin < 1) return 'Just now';
            if (diffMin < 60) return diffMin + 'm ago';
            var diffHr = Math.floor(diffMin / 60);
            if (diffHr < 24) return diffHr + 'h ago';
            var diffDay = Math.floor(diffHr / 24);
            return diffDay + 'd ago';
        }

        async function toggleAutotuneFeature(featureId, enabled) {
            try {
                var res = await DAT_API.autotune.updateFeature(featureId, { enabled: enabled });
                if (res && res.success) {
                    showNotification('AutoTune ' + featureId.replace('_', ' ') + (enabled ? ' enabled' : ' disabled'), 'success');
                } else {
                    showNotification('Failed to update feature: ' + ((res && res.error) || 'Unknown error'), 'error');
                    // Revert toggle
                    var ids = _autotuneFeatureMap[featureId];
                    if (ids) {
                        var toggle = document.getElementById(ids.toggle);
                        if (toggle) toggle.checked = !enabled;
                    }
                }
            } catch (err) {
                showNotification('Failed to update feature: ' + err.message, 'error');
                var ids2 = _autotuneFeatureMap[featureId];
                if (ids2) {
                    var toggle2 = document.getElementById(ids2.toggle);
                    if (toggle2) toggle2.checked = !enabled;
                }
            }
        }

        async function runAutotuneExperiment(featureId) {
            var ids = _autotuneFeatureMap[featureId];
            if (!ids) return;

            // Set status to running immediately
            var statusEl = document.getElementById(ids.status);
            if (statusEl) { statusEl.textContent = 'running'; statusEl.className = 'autotune-status-badge running'; }

            try {
                var res = await DAT_API.autotune.runExperiment(featureId);
                if (res && res.success) {
                    showNotification('Experiment started for ' + featureId.replace('_', ' '), 'success');
                    // Refresh after short delay
                    setTimeout(loadAutoTuneStatus, 2000);
                } else {
                    showNotification('Failed to start experiment: ' + ((res && res.error) || 'Unknown error'), 'error');
                    if (statusEl) { statusEl.textContent = 'idle'; statusEl.className = 'autotune-status-badge idle'; }
                }
            } catch (err) {
                showNotification('Failed to start experiment: ' + err.message, 'error');
                if (statusEl) { statusEl.textContent = 'idle'; statusEl.className = 'autotune-status-badge idle'; }
            }
        }

        var _autotuneHistoryFeature = null;

        async function viewAutotuneHistory(featureId) {
            _autotuneHistoryFeature = featureId;
            var modal = document.getElementById('autotuneHistoryModal');
            if (!modal) return;
            modal.classList.add('active');

            var title = document.getElementById('autotuneHistoryTitle');
            if (title) title.textContent = 'Experiment History — ' + featureId.replace(/_/g, ' ').replace(/\b\w/g, function(c) { return c.toUpperCase(); });

            var loading = document.getElementById('autotuneHistoryLoading');
            var table = document.getElementById('autotuneHistoryTable');
            var empty = document.getElementById('autotuneHistoryEmpty');
            var tbody = document.getElementById('autotuneHistoryBody');

            if (loading) loading.style.display = '';
            if (table) table.style.display = 'none';
            if (empty) empty.style.display = 'none';
            if (tbody) tbody.innerHTML = '';

            try {
                var res = await DAT_API.autotune.getExperiments({ featureId: featureId, limit: 20 });
                if (loading) loading.style.display = 'none';

                var experiments = (res && res.data) || (res && res.experiments) || [];
                if (!experiments.length) {
                    if (empty) empty.style.display = '';
                    return;
                }

                if (table) table.style.display = '';
                experiments.forEach(function(exp) {
                    var tr = document.createElement('tr');
                    var dateStr = exp.createdAt ? new Date(exp.createdAt).toLocaleDateString() + ' ' + new Date(exp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
                    var stepCount = exp.steps ? exp.steps.length : (exp.stepCount || 0);
                    var accepted = exp.steps ? exp.steps.filter(function(s) { return s.accepted; }).length : (exp.acceptedCount || 0);
                    var impPct = exp.improvementPct !== null && exp.improvementPct !== undefined ? parseFloat(exp.improvementPct).toFixed(2) + '%' : '—';
                    var impColor = parseFloat(exp.improvementPct) >= 0 ? '#22c55e' : '#f87171';
                    var statusClass = exp.status || 'pending';

                    var actionsHtml = '';
                    if (exp.status === 'proposed') {
                        actionsHtml = '<button class="btn btn-sm" style="background:#22c55e;color:#fff;padding:2px 8px;font-size:11px;border:none;border-radius:4px;cursor:pointer;margin-right:4px;" onclick="approveAutotuneExperiment(\'' + exp.id + '\')">Approve</button>' +
                                      '<button class="btn btn-sm" style="background:#f87171;color:#fff;padding:2px 8px;font-size:11px;border:none;border-radius:4px;cursor:pointer;" onclick="rejectAutotuneExperiment(\'' + exp.id + '\')">Reject</button>';
                    } else if (exp.status === 'approved') {
                        actionsHtml = '<button class="btn btn-sm" style="background:#f59e0b;color:#fff;padding:2px 8px;font-size:11px;border:none;border-radius:4px;cursor:pointer;" onclick="rollbackAutotuneExperiment(\'' + exp.id + '\')">Rollback</button>';
                    } else {
                        actionsHtml = '<span style="color:var(--color-text-tertiary);font-size:11px;">—</span>';
                    }

                    tr.innerHTML = '<td>' + dateStr + '</td>' +
                        '<td>' + stepCount + '</td>' +
                        '<td>' + accepted + '/' + stepCount + '</td>' +
                        '<td style="color:' + (exp.improvementPct !== null ? impColor : '') + ';">' + impPct + '</td>' +
                        '<td><span class="autotune-status-badge ' + statusClass + '">' + statusClass + '</span></td>' +
                        '<td>' + actionsHtml + '</td>';
                    if (tbody) tbody.appendChild(tr);
                });
            } catch (err) {
                if (loading) loading.style.display = 'none';
                if (empty) { empty.style.display = ''; empty.textContent = 'Failed to load experiments: ' + err.message; }
            }
        }

        function closeAutotuneHistory() {
            var modal = document.getElementById('autotuneHistoryModal');
            if (modal) modal.classList.remove('active');
        }

        async function approveAutotuneExperiment(experimentId) {
            try {
                var res = await DAT_API.autotune.approveExperiment(experimentId);
                if (res && res.success) {
                    showNotification('Experiment approved and changes applied', 'success');
                    if (_autotuneHistoryFeature) viewAutotuneHistory(_autotuneHistoryFeature);
                    loadAutoTuneStatus();
                } else {
                    showNotification('Failed to approve: ' + ((res && res.error) || 'Unknown error'), 'error');
                }
            } catch (err) {
                showNotification('Failed to approve: ' + err.message, 'error');
            }
        }

        async function rejectAutotuneExperiment(experimentId) {
            try {
                var res = await DAT_API.autotune.rejectExperiment(experimentId);
                if (res && res.success) {
                    showNotification('Experiment rejected and changes reverted', 'success');
                    if (_autotuneHistoryFeature) viewAutotuneHistory(_autotuneHistoryFeature);
                    loadAutoTuneStatus();
                } else {
                    showNotification('Failed to reject: ' + ((res && res.error) || 'Unknown error'), 'error');
                }
            } catch (err) {
                showNotification('Failed to reject: ' + err.message, 'error');
            }
        }

        async function rollbackAutotuneExperiment(experimentId) {
            if (!confirm('Are you sure you want to rollback this experiment? All overrides will be reverted.')) return;
            try {
                var res = await DAT_API.autotune.rollbackExperiment(experimentId);
                if (res && res.success) {
                    showNotification('Experiment rolled back successfully', 'success');
                    if (_autotuneHistoryFeature) viewAutotuneHistory(_autotuneHistoryFeature);
                    loadAutoTuneStatus();
                } else {
                    showNotification('Failed to rollback: ' + ((res && res.error) || 'Unknown error'), 'error');
                }
            } catch (err) {
                showNotification('Failed to rollback: ' + err.message, 'error');
            }
        }

        async function clearAutotuneOverrides(featureId) {
            if (!confirm('Are you sure you want to clear all overrides for ' + featureId.replace(/_/g, ' ') + '? This will revert to default parameters.')) return;
            try {
                var res = await DAT_API.autotune.clearOverrides(featureId);
                if (res && res.success) {
                    showNotification('Overrides cleared for ' + featureId.replace(/_/g, ' '), 'success');
                    loadAutoTuneStatus();
                } else {
                    showNotification('Failed to clear overrides: ' + ((res && res.error) || 'Unknown error'), 'error');
                }
            } catch (err) {
                showNotification('Failed to clear overrides: ' + err.message, 'error');
            }
        }
