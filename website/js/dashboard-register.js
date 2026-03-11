        let currentStep = 1;
        const totalSteps = 4;

        function updateSteps() {
            document.querySelectorAll('.step').forEach((step, index) => {
                step.classList.remove('active', 'completed');
                if (index + 1 === currentStep) {
                    step.classList.add('active');
                } else if (index + 1 < currentStep) {
                    step.classList.add('completed');
                }
            });

            // Update connector fills
            document.querySelectorAll('.step-connector-fill').forEach((fill, index) => {
                fill.style.width = (index + 1 < currentStep) ? '100%' : '0%';
            });

            document.querySelectorAll('.form-step').forEach((step, index) => {
                step.classList.remove('active');
                if (index + 1 === currentStep) {
                    step.classList.add('active');
                }
            });

            document.getElementById('prevBtn').style.display = currentStep > 1 ? 'block' : 'none';
            document.getElementById('nextBtn').style.display = currentStep < totalSteps ? 'block' : 'none';
            document.getElementById('submitBtn').style.display = currentStep === totalSteps ? 'block' : 'none';

            if (currentStep === totalSteps) {
                updateReview();
            }
        }

        function nextStep() {
            if (currentStep < totalSteps) {
                if (validateStep(currentStep)) {
                    currentStep++;
                    updateSteps();
                }
            }
        }

        function prevStep() {
            if (currentStep > 1) {
                currentStep--;
                updateSteps();
            }
        }

        function validateStep(step) {
            const formStep = document.querySelector(`.form-step[data-step="${step}"]`);
            const requiredInputs = formStep.querySelectorAll('[required]');
            let valid = true;

            requiredInputs.forEach(input => {
                if (!input.value.trim()) {
                    input.style.borderColor = 'var(--color-error)';
                    valid = false;
                } else {
                    input.style.borderColor = '';
                }
            });

            if (!valid) {
                showNotification('Please fill in all required fields', 'error');
            }

            return valid;
        }

        function updateReview() {
            document.getElementById('reviewName').textContent = document.getElementById('agentName').value || '-';
            document.getElementById('reviewVersion').textContent = document.getElementById('agentVersion').value || '-';
            document.getElementById('reviewDescription').textContent = document.getElementById('agentDescription').value || 'No description provided';

            const protocolsValue = document.getElementById('protocolsHidden').value;
            const protocols = protocolsValue ? protocolsValue.split(',').filter(p => p) : [];
            document.getElementById('reviewProtocols').textContent = protocols.length > 0 ? protocols.join(', ') : 'None selected';

            const actionsValue = document.getElementById('actionsHidden').value;
            const actionsData = actionsValue ? JSON.parse(actionsValue) : [];
            const actionNames = actionsData.map(a => a.name);
            document.getElementById('reviewActions').textContent = actionNames.length > 0 ? actionNames.join(', ') : 'None selected';

            const dataAccessValue = document.getElementById('dataAccessHidden').value;
            const dataAccessData = dataAccessValue ? JSON.parse(dataAccessValue) : [];
            const dataAccessNames = dataAccessData.map(d => d.name);
            document.getElementById('reviewDataAccess').textContent = dataAccessNames.length > 0 ? dataAccessNames.join(', ') : 'None selected';

            document.getElementById('reviewEndpoint').textContent = document.getElementById('primaryEndpoint').value || '-';
        }

        function addAction() {
            const container = document.getElementById('actionsContainer');
            const newAction = document.createElement('div');
            newAction.className = 'action-item';
            newAction.innerHTML = `
                <input type="text" name="actionName" placeholder="Action name">
                <select name="actionRisk">
                    <option value="low">Low Risk</option>
                    <option value="medium">Medium Risk</option>
                    <option value="high">High Risk</option>
                    <option value="critical">Critical Risk</option>
                </select>
                <button type="button" class="btn-icon remove-action">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16">
                        <line x1="18" y1="6" x2="6" y2="18"/>
                        <line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                </button>
            `;
            container.appendChild(newAction);
        }

        function removeAction(btn) {
            const container = document.getElementById('actionsContainer');
            if (container.children.length > 1) {
                btn.closest('.action-item').remove();
            }
        }

        // Protocol Selector Functions
        function toggleProtocolDropdown() {
            const dropdown = document.getElementById('protocolDropdown');
            dropdown.classList.toggle('show');
            if (dropdown.classList.contains('show')) {
                document.getElementById('protocolSearch').focus();
            }
        }

        function toggleProtocol(element) {
            const value = element.dataset.value;
            const isSelected = element.classList.contains('selected');

            if (isSelected) {
                // Remove protocol
                element.classList.remove('selected');
                removeProtocolTag(value);
            } else {
                // Add protocol
                element.classList.add('selected');
                addProtocolTag(value, element.querySelector('.protocol-name').textContent);
            }

            updateProtocolsHidden();
        }

        function addProtocolTag(value, name) {
            const container = document.getElementById('selectedProtocols');
            const input = document.getElementById('protocolInput');

            // Check if tag already exists
            if (container.querySelector(`[data-value="${value}"]`)) return;

            const tag = document.createElement('span');
            tag.className = 'protocol-tag';
            tag.dataset.value = value;
            tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-protocol-btn">&times;</button>`;

            container.insertBefore(tag, input);
        }

        function removeProtocol(button) {
            const tag = button.closest('.protocol-tag');
            const value = tag.dataset.value;

            // Remove the tag
            tag.remove();

            // Unselect in dropdown
            const option = document.querySelector(`.protocol-option[data-value="${value}"]`);
            if (option) {
                option.classList.remove('selected');
            }

            updateProtocolsHidden();
        }

        function removeProtocolTag(value) {
            const tag = document.querySelector(`.protocol-tag[data-value="${value}"]`);
            if (tag) {
                tag.remove();
            }
        }

        function updateProtocolsHidden() {
            const tags = document.querySelectorAll('.protocol-tag');
            const values = Array.from(tags).map(tag => tag.dataset.value);
            document.getElementById('protocolsHidden').value = values.join(',');
        }

        function filterProtocols() {
            const search = document.getElementById('protocolSearch').value.toLowerCase();
            const options = document.querySelectorAll('.protocol-option');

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

        function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        // Close dropdown when clicking outside
        document.addEventListener('click', function(e) {
            const protocolSelector = document.querySelector('.protocol-selector');
            const protocolDropdown = document.getElementById('protocolDropdown');
            if (protocolSelector && !protocolSelector.contains(e.target)) {
                protocolDropdown.classList.remove('show');
            }

            const actionSelector = document.querySelector('.action-selector');
            const actionDropdown = document.getElementById('actionDropdown');
            if (actionSelector && !actionSelector.contains(e.target)) {
                actionDropdown.classList.remove('show');
            }

            const dataAccessSelector = document.querySelector('.data-access-selector');
            const dataAccessDropdown = document.getElementById('dataAccessDropdown');
            if (dataAccessSelector && !dataAccessSelector.contains(e.target)) {
                dataAccessDropdown.classList.remove('show');
            }
        });

        // Action Selector Functions
        function toggleActionDropdown() {
            const dropdown = document.getElementById('actionDropdown');
            dropdown.classList.toggle('show');
            if (dropdown.classList.contains('show')) {
                document.getElementById('actionSearch').focus();
            }
        }

        function toggleAction(element) {
            const value = element.dataset.value;
            const risk = element.dataset.risk;
            const isSelected = element.classList.contains('selected');

            if (isSelected) {
                // Remove action
                element.classList.remove('selected');
                removeActionTag(value);
            } else {
                // Add action
                element.classList.add('selected');
                addActionTag(value, element.querySelector('.action-name').textContent, risk);
            }

            updateActionsHidden();
        }

        function addActionTag(value, name, risk) {
            const container = document.getElementById('selectedActions');
            const input = document.getElementById('actionInput');

            // Check if tag already exists
            if (container.querySelector(`[data-value="${value}"]`)) return;

            const tag = document.createElement('span');
            tag.className = `action-tag ${risk}`;
            tag.dataset.value = value;
            tag.dataset.risk = risk;
            tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-action-btn">&times;</button>`;

            container.insertBefore(tag, input);
        }

        function removeActionByButton(button) {
            const tag = button.closest('.action-tag');
            const value = tag.dataset.value;

            // Remove the tag
            tag.remove();

            // Unselect in dropdown
            const option = document.querySelector(`.action-option[data-value="${value}"]`);
            if (option) {
                option.classList.remove('selected');
            }

            updateActionsHidden();
        }

        function removeActionTag(value) {
            const tag = document.querySelector(`.action-tag[data-value="${value}"]`);
            if (tag) {
                tag.remove();
            }
        }

        function updateActionsHidden() {
            const tags = document.querySelectorAll('.action-tag');
            const actionsData = Array.from(tags).map(tag => ({
                name: tag.dataset.value,
                risk: tag.dataset.risk
            }));
            document.getElementById('actionsHidden').value = JSON.stringify(actionsData);
        }

        function filterActions() {
            const search = document.getElementById('actionSearch').value.toLowerCase();
            const options = document.querySelectorAll('.action-option');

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

        // Data Access Selector Functions
        function toggleDataAccessDropdown() {
            const dropdown = document.getElementById('dataAccessDropdown');
            dropdown.classList.toggle('show');
            if (dropdown.classList.contains('show')) {
                document.getElementById('dataAccessSearch').focus();
            }
        }

        function toggleDataAccess(element) {
            const value = element.dataset.value;
            const sensitivity = element.dataset.sensitivity;
            const isSelected = element.classList.contains('selected');

            if (isSelected) {
                element.classList.remove('selected');
                removeDataAccessTag(value);
            } else {
                element.classList.add('selected');
                addDataAccessTag(value, element.querySelector('.data-access-name').textContent, sensitivity);
            }

            updateDataAccessHidden();
        }

        function addDataAccessTag(value, name, sensitivity) {
            const container = document.getElementById('selectedDataAccess');
            const input = document.getElementById('dataAccessInput');

            if (container.querySelector(`[data-value="${value}"]`)) return;

            const tag = document.createElement('span');
            tag.className = `data-access-tag ${sensitivity}`;
            tag.dataset.value = value;
            tag.dataset.sensitivity = sensitivity;
            tag.innerHTML = `${escapeHtml(name)}<button type="button" class="remove-data-access-btn">&times;</button>`;

            container.insertBefore(tag, input);
        }

        function removeDataAccessByButton(button) {
            const tag = button.closest('.data-access-tag');
            const value = tag.dataset.value;

            tag.remove();

            const option = document.querySelector(`.data-access-option[data-value="${value}"]`);
            if (option) {
                option.classList.remove('selected');
            }

            updateDataAccessHidden();
        }

        function removeDataAccessTag(value) {
            const tag = document.querySelector(`.data-access-tag[data-value="${value}"]`);
            if (tag) {
                tag.remove();
            }
        }

        function updateDataAccessHidden() {
            const tags = document.querySelectorAll('.data-access-tag');
            const dataAccessData = Array.from(tags).map(tag => ({
                name: tag.dataset.value,
                sensitivity: tag.dataset.sensitivity
            }));
            document.getElementById('dataAccessHidden').value = JSON.stringify(dataAccessData);
        }

        function filterDataAccess() {
            const search = document.getElementById('dataAccessSearch').value.toLowerCase();
            const options = document.querySelectorAll('.data-access-option');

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

        // Form submission
        document.getElementById('registerForm').addEventListener('submit', async (e) => {
            e.preventDefault();

            if (!document.getElementById('acceptTerms').checked) {
                showNotification('Please accept the terms to continue', 'error');
                return;
            }

            const submitBtn = document.getElementById('submitBtn');
            submitBtn.disabled = true;
            submitBtn.textContent = 'Registering...';

            try {
                let org = JSON.parse(localStorage.getItem('dat_org') || '{}');

                // If no organization exists, create one first
                if (!org.did && window.DAT_API) {
                    DAT_API.init();
                    try {
                        console.log('No organization found, creating one...');
                        const orgResponse = await DAT_API.organizations.register({
                            name: 'My Organization',
                            domain: window.location.hostname || 'localhost',
                            contactEmail: 'admin@example.com'
                        });

                        if (orgResponse.success && orgResponse.data) {
                            org = {
                                did: orgResponse.data.organization.did,
                                name: orgResponse.data.organization.name,
                                apiKey: orgResponse.data.apiKey
                            };
                            localStorage.setItem('dat_org', JSON.stringify(org));
                            console.log('Created organization:', org.did);

                            // Update API auth with new key
                            DAT_API.authToken = org.apiKey;
                            localStorage.setItem('dat_auth_token', org.apiKey);
                        }
                    } catch (orgError) {
                        console.error('Failed to create organization:', orgError);
                        throw new Error('Please set up an organization first. Go to Settings to create one.');
                    }
                }

                if (!org.did) {
                    throw new Error('No organization found. Please set up an organization first.');
                }

                // Collect form data
                const protocolsValue = document.getElementById('protocolsHidden').value;
                const protocols = protocolsValue ? protocolsValue.split(',').filter(p => p) : [];

                // Get actions from the new selector
                const actionsValue = document.getElementById('actionsHidden').value;
                const actionsData = actionsValue ? JSON.parse(actionsValue) : [];
                const actions = actionsData.map(a => ({
                    name: a.name,
                    description: '',
                    riskLevel: a.risk || 'low',
                }));

                // Get data access from the new selector
                const dataAccessValue = document.getElementById('dataAccessHidden').value;
                const dataAccessData = dataAccessValue ? JSON.parse(dataAccessValue) : [];
                const dataAccess = dataAccessData.map(d => ({
                    name: d.name,
                    sensitivityLevel: d.sensitivity || 'low'
                }));

                const agentData = {
                    name: document.getElementById('agentName').value,
                    description: document.getElementById('agentDescription').value,
                    version: document.getElementById('agentVersion').value,
                    providerOrgDid: org.did,
                    capabilities: {
                        protocols,
                        actions,
                        dataAccess,
                        externalServices: [],
                    },
                    endpoints: {
                        primary: document.getElementById('primaryEndpoint').value,
                        healthCheck: document.getElementById('healthEndpoint').value || undefined,
                        webhook: document.getElementById('webhookEndpoint').value || undefined,
                    },
                    compliance: {
                        gdpr: document.getElementById('gdpr').checked,
                        ccpa: document.getElementById('ccpa').checked,
                        euAiAct: document.getElementById('euAiActRisk').value ? {
                            riskCategory: document.getElementById('euAiActRisk').value,
                            transparencyCompliant: true,
                        } : undefined,
                    },
                };

                // Log data being sent for debugging
                console.log('Registering agent with data:', JSON.stringify(agentData, null, 2));

                // Call API
                if (window.DAT_API) {
                    DAT_API.init();
                    const response = await DAT_API.agents.register(agentData);

                    if (response.success) {
                        // Save to localStorage for offline access
                        const agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
                        agents.push({
                            ...agentData,
                            did: response.data.agentDid,
                            verificationStatus: 'pending',
                            createdAt: new Date().toISOString(),
                        });
                        localStorage.setItem('dat_agents', JSON.stringify(agents));

                        // Show success with API key
                        await showAlertModal({
                            title: 'Agent Registered',
                            message: '<div style="margin-bottom:0.75rem;color:#f59e0b;font-weight:500;">Save your API key now — it won\'t be shown again!</div>' +
                                '<div style="margin-bottom:0.5rem;font-size:0.8125rem;color:var(--color-text-tertiary);">Agent DID</div>' +
                                '<div style="padding:0.625rem;background:var(--color-bg);border-radius:8px;font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;word-break:break-all;user-select:all;">' + response.data.agentDid + '</div>' +
                                '<div style="margin-top:0.75rem;margin-bottom:0.5rem;font-size:0.8125rem;color:var(--color-text-tertiary);">API Key</div>' +
                                '<div style="padding:0.625rem;background:var(--color-bg);border-radius:8px;font-family:\'JetBrains Mono\',monospace;font-size:0.8125rem;word-break:break-all;user-select:all;">' + response.data.apiKey + '</div>',
                            type: 'warning'
                        });

                        window.location.href = 'dashboard-agents.html';
                    } else {
                        throw new Error(response.error?.message || 'Registration failed');
                    }
                } else {
                    // Fallback - save locally
                    const agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');
                    const newAgent = {
                        ...agentData,
                        did: `did:dat:testnet:agent_${Date.now()}`,
                        verificationStatus: 'pending',
                        createdAt: new Date().toISOString(),
                    };
                    agents.push(newAgent);
                    localStorage.setItem('dat_agents', JSON.stringify(agents));

                    showNotification('Agent registered locally (backend unavailable)', 'warning');
                    setTimeout(() => {
                        window.location.href = 'dashboard-agents.html';
                    }, 1500);
                }
            } catch (error) {
                console.error('Registration error:', error);
                // Show the error message - validation errors will be multi-line
                const errorMsg = error.message || 'Failed to register agent';
                if (errorMsg.includes('\n')) {
                    // Multi-line error - show in modal for better visibility
                    showAlertModal({ title: 'Registration Error', message: errorMsg.replace(/\n/g, '<br>'), type: 'error' });
                } else {
                    showNotification(errorMsg, 'error');
                }
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Register Agent';
            }
        });

        // Event delegation for inline handler migration
        // Protocol dropdown
        var protocolInput = document.getElementById('protocolInput');
        if (protocolInput) protocolInput.addEventListener('click', toggleProtocolDropdown);

        var protocolSearch = document.getElementById('protocolSearch');
        if (protocolSearch) protocolSearch.addEventListener('input', filterProtocols);

        var protocolList = document.getElementById('protocolList');
        if (protocolList) {
            protocolList.addEventListener('click', function(e) {
                var option = e.target.closest('.protocol-option');
                if (option) toggleProtocol(option);
            });
        }

        var selectedProtocols = document.getElementById('selectedProtocols');
        if (selectedProtocols) {
            selectedProtocols.addEventListener('click', function(e) {
                var btn = e.target.closest('.remove-protocol-btn') || e.target.closest('button');
                if (btn && btn.closest('.protocol-tag')) removeProtocol(btn);
            });
        }

        // Action dropdown
        var actionInput = document.getElementById('actionInput');
        if (actionInput) actionInput.addEventListener('click', toggleActionDropdown);

        var actionSearch = document.getElementById('actionSearch');
        if (actionSearch) actionSearch.addEventListener('input', filterActions);

        var actionList = document.getElementById('actionList');
        if (actionList) {
            actionList.addEventListener('click', function(e) {
                var option = e.target.closest('.action-option');
                if (option) toggleAction(option);
            });
        }

        var selectedActions = document.getElementById('selectedActions');
        if (selectedActions) {
            selectedActions.addEventListener('click', function(e) {
                var btn = e.target.closest('.remove-action-btn') || e.target.closest('button');
                if (btn && btn.closest('.action-tag')) removeActionByButton(btn);
            });
        }

        // Data access dropdown
        var dataAccessInput = document.getElementById('dataAccessInput');
        if (dataAccessInput) dataAccessInput.addEventListener('click', toggleDataAccessDropdown);

        var dataAccessSearch = document.getElementById('dataAccessSearch');
        if (dataAccessSearch) dataAccessSearch.addEventListener('input', filterDataAccess);

        var dataAccessList = document.getElementById('dataAccessList');
        if (dataAccessList) {
            dataAccessList.addEventListener('click', function(e) {
                var option = e.target.closest('.data-access-option');
                if (option) toggleDataAccess(option);
            });
        }

        var selectedDataAccess = document.getElementById('selectedDataAccess');
        if (selectedDataAccess) {
            selectedDataAccess.addEventListener('click', function(e) {
                var btn = e.target.closest('.remove-data-access-btn') || e.target.closest('button');
                if (btn && btn.closest('.data-access-tag')) removeDataAccessByButton(btn);
            });
        }

        // Navigation buttons
        var prevBtn = document.getElementById('prevBtn');
        if (prevBtn) prevBtn.addEventListener('click', prevStep);

        var nextBtn = document.getElementById('nextBtn');
        if (nextBtn) nextBtn.addEventListener('click', nextStep);

        // Remove action (custom actions container)
        var actionsContainer = document.getElementById('actionsContainer');
        if (actionsContainer) {
            actionsContainer.addEventListener('click', function(e) {
                var btn = e.target.closest('.remove-action');
                if (btn) removeAction(btn);
            });
        }
