        // Load profile data on page load
        document.addEventListener('DOMContentLoaded', () => {
            loadProfileData();
        });

        function loadProfileData() {
            const user = JSON.parse(localStorage.getItem('dat_user') || '{}');
            const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
            const token = localStorage.getItem('dat_auth_token') || '';

            // Profile header
            const initials = user.name ? user.name.split(' ').map(n => n[0]).join('').toUpperCase().substring(0, 2) : '--';
            document.getElementById('profileAvatar').textContent = initials;
            document.getElementById('profileName').textContent = user.name || 'User';
            document.getElementById('profileEmail').textContent = user.email || 'No email';

            // User info
            document.getElementById('infoName').textContent = user.name || '--';
            document.getElementById('infoEmail').textContent = user.email || '--';

            // Organization info
            document.getElementById('infoOrgName').textContent = org.name || user.org || '--';
            document.getElementById('infoOrgDid').textContent = org.did || '--';

            // API Key status
            const apiKeyStatus = document.getElementById('apiKeyStatus');
            if (token && token.startsWith('dat_')) {
                apiKeyStatus.textContent = 'Active';
                apiKeyStatus.className = 'status-badge success';
            } else {
                apiKeyStatus.textContent = 'Mock Token';
                apiKeyStatus.className = 'status-badge warning';
            }

            // Masked API Key
            if (token && token.startsWith('dat_')) {
                const masked = token.substring(0, 8) + '****...' + token.substring(token.length - 4);
                document.getElementById('maskedApiKey').textContent = masked;
            } else {
                document.getElementById('maskedApiKey').textContent = 'No valid API key';
            }

            // Session started (approximate from org creation or now)
            document.getElementById('sessionStarted').textContent = new Date().toLocaleDateString();
        }

        function copyApiKey() {
            const token = localStorage.getItem('dat_auth_token');
            if (token && token.startsWith('dat_')) {
                navigator.clipboard.writeText(token).then(() => {
                    showNotification('API key copied to clipboard', 'success');
                }).catch(() => {
                    showNotification('Failed to copy API key', 'error');
                });
            } else {
                showNotification('No valid API key to copy', 'warning');
            }
        }

        // Event delegation for migrated inline handlers
        var copyApiKeyBtn = document.getElementById('copyApiKeyBtn');
        if (copyApiKeyBtn) copyApiKeyBtn.addEventListener('click', copyApiKey);

        var resetSessionBtn = document.getElementById('resetSessionBtn');
        if (resetSessionBtn) resetSessionBtn.addEventListener('click', resetSession);

        var clearTestDataBtn = document.getElementById('clearTestDataBtn');
        if (clearTestDataBtn) clearTestDataBtn.addEventListener('click', clearAllTestData);

        var logoutBtn = document.getElementById('logoutBtn');
        if (logoutBtn) logoutBtn.addEventListener('click', logout);
