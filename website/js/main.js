// ============================================================================
// DAT Platform Website - Main JavaScript
// ============================================================================

// Apply theme immediately to prevent flash
// Marketing pages are always dark — theme toggle only exists on dashboard
(function() {
  document.documentElement.classList.remove('light-theme');
})();

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initMobileMenu();
  initMegaDropdowns();
  initSmoothScroll();
  initNavbarScroll();
  initCodeTyping();
  initIntersectionObserver();
  initAuthNavigation();
  initVideoCard();
  initFeaturesToggle();
});

// Mobile Menu Toggle
function initMobileMenu() {
  const menuBtn = document.querySelector('.mobile-menu-btn');
  const navLinks = document.querySelector('.nav-links');
  const navActions = document.querySelector('.nav-actions');

  if (menuBtn) {
    menuBtn.addEventListener('click', () => {
      menuBtn.classList.toggle('active');

      // Create mobile menu if it doesn't exist
      let mobileMenu = document.querySelector('.mobile-menu');

      if (!mobileMenu) {
        mobileMenu = document.createElement('div');
        mobileMenu.className = 'mobile-menu';

        // Build mobile nav items — flatten dropdowns into accordions
        var items = '';
        navLinks.querySelectorAll(':scope > li').forEach(function(li) {
          var link = li.querySelector(':scope > a');
          var dropdown = li.querySelector('.mega-dropdown');
          if (dropdown) {
            items += '<li class="mobile-has-dropdown">';
            items += '<button class="mobile-dropdown-trigger">' + link.textContent.trim() + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="6 9 12 15 18 9"/></svg></button>';
            items += '<div class="mobile-dropdown-panel">';
            dropdown.querySelectorAll('.mega-dropdown-column').forEach(function(col) {
              var h4 = col.querySelector('h4');
              if (h4) items += '<div class="mobile-dropdown-heading">' + h4.textContent + '</div>';
              col.querySelectorAll('a').forEach(function(a) {
                items += '<a href="' + a.getAttribute('href') + '">' + a.textContent.trim() + '</a>';
              });
            });
            items += '</div></li>';
          } else {
            items += '<li><a href="' + link.getAttribute('href') + '">' + link.textContent.trim() + '</a></li>';
          }
        });

        mobileMenu.innerHTML = '<div class="mobile-menu-content"><ul class="nav-links">' + items + '</ul>' + navActions.outerHTML + '</div>';
        document.body.appendChild(mobileMenu);

        // Accordion toggles
        mobileMenu.querySelectorAll('.mobile-dropdown-trigger').forEach(function(btn) {
          btn.addEventListener('click', function() {
            var li = btn.parentElement;
            li.classList.toggle('open');
          });
        });

        // Close menu on link click
        mobileMenu.querySelectorAll('a').forEach(function(a) {
          a.addEventListener('click', function() {
            mobileMenu.classList.remove('active');
            menuBtn.classList.remove('active');
            document.body.style.overflow = '';
          });
        });

        // Add styles dynamically
        const style = document.createElement('style');
        style.textContent = `
          .mobile-menu {
            position: fixed;
            top: 72px;
            left: 0;
            right: 0;
            bottom: 0;
            background: rgba(10, 10, 15, 0.98);
            backdrop-filter: blur(20px);
            z-index: 999;
            display: none;
            padding: 2rem;
            overflow-y: auto;
          }
          .mobile-menu.active {
            display: block;
          }
          .mobile-menu .nav-links {
            display: flex;
            flex-direction: column;
            gap: 0.25rem;
            margin-bottom: 2rem;
            list-style: none;
            padding: 0;
          }
          .mobile-menu .nav-links > li > a {
            display: block;
            font-size: 1.125rem;
            padding: 12px 16px;
            border-radius: 8px;
            color: var(--color-text-secondary);
            text-decoration: none;
          }
          .mobile-menu .nav-links > li > a:hover {
            background: rgba(99, 102, 241, 0.1);
            color: #fff;
          }
          .mobile-dropdown-trigger {
            display: flex;
            align-items: center;
            justify-content: space-between;
            width: 100%;
            font-size: 1.125rem;
            padding: 12px 16px;
            border-radius: 8px;
            color: var(--color-text-secondary);
            background: none;
            border: none;
            cursor: pointer;
            text-align: left;
          }
          .mobile-dropdown-trigger:hover {
            background: rgba(99, 102, 241, 0.1);
            color: #fff;
          }
          .mobile-dropdown-trigger svg {
            transition: transform 200ms ease;
          }
          .mobile-has-dropdown.open .mobile-dropdown-trigger svg {
            transform: rotate(180deg);
          }
          .mobile-has-dropdown.open .mobile-dropdown-trigger {
            color: var(--color-primary);
          }
          .mobile-dropdown-panel {
            display: none;
            padding: 8px 0 8px 16px;
          }
          .mobile-has-dropdown.open .mobile-dropdown-panel {
            display: block;
          }
          .mobile-dropdown-heading {
            font-size: 0.6875rem;
            font-weight: 700;
            text-transform: uppercase;
            letter-spacing: 0.1em;
            color: var(--color-primary);
            padding: 12px 16px 4px;
          }
          .mobile-dropdown-panel a {
            display: block;
            font-size: 0.9375rem;
            padding: 8px 16px;
            border-radius: 6px;
            color: var(--color-text-secondary);
            text-decoration: none;
          }
          .mobile-dropdown-panel a:hover {
            background: rgba(99, 102, 241, 0.08);
            color: #fff;
          }
          .mobile-menu .nav-actions {
            display: flex;
            flex-direction: column;
            gap: 1rem;
          }
          .mobile-menu-btn.active span:nth-child(1) {
            transform: rotate(45deg) translate(5px, 5px);
          }
          .mobile-menu-btn.active span:nth-child(2) {
            opacity: 0;
          }
          .mobile-menu-btn.active span:nth-child(3) {
            transform: rotate(-45deg) translate(7px, -6px);
          }
        `;
        document.head.appendChild(style);
      }

      mobileMenu.classList.toggle('active');
      document.body.style.overflow = mobileMenu.classList.contains('active') ? 'hidden' : '';
    });
  }
}

// Mega Dropdown — keyboard accessibility + escape close
function initMegaDropdowns() {
  // Escape key closes any focused dropdown
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      var active = document.activeElement;
      if (active && active.closest('.has-dropdown')) {
        active.closest('.has-dropdown').querySelector(':scope > a').focus();
        active.closest('.has-dropdown').querySelector(':scope > a').blur();
      }
    }
  });

  // Set aria-expanded for accessibility
  document.querySelectorAll('.nav-links > li.has-dropdown > a').forEach(function(a) {
    a.setAttribute('aria-expanded', 'false');
    a.setAttribute('aria-haspopup', 'true');
    var li = a.parentElement;
    li.addEventListener('mouseenter', function() { a.setAttribute('aria-expanded', 'true'); });
    li.addEventListener('mouseleave', function() { a.setAttribute('aria-expanded', 'false'); });
  });
}

// Smooth Scroll for anchor links
function initSmoothScroll() {
  document.querySelectorAll('a[href^="#"]').forEach(anchor => {
    anchor.addEventListener('click', function (e) {
      const href = this.getAttribute('href');
      if (href === '#') return;

      e.preventDefault();
      const target = document.querySelector(href);

      if (target) {
        const navHeight = document.querySelector('.navbar').offsetHeight;
        const targetPosition = target.getBoundingClientRect().top + window.pageYOffset - navHeight;

        window.scrollTo({
          top: targetPosition,
          behavior: 'smooth'
        });

        // Close mobile menu if open
        const mobileMenu = document.querySelector('.mobile-menu');
        if (mobileMenu && mobileMenu.classList.contains('active')) {
          mobileMenu.classList.remove('active');
          document.querySelector('.mobile-menu-btn').classList.remove('active');
          document.body.style.overflow = '';
        }
      }
    });
  });
}

// Navbar background on scroll
function initNavbarScroll() {
  const navbar = document.querySelector('.navbar');
  const navPill = document.querySelector('.nav-pill');

  window.addEventListener('scroll', () => {
    const currentScroll = window.pageYOffset;

    // Once user scrolls past utility bar, pin navbar to top
    if (currentScroll > 32) {
      navbar.style.top = '0';
      if (navPill) {
        navPill.style.background = 'rgba(30, 30, 46, 0.95)';
        navPill.style.boxShadow = '0 4px 20px rgba(0, 0, 0, 0.3)';
      }
    } else {
      navbar.style.top = '32px';
      if (navPill) {
        navPill.style.background = 'rgba(30, 30, 46, 0.85)';
        navPill.style.boxShadow = 'none';
      }
    }
  });
}

// Code typing animation
function initCodeTyping() {
  const codeBlock = document.querySelector('.code-content code');
  if (!codeBlock) return;

  const originalHTML = codeBlock.innerHTML;
  const text = codeBlock.textContent;

  // Only animate if visible
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        // Animation could be added here
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.5 });

  observer.observe(codeBlock);
}

// Video Card Handler
function initVideoCard() {
  const playBtn = document.querySelector('.video-play-btn');
  if (playBtn) {
    playBtn.addEventListener('click', function() {
      // Future: open video modal or swap poster for <video>
      console.log('Video play clicked — video coming soon');
    });
  }
}

// Intersection Observer for animations (stagger per section, not global)
function initIntersectionObserver() {
  const sections = [
    '.problem-grid .problem-card',
    '.features-grid .feature-card:not(.hidden-card)',
    '.steps .step',
    '.use-cases-grid .use-case-card',
    '.architecture-diagram .arch-layer'
  ];

  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.style.opacity = '1';
        entry.target.style.transform = 'translateY(0)';
        observer.unobserve(entry.target);
      }
    });
  }, {
    threshold: 0.1,
    rootMargin: '0px 0px -50px 0px'
  });

  sections.forEach(selector => {
    document.querySelectorAll(selector).forEach((el, index) => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(20px)';
      el.style.transition = `opacity 0.5s ease ${index * 0.08}s, transform 0.5s ease ${index * 0.08}s`;
      observer.observe(el);
    });
  });
}

// Copy code to clipboard
function copyCode() {
  const codeText = document.querySelector('.cta-code code').textContent;
  navigator.clipboard.writeText(codeText).then(() => {
    const btn = document.querySelector('.copy-btn');
    const originalText = btn.textContent;
    btn.textContent = 'Copied!';
    btn.style.color = '#10b981';

    setTimeout(() => {
      btn.textContent = originalText;
      btn.style.color = '';
    }, 2000);
  });
}

// Parallax effect for hero background
window.addEventListener('scroll', () => {
  const hero = document.querySelector('.hero-bg');
  if (hero) {
    const scrolled = window.pageYOffset;
    hero.style.transform = `translateY(${scrolled * 0.3}px)`;
  }
});

// Add loading state for forms (future use)
function setLoading(button, isLoading) {
  if (isLoading) {
    button.disabled = true;
    button.dataset.originalText = button.textContent;
    button.innerHTML = `
      <svg class="spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" stroke-opacity="0.25"/>
        <path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/>
      </svg>
      Loading...
    `;
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText;
  }
}

// Theme — marketing pages are always dark (security brand identity)
// Dashboard has its own theme toggle via dashboard-theme.js
function initTheme() {
  document.documentElement.classList.remove('light-theme');
}

// ============================================================================
// Authentication Navigation - Show user profile when logged in
// ============================================================================

function initAuthNavigation() {
  const authToken = localStorage.getItem('dat_auth_token');
  const navActions = document.querySelector('.nav-actions');

  console.log('initAuthNavigation called, authToken:', authToken ? 'exists' : 'none', 'navActions:', navActions ? 'found' : 'not found');

  if (!navActions) {
    console.warn('nav-actions element not found');
    return;
  }

  // Check if user is logged in (token can start with 'dat_', 'session_', or be a JWT/other format)
  if (authToken && authToken.length > 0) {
    console.log('User is authenticated, updating nav...');
    // Get user info from localStorage
    const userStr = localStorage.getItem('dat_user');
    const orgStr = localStorage.getItem('dat_org');

    let userName = 'User';
    let userInitials = 'U';

    if (userStr) {
      try {
        const user = JSON.parse(userStr);
        userName = user.name || user.firstName || 'User';
        // Get initials safely
        userInitials = userName
          .split(' ')
          .map(n => n[0])
          .join('')
          .toUpperCase()
          .replace(/[^A-Z]/g, '')
          .substring(0, 2) || 'U';
      } catch (e) {
        console.warn('Failed to parse user data');
      }
    }

    // Replace Sign In/Get Started with user profile dropdown
    navActions.innerHTML = `
      <div class="nav-user-menu">
        <button class="nav-user-btn" aria-label="User menu">
          <span class="nav-user-avatar">${escapeHtmlNav(userInitials)}</span>
          <span class="nav-user-name">${escapeHtmlNav(userName)}</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="nav-user-chevron">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>
        <div class="nav-user-dropdown">
          <a href="/pages/dashboard.html" class="dropdown-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="7" height="7"></rect>
              <rect x="14" y="3" width="7" height="7"></rect>
              <rect x="14" y="14" width="7" height="7"></rect>
              <rect x="3" y="14" width="7" height="7"></rect>
            </svg>
            Dashboard
          </a>
          <a href="/pages/dashboard-agents.html" class="dropdown-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
              <line x1="9" y1="9" x2="15" y2="9"></line>
              <line x1="9" y1="15" x2="15" y2="15"></line>
            </svg>
            My Agents
          </a>
          <a href="/pages/dashboard-settings.html" class="dropdown-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
            </svg>
            Settings
          </a>
          <div class="dropdown-divider"></div>
          <button class="dropdown-item logout-item" data-action="logout-from-nav">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <polyline points="16 17 21 12 16 7"></polyline>
              <line x1="21" y1="12" x2="9" y2="12"></line>
            </svg>
            Sign Out
          </button>
        </div>
      </div>
    `;

    // Add dropdown toggle functionality
    const userBtn = navActions.querySelector('.nav-user-btn');
    const dropdown = navActions.querySelector('.nav-user-dropdown');

    if (userBtn && dropdown) {
      userBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        dropdown.classList.toggle('active');
      });

      // Close dropdown when clicking outside
      document.addEventListener('click', (e) => {
        if (!navActions.contains(e.target)) {
          dropdown.classList.remove('active');
        }
      });
    }

    // Add styles for user menu
    addUserMenuStyles();
    console.log('Nav updated to show user profile');
  } else {
    console.log('User not authenticated, showing Sign In buttons');
  }
}

// Escape HTML for nav display
function escapeHtmlNav(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Logout function for nav
function logoutFromNav() {
  localStorage.removeItem('dat_auth_token');
  localStorage.removeItem('dat_user');
  localStorage.removeItem('dat_org');
  localStorage.removeItem('dat_agents');
  document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  window.location.replace('/pages/login.html');
}

// Add styles for user menu in navigation
function addUserMenuStyles() {
  if (document.getElementById('nav-user-styles')) return;

  const style = document.createElement('style');
  style.id = 'nav-user-styles';
  style.textContent = `
    .nav-user-menu {
      position: relative;
    }

    .nav-user-btn {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      background: rgba(99, 102, 241, 0.1);
      border: 1px solid rgba(99, 102, 241, 0.3);
      border-radius: 9999px;
      padding: 0.375rem 0.75rem 0.375rem 0.375rem;
      cursor: pointer;
      transition: all 0.2s ease;
      color: var(--color-text, #ffffff);
    }

    .nav-user-btn:hover {
      background: rgba(99, 102, 241, 0.2);
      border-color: rgba(99, 102, 241, 0.5);
    }

    .nav-user-avatar {
      width: 32px;
      height: 32px;
      background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 0.75rem;
      font-weight: 600;
      color: white;
    }

    .nav-user-name {
      font-size: 0.875rem;
      font-weight: 500;
      max-width: 120px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .nav-user-chevron {
      width: 16px;
      height: 16px;
      opacity: 0.7;
      transition: transform 0.2s ease;
    }

    .nav-user-dropdown.active + .nav-user-btn .nav-user-chevron,
    .nav-user-btn:focus + .nav-user-dropdown.active ~ .nav-user-chevron {
      transform: rotate(180deg);
    }

    .nav-user-dropdown {
      position: absolute;
      top: calc(100% + 0.5rem);
      right: 0;
      min-width: 200px;
      background: rgba(26, 26, 46, 0.98);
      backdrop-filter: blur(20px);
      border: 1px solid rgba(99, 102, 241, 0.2);
      border-radius: 12px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
      opacity: 0;
      visibility: hidden;
      transform: translateY(-10px);
      transition: all 0.2s ease;
      z-index: 1000;
      overflow: hidden;
    }

    .nav-user-dropdown.active {
      opacity: 1;
      visibility: visible;
      transform: translateY(0);
    }

    .nav-user-dropdown .dropdown-item {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.75rem 1rem;
      color: rgba(255, 255, 255, 0.8);
      text-decoration: none;
      font-size: 0.875rem;
      transition: all 0.15s ease;
      border: none;
      background: none;
      width: 100%;
      text-align: left;
      cursor: pointer;
    }

    .nav-user-dropdown .dropdown-item:hover {
      background: rgba(99, 102, 241, 0.1);
      color: white;
    }

    .nav-user-dropdown .dropdown-item svg {
      width: 18px;
      height: 18px;
      opacity: 0.7;
    }

    .nav-user-dropdown .dropdown-divider {
      height: 1px;
      background: rgba(99, 102, 241, 0.2);
      margin: 0.25rem 0;
    }

    .nav-user-dropdown .logout-item {
      color: #ef4444;
    }

    .nav-user-dropdown .logout-item:hover {
      background: rgba(239, 68, 68, 0.1);
      color: #f87171;
    }

    @media (max-width: 768px) {
      .nav-user-name {
        display: none;
      }

      .nav-user-btn {
        padding: 0.25rem;
      }

      .nav-user-chevron {
        display: none;
      }
    }
  `;
  document.head.appendChild(style);
}

// Event delegation for migrated inline handlers
document.addEventListener('DOMContentLoaded', function() {
    // Nav logout
    document.addEventListener('click', function(e) {
        var btn = e.target.closest('[data-action]');
        if (!btn) return;
        if (btn.dataset.action === 'logout-from-nav') logoutFromNav();
    });

    // Index page: chatbot demo link and CTA copy button
    var chatbotDemoLink = document.getElementById('chatbotDemoLink');
    if (chatbotDemoLink) {
        chatbotDemoLink.addEventListener('click', function(e) {
            e.preventDefault();
            var bubble = document.getElementById('dat-chat-bubble');
            if (bubble) bubble.click();
        });
    }

    var ctaCopyBtn = document.getElementById('ctaCopyBtn');
    if (ctaCopyBtn) {
        ctaCopyBtn.addEventListener('click', function() {
            if (typeof copyCode === 'function') copyCode();
        });
    }
});

// Features Toggle
function initFeaturesToggle() {
  var btn = document.getElementById('featuresToggle');
  var grid = document.querySelector('.features-grid');
  if (!btn || !grid) return;

  btn.addEventListener('click', function() {
    var expanded = grid.classList.toggle('expanded');
    btn.innerHTML = expanded
      ? 'Show fewer features <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 15 12 9 18 15"/></svg>'
      : 'Show all 16 features <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>';

    // Animate revealed cards
    if (expanded) {
      var hiddenCards = grid.querySelectorAll('.hidden-card');
      hiddenCards.forEach(function(card, i) {
        card.style.opacity = '0';
        card.style.transform = 'translateY(20px)';
        setTimeout(function() {
          card.style.transition = 'opacity 0.4s ease, transform 0.4s ease';
          card.style.opacity = '1';
          card.style.transform = 'translateY(0)';
        }, i * 60);
      });
    }
  });
}
