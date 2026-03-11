/**
 * DAT Platform - SVG Chart Utilities
 * Pure vanilla JS + SVG visualization library for the dashboard.
 * No external dependencies. Dark theme. All functions return HTML strings.
 *
 * Usage: window.DATCharts.createProgressRing(72.5, 100, 80, 6, { label: 'Trust' })
 */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  /** Short random suffix for unique SVG IDs */
  function uid() {
    return Math.random().toString(36).slice(2, 8);
  }

  /** Clamp a number between min and max */
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  /** Detect if light theme is active */
  function isLight() {
    return document.documentElement.classList.contains('light-theme');
  }

  /** Theme-aware colors for SVG elements */
  function trackColor() { return isLight() ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'; }
  function trackColorLight() { return isLight() ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.06)'; }
  function textColor() { return isLight() ? '#0f172a' : '#fff'; }
  function textColorMuted() { return isLight() ? 'rgba(15,23,42,0.5)' : 'rgba(255,255,255,0.5)'; }
  function textColorSubtle() { return isLight() ? 'rgba(15,23,42,0.6)' : 'rgba(255,255,255,0.6)'; }
  function textColorFaint() { return isLight() ? 'rgba(15,23,42,0.7)' : 'rgba(255,255,255,0.7)'; }
  function gridColor(isOuter) { return isLight() ? (isOuter ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.06)') : (isOuter ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.06)'); }
  function axisLineColor() { return isLight() ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.1)'; }
  function dotStrokeColor() { return isLight() ? '#fff' : '#fff'; }
  function shimmerOverlay() { return isLight() ? 'linear-gradient(90deg,transparent 0%,rgba(0,0,0,0.04) 50%,transparent 100%)' : 'linear-gradient(90deg,transparent 0%,rgba(255,255,255,0.1) 50%,transparent 100%)'; }

  // ---------------------------------------------------------------------------
  // 5. getScoreColor
  // ---------------------------------------------------------------------------

  /**
   * Returns color metadata based on a 0-100 score value.
   * @param {number} value
   * @returns {{ color: string, gradient: string, class: string }}
   */
  function getScoreColor(value) {
    if (value >= 70) {
      return { color: '#10b981', gradient: 'gradient-success', class: 'high' };
    }
    if (value >= 30) {
      return { color: '#f59e0b', gradient: 'gradient-warning', class: 'medium' };
    }
    return { color: '#ef4444', gradient: 'gradient-error', class: 'low' };
  }

  // ---------------------------------------------------------------------------
  // 1. createProgressRing
  // ---------------------------------------------------------------------------

  /**
   * Circular progress ring rendered as an inline SVG string.
   *
   * @param {number}  value        Current value (e.g. 72.5)
   * @param {number}  max          Maximum value (e.g. 100)
   * @param {number}  size         Diameter in px
   * @param {number}  [strokeWidth=6] Ring thickness
   * @param {object}  [options={}]
   * @param {string}  [options.color]      Stroke color (auto if omitted)
   * @param {string}  [options.label]      Small label below value
   * @param {boolean} [options.showValue=true]
   * @param {boolean} [options.animated=true]
   * @param {string}  [options.className]
   * @returns {string} HTML/SVG string
   */
  function createProgressRing(value, max, size, strokeWidth, options) {
    var opts = options || {};
    var sw = strokeWidth || 6;
    if (size <= 60) sw = strokeWidth || 4;      // small preset
    else if (size >= 100) sw = strokeWidth || 8; // large preset

    var pct = clamp(value / (max || 1), 0, 1);
    var radius = (size - sw) / 2;
    var circumference = 2 * Math.PI * radius;
    var dashOffset = circumference * (1 - pct);
    var center = size / 2;

    var color = opts.color || getScoreColor((value / (max || 1)) * 100).color;
    var showValue = opts.showValue !== false;
    var animated = opts.animated !== false;
    var id = 'pr-' + uid();
    var cls = opts.className ? ' class="' + opts.className + '"' : '';

    var valueFontSize = Math.round(size * 0.22);
    var labelFontSize = Math.round(size * 0.12);

    var displayValue = max === 100 ? Math.round(value) : parseFloat(value).toFixed(1);

    // Use CSS keyframes for animation instead of inline scripts (innerHTML ignores <script>)
    var svg = '';
    if (animated) {
      svg += '<style>@keyframes ' + id + '{from{stroke-dashoffset:' + circumference + '}to{stroke-dashoffset:' + dashOffset + '}}</style>';
    }

    svg += '<svg' + cls + ' width="' + size + '" height="' + size +
      '" viewBox="0 0 ' + size + ' ' + size + '" style="display:inline-block;vertical-align:middle">';

    // Background track
    svg += '<circle cx="' + center + '" cy="' + center + '" r="' + radius +
      '" fill="none" stroke="' + trackColor() + '" stroke-width="' + sw + '"/>';

    // Foreground ring — use CSS animation for fill
    svg += '<circle cx="' + center + '" cy="' + center + '" r="' + radius +
      '" fill="none" stroke="' + color + '" stroke-width="' + sw +
      '" stroke-linecap="round"' +
      ' stroke-dasharray="' + circumference + '"' +
      ' stroke-dashoffset="' + dashOffset + '"' +
      ' transform="rotate(-90 ' + center + ' ' + center + ')"';
    if (animated) {
      svg += ' style="animation:' + id + ' 1s ease-out forwards"';
    }
    svg += '/>';

    // Glow effect for larger rings
    if (size >= 80) {
      svg += '<circle cx="' + center + '" cy="' + center + '" r="' + radius +
        '" fill="none" stroke="' + color + '" stroke-width="' + (sw + 4) +
        '" stroke-linecap="round" opacity="0.15"' +
        ' stroke-dasharray="' + circumference + '"' +
        ' stroke-dashoffset="' + dashOffset + '"' +
        ' transform="rotate(-90 ' + center + ' ' + center + ')"';
      if (animated) {
        svg += ' style="animation:' + id + ' 1s ease-out forwards"';
      }
      svg += '/>';
    }

    // Center text
    if (showValue) {
      svg += '<text x="' + center + '" y="' + (opts.label ? center - labelFontSize * 0.3 : center) +
        '" text-anchor="middle" dominant-baseline="central"' +
        ' fill="' + textColor() + '" font-size="' + valueFontSize + '" font-weight="700">' +
        displayValue + '</text>';
    }
    if (opts.label) {
      var ly = showValue ? center + valueFontSize * 0.7 : center;
      svg += '<text x="' + center + '" y="' + ly +
        '" text-anchor="middle" dominant-baseline="central"' +
        ' fill="' + textColorMuted() + '" font-size="' + labelFontSize + '">' +
        opts.label + '</text>';
    }

    svg += '</svg>';

    return svg;
  }

  // ---------------------------------------------------------------------------
  // 2. createSparkline
  // ---------------------------------------------------------------------------

  /**
   * Mini area sparkline chart. No axes or labels.
   *
   * @param {number[]} data       Array of numeric values
   * @param {number}   [width=80]
   * @param {number}   [height=32]
   * @param {object}   [options={}]
   * @param {string}   [options.color='#6366f1']
   * @param {number}   [options.fillOpacity=0.2]
   * @param {string}   [options.className]
   * @returns {string} SVG HTML string
   */
  function createSparkline(data, width, height, options) {
    var w = width || 80;
    var h = height || 32;
    var opts = options || {};
    var color = opts.color || '#6366f1';
    var fillOpacity = opts.fillOpacity !== undefined ? opts.fillOpacity : 0.2;
    var cls = opts.className ? ' class="' + opts.className + '"' : '';
    var gradId = 'sg-' + uid();

    if (!data || data.length < 2) {
      return '<svg' + cls + ' width="' + w + '" height="' + h + '"></svg>';
    }

    var min = Math.min.apply(null, data);
    var max = Math.max.apply(null, data);
    var range = max - min || 1;
    var pad = 2; // small internal padding

    var points = [];
    for (var i = 0; i < data.length; i++) {
      var x = pad + (i / (data.length - 1)) * (w - pad * 2);
      var y = h - pad - ((data[i] - min) / range) * (h - pad * 2);
      points.push(x.toFixed(1) + ',' + y.toFixed(1));
    }

    var polyline = points.join(' ');
    // Closed polygon for the area fill
    var areaPoints = polyline +
      ' ' + (w - pad).toFixed(1) + ',' + (h - pad) +
      ' ' + pad.toFixed(1) + ',' + (h - pad);

    var svg = '<svg' + cls + ' width="' + w + '" height="' + h +
      '" viewBox="0 0 ' + w + ' ' + h + '" style="display:block">';

    // Gradient definition
    svg += '<defs><linearGradient id="' + gradId + '" x1="0" x2="0" y1="0" y2="1">' +
      '<stop offset="0%" stop-color="' + color + '" stop-opacity="' + fillOpacity + '"/>' +
      '<stop offset="100%" stop-color="' + color + '" stop-opacity="0"/>' +
      '</linearGradient></defs>';

    // Area fill
    svg += '<polygon points="' + areaPoints + '" fill="url(#' + gradId + ')"/>';

    // Line
    svg += '<polyline points="' + polyline +
      '" fill="none" stroke="' + color + '" stroke-width="1.5" stroke-linejoin="round"/>';

    svg += '</svg>';
    return svg;
  }

  // ---------------------------------------------------------------------------
  // 3. createGradientBar
  // ---------------------------------------------------------------------------

  /**
   * Animated horizontal gradient progress bar.
   *
   * @param {number}  value
   * @param {number}  max
   * @param {object}  [options={}]
   * @param {string}  [options.colorStart]
   * @param {string}  [options.colorEnd]
   * @param {number}  [options.height=6]
   * @param {boolean} [options.animated=true]
   * @param {boolean} [options.showLabel=false]
   * @param {string}  [options.className]
   * @returns {string} HTML string
   */
  function createGradientBar(value, max, options) {
    var opts = options || {};
    var pct = clamp((value / (max || 1)) * 100, 0, 100);
    var h = opts.height || 6;
    var animated = opts.animated !== false;
    var barId = 'gb-' + uid();
    var cls = opts.className ? ' ' + opts.className : '';

    var sc = getScoreColor(pct);
    var colorStart = opts.colorStart || sc.color;
    var colorEnd = opts.colorEnd || colorStart;

    // Use CSS keyframes instead of inline scripts (innerHTML ignores <script>)
    var wrapper = '';
    if (animated) {
      wrapper += '<style>@keyframes ' + barId + '{from{width:0%}to{width:' + pct + '%}}</style>';
    }

    wrapper += '<div class="dat-bar-wrap' + cls + '" style="position:relative;width:100%;' +
      'height:' + h + 'px;border-radius:' + (h / 2) + 'px;' +
      'background:' + trackColor() + ';overflow:hidden">';

    // Fill bar — always set final width, use CSS animation for entrance
    wrapper += '<div style="position:absolute;top:0;left:0;height:100%;' +
      'width:' + pct + '%;border-radius:' + (h / 2) + 'px;' +
      'background:linear-gradient(90deg,' + colorStart + ',' + colorEnd + ');' +
      (animated ? 'animation:' + barId + ' 0.8s ease-out' : '') + '"></div>';

    // Shimmer overlay
    wrapper += '<div style="position:absolute;top:0;left:0;width:100%;height:100%;' +
      'background:' + shimmerOverlay() + ';' +
      'pointer-events:none"></div>';

    wrapper += '</div>';

    // Optional label
    if (opts.showLabel) {
      wrapper = '<div style="display:flex;align-items:center;gap:8px">' + wrapper +
        '<span style="color:' + textColorFaint() + ';font-size:12px;white-space:nowrap">' +
        Math.round(pct) + '%</span></div>';
    }

    return wrapper;
  }

  // ---------------------------------------------------------------------------
  // 4. createMiniDonut
  // ---------------------------------------------------------------------------

  /**
   * Small donut chart using stroke-dasharray on SVG circles.
   *
   * @param {{ value: number, color: string, label?: string }[]} segments
   * @param {number}  [size=48]
   * @param {object}  [options={}]
   * @param {number}  [options.strokeWidth=5]
   * @param {string}  [options.className]
   * @param {string}  [options.centerText]
   * @returns {string} SVG HTML string
   */
  function createMiniDonut(segments, size, options) {
    var s = size || 48;
    var opts = options || {};
    var sw = opts.strokeWidth || 5;
    var cls = opts.className ? ' class="' + opts.className + '"' : '';
    var center = s / 2;
    var radius = (s - sw) / 2;
    var circumference = 2 * Math.PI * radius;

    var total = 0;
    for (var i = 0; i < segments.length; i++) {
      total += segments[i].value;
    }
    if (total === 0) total = 1; // avoid divide-by-zero

    var svg = '<svg' + cls + ' width="' + s + '" height="' + s +
      '" viewBox="0 0 ' + s + ' ' + s + '" style="display:block">';

    // Background track
    svg += '<circle cx="' + center + '" cy="' + center + '" r="' + radius +
      '" fill="none" stroke="' + trackColorLight() + '" stroke-width="' + sw + '"/>';

    // Each segment as a circle with dasharray
    var offset = 0;
    for (var j = 0; j < segments.length; j++) {
      var seg = segments[j];
      var segLen = (seg.value / total) * circumference;
      var gap = circumference - segLen;

      svg += '<circle cx="' + center + '" cy="' + center + '" r="' + radius +
        '" fill="none" stroke="' + seg.color + '" stroke-width="' + sw +
        '" stroke-dasharray="' + segLen.toFixed(2) + ' ' + gap.toFixed(2) +
        '" stroke-dashoffset="' + (-offset).toFixed(2) +
        '" transform="rotate(-90 ' + center + ' ' + center + ')"/>';

      offset += segLen;
    }

    // Optional center text
    if (opts.centerText) {
      var fontSize = Math.round(s * 0.24);
      svg += '<text x="' + center + '" y="' + center +
        '" text-anchor="middle" dominant-baseline="central"' +
        ' fill="' + textColor() + '" font-size="' + fontSize + '" font-weight="600">' +
        opts.centerText + '</text>';
    }

    svg += '</svg>';
    return svg;
  }

  // ---------------------------------------------------------------------------
  // 6. createRadarChart
  // ---------------------------------------------------------------------------

  /**
   * 4-axis radar chart for trust pillars. Pure SVG.
   *
   * @param {{ label: string, value: number, shadowValue?: number }[]} axes
   *   Array of 4 axes: [Reliability, Performance, Compliance, Security]
   * @param {number}  [size=200]   Chart diameter in px
   * @param {object}  [options={}]
   * @param {string}  [options.color='#6366f1']       Data polygon color
   * @param {string}  [options.shadowColor='#10b981']  Shadow polygon color (optional overlay)
   * @param {number}  [options.max=100]                Max value per axis
   * @param {boolean} [options.animated=true]
   * @param {string}  [options.className]
   * @returns {string} SVG HTML string
   */
  function createRadarChart(axes, size, options) {
    var s = size || 200;
    var opts = options || {};
    var maxVal = opts.max || 100;
    var color = opts.color || '#6366f1';
    var shadowColor = opts.shadowColor || '#10b981';
    var animated = opts.animated !== false;
    var cls = opts.className ? ' class="' + opts.className + '"' : '';
    var id = 'rc-' + uid();

    // Add horizontal padding for left/right axis labels (Performance, Security)
    var labelPad = 70;
    var svgW = s + labelPad * 2;
    var svgH = s;
    var centerX = svgW / 2;
    var centerY = svgH / 2;
    var radius = (s - 40) / 2; // Chart radius unchanged
    var numAxes = axes.length || 4;

    // Angle for each axis (start at top, go clockwise)
    function getPoint(axisIndex, value) {
      var angle = (Math.PI * 2 * axisIndex / numAxes) - Math.PI / 2;
      var r = (value / maxVal) * radius;
      return {
        x: centerX + r * Math.cos(angle),
        y: centerY + r * Math.sin(angle)
      };
    }

    // Build grid rings at 25%, 50%, 75%, 100%
    var svg = '';
    if (animated) {
      svg += '<style>@keyframes ' + id + '-fade{from{opacity:0;transform:scale(0.8)}to{opacity:1;transform:scale(1)}}</style>';
    }

    svg += '<svg' + cls + ' width="' + svgW + '" height="' + svgH +
      '" viewBox="0 0 ' + svgW + ' ' + svgH + '" style="display:block">';

    // Grid rings (4 levels: 25, 50, 75, 100)
    var levels = [25, 50, 75, 100];
    for (var li = 0; li < levels.length; li++) {
      var gridPoints = [];
      for (var gi = 0; gi < numAxes; gi++) {
        var gp = getPoint(gi, levels[li]);
        gridPoints.push(gp.x.toFixed(1) + ',' + gp.y.toFixed(1));
      }
      svg += '<polygon points="' + gridPoints.join(' ') +
        '" fill="none" stroke="' + gridColor(li === levels.length - 1) +
        '" stroke-width="1"/>';
    }

    // Axis lines
    for (var ai = 0; ai < numAxes; ai++) {
      var ep = getPoint(ai, maxVal);
      svg += '<line x1="' + centerX + '" y1="' + centerY +
        '" x2="' + ep.x.toFixed(1) + '" y2="' + ep.y.toFixed(1) +
        '" stroke="' + axisLineColor() + '" stroke-width="1"/>';
    }

    // Shadow data polygon (if shadow values exist)
    var hasShadow = false;
    for (var si = 0; si < axes.length; si++) {
      if (axes[si].shadowValue !== undefined && axes[si].shadowValue !== null) {
        hasShadow = true;
        break;
      }
    }

    if (hasShadow) {
      var shadowPoints = [];
      for (var spi = 0; spi < axes.length; spi++) {
        var sv = axes[spi].shadowValue !== undefined && axes[spi].shadowValue !== null
          ? axes[spi].shadowValue : axes[spi].value;
        var sp = getPoint(spi, sv);
        shadowPoints.push(sp.x.toFixed(1) + ',' + sp.y.toFixed(1));
      }
      svg += '<polygon points="' + shadowPoints.join(' ') +
        '" fill="' + shadowColor + '" fill-opacity="0.1"' +
        ' stroke="' + shadowColor + '" stroke-width="1.5" stroke-dasharray="4 3"' +
        ' stroke-opacity="0.6"';
      if (animated) {
        svg += ' style="animation:' + id + '-fade 0.6s ease-out forwards;transform-origin:center"';
      }
      svg += '/>';
    }

    // Main data polygon
    var dataPoints = [];
    for (var di = 0; di < axes.length; di++) {
      var dp = getPoint(di, axes[di].value);
      dataPoints.push(dp.x.toFixed(1) + ',' + dp.y.toFixed(1));
    }

    svg += '<polygon points="' + dataPoints.join(' ') +
      '" fill="' + color + '" fill-opacity="0.15"' +
      ' stroke="' + color + '" stroke-width="2" stroke-linejoin="round"';
    if (animated) {
      svg += ' style="animation:' + id + '-fade 0.8s ease-out forwards;transform-origin:center"';
    }
    svg += '/>';

    // Data points (dots)
    for (var dpi = 0; dpi < axes.length; dpi++) {
      var dot = getPoint(dpi, axes[dpi].value);
      svg += '<circle cx="' + dot.x.toFixed(1) + '" cy="' + dot.y.toFixed(1) +
        '" r="3" fill="' + color + '" stroke="' + dotStrokeColor() + '" stroke-width="1"/>';
    }

    // Axis labels
    var labelRadius = radius + 16;
    for (var lbi = 0; lbi < axes.length; lbi++) {
      var labelAngle = (Math.PI * 2 * lbi / numAxes) - Math.PI / 2;
      var lx = centerX + labelRadius * Math.cos(labelAngle);
      var ly = centerY + labelRadius * Math.sin(labelAngle);
      var anchor = 'middle';
      if (lx < centerX - 5) anchor = 'end';
      else if (lx > centerX + 5) anchor = 'start';

      svg += '<text x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) +
        '" text-anchor="' + anchor + '" dominant-baseline="central"' +
        ' fill="' + textColorSubtle() + '" font-size="10" font-weight="500">' +
        axes[lbi].label + '</text>';
    }

    svg += '</svg>';
    return svg;
  }

  // ---------------------------------------------------------------------------
  // 7. animateNumber
  // ---------------------------------------------------------------------------

  /**
   * Animate a number counting up (or down) inside an element.
   *
   * @param {HTMLElement} element   Target DOM element
   * @param {number}      start    Starting value
   * @param {number}      end      Ending value
   * @param {number}      [duration=800] Duration in ms
   * @param {string}      [suffix='']    e.g. '%', 'ms'
   */
  function animateNumber(element, start, end, duration, suffix) {
    if (!element) return;
    var dur = duration || 800;
    var sfx = suffix || '';
    var startTime = null;
    var isFloat = String(end).indexOf('.') !== -1;

    function step(timestamp) {
      if (!startTime) startTime = timestamp;
      var progress = Math.min((timestamp - startTime) / dur, 1);
      // Ease-out quad
      var eased = 1 - (1 - progress) * (1 - progress);
      var current = start + (end - start) * eased;
      element.textContent = (isFloat ? current.toFixed(1) : Math.round(current)) + sfx;
      if (progress < 1) {
        requestAnimationFrame(step);
      }
    }

    requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------------------
  // 8. createAgentIcon — Enterprise state-aware agent icons
  // ---------------------------------------------------------------------------

  /**
   * Compute flat-top hexagon vertex points as an SVG "points" string.
   * @param {number} cx  Center X
   * @param {number} cy  Center Y
   * @param {number} r   Circumradius
   * @returns {string}  "x1,y1 x2,y2 ..."
   */
  function hexPoints(cx, cy, r) {
    var pts = [];
    for (var i = 0; i < 6; i++) {
      var angle = Math.PI / 180 * (60 * i - 30); // flat-top: start at -30°
      pts.push(
        (cx + r * Math.cos(angle)).toFixed(2) + ',' +
        (cy + r * Math.sin(angle)).toFixed(2)
      );
    }
    return pts.join(' ');
  }

  /**
   * Determine icon state from an agent data object.
   * @param {object} agent  Agent object with reputation/investigationState
   * @returns {string}  'active'|'quarantine'|'dvn'|'blacklisted'
   */
  function agentIconState(agent) {
    if (!agent) return 'active';
    var invState = (agent.reputation && agent.reputation.investigationState)
      || agent.investigationState;
    if (invState === 'blacklisted') return 'blacklisted';
    if (invState === 'frozen' || invState === 'investigating') return 'quarantine';
    return 'active';
  }

  /**
   * Enterprise agent icon — hexagonal nucleus with state-dependent overlays.
   *
   * States:
   *   active      — Hex core + dashed orbit + 6 orbital nodes (rotating)
   *   quarantine  — Hex core (dimmed amber) + hex shield outline (shimmer)
   *   dvn         — Hex core (cyan) + 4 verifier nodes with dashed connections (pulse)
   *   blacklisted — Hex core (red, dimmed) + shatter fragments + no-entry overlay
   *
   * @param {string}  state   'active'|'quarantine'|'dvn'|'blacklisted'
   * @param {number}  [size=40]  Rendered width/height in px
   * @param {object}  [options]
   * @param {number}  [options.trustScore]  0-100, drives halo color
   * @param {boolean} [options.animated=true]
   * @param {string}  [options.className]
   * @returns {string} HTML string (div wrapper + SVG)
   */
  function createAgentIcon(state, size, options) {
    var s = size || 40;
    var opts = options || {};
    var st = state || 'active';
    var animated = opts.animated !== false;
    var id = 'ai-' + uid();

    // Halo class based on trust score
    var haloClass = '';
    if (typeof opts.trustScore === 'number') {
      if (opts.trustScore >= 70) haloClass = ' halo-high';
      else if (opts.trustScore >= 40) haloClass = ' halo-mid';
      else haloClass = ' halo-low';
    }

    var extraCls = opts.className ? ' ' + opts.className : '';

    // ViewBox is 32x32, SVG inset inside circular bg wrapper
    var svgSize = Math.round(s * 0.82);
    var cx = 16, cy = 16;
    var svg = '<svg width="' + svgSize + '" height="' + svgSize +
      '" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg" style="display:block">';

    // Gradient definitions
    svg += '<defs>';
    if (st === 'active') {
      svg += '<linearGradient id="' + id + '-core" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#4f46e5"/>' +
        '<stop offset="100%" stop-color="#818cf8"/>' +
        '</linearGradient>';
    } else if (st === 'quarantine') {
      svg += '<linearGradient id="' + id + '-core" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#b45309"/>' +
        '<stop offset="100%" stop-color="#f59e0b"/>' +
        '</linearGradient>';
    } else if (st === 'dvn') {
      svg += '<linearGradient id="' + id + '-core" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#0e7490"/>' +
        '<stop offset="100%" stop-color="#22d3ee"/>' +
        '</linearGradient>';
    } else { // blacklisted
      svg += '<linearGradient id="' + id + '-core" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#991b1b"/>' +
        '<stop offset="100%" stop-color="#ef4444"/>' +
        '</linearGradient>';
    }
    svg += '</defs>';

    // Build state-specific layers
    if (st === 'active') {
      svg += _buildActiveIcon(cx, cy, id, animated);
    } else if (st === 'quarantine') {
      svg += _buildQuarantineIcon(cx, cy, id, animated);
    } else if (st === 'dvn') {
      svg += _buildDvnIcon(cx, cy, id, animated);
    } else {
      svg += _buildBlacklistedIcon(cx, cy, id);
    }

    svg += '</svg>';

    return '<div class="dat-agent-icon ' + st + haloClass + extraCls +
      '" style="width:' + s + 'px;height:' + s + 'px">' + svg + '</div>';
  }

  /** Active state: hex core + orbital ring + 6 nodes */
  function _buildActiveIcon(cx, cy, id, animated) {
    var svg = '';

    // Dashed orbit ring (outermost, behind nodes)
    svg += '<g class="dat-icon-orbit">';
    svg += '<circle cx="' + cx + '" cy="' + cy + '" r="13.5" fill="none" ' +
      'stroke="#818cf8" stroke-width="0.5" stroke-dasharray="2 3" opacity="0.35"/>';

    // 6 orbital nodes at 60° intervals on r=13.5
    for (var i = 0; i < 6; i++) {
      var angle = Math.PI / 180 * (60 * i - 90); // start at top
      var nx = cx + 13.5 * Math.cos(angle);
      var ny = cy + 13.5 * Math.sin(angle);
      svg += '<circle cx="' + nx.toFixed(2) + '" cy="' + ny.toFixed(2) +
        '" r="1.5" fill="#818cf8" opacity="0.7"/>';
    }
    svg += '</g>';

    // Central hex core (r=9)
    svg += '<polygon points="' + hexPoints(cx, cy, 9) +
      '" fill="url(#' + id + '-core)" opacity="0.85"/>';

    // Inner hex ring (r=6) — structure detail
    svg += '<polygon points="' + hexPoints(cx, cy, 6) +
      '" fill="none" stroke="#c7d2fe" stroke-width="0.5" opacity="0.4"/>';

    // Inner-inner hex (r=3) — nucleus dot
    svg += '<polygon points="' + hexPoints(cx, cy, 3) +
      '" fill="#c7d2fe" opacity="0.5"/>';

    return svg;
  }

  /** Quarantine state: dimmed amber core + hex shield outline */
  function _buildQuarantineIcon(cx, cy, id, animated) {
    var svg = '';

    // Shield hex outline (r=14), dashed amber
    svg += '<g class="dat-icon-shield">';
    svg += '<polygon points="' + hexPoints(cx, cy, 14) +
      '" fill="none" stroke="#f59e0b" stroke-width="0.75" stroke-dasharray="3 2" opacity="0.7"/>';
    // Inner shield glow
    svg += '<polygon points="' + hexPoints(cx, cy, 12) +
      '" fill="rgba(245,158,11,0.06)" stroke="none"/>';
    svg += '</g>';

    // Central hex core (dimmed, r=9)
    svg += '<polygon points="' + hexPoints(cx, cy, 9) +
      '" fill="url(#' + id + '-core)" opacity="0.5"/>';

    // Inner hex ring
    svg += '<polygon points="' + hexPoints(cx, cy, 6) +
      '" fill="none" stroke="#fcd34d" stroke-width="0.5" opacity="0.3"/>';

    // Nucleus
    svg += '<polygon points="' + hexPoints(cx, cy, 3) +
      '" fill="#fcd34d" opacity="0.35"/>';

    return svg;
  }

  /** DVN state: hex core + 4 verifier connections */
  function _buildDvnIcon(cx, cy, id, animated) {
    var svg = '';

    // Connection lines + verifier nodes
    svg += '<g class="dat-icon-connections">';
    var cardinals = [
      [cx, cy - 13.5],  // top
      [cx + 13.5, cy],  // right
      [cx, cy + 13.5],  // bottom
      [cx - 13.5, cy]   // left
    ];
    for (var i = 0; i < cardinals.length; i++) {
      var vx = cardinals[i][0], vy = cardinals[i][1];
      // Dashed connection line
      svg += '<line x1="' + cx + '" y1="' + cy + '" x2="' + vx + '" y2="' + vy +
        '" stroke="#22d3ee" stroke-width="0.6" stroke-dasharray="2 2" opacity="0.6"/>';
      // Verifier node
      svg += '<circle cx="' + vx + '" cy="' + vy +
        '" r="1.8" fill="#22d3ee" opacity="0.8"/>';
    }
    svg += '</g>';

    // Central hex core (r=9)
    svg += '<polygon points="' + hexPoints(cx, cy, 9) +
      '" fill="url(#' + id + '-core)" opacity="0.85"/>';

    // Inner hex ring
    svg += '<polygon points="' + hexPoints(cx, cy, 6) +
      '" fill="none" stroke="#67e8f9" stroke-width="0.5" opacity="0.4"/>';

    // Nucleus
    svg += '<polygon points="' + hexPoints(cx, cy, 3) +
      '" fill="#67e8f9" opacity="0.5"/>';

    return svg;
  }

  /** Blacklisted state: shattered red core + no-entry symbol */
  function _buildBlacklistedIcon(cx, cy, id) {
    var svg = '';

    // Shattered fragments — small offset hexagons
    svg += '<polygon points="' + hexPoints(cx - 4, cy - 3, 3.5) +
      '" fill="#ef4444" opacity="0.2"/>';
    svg += '<polygon points="' + hexPoints(cx + 4, cy + 3, 3) +
      '" fill="#ef4444" opacity="0.15"/>';
    svg += '<polygon points="' + hexPoints(cx + 3, cy - 4, 2.5) +
      '" fill="#ef4444" opacity="0.12"/>';

    // Central hex core (dimmed, broken, r=9)
    svg += '<polygon points="' + hexPoints(cx, cy, 9) +
      '" fill="url(#' + id + '-core)" opacity="0.3"/>';

    // No-entry circle + slash
    svg += '<circle cx="' + cx + '" cy="' + cy + '" r="13" fill="none" ' +
      'stroke="#ef4444" stroke-width="1" opacity="0.6"/>';
    // Diagonal slash (top-right to bottom-left)
    var slashR = 13 * 0.707; // cos(45°)
    svg += '<line x1="' + (cx + slashR).toFixed(2) + '" y1="' + (cy - slashR).toFixed(2) +
      '" x2="' + (cx - slashR).toFixed(2) + '" y2="' + (cy + slashR).toFixed(2) +
      '" stroke="#ef4444" stroke-width="1" opacity="0.6" stroke-linecap="round"/>';

    return svg;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  window.DATCharts = {
    createProgressRing: createProgressRing,
    createSparkline: createSparkline,
    createGradientBar: createGradientBar,
    createMiniDonut: createMiniDonut,
    getScoreColor: getScoreColor,
    createRadarChart: createRadarChart,
    animateNumber: animateNumber,
    createAgentIcon: createAgentIcon,
    agentIconState: agentIconState
  };
})();
