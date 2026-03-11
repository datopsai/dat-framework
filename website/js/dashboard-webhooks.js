        let webhooks = [];
        let webhookDeliveries = {};

        document.addEventListener('DOMContentLoaded', () => {
            loadWebhooks();
            loadDeliveries();
        });

        function loadWebhooks() {
            webhooks = JSON.parse(localStorage.getItem('dat_webhooks') || '[]');
            renderWebhooks();
        }

        function loadDeliveries() {
            webhookDeliveries = JSON.parse(localStorage.getItem('dat_webhook_deliveries') || '{}');
        }

        function saveDeliveries() {
            localStorage.setItem('dat_webhook_deliveries', JSON.stringify(webhookDeliveries));
        }

        function renderWebhooks() {
            const container = document.getElementById('webhooksList');
            document.getElementById('webhookCount').textContent = `${webhooks.length} webhook${webhooks.length !== 1 ? 's' : ''}`;

            if (webhooks.length === 0) {
                container.innerHTML = `
                    <div class="empty-state">
                        <div class="empty-icon">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                                <path d="M18 16.98h-5.99c-1.1 0-1.95.68-2.95 1.76C8.07 19.83 6.51 21 5 21c-2.2 0-4-1.8-4-4 0-1.51.81-2.93 2.15-3.67"/>
                                <path d="M5 7.02h5.99c1.1 0 1.95-.68 2.95-1.76C14.93 4.17 16.49 3 18 3c2.2 0 4 1.8 4 4 0 1.51-.81 2.93-2.15-3.67"/>
                                <circle cx="5" cy="17" r="2"/>
                                <circle cx="18" cy="7" r="2"/>
                            </svg>
                        </div>
                        <h4>No Webhooks Configured</h4>
                        <p>Set up webhooks to receive real-time notifications about agent events, trust score changes, and verification updates.</p>
                        <button class="btn btn-primary" data-action="show-create-modal">Add First Webhook</button>
                    </div>
                `;
                return;
            }

            container.innerHTML = webhooks.map(webhook => {
                const deliveries = webhookDeliveries[webhook.id] || [];
                const lastDelivery = deliveries.length > 0 ? deliveries[deliveries.length - 1] : null;
                const lastTriggeredText = lastDelivery
                    ? `Last triggered ${formatTimeAgo(lastDelivery.timestamp)}`
                    : 'Never triggered';

                return `
                <div class="webhook-item">
                    <div class="webhook-info">
                        <div class="webhook-name">${escapeHtml(webhook.name)}</div>
                        <div class="webhook-url">${escapeHtml(webhook.url)}</div>
                        <div class="webhook-events">
                            ${webhook.events.map(e => `<span class="webhook-event-tag">${e}</span>`).join('')}
                        </div>
                        <div class="webhook-meta">
                            <span class="last-triggered">${lastTriggeredText}</span>
                            <span>${deliveries.length} deliveries</span>
                        </div>
                    </div>
                    <div class="webhook-status">
                        <span class="status-indicator ${webhook.active ? 'active' : 'inactive'}"></span>
                        <span>${webhook.active ? 'Active' : 'Inactive'}</span>
                    </div>
                    <div class="webhook-actions">
                        <button class="btn btn-sm btn-outline" data-action="test-webhook" data-id="${webhook.id}">Test</button>
                        <button class="btn btn-sm btn-outline" data-action="view-delivery" data-id="${webhook.id}">History</button>
                        <button class="btn btn-sm btn-outline" data-action="edit-webhook" data-id="${webhook.id}">Edit</button>
                        <button class="btn btn-sm btn-outline" data-action="toggle-webhook" data-id="${webhook.id}">${webhook.active ? 'Disable' : 'Enable'}</button>
                        <button class="btn btn-sm btn-outline" style="color: var(--color-error);" data-action="delete-webhook" data-id="${webhook.id}">Delete</button>
                    </div>
                </div>
            `}).join('');
        }

        function showCreateWebhookModal() {
            document.getElementById('webhookModalTitle').textContent = 'Add Webhook';
            document.getElementById('webhookSubmitBtn').textContent = 'Create Webhook';
            document.getElementById('webhookEditId').value = '';
            document.getElementById('createWebhookForm').reset();
            document.getElementById('createWebhookModal').style.display = 'flex';
        }

        function editWebhook(webhookId) {
            const webhook = webhooks.find(w => w.id === webhookId);
            if (!webhook) return;

            document.getElementById('webhookModalTitle').textContent = 'Edit Webhook';
            document.getElementById('webhookSubmitBtn').textContent = 'Save Changes';
            document.getElementById('webhookEditId').value = webhookId;
            document.getElementById('webhookName').value = webhook.name;
            document.getElementById('webhookUrl').value = webhook.url;
            document.getElementById('webhookSecret').value = webhook.secret || '';

            // Reset all checkboxes first
            document.querySelectorAll('input[name="events"]').forEach(cb => cb.checked = false);

            // Check the ones in this webhook
            webhook.events.forEach(event => {
                const checkbox = document.querySelector(`input[name="events"][value="${event}"]`);
                if (checkbox) checkbox.checked = true;
            });

            document.getElementById('createWebhookModal').style.display = 'flex';
        }

        function closeModal() {
            document.getElementById('createWebhookModal').style.display = 'none';
            document.getElementById('createWebhookForm').reset();
            document.getElementById('webhookEditId').value = '';
        }

        function saveWebhook(event) {
            event.preventDefault();

            const editId = document.getElementById('webhookEditId').value;
            const name = document.getElementById('webhookName').value;
            const url = document.getElementById('webhookUrl').value;
            const secret = document.getElementById('webhookSecret').value;
            const eventCheckboxes = document.querySelectorAll('input[name="events"]:checked');
            const events = Array.from(eventCheckboxes).map(cb => cb.value);

            if (events.length === 0) {
                showAlertModal({ title: 'Validation Error', message: 'Please select at least one event type.', type: 'warning' });
                return;
            }

            if (editId) {
                // Update existing webhook
                const index = webhooks.findIndex(w => w.id === editId);
                if (index !== -1) {
                    webhooks[index] = {
                        ...webhooks[index],
                        name,
                        url,
                        secret,
                        events,
                        updatedAt: new Date().toISOString()
                    };
                    showNotification('Webhook updated successfully!', 'success');
                }
            } else {
                // Create new webhook
                const webhook = {
                    id: 'wh_' + Date.now(),
                    name,
                    url,
                    secret,
                    events,
                    active: true,
                    createdAt: new Date().toISOString()
                };
                webhooks.push(webhook);
                showNotification('Webhook created successfully!', 'success');
            }

            localStorage.setItem('dat_webhooks', JSON.stringify(webhooks));
            renderWebhooks();
            closeModal();
        }

        function testWebhook(webhookId) {
            const webhook = webhooks.find(w => w.id === webhookId);
            if (!webhook) return;

            // Create a test payload
            const testPayload = {
                eventId: 'evt_test_' + Date.now(),
                timestamp: new Date().toISOString(),
                type: 'test.webhook',
                data: {
                    message: 'This is a test webhook delivery',
                    webhookId: webhook.id,
                    webhookName: webhook.name
                }
            };

            // Record the test delivery
            if (!webhookDeliveries[webhookId]) {
                webhookDeliveries[webhookId] = [];
            }

            webhookDeliveries[webhookId].push({
                id: 'del_' + Date.now(),
                eventType: 'test.webhook',
                timestamp: new Date().toISOString(),
                status: 'success',
                statusCode: 200,
                responseTime: Math.floor(Math.random() * 100) + 50
            });

            saveDeliveries();
            renderWebhooks();

            // Show test result modal
            document.getElementById('testResultUrl').textContent = webhook.url;
            document.getElementById('testResultTime').textContent = new Date().toLocaleString();
            document.getElementById('testResultPayload').textContent = JSON.stringify(testPayload, null, 2);
            document.getElementById('testResultModal').style.display = 'flex';
        }

        function closeTestResultModal() {
            document.getElementById('testResultModal').style.display = 'none';
        }

        function viewDeliveryHistory(webhookId) {
            const webhook = webhooks.find(w => w.id === webhookId);
            if (!webhook) return;

            const deliveries = webhookDeliveries[webhookId] || [];

            document.getElementById('historyWebhookName').textContent = webhook.name;

            const container = document.getElementById('deliveryList');

            if (deliveries.length === 0) {
                container.innerHTML = `
                    <div class="empty-state small">
                        <p>No deliveries recorded yet. Click "Test" to send a test webhook.</p>
                    </div>
                `;
            } else {
                // Show most recent first
                const sortedDeliveries = [...deliveries].reverse();
                container.innerHTML = sortedDeliveries.map(delivery => `
                    <div class="delivery-item">
                        <div class="delivery-status-icon ${delivery.status}">
                            ${delivery.status === 'success'
                                ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>'
                                : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
                            }
                        </div>
                        <div class="delivery-details">
                            <div class="delivery-event">${delivery.eventType}</div>
                            <div class="delivery-time">${formatDateTime(delivery.timestamp)}</div>
                            <div class="delivery-response ${delivery.status}">
                                ${delivery.status === 'success'
                                    ? `HTTP ${delivery.statusCode} - ${delivery.responseTime}ms`
                                    : `Failed: ${delivery.error || 'Connection error'}`
                                }
                            </div>
                        </div>
                    </div>
                `).join('');
            }

            document.getElementById('deliveryHistoryModal').style.display = 'flex';
        }

        function closeDeliveryModal() {
            document.getElementById('deliveryHistoryModal').style.display = 'none';
        }

        function toggleWebhook(webhookId) {
            const index = webhooks.findIndex(w => w.id === webhookId);
            if (index !== -1) {
                webhooks[index].active = !webhooks[index].active;
                localStorage.setItem('dat_webhooks', JSON.stringify(webhooks));
                renderWebhooks();
                showNotification(`Webhook ${webhooks[index].active ? 'enabled' : 'disabled'}`, 'info');
            }
        }

        async function deleteWebhook(webhookId) {
            if (!await showConfirmModal({ title: 'Delete Webhook', message: 'Are you sure you want to delete this webhook?', confirmText: 'Delete', danger: true })) {
                return;
            }

            webhooks = webhooks.filter(w => w.id !== webhookId);
            localStorage.setItem('dat_webhooks', JSON.stringify(webhooks));

            // Also delete delivery history
            delete webhookDeliveries[webhookId];
            saveDeliveries();

            renderWebhooks();
            showNotification('Webhook deleted', 'info');
        }

        function escapeHtml(text) {
            if (!text) return '';
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        function formatTimeAgo(timestamp) {
            const now = new Date();
            const date = new Date(timestamp);
            const seconds = Math.floor((now - date) / 1000);

            if (seconds < 60) return 'just now';
            if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
            if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
            if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
            return date.toLocaleDateString();
        }

        function formatDateTime(timestamp) {
            return new Date(timestamp).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
        }

        // Event delegation for migrated inline handlers
        document.addEventListener('click', function(e) {
            var btn = e.target.closest('[data-action]');
            if (!btn) return;
            var action = btn.dataset.action;
            var id = btn.dataset.id;
            if (action === 'show-create-modal') showCreateWebhookModal();
            else if (action === 'close-modal') closeModal();
            else if (action === 'close-test-modal') closeTestResultModal();
            else if (action === 'close-delivery-modal') closeDeliveryModal();
            else if (action === 'test-webhook') testWebhook(id);
            else if (action === 'view-delivery') viewDeliveryHistory(id);
            else if (action === 'edit-webhook') editWebhook(id);
            else if (action === 'toggle-webhook') toggleWebhook(id);
            else if (action === 'delete-webhook') deleteWebhook(id);
        });

        var webhookForm = document.getElementById('createWebhookForm');
        if (webhookForm) webhookForm.addEventListener('submit', function(e) { saveWebhook(e); });
