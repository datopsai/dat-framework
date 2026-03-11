(function() {
  'use strict';

  // Tooltip
  var tooltip = document.getElementById('flowTooltip');
  var nodes = document.querySelectorAll('.flow-node');

  nodes.forEach(function(node) {
    var tip = node.getAttribute('data-tip');
    if (!tip) return;

    node.addEventListener('mouseenter', function(e) {
      tooltip.innerHTML = tip;
      tooltip.classList.add('visible');
      positionTooltip(e);
    });

    node.addEventListener('mousemove', function(e) {
      positionTooltip(e);
    });

    node.addEventListener('mouseleave', function() {
      tooltip.classList.remove('visible');
    });
  });

  function positionTooltip(e) {
    var x = e.clientX + 16;
    var y = e.clientY + 16;
    var tipW = tooltip.offsetWidth;
    var tipH = tooltip.offsetHeight;

    if (x + tipW > window.innerWidth - 20) {
      x = e.clientX - tipW - 16;
    }
    if (y + tipH > window.innerHeight - 20) {
      y = e.clientY - tipH - 16;
    }

    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
  }

  // Phase tab filtering
  var tabs = document.querySelectorAll('.phase-tab');
  var sections = document.querySelectorAll('.flow-section');

  tabs.forEach(function(tab) {
    tab.addEventListener('click', function() {
      var phase = tab.dataset.phase;

      // Update active tab
      tabs.forEach(function(t) { t.classList.remove('active'); });
      tab.classList.add('active');

      // Filter sections
      if (phase === 'all') {
        sections.forEach(function(s) { s.classList.remove('dimmed'); });
      } else {
        sections.forEach(function(s) {
          var phases = s.dataset.phases || '';
          if (phases.indexOf(phase) !== -1) {
            s.classList.remove('dimmed');
          } else {
            s.classList.add('dimmed');
          }
        });
      }
    });
  });

})();
