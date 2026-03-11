// ============================================================================
// DAT Platform - Security Events Dashboard
// ============================================================================

let allEvents = [];
let filteredEvents = [];
let currentPage = 1;
const pageSize = 20;
let summaryData = null;

document.addEventListener('DOMContentLoaded', async () => {
    if (window.DAT_API) DAT_API.init();
    await Promise.all([
        loadSummary(),
        loadEvents(),
    ]);
});

// ============================================================================
// Data Loading
// ============================================================================

async function loadSummary() {
    try {
        const period = document.getElementById('summaryPeriod')?.value || '24h';
        const data = await DAT_API.security.getSummary(period);
        if (data.success) {
            summaryData = data.data;
            renderSummary();
        }
    } catch (error) {
        console.error('Failed to load security summary:', error);
    }
}

async function loadEvents() {
    try {
        const params = {};
        const typeFilter = document.getElementById('filterType')?.value;
        const severityFilter = document.getElementById('filterSeverity')?.value;
        const dateFilter = document.getElementById('filterDate')?.value || '7d';

        if (typeFilter) params.eventType = typeFilter;
        if (severityFilter) params.severity = severityFilter;

        // Calculate date range
        const now = new Date();
        let startDate;
        switch (dateFilter) {
            case '24h': startDate = new Date(now - 24 * 60 * 60 * 1000); break;
            case '7d': startDate = new Date(now - 7 * 24 * 60 * 60 * 1000); break;
            case '30d': startDate = new Date(now - 30 * 24 * 60 * 60 * 1000); break;
            default: startDate = null;
        }

        if (startDate) params.startDate = startDate.toISOString();
        params.limit = 200;

        const data = await DAT_API.security.getEvents(params);
        if (data.success) {
            allEvents = data.data.events;
            filteredEvents = allEvents;
            showTable();
            renderEvents();
        }
    } catch (error) {
        console.error('Failed to load security events:', error);
        showTable();
        allEvents = [];
        filteredEvents = [];
        renderEvents();
    }
}

function showTable() {
    const loading = document.getElementById('securityLoading');
    const card = document.getElementById('securityCard');
    if (loading) loading.style.display = 'none';
    if (card) card.style.display = '';
}

// ============================================================================
// Summary Cards
// ============================================================================

function renderSummary() {
    if (!summaryData) return;

    const totalEl = document.getElementById('summaryTotal');
    const criticalEl = document.getElementById('summaryCritical');
    const warningEl = document.getElementById('summaryWarning');
    const infoEl = document.getElementById('summaryInfo');

    if (totalEl) totalEl.textContent = summaryData.total || 0;
    if (criticalEl) criticalEl.textContent = summaryData.bySeverity?.critical || 0;
    if (warningEl) warningEl.textContent = summaryData.bySeverity?.warning || 0;
    if (infoEl) infoEl.textContent = summaryData.bySeverity?.info || 0;
}

function changeSummaryPeriod() {
    loadSummary();
}

// ============================================================================
// Filtering
// ============================================================================

function filterEvents() {
    currentPage = 1;
    loadEvents();
}

function clearFilters() {
    document.getElementById('filterType').value = '';
    document.getElementById('filterSeverity').value = '';
    document.getElementById('filterDate').value = '7d';
    filterEvents();
}

// ============================================================================
// Rendering
// ============================================================================

function renderEvents() {
    const tbody = document.getElementById('securityLogs');
    const start = (currentPage - 1) * pageSize;
    const end = start + pageSize;
    const pageEvents = filteredEvents.slice(start, end);

    if (pageEvents.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6">
                    <div class="empty-logs">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="48" height="48">
                            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                        </svg>
                        <p>No security events found for the selected filters.</p>
                    </div>
                </td>
            </tr>
        `;
    } else {
        tbody.innerHTML = pageEvents.map((event, idx) => `
            <tr data-event-idx="${start + idx}">
                <td class="timestamp">${formatTimestamp(event.createdAt)}</td>
                <td><span class="event-type-badge ${getEventTypeClass(event.eventType)}">${formatEventType(event.eventType)}</span></td>
                <td><span class="severity-badge ${event.severity}">${capitalizeFirst(event.severity)}</span></td>
                <td class="event-email">${escapeHtml(event.email || '\u2014')}</td>
                <td class="ip-address">${event.ipAddress || '\u2014'}</td>
                <td class="details" title="${escapeHtml(formatDetails(event))}">${escapeHtml(formatDetails(event))}</td>
            </tr>
        `).join('');
    }

    // Update pagination
    const totalPages = Math.ceil(filteredEvents.length / pageSize);
    document.getElementById('paginationInfo').textContent =
        filteredEvents.length > 0
            ? `Showing ${start + 1}-${Math.min(end, filteredEvents.length)} of ${filteredEvents.length} events`
            : 'No events';
    document.getElementById('prevPage').disabled = currentPage === 1;
    document.getElementById('nextPage').disabled = currentPage >= totalPages;
}

// ============================================================================
// Pagination
// ============================================================================

function prevPage() {
    if (currentPage > 1) {
        currentPage--;
        renderEvents();
    }
}

function nextPage() {
    const totalPages = Math.ceil(filteredEvents.length / pageSize);
    if (currentPage < totalPages) {
        currentPage++;
        renderEvents();
    }
}

// ============================================================================
// Helpers
// ============================================================================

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

function getEventTypeClass(type) {
    const authTypes = ['login_failed', 'login_success', 'logout', 'account_locked'];
    const twoFaTypes = ['2fa_failed', '2fa_enabled', '2fa_disabled'];
    if (authTypes.includes(type)) return 'type-auth';
    if (twoFaTypes.includes(type)) return 'type-2fa';
    if (type === 'suspicious_activity') return 'type-suspicious';
    if (type === 'password_changed') return 'type-password';
    if (type === 'rate_limit_hit') return 'type-rate-limit';
    return '';
}

function formatDetails(event) {
    // First try to extract from the details JSON field
    if (event.details && typeof event.details === 'object') {
        const parts = [];
        if (event.details.method) parts.push(`Method: ${event.details.method}`);
        if (event.details.reason) parts.push(event.details.reason.replace(/_/g, ' '));
        if (event.details.failedAttempts) parts.push(`${event.details.failedAttempts} failed attempts`);
        if (event.details.distinctIPs) parts.push(`from ${event.details.distinctIPs} IPs`);
        if (event.details.lockoutMinutes) parts.push(`locked for ${event.details.lockoutMinutes} min`);
        if (parts.length > 0) return parts.join(' | ');
        // Non-empty object with no known keys — stringify
        const keys = Object.keys(event.details);
        if (keys.length > 0) return JSON.stringify(event.details);
    }
    if (typeof event.details === 'string' && event.details.trim()) return event.details;

    // Fallback: generate meaningful description from event type
    const descriptions = {
        login_success: 'User logged in successfully',
        login_failed: 'Login attempt failed',
        logout: 'User logged out',
        account_locked: 'Account temporarily locked',
        rate_limit_hit: 'Rate limit exceeded',
        '2fa_enabled': 'Two-factor authentication enabled',
        '2fa_disabled': 'Two-factor authentication disabled',
        '2fa_failed': 'Two-factor verification failed',
        password_changed: 'Password was changed',
        suspicious_activity: 'Suspicious activity detected',
    };
    return descriptions[event.eventType] || formatEventType(event.eventType);
}

function capitalizeFirst(str) {
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1);
}

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function exportSecurityEvents() {
    const csv = [
        ['Timestamp', 'Event Type', 'Severity', 'Email', 'IP Address', 'Details'].join(','),
        ...filteredEvents.map(event => [
            event.createdAt,
            event.eventType,
            event.severity,
            event.email || '',
            event.ipAddress || '',
            `"${formatDetails(event).replace(/"/g, '""')}"`
        ].join(','))
    ].join('\n');

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dat-security-events-${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    if (typeof showNotification === 'function') {
        showNotification('Security events exported successfully', 'success');
    }
}

// Event delegation for migrated inline handlers
document.addEventListener('DOMContentLoaded', function() {
    var exportBtn = document.getElementById('exportBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportSecurityEvents);

    var clearFiltersBtn = document.getElementById('clearFiltersBtn');
    if (clearFiltersBtn) clearFiltersBtn.addEventListener('click', clearFilters);

    var summaryPeriod = document.getElementById('summaryPeriod');
    if (summaryPeriod) summaryPeriod.addEventListener('change', changeSummaryPeriod);

    ['filterType', 'filterSeverity', 'filterDate'].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener('change', filterEvents);
    });

    var prevPageBtn = document.getElementById('prevPage');
    if (prevPageBtn) prevPageBtn.addEventListener('click', prevPage);

    var nextPageBtn = document.getElementById('nextPage');
    if (nextPageBtn) nextPageBtn.addEventListener('click', nextPage);

    // --- Security Detail Modal ---
    var secTbody = document.getElementById('securityLogs');
    if (secTbody) {
        secTbody.addEventListener('click', function(e) {
            var row = e.target.closest('tr[data-event-idx]');
            if (row) showSecurityDetail(parseInt(row.getAttribute('data-event-idx'), 10));
        });
    }

    document.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-action="close-security-modal"]');
        if (btn) { closeSecurityModal(); return; }
        if (e.target.id === 'securityDetailModal') closeSecurityModal();
    });

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') closeSecurityModal();
    });
});

function showSecurityDetail(idx) {
    var event = filteredEvents[idx];
    if (!event) return;

    var modal = document.getElementById('securityDetailModal');
    var body = document.getElementById('securityDetailBody');
    var title = document.getElementById('securityDetailTitle');
    if (!modal || !body) return;

    title.textContent = formatEventType(event.eventType);

    var sevIcon = event.severity === 'critical' ? '&#10007;' : event.severity === 'warning' ? '&#9888;' : '&#8505;';

    var fullTimestamp = new Date(event.createdAt).toLocaleString('en-US', {
        weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
    });

    var html = '';

    // Severity + Event Type
    html += '<div class="sec-detail-section"><div class="sec-detail-grid">';
    html += '<div><div class="sec-detail-label">Severity</div>';
    html += '<span class="sec-detail-badge ' + event.severity + '">' + sevIcon + ' ' + capitalizeFirst(event.severity) + '</span></div>';
    html += '<div><div class="sec-detail-label">Event Type</div>';
    html += '<span class="sec-detail-value mono">' + escapeHtml(event.eventType) + '</span></div>';
    html += '</div></div>';

    // Timestamp
    html += '<div class="sec-detail-section">';
    html += '<div class="sec-detail-label">Timestamp</div>';
    html += '<div class="sec-detail-value mono">' + fullTimestamp + '</div>';
    html += '</div>';

    // Email + IP
    html += '<div class="sec-detail-section"><div class="sec-detail-grid">';
    html += '<div><div class="sec-detail-label">Email</div>';
    html += '<div class="sec-detail-value">' + escapeHtml(event.email || '\u2014') + '</div></div>';
    html += '<div><div class="sec-detail-label">IP Address</div>';
    html += '<div class="sec-detail-value mono">' + escapeHtml(event.ipAddress || '\u2014') + '</div></div>';
    html += '</div></div>';

    // User Agent
    if (event.userAgent) {
        html += '<div class="sec-detail-section">';
        html += '<div class="sec-detail-label">User Agent</div>';
        html += '<div class="sec-detail-value mono" style="font-size:0.75rem">' + escapeHtml(event.userAgent) + '</div>';
        html += '</div>';
    }

    // Details
    html += '<div class="sec-detail-section">';
    html += '<div class="sec-detail-label">Details</div>';
    html += '<div class="sec-detail-description">' + escapeHtml(formatDetails(event)) + '</div>';
    html += '</div>';

    // Raw details JSON (if non-empty object)
    if (event.details && typeof event.details === 'object' && Object.keys(event.details).length > 0) {
        html += '<div class="sec-detail-section">';
        html += '<div class="sec-detail-label">Raw Data</div>';
        html += '<div class="sec-detail-description" style="font-family:var(--font-mono);font-size:0.75rem;white-space:pre-wrap">' + escapeHtml(JSON.stringify(event.details, null, 2)) + '</div>';
        html += '</div>';
    }

    // Event ID
    if (event.id) {
        html += '<div class="sec-detail-section">';
        html += '<div class="sec-detail-label">Event ID</div>';
        html += '<div class="sec-detail-value mono" style="font-size:0.75rem;color:var(--color-text-tertiary)">' + escapeHtml(event.id) + '</div>';
        html += '</div>';
    }

    body.innerHTML = html;
    modal.classList.add('active');
}

function closeSecurityModal() {
    var modal = document.getElementById('securityDetailModal');
    if (modal) modal.classList.remove('active');
}
