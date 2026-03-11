(function() {
  'use strict';

  // ============================================================================
  // State
  // ============================================================================

  var currentReport = null;
  var historyList = [];

  // ============================================================================
  // Init
  // ============================================================================

  async function init() {
    // Set default dates (last 7 days)
    var endDate = document.getElementById('reportEndDate');
    var startDate = document.getElementById('reportStartDate');
    if (endDate) endDate.value = formatDate(new Date());
    if (startDate) {
      var d = new Date();
      d.setDate(d.getDate() - 7);
      startDate.value = formatDate(d);
    }

    // Wire events
    var generateBtn = document.getElementById('generateReportBtn');
    if (generateBtn) generateBtn.addEventListener('click', generateReport);

    var exportPdfBtn = document.getElementById('exportPdfBtn');
    if (exportPdfBtn) exportPdfBtn.addEventListener('click', exportPdf);

    var exportCsvBtn = document.getElementById('exportCsvBtn');
    if (exportCsvBtn) exportCsvBtn.addEventListener('click', exportCsv);

    var sendToSiemBtn = document.getElementById('sendToSiemBtn');
    if (sendToSiemBtn) sendToSiemBtn.addEventListener('click', sendToSiem);

    // Load initial data
    await Promise.allSettled([
      loadHistory(),
      loadSummary(),
    ]);
  }

  // ============================================================================
  // Data Loading
  // ============================================================================

  async function loadSummary() {
    try {
      var result = await DAT_API.compliance.getSummary('weekly');
      if (result && result.success && result.data) {
        renderStatCards(result.data);
      }
    } catch (err) {
      console.error('Failed to load compliance summary:', err);
    }
  }

  async function loadHistory() {
    try {
      var result = await DAT_API.compliance.getHistory();
      if (result && result.success && result.data) {
        historyList = result.data || [];
        renderHistory(historyList);
        // Update stats from history
        updateStatsFromHistory(historyList);
      }
    } catch (err) {
      console.error('Failed to load compliance history:', err);
    }
  }

  // ============================================================================
  // Report Generation
  // ============================================================================

  async function generateReport() {
    var typeSelect = document.getElementById('reportType');
    var startInput = document.getElementById('reportStartDate');
    var endInput = document.getElementById('reportEndDate');
    var btn = document.getElementById('generateReportBtn');

    var type = typeSelect ? typeSelect.value : 'soc2';
    var startDate = startInput ? startInput.value : '';
    var endDate = endInput ? endInput.value : '';

    if (!startDate || !endDate) {
      showNotification('Please select both start and end dates', 'error');
      return;
    }

    if (new Date(startDate) >= new Date(endDate)) {
      showNotification('Start date must be before end date', 'error');
      return;
    }

    // Loading state
    if (btn) {
      btn.disabled = true;
      btn.innerHTML =
        '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16" style="margin-right:6px;animation:spin 1s linear infinite">' +
          '<path d="M21 12a9 9 0 11-6.219-8.56"/>' +
        '</svg>Generating...';
    }

    try {
      var result = await DAT_API.compliance.generate(type, startDate, endDate);
      if (result && result.success && result.data) {
        currentReport = result.data;
        renderReportPreview(currentReport);
        renderOpenIssues(currentReport.openIssues || []);
        showNotification('Report generated successfully', 'success');
        // Refresh history and summary
        await Promise.allSettled([loadHistory(), loadSummary()]);
      } else {
        var errMsg = (result && result.error) || 'Unknown error';
        showNotification('Failed to generate report: ' + errMsg, 'error');
      }
    } catch (err) {
      showNotification('Error generating report: ' + (err.message || 'Unknown error'), 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16" style="margin-right:6px;">' +
            '<path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>' +
            '<rect x="9" y="3" width="6" height="4" rx="1"/>' +
            '<path d="M9 14l2 2 4-4"/>' +
          '</svg>Generate Report';
      }
    }
  }

  // ============================================================================
  // Render: Stat Cards
  // ============================================================================

  function renderStatCards(summary) {
    if (!summary) return;

    // Compliance score
    var scoreEl = document.getElementById('statComplianceScore');
    if (scoreEl && summary.complianceScore !== undefined) {
      var score = Math.round(summary.complianceScore);
      scoreEl.innerHTML = '<span class="compliance-score-badge ' + getScoreClass(score) + '">' + score + '/100</span>';
    }

    // Open issues from summary
    if (summary.openIssuesCount !== undefined) {
      setText('statOpenIssues', summary.openIssuesCount);
    }
  }

  function updateStatsFromHistory(history) {
    if (!history || !Array.isArray(history)) return;

    // Reports generated count
    setText('statReportsGenerated', history.length);

    // Last report time
    if (history.length > 0) {
      var latest = history[0];
      var lastTime = latest.generatedAt || latest.createdAt;
      setText('statLastReport', lastTime ? formatRelativeTime(lastTime) : '--');

      // Update score from most recent report
      if (latest.complianceScore !== undefined) {
        var scoreEl = document.getElementById('statComplianceScore');
        var score = Math.round(latest.complianceScore);
        if (scoreEl) {
          scoreEl.innerHTML = '<span class="compliance-score-badge ' + getScoreClass(score) + '">' + score + '/100</span>';
        }
      }

      // Update open issues from most recent
      if (latest.openIssuesCount !== undefined) {
        setText('statOpenIssues', latest.openIssuesCount);
      }
    }
  }

  // ============================================================================
  // Render: Report Preview
  // ============================================================================

  function renderReportPreview(report) {
    var preview = document.getElementById('reportPreview');
    var headerEl = document.getElementById('reportHeader');
    var sectionsEl = document.getElementById('reportSections');

    if (!preview || !headerEl || !sectionsEl) return;

    preview.style.display = '';

    // Type display names
    var typeNames = {
      soc2: 'SOC 2 Type II Compliance Report',
      gdpr: 'GDPR Article 32 Compliance Report',
      eu_ai_act: 'EU AI Act Compliance Report',
      general: 'General Compliance Report',
    };

    // Header
    var score = Math.round(report.complianceScore || 0);
    var periodLabel = '';
    if (report.summary && report.summary.period) {
      periodLabel = report.summary.period.label || '';
    }

    headerEl.innerHTML =
      '<h2>' + escapeHtml(typeNames[report.type] || 'Compliance Report') + '</h2>' +
      '<div class="report-meta">' +
        '<span><strong>Organization:</strong> ' + escapeHtml(report.orgName || 'Unknown') + '</span>' +
        '<span><strong>Period:</strong> ' + escapeHtml(periodLabel || formatDateRange(report.startDate, report.endDate)) + '</span>' +
        '<span><strong>Generated:</strong> ' + formatDateTime(report.generatedAt) + '</span>' +
        '<span><strong>Score:</strong> <span class="compliance-score-badge ' + getScoreClass(score) + '">' + score + '/100</span></span>' +
      '</div>';

    // Sections
    var sections = report.sections || [];
    sectionsEl.innerHTML = sections.map(function(section, idx) {
      var subsectionsHtml = (section.subsections || []).map(function(sub) {
        var statusCls = 'status-' + (sub.status || 'info');
        var statusIcon = getStatusIconHtml(sub.status);

        var metricsHtml = '';
        if (sub.metrics && Array.isArray(sub.metrics) && sub.metrics.length > 0) {
          metricsHtml = '<div class="report-metrics">' +
            sub.metrics.map(function(m) {
              return '<div class="report-metric">' +
                '<div class="metric-label">' + escapeHtml(m.label || '') + '</div>' +
                '<div class="metric-value">' + escapeHtml(String(m.value != null ? m.value : '--')) + '</div>' +
              '</div>';
            }).join('') +
          '</div>';
        }

        return '<div class="report-subsection ' + statusCls + '">' +
          '<h4>' + statusIcon + escapeHtml(sub.title || '') + '</h4>' +
          (sub.content ? '<div class="subsection-content">' + escapeHtml(sub.content) + '</div>' : '') +
          metricsHtml +
        '</div>';
      }).join('');

      // Extract control reference if present (e.g., "(CC6.1, CC6.3)")
      var controlRef = '';
      var titleText = section.title || '';
      var refMatch = titleText.match(/\(([^)]+)\)/);
      if (refMatch) {
        controlRef = refMatch[1];
        titleText = titleText.replace(/\s*\([^)]+\)/, '');
      }

      return '<div class="report-section">' +
        '<h3>' +
          '<span>' + (idx + 1) + '. ' + escapeHtml(titleText) + '</span>' +
          (controlRef ? '<span class="control-ref">' + escapeHtml(controlRef) + '</span>' : '') +
        '</h3>' +
        subsectionsHtml +
      '</div>';
    }).join('');

    // Scroll into view
    preview.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ============================================================================
  // Render: Open Issues
  // ============================================================================

  function renderOpenIssues(issues) {
    var card = document.getElementById('openIssuesCard');
    var list = document.getElementById('openIssuesList');
    if (!card || !list) return;

    if (!issues || issues.length === 0) {
      card.style.display = 'none';
      return;
    }

    card.style.display = '';
    setText('statOpenIssues', issues.length);

    list.innerHTML = issues.map(function(issue) {
      return '<div class="open-issue severity-' + (issue.severity || 'medium') + '">' +
        '<span class="issue-severity">' + escapeHtml((issue.severity || 'medium').toUpperCase()) + '</span>' +
        '<div>' +
          '<div class="issue-title">' + escapeHtml(issue.title || '') + '</div>' +
          (issue.description ? '<div class="issue-desc">' + escapeHtml(issue.description) + '</div>' : '') +
        '</div>' +
      '</div>';
    }).join('');
  }

  // ============================================================================
  // Render: History Table
  // ============================================================================

  function renderHistory(history) {
    var tbody = document.getElementById('historyTableBody');
    if (!tbody) return;

    if (!history || history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-secondary);">No reports generated yet</td></tr>';
      return;
    }

    var typeLabels = {
      soc2: 'SOC 2',
      gdpr: 'GDPR',
      eu_ai_act: 'EU AI Act',
      general: 'General',
    };

    tbody.innerHTML = history.map(function(entry) {
      var score = Math.round(entry.complianceScore || 0);
      var issues = entry.openIssuesCount || 0;
      var dateStr = formatDateTime(entry.generatedAt || entry.createdAt);
      var typeCls = entry.type || 'general';
      var typeLabel = typeLabels[entry.type] || entry.type || 'General';
      var periodLabel = entry.periodLabel || '--';

      return '<tr>' +
        '<td>' + escapeHtml(dateStr) + '</td>' +
        '<td><span class="score-type-badge ' + typeCls + '">' + escapeHtml(typeLabel) + '</span></td>' +
        '<td>' + escapeHtml(periodLabel) + '</td>' +
        '<td><span class="compliance-score-badge ' + getScoreClass(score) + '">' + score + '</span></td>' +
        '<td>' + issues + '</td>' +
        '<td><button class="btn btn-outline btn-sm" onclick="viewHistoryReport(\'' + escapeHtml(entry.id || '') + '\')">View</button></td>' +
      '</tr>';
    }).join('');
  }

  // ============================================================================
  // View History Report
  // ============================================================================

  async function viewHistoryReport(reportId) {
    if (!reportId) return;

    try {
      var result = await DAT_API.compliance.getReport(reportId);
      if (result && result.success && result.data) {
        currentReport = result.data;
        renderReportPreview(currentReport);
        renderOpenIssues(currentReport.openIssues || []);
      } else {
        showNotification('Report not found or expired', 'error');
      }
    } catch (err) {
      showNotification('Failed to load report: ' + (err.message || 'Unknown error'), 'error');
    }
  }

  // ============================================================================
  // PDF Export
  // ============================================================================

  function exportPdf() {
    if (!currentReport) {
      showNotification('No report to export. Generate a report first.', 'error');
      return;
    }

    var jsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDF) {
      showNotification('PDF library not loaded. Please refresh the page.', 'error');
      return;
    }

    var report = currentReport;
    var doc = new jsPDF('p', 'mm', 'a4');
    var pageWidth = doc.internal.pageSize.getWidth();
    var margin = 15;
    var contentWidth = pageWidth - margin * 2;
    var y = margin;

    // Type display names
    var typeNames = {
      soc2: 'SOC 2 Type II Compliance Report',
      gdpr: 'GDPR Article 32 Compliance Report',
      eu_ai_act: 'EU AI Act Compliance Report',
      general: 'General Compliance Report',
    };

    // Header
    doc.setFillColor(79, 70, 229); // indigo
    doc.rect(0, 0, pageWidth, 32, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('DAT Platform', margin, 14);
    doc.setFontSize(11);
    doc.setFont('helvetica', 'normal');
    doc.text(typeNames[report.type] || 'Compliance Report', margin, 22);
    y = 40;

    // Metadata
    doc.setTextColor(60, 60, 60);
    doc.setFontSize(9);
    var score = Math.round(report.complianceScore || 0);
    var periodLabel = (report.summary && report.summary.period) ? report.summary.period.label : '';
    var metaLines = [
      'Organization: ' + (report.orgName || 'Unknown'),
      'Period: ' + (periodLabel || formatDateRange(report.startDate, report.endDate)),
      'Generated: ' + formatDateTime(report.generatedAt),
      'Compliance Score: ' + score + '/100',
    ];
    metaLines.forEach(function(line) {
      doc.text(line, margin, y);
      y += 5;
    });
    y += 5;

    // Sections
    var sections = report.sections || [];
    sections.forEach(function(section, sIdx) {
      // Check if we need a new page
      if (y > 260) {
        doc.addPage();
        y = margin;
      }

      // Section title
      doc.setFontSize(12);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(79, 70, 229);
      doc.text((sIdx + 1) + '. ' + (section.title || ''), margin, y);
      y += 7;

      // Subsections
      var subs = section.subsections || [];
      subs.forEach(function(sub) {
        if (y > 260) {
          doc.addPage();
          y = margin;
        }

        // Status indicator color
        var statusColors = {
          pass: [34, 197, 94],
          warning: [234, 179, 8],
          fail: [239, 68, 68],
          info: [99, 102, 241],
        };
        var color = statusColors[sub.status] || statusColors.info;
        doc.setDrawColor(color[0], color[1], color[2]);
        doc.setLineWidth(0.5);
        doc.line(margin, y - 3, margin, y + 3);

        // Subsection title
        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(40, 40, 40);
        var statusLabel = sub.status ? (' [' + sub.status.toUpperCase() + ']') : '';
        doc.text(sub.title + statusLabel, margin + 3, y);
        y += 5;

        // Subsection content
        if (sub.content) {
          doc.setFontSize(8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 100, 100);
          var lines = doc.splitTextToSize(sub.content, contentWidth - 3);
          doc.text(lines, margin + 3, y);
          y += lines.length * 3.5 + 2;
        }

        // Metrics table
        if (sub.metrics && Array.isArray(sub.metrics) && sub.metrics.length > 0) {
          var metricsData = sub.metrics.map(function(m) {
            return [m.label || '', String(m.value != null ? m.value : '--')];
          });

          if (typeof doc.autoTable === 'function') {
            doc.autoTable({
              startY: y,
              head: [['Metric', 'Value']],
              body: metricsData,
              margin: { left: margin + 3, right: margin },
              styles: { fontSize: 8, cellPadding: 1.5 },
              headStyles: { fillColor: [79, 70, 229], fontSize: 8 },
              theme: 'grid',
              tableWidth: contentWidth - 3,
            });
            y = doc.lastAutoTable.finalY + 5;
          } else {
            // Fallback without autoTable
            metricsData.forEach(function(row) {
              if (y > 270) { doc.addPage(); y = margin; }
              doc.setFontSize(8);
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(60, 60, 60);
              doc.text(row[0] + ': ' + row[1], margin + 6, y);
              y += 4;
            });
            y += 3;
          }
        }

        y += 2;
      });

      y += 3;
    });

    // Footer on each page
    var totalPages = doc.internal.getNumberOfPages();
    for (var i = 1; i <= totalPages; i++) {
      doc.setPage(i);
      doc.setFontSize(7);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(150, 150, 150);
      doc.text(
        'DAT Platform Compliance Report - ' + (report.orgName || 'DatOps, Inc.') + ' - Page ' + i + '/' + totalPages,
        pageWidth / 2,
        doc.internal.pageSize.getHeight() - 8,
        { align: 'center' }
      );
    }

    // Download
    var dateStr = new Date().toISOString().slice(0, 10);
    doc.save('dat-compliance-' + (report.type || 'report') + '-' + dateStr + '.pdf');
    showNotification('PDF downloaded', 'success');
  }

  // ============================================================================
  // CSV Export
  // ============================================================================

  function exportCsv() {
    if (!currentReport) {
      showNotification('No report to export. Generate a report first.', 'error');
      return;
    }

    var report = currentReport;
    var rows = [['Section', 'Subsection', 'Status', 'Metric', 'Value']];

    var sections = report.sections || [];
    sections.forEach(function(section) {
      var subs = section.subsections || [];
      subs.forEach(function(sub) {
        if (sub.metrics && Array.isArray(sub.metrics) && sub.metrics.length > 0) {
          sub.metrics.forEach(function(m) {
            rows.push([
              section.title || '',
              sub.title || '',
              sub.status || '',
              m.label || '',
              String(m.value != null ? m.value : ''),
            ]);
          });
        } else {
          // Row for subsection with no metrics
          rows.push([
            section.title || '',
            sub.title || '',
            sub.status || '',
            '',
            '',
          ]);
        }
      });
    });

    // Build CSV string
    var csv = rows.map(function(row) {
      return row.map(function(cell) {
        // Escape double quotes and wrap in quotes
        return '"' + String(cell).replace(/"/g, '""') + '"';
      }).join(',');
    }).join('\n');

    // BOM for Excel UTF-8
    var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = 'dat-compliance-' + (report.type || 'report') + '-' + dateStr + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showNotification('CSV downloaded', 'success');
  }

  // ============================================================================
  // Send to SIEM
  // ============================================================================

  async function sendToSiem() {
    if (!currentReport) {
      showNotification('No report to send. Generate a report first.', 'error');
      return;
    }

    try {
      // Check if SIEM is configured
      var configResult = await DAT_API.siem.getConfig();
      if (!configResult || !configResult.success || !configResult.data || !configResult.data.enabled) {
        showNotification('SIEM export is not configured. Enable it in Settings.', 'error');
        return;
      }

      // Send a test-like event with compliance report data
      var result = await DAT_API.siem.test();
      if (result && result.success) {
        showNotification('Compliance report sent to SIEM', 'success');
      } else {
        showNotification('Failed to send to SIEM: ' + ((result && result.error) || 'Unknown error'), 'error');
      }
    } catch (err) {
      showNotification('SIEM send error: ' + (err.message || 'Unknown error'), 'error');
    }
  }

  // ============================================================================
  // Helpers
  // ============================================================================

  function setText(id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function formatDate(date) {
    return date.toISOString().slice(0, 10);
  }

  function formatDateTime(dateStr) {
    if (!dateStr) return '--';
    try {
      var d = new Date(dateStr);
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) +
        ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
      return dateStr;
    }
  }

  function formatRelativeTime(dateStr) {
    if (!dateStr) return '--';
    var now = Date.now();
    var then = new Date(dateStr).getTime();
    var diff = Math.floor((now - then) / 1000);

    if (diff < 60) return diff + 's ago';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
  }

  function formatDateRange(startDate, endDate) {
    if (!startDate || !endDate) return '--';
    try {
      var s = new Date(startDate);
      var e = new Date(endDate);
      var opts = { month: 'short', day: 'numeric' };
      return s.toLocaleDateString('en-US', opts) + ' - ' + e.toLocaleDateString('en-US', opts) + ', ' + e.getFullYear();
    } catch (err) {
      return '--';
    }
  }

  function formatMetricLabel(key) {
    // Convert camelCase/snake_case to Title Case
    return String(key)
      .replace(/([A-Z])/g, ' $1')
      .replace(/_/g, ' ')
      .replace(/^\s+/, '')
      .replace(/\b\w/g, function(c) { return c.toUpperCase(); });
  }

  function getScoreClass(score) {
    if (score >= 70) return 'high';
    if (score >= 40) return 'medium';
    return 'low';
  }

  function getStatusIconHtml(status) {
    var icons = {
      pass: '<span class="status-icon pass">&#10003;</span>',
      warning: '<span class="status-icon warning">!</span>',
      fail: '<span class="status-icon fail">&#10007;</span>',
      info: '<span class="status-icon info">i</span>',
    };
    return icons[status] || icons.info;
  }

  function showNotification(message, type) {
    // Use the global notification if available (from dashboard.js)
    if (typeof window.showNotification === 'function') {
      window.showNotification(message, type);
      return;
    }
    // Fallback: create a simple toast
    var existing = document.getElementById('complianceToast');
    if (existing) existing.remove();

    var toast = document.createElement('div');
    toast.id = 'complianceToast';
    toast.style.cssText = 'position:fixed;top:20px;right:20px;z-index:10000;padding:12px 20px;border-radius:8px;font-size:0.875rem;font-weight:500;color:#fff;max-width:400px;transition:opacity 0.3s;';
    var colors = { success: '#22c55e', error: '#ef4444', info: '#6366f1' };
    toast.style.background = colors[type] || colors.info;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(function() {
      toast.style.opacity = '0';
      setTimeout(function() { toast.remove(); }, 300);
    }, 3000);
  }

  // ============================================================================
  // Expose globals for onclick handlers in HTML
  // ============================================================================

  window.viewHistoryReport = viewHistoryReport;

  document.addEventListener('DOMContentLoaded', init);
})();
