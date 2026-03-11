// ============================================================================
// DAT Platform - Authentication JavaScript
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
  initPasswordToggle();
  initPasswordStrength();
  initFormValidation();
  initVerificationForm();
  initCodeInputs();
  initAccountTypeToggle();
  initSSOCheck();
});

// Toggle password visibility
function initPasswordToggle() {
  const toggleButtons = document.querySelectorAll('.toggle-password');

  toggleButtons.forEach(button => {
    button.addEventListener('click', () => {
      const input = button.parentElement.querySelector('input');
      const eyeOpen = button.querySelector('.eye-open');
      const eyeClosed = button.querySelector('.eye-closed');

      if (input.type === 'password') {
        input.type = 'text';
        if (eyeOpen) eyeOpen.style.display = 'none';
        if (eyeClosed) eyeClosed.style.display = 'block';
      } else {
        input.type = 'password';
        if (eyeOpen) eyeOpen.style.display = 'block';
        if (eyeClosed) eyeClosed.style.display = 'none';
      }
    });
  });
}

// Password strength indicator
function initPasswordStrength() {
  const passwordInput = document.getElementById('password');
  const strengthFill = document.querySelector('.strength-fill');
  const strengthText = document.querySelector('.strength-text');

  if (!passwordInput || !strengthFill) return;

  passwordInput.addEventListener('input', () => {
    const password = passwordInput.value;
    const strength = calculatePasswordStrength(password);

    strengthFill.className = 'strength-fill';

    if (password.length === 0) {
      strengthFill.style.width = '';
      strengthText.textContent = 'Use 8+ characters with mix of letters, numbers & symbols';
    } else if (strength < 2) {
      strengthFill.classList.add('weak');
      strengthText.textContent = 'Weak - Add uppercase, numbers, or symbols';
    } else if (strength < 4) {
      strengthFill.classList.add('medium');
      strengthText.textContent = 'Medium - Add more variety';
    } else {
      strengthFill.classList.add('strong');
      strengthText.textContent = 'Strong password';
    }
  });
}

function calculatePasswordStrength(password) {
  let strength = 0;

  if (password.length >= 8) strength++;
  if (password.length >= 12) strength++;
  if (/[a-z]/.test(password)) strength++;
  if (/[A-Z]/.test(password)) strength++;
  if (/[0-9]/.test(password)) strength++;
  if (/[^a-zA-Z0-9]/.test(password)) strength++;

  return strength;
}

// Form validation
function initFormValidation() {
  const loginForm = document.getElementById('loginForm');
  const signupForm = document.getElementById('signupForm');

  if (loginForm) {
    loginForm.addEventListener('submit', handleLogin);
  }

  if (signupForm) {
    signupForm.addEventListener('submit', handleSignup);
  }
}

// Initialize verification form
function initVerificationForm() {
  const verifyForm = document.getElementById('verifyEmailForm');
  if (verifyForm) {
    verifyForm.addEventListener('submit', handleVerifyEmail);
  }

  const resendBtn = document.getElementById('resendBtn');
  if (resendBtn) {
    resendBtn.addEventListener('click', resendVerificationEmail);
  }

  // Populate email display on verification page
  const emailDisplay = document.getElementById('verificationEmail');
  const pendingEmail = sessionStorage.getItem('dat_pending_email');
  if (emailDisplay && pendingEmail) {
    emailDisplay.textContent = pendingEmail;
  }
}

// Initialize code input boxes (6-digit code entry)
function initCodeInputs() {
  const codeInputs = document.querySelectorAll('.code-input');
  if (codeInputs.length === 0) return;

  codeInputs.forEach((input, index) => {
    // Auto-focus next input on entry
    input.addEventListener('input', (e) => {
      const value = e.target.value;
      if (value.length === 1 && index < codeInputs.length - 1) {
        codeInputs[index + 1].focus();
      }
      // If all inputs filled, auto-submit
      if (index === codeInputs.length - 1 && value.length === 1) {
        let allFilled = true;
        codeInputs.forEach(inp => { if (!inp.value) allFilled = false; });
        if (allFilled) {
          const form = document.getElementById('verifyEmailForm');
          if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      }
    });

    // Handle backspace to go to previous input
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !e.target.value && index > 0) {
        codeInputs[index - 1].focus();
        codeInputs[index - 1].value = '';
      }
    });

    // Handle paste
    input.addEventListener('paste', (e) => {
      e.preventDefault();
      const pastedData = (e.clipboardData || window.clipboardData).getData('text').trim();
      if (/^\d{6}$/.test(pastedData)) {
        pastedData.split('').forEach((char, i) => {
          if (codeInputs[i]) {
            codeInputs[i].value = char;
          }
        });
        codeInputs[5].focus();
        // Auto-submit after paste
        setTimeout(() => {
          const form = document.getElementById('verifyEmailForm');
          if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
        }, 200);
      }
    });

    // Only allow digits
    input.addEventListener('keypress', (e) => {
      if (!/\d/.test(e.key)) {
        e.preventDefault();
      }
    });
  });
}

async function handleLogin(e) {
  e.preventDefault();

  const form = e.target;
  const email = form.querySelector('#email').value;
  const password = form.querySelector('#password').value;
  const submitBtn = form.querySelector('button[type="submit"]');

  // Clear previous errors
  clearErrors(form);

  // Validate
  let hasErrors = false;

  if (!isValidEmail(email)) {
    showError(form.querySelector('#email'), 'Please enter a valid email address');
    hasErrors = true;
  }

  if (password.length < 6) {
    showError(form.querySelector('#password'), 'Password must be at least 6 characters');
    hasErrors = true;
  }

  if (hasErrors) return;

  // Show loading state
  setLoading(submitBtn, true);

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    // Try to authenticate with backend
    const loginResponse = await fetch(`${apiBase}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const loginData = await loginResponse.json();

    if (loginResponse.ok && loginData.success) {
      // ── 2FA gate ──────────────────────────────────────────────
      if (loginData.data.requires2FA) {
        // Hide login form, show 2FA step
        document.getElementById('loginForm').style.display = 'none';
        document.getElementById('twoFactorStep').style.display = 'block';

        // Store challenge data for the verify call
        window._2faData = {
          userId: loginData.data.userId,
          challengeToken: loginData.data.challengeToken,
          email: email,
        };

        // Set up 2FA form handler
        const twoFactorForm = document.getElementById('twoFactorForm');
        if (twoFactorForm && !twoFactorForm._bound) {
          twoFactorForm._bound = true;
          twoFactorForm.addEventListener('submit', handle2FAVerify);
        }

        // Back to login link
        const backLink = document.getElementById('backToLogin');
        if (backLink) {
          backLink.addEventListener('click', function(ev) {
            ev.preventDefault();
            document.getElementById('twoFactorStep').style.display = 'none';
            document.getElementById('loginForm').style.display = 'block';
            window._2faData = null;
          });
        }

        setLoading(submitBtn, false);
        return;
      }

      // Clear stale cached data from previous sessions
      localStorage.removeItem('dat_agents');

      // Login successful - store user data
      localStorage.setItem('dat_user', JSON.stringify({
        id: loginData.data.user.id,
        email: loginData.data.user.email,
        name: loginData.data.user.firstName + ' ' + loginData.data.user.lastName,
        firstName: loginData.data.user.firstName,
        lastName: loginData.data.user.lastName,
        role: loginData.data.user.role,
        permissions: loginData.data.user.permissions || [],
      }));

      // Store organization data if available
      if (loginData.data.organization) {
        localStorage.setItem('dat_org', JSON.stringify({
          id: loginData.data.organization.id,
          did: loginData.data.organization.did,
          name: loginData.data.organization.name,
          apiKey: loginData.data.apiKey  // Store the session API key with org
        }));
      }

      // Use the API key from login response for API authentication
      const authToken = loginData.data.apiKey || loginData.data.token || `session_${loginData.data.user.id}`;
      localStorage.setItem('dat_auth_token', authToken);

      // Fetch saved preferences from server so they persist across browsers
      try {
        if (window.DAT_API) {
          DAT_API.authToken = authToken;
          const prefs = await DAT_API.preferences.get();
          if (prefs.success && prefs.data) {
            localStorage.setItem('dat_settings', JSON.stringify(prefs.data));
          }
        }
      } catch (e) { /* ignore - defaults will apply */ }

      // Redirect to dashboard
      window.location.replace('/pages/dashboard.html');
    } else {
      // Check for SSO enforcement (403 SSO_REQUIRED)
      if (loginResponse.status === 403 && loginData.error?.code === 'SSO_REQUIRED') {
        showSSOElements(loginData.error.idpType, null, true);
        showFormMessage(form, 'This account requires SSO login. Please use the SSO button below.', 'error');
        return;
      }

      // Check for account pending approval
      if (loginResponse.status === 403 && loginData.error?.code === 'ACCOUNT_PENDING') {
        window.location.replace('/pages/pending-approval.html');
        return;
      }

      // Check for account rejected
      if (loginResponse.status === 403 && loginData.error?.code === 'ACCOUNT_REJECTED') {
        showFormMessage(form, 'Your registration was not approved. Please contact support@datops.ai for more information.', 'error');
        return;
      }

      // Check if this is an email verification error
      const errorMsg = loginData.error?.message || 'Invalid email or password';
      if (errorMsg.includes('verify your email')) {
        // Redirect to verification page
        sessionStorage.setItem('dat_pending_email', email);
        showFormMessage(form, errorMsg + ' <a href="/pages/verify-email.html" style="color: #818cf8; text-decoration: underline;">Go to verification</a>', 'error');
      } else {
        showFormMessage(form, errorMsg, 'error');
      }
    }
  } catch (error) {
    console.error('Login error:', error);
    showFormMessage(form, 'Unable to connect to server. Please try again.', 'error');
  } finally {
    setLoading(submitBtn, false);
  }
}

// ============================================================================
// 2FA Verification Handler
// ============================================================================

async function handle2FAVerify(e) {
  e.preventDefault();

  const form = e.target;
  const code = document.getElementById('totpCode').value.trim().replace(/-/g, '');
  const submitBtn = form.querySelector('button[type="submit"]');

  if (!code) {
    showFormMessage(form, 'Please enter a verification code', 'error');
    return;
  }

  if (!window._2faData) {
    showFormMessage(form, 'Verification session expired. Please log in again.', 'error');
    return;
  }

  setLoading(submitBtn, true);

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    const response = await fetch(`${apiBase}/api/v1/auth/2fa/verify`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: window._2faData.userId,
        challengeToken: window._2faData.challengeToken,
        code,
      }),
    });

    const data = await response.json();

    if (response.ok && data.success) {
      // Clear stale cached data
      localStorage.removeItem('dat_agents');

      // Store user data
      localStorage.setItem('dat_user', JSON.stringify({
        id: data.data.user.id,
        email: data.data.user.email,
        name: data.data.user.firstName + ' ' + data.data.user.lastName,
        firstName: data.data.user.firstName,
        lastName: data.data.user.lastName,
        role: data.data.user.role,
        permissions: data.data.user.permissions || [],
      }));

      if (data.data.organization) {
        localStorage.setItem('dat_org', JSON.stringify({
          id: data.data.organization.id,
          did: data.data.organization.did,
          name: data.data.organization.name,
          apiKey: data.data.apiKey,
        }));
      }

      const authToken = data.data.apiKey || data.data.token;
      localStorage.setItem('dat_auth_token', authToken);

      // Fetch preferences
      try {
        if (window.DAT_API) {
          DAT_API.authToken = authToken;
          const prefs = await DAT_API.preferences.get();
          if (prefs.success && prefs.data) {
            localStorage.setItem('dat_settings', JSON.stringify(prefs.data));
          }
        }
      } catch (e) { /* ignore */ }

      window.location.replace('/pages/dashboard.html');
    } else {
      // Handle account pending/rejected during 2FA flow
      if (response.status === 403 && data.error?.code === 'ACCOUNT_PENDING') {
        localStorage.setItem('dat_pending_email', window._2faData.email || '');
        window.location.replace('/pages/pending-approval.html');
        return;
      }
      if (response.status === 403 && data.error?.code === 'ACCOUNT_REJECTED') {
        showFormMessage(form, 'Your registration was not approved. Please contact support for more information.', 'error');
        return;
      }

      const errorMsg = data.error?.message || 'Invalid verification code';
      showFormMessage(form, errorMsg, 'error');
      document.getElementById('totpCode').value = '';
      document.getElementById('totpCode').focus();
    }
  } catch (error) {
    console.error('2FA verification error:', error);
    showFormMessage(form, 'Unable to verify. Please try again.', 'error');
  } finally {
    setLoading(submitBtn, false);
  }
}

// Account type toggle (Individual / Organization)
function initAccountTypeToggle() {
  const toggle = document.getElementById('accountTypeToggle');
  if (!toggle) return;

  const buttons = toggle.querySelectorAll('.account-type-btn');
  const orgGroup = document.getElementById('orgNameGroup');
  const orgInput = document.getElementById('organization');
  const emailLabel = document.getElementById('emailLabel');
  const emailInput = document.getElementById('email');

  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      buttons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const type = btn.dataset.type;
      if (type === 'organization') {
        if (orgGroup) orgGroup.style.display = '';
        if (emailLabel) emailLabel.textContent = 'Work email';
        if (emailInput) emailInput.placeholder = 'you@company.com';
      } else {
        if (orgGroup) orgGroup.style.display = 'none';
        if (orgInput) orgInput.value = '';
        if (emailLabel) emailLabel.textContent = 'Email';
        if (emailInput) emailInput.placeholder = 'you@email.com';
      }
    });
  });
}

// ============================================================================
// SSO (SAML) Login Flow
// ============================================================================

function initSSOCheck() {
  const emailInput = document.getElementById('email');
  const loginForm = document.getElementById('loginForm');
  if (!emailInput || !loginForm) return;

  // Check for sso_error URL param (redirect from failed ACS)
  const urlParams = new URLSearchParams(window.location.search);
  const ssoError = urlParams.get('sso_error');
  if (ssoError) {
    showFormMessage(loginForm, decodeURIComponent(ssoError), 'error');
    // Clean URL
    window.history.replaceState({}, '', window.location.pathname);
  }

  let ssoCheckTimeout = null;

  // On email blur or input pause, check if domain has SSO
  emailInput.addEventListener('blur', () => {
    const email = emailInput.value.trim();
    if (isValidEmail(email)) {
      checkSSODomain(email);
    }
  });

  emailInput.addEventListener('input', () => {
    clearTimeout(ssoCheckTimeout);
    const email = emailInput.value.trim();
    if (isValidEmail(email)) {
      ssoCheckTimeout = setTimeout(() => checkSSODomain(email), 800);
    } else {
      hideSSOElements();
    }
  });
}

async function checkSSODomain(email) {
  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    const response = await fetch(`${apiBase}/api/v1/auth/saml/check-domain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });

    const data = await response.json();

    if (response.ok && data.success && data.data?.ssoEnabled) {
      showSSOElements(data.data.idpType, data.data.orgName, data.data.enforceSSO);
    } else {
      hideSSOElements();
    }
  } catch (err) {
    // Silently fail — SSO check is optional enhancement
    console.debug('SSO domain check failed:', err.message);
  }
}

function showSSOElements(idpType, orgName, enforceSSO) {
  const ssoDivider = document.getElementById('ssoDivider');
  const ssoButtons = document.getElementById('ssoButtons');
  const ssoButtonText = document.getElementById('ssoButtonText');
  const ssoEnforceMsg = document.getElementById('ssoEnforceMsg');
  const passwordGroup = document.querySelector('#password')?.closest('.form-group');
  const submitBtn = document.querySelector('#loginForm button[type="submit"]');

  // Show SSO elements
  if (ssoDivider) ssoDivider.style.display = '';
  if (ssoButtons) ssoButtons.style.display = '';

  // Set IdP-specific icon and text
  const iconOkta = document.getElementById('ssoIconOkta');
  const iconAzure = document.getElementById('ssoIconAzure');
  const iconGeneric = document.getElementById('ssoIconGeneric');

  // Hide all icons first
  if (iconOkta) iconOkta.style.display = 'none';
  if (iconAzure) iconAzure.style.display = 'none';
  if (iconGeneric) iconGeneric.style.display = 'none';

  if (idpType === 'okta') {
    if (iconOkta) iconOkta.style.display = '';
    if (ssoButtonText) ssoButtonText.textContent = 'Sign in with Okta';
  } else if (idpType === 'azure') {
    if (iconAzure) iconAzure.style.display = '';
    if (ssoButtonText) ssoButtonText.textContent = 'Sign in with Azure AD';
  } else {
    if (iconGeneric) iconGeneric.style.display = '';
    if (ssoButtonText) ssoButtonText.textContent = orgName ? `Sign in with ${orgName} SSO` : 'Sign in with SSO';
  }

  // If enforceSSO, hide password field and submit button
  if (enforceSSO) {
    if (passwordGroup) passwordGroup.style.display = 'none';
    if (submitBtn) submitBtn.style.display = 'none';
    if (ssoEnforceMsg) ssoEnforceMsg.style.display = '';
    if (ssoDivider) ssoDivider.style.display = 'none'; // No divider needed when password is hidden
  } else {
    if (passwordGroup) passwordGroup.style.display = '';
    if (submitBtn) submitBtn.style.display = '';
    if (ssoEnforceMsg) ssoEnforceMsg.style.display = 'none';
  }
}

function hideSSOElements() {
  const ssoDivider = document.getElementById('ssoDivider');
  const ssoButtons = document.getElementById('ssoButtons');
  const ssoEnforceMsg = document.getElementById('ssoEnforceMsg');
  const passwordGroup = document.querySelector('#password')?.closest('.form-group');
  const submitBtn = document.querySelector('#loginForm button[type="submit"]');

  if (ssoDivider) ssoDivider.style.display = 'none';
  if (ssoButtons) ssoButtons.style.display = 'none';
  if (ssoEnforceMsg) ssoEnforceMsg.style.display = 'none';
  if (passwordGroup) passwordGroup.style.display = '';
  if (submitBtn) submitBtn.style.display = '';
}

// Global function called by SSO button onclick
async function initSSO() {
  const emailInput = document.getElementById('email');
  const email = emailInput?.value?.trim();

  if (!email || !isValidEmail(email)) {
    const loginForm = document.getElementById('loginForm');
    if (loginForm) showFormMessage(loginForm, 'Please enter your email address first', 'error');
    return;
  }

  const ssoButton = document.getElementById('ssoButton');
  if (ssoButton) {
    ssoButton.disabled = true;
    ssoButton.querySelector('span').textContent = 'Redirecting...';
  }

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    const response = await fetch(`${apiBase}/api/v1/auth/saml/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });

    const data = await response.json();

    if (response.ok && data.success && data.data?.redirectUrl) {
      window.location.href = data.data.redirectUrl;
    } else {
      throw new Error(data.error?.message || 'Failed to initiate SSO login');
    }
  } catch (err) {
    console.error('SSO init error:', err);
    const loginForm = document.getElementById('loginForm');
    if (loginForm) showFormMessage(loginForm, err.message || 'Failed to start SSO. Please try again.', 'error');
    if (ssoButton) {
      ssoButton.disabled = false;
      ssoButton.querySelector('span').textContent = 'Sign in with SSO';
    }
  }
}

async function handleSignup(e) {
  e.preventDefault();

  const form = e.target;
  const firstName = form.querySelector('#firstName').value;
  const lastName = form.querySelector('#lastName').value;
  const org = form.querySelector('#organization')?.value || '';
  const email = form.querySelector('#email').value;
  const password = form.querySelector('#password').value;
  const terms = form.querySelector('#terms').checked;
  const updates = form.querySelector('#updates').checked;
  const submitBtn = form.querySelector('button[type="submit"]');

  // Determine account type from toggle
  const activeTypeBtn = document.querySelector('#accountTypeToggle .account-type-btn.active');
  const isIndividual = activeTypeBtn ? activeTypeBtn.dataset.type === 'individual' : false;

  // Clear previous errors
  clearErrors(form);

  // Validate
  let hasErrors = false;

  if (firstName.length < 2) {
    showError(form.querySelector('#firstName'), 'First name is required');
    hasErrors = true;
  }

  if (lastName.length < 2) {
    showError(form.querySelector('#lastName'), 'Last name is required');
    hasErrors = true;
  }

  if (!isIndividual && org.length < 2) {
    showError(form.querySelector('#organization'), 'Organization name is required');
    hasErrors = true;
  }

  if (!isValidEmail(email)) {
    showError(form.querySelector('#email'), 'Please enter a valid email address');
    hasErrors = true;
  }

  // Check for disposable emails on client side
  const disposableDomains = ['mailinator.com', 'guerrillamail.com', 'tempmail.com', 'yopmail.com', 'throwaway.email', 'maildrop.cc'];
  const emailDomain = email.split('@')[1]?.toLowerCase();
  if (disposableDomains.includes(emailDomain)) {
    showError(form.querySelector('#email'), 'Disposable email addresses are not allowed. Please use your work email.');
    hasErrors = true;
  }

  // Strong password policy: min 8 chars + lowercase + uppercase + number + special
  const pwErrors = [];
  if (password.length < 8) pwErrors.push('at least 8 characters');
  if (!/[a-z]/.test(password)) pwErrors.push('a lowercase letter');
  if (!/[A-Z]/.test(password)) pwErrors.push('an uppercase letter');
  if (!/[0-9]/.test(password)) pwErrors.push('a number');
  if (!/[^a-zA-Z0-9]/.test(password)) pwErrors.push('a special character');
  if (pwErrors.length > 0) {
    showError(form.querySelector('#password'), 'Password must contain: ' + pwErrors.join(', '));
    hasErrors = true;
  }

  if (!terms) {
    showFormMessage(form, 'You must accept the Terms of Service', 'error');
    hasErrors = true;
  }

  if (hasErrors) return;

  // Show loading state
  setLoading(submitBtn, true);

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    // Register user and organization with the auth endpoint
    const signupResponse = await fetch(`${apiBase}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        firstName,
        lastName,
        organizationName: isIndividual ? '' : org,
        accountType: isIndividual ? 'individual' : 'organization',
        marketingOptIn: updates
      })
    });

    const signupData = await signupResponse.json();

    if (signupResponse.ok && signupData.success) {
      // Account created — email verification required
      // Store email temporarily for verification page
      sessionStorage.setItem('dat_pending_email', email);
      sessionStorage.setItem('dat_pending_name', firstName);
      sessionStorage.setItem('dat_pending_org', signupData.data.organization?.name || org);

      // Redirect to email verification page
      window.location.replace('/pages/verify-email.html');
    } else {
      throw new Error(signupData.error?.message || 'Failed to create account');
    }
  } catch (error) {
    console.error('Signup error:', error);
    showFormMessage(form, error.message || 'Something went wrong. Please try again.', 'error');
  } finally {
    setLoading(submitBtn, false);
  }
}

// ============================================================================
// Email Verification Handlers
// ============================================================================

async function handleVerifyEmail(e) {
  e.preventDefault();

  const form = e.target;
  const codeInputs = form.querySelectorAll('.code-input');
  const submitBtn = form.querySelector('button[type="submit"]');
  const email = sessionStorage.getItem('dat_pending_email');

  // Collect the 6-digit code
  let code = '';
  codeInputs.forEach(input => { code += input.value; });

  if (code.length !== 6) {
    showFormMessage(form, 'Please enter the complete 6-digit verification code', 'error');
    return;
  }

  if (!email) {
    showFormMessage(form, 'Session expired. Please sign up again.', 'error');
    return;
  }

  // Clear previous errors
  clearErrors(form);
  setLoading(submitBtn, true);

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    const verifyResponse = await fetch(`${apiBase}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, email })
    });

    const verifyData = await verifyResponse.json();

    if (verifyResponse.ok && verifyData.success) {
      // Email verified successfully!
      const data = verifyData.data;

      // Check if account is pending approval
      if (data.accountPending) {
        // Store minimal user data for the pending page
        if (data.user) {
          sessionStorage.setItem('dat_pending_name', data.user.firstName + ' ' + data.user.lastName);
        }
        // Keep email in sessionStorage for the pending page
        // sessionStorage.dat_pending_email is already set

        // Redirect to pending approval page
        window.location.replace('/pages/pending-approval.html');
        return;
      }

      // Store user and organization data
      if (data.user) {
        localStorage.setItem('dat_user', JSON.stringify({
          id: data.user.id,
          email: data.user.email,
          name: data.user.firstName + ' ' + data.user.lastName,
          firstName: data.user.firstName,
          lastName: data.user.lastName,
          role: data.user.role,
          permissions: data.user.permissions || [],
          emailVerified: true,
        }));
      }

      if (data.organization) {
        localStorage.setItem('dat_org', JSON.stringify({
          id: data.organization.id,
          did: data.organization.did,
          name: data.organization.name,
          apiKey: data.apiKey,
        }));
      }

      if (data.apiKey) {
        localStorage.setItem('dat_auth_token', data.apiKey);
      }

      // Clear session storage
      sessionStorage.removeItem('dat_pending_email');
      sessionStorage.removeItem('dat_pending_name');
      sessionStorage.removeItem('dat_pending_org');

      // Show success, then redirect
      if (data.apiKey) {
        showApiKeyModal(data.apiKey, data.organization?.did);
      } else {
        window.location.replace('/pages/dashboard.html');
      }
    } else {
      throw new Error(verifyData.error?.message || 'Verification failed. Please try again.');
    }
  } catch (error) {
    console.error('Verification error:', error);
    showFormMessage(form, error.message || 'Verification failed. Please try again.', 'error');
    // Clear code inputs on error
    codeInputs.forEach(input => { input.value = ''; });
    codeInputs[0].focus();
  } finally {
    setLoading(submitBtn, false);
  }
}

async function resendVerificationEmail() {
  const email = sessionStorage.getItem('dat_pending_email');
  if (!email) {
    if (typeof showAlertModal === 'function') {
      await showAlertModal({ title: 'Session Expired', message: 'Please sign up again.', type: 'warning' });
    }
    window.location.replace('/pages/signup.html');
    return;
  }

  const resendBtn = document.getElementById('resendBtn');
  if (resendBtn) {
    resendBtn.disabled = true;
    resendBtn.textContent = 'Sending...';
  }

  try {
    const apiBase = window.location.port === '8080' || window.location.port === ''
      ? window.location.origin
      : 'http://localhost:8080';

    const response = await fetch(`${apiBase}/api/v1/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });

    const data = await response.json();

    if (response.ok) {
      if (resendBtn) {
        resendBtn.textContent = 'Code sent!';
        // Start 60-second cooldown
        let countdown = 60;
        const interval = setInterval(() => {
          countdown--;
          resendBtn.textContent = `Resend in ${countdown}s`;
          if (countdown <= 0) {
            clearInterval(interval);
            resendBtn.disabled = false;
            resendBtn.textContent = 'Resend code';
          }
        }, 1000);
      }
    } else {
      throw new Error(data.error?.message || 'Failed to resend verification email');
    }
  } catch (error) {
    console.error('Resend error:', error);
    if (typeof showAlertModal === 'function') {
      showAlertModal({ title: 'Error', message: error.message || 'Failed to resend code. Please try again.', type: 'error' });
    }
    if (resendBtn) {
      resendBtn.disabled = false;
      resendBtn.textContent = 'Resend code';
    }
  }
}

// ============================================================================
// API Key Modal (shown after email verification)
// ============================================================================

function showApiKeyModal(apiKey, orgDid) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal-content api-key-modal">
      <div class="modal-icon">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2">
          <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
          <polyline points="22 4 12 14.01 9 11.01"/>
        </svg>
      </div>
      <h3>Account Verified Successfully!</h3>
      <p class="modal-subtitle">Save your API key now — it won't be shown again.</p>
      <div class="api-key-display">
        <label>API Key</label>
        <div class="api-key-value">
          <code id="apiKeyText">${apiKey}</code>
          <button class="btn-copy api-key-copy-btn" title="Copy to clipboard">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path>
            </svg>
          </button>
        </div>
      </div>
      ${orgDid ? `
      <div class="api-key-display" style="margin-top: 12px;">
        <label>Organization DID</label>
        <div class="api-key-value">
          <code style="font-size: 0.75rem;">${orgDid}</code>
        </div>
      </div>` : ''}
      <div class="modal-warning">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"></path>
          <line x1="12" y1="9" x2="12" y2="13"></line>
          <line x1="12" y1="17" x2="12.01" y2="17"></line>
        </svg>
        <span>Store this key securely. You'll need it to authenticate API requests.</span>
      </div>
      <button class="btn btn-primary btn-full close-api-key-modal-btn" style="margin-top: 24px;">
        I've saved my API key — Continue to Dashboard
      </button>
    </div>
  `;
  document.body.appendChild(overlay);
}

function copyApiKey() {
  const apiKeyText = document.getElementById('apiKeyText').textContent;
  navigator.clipboard.writeText(apiKeyText).then(() => {
    const copyBtn = document.querySelector('.btn-copy');
    if (copyBtn) {
      copyBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>';
      setTimeout(() => {
        copyBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path></svg>';
      }, 2000);
    }
  });
}

function closeApiKeyModal() {
  const overlay = document.querySelector('.modal-overlay');
  if (overlay) overlay.remove();
  window.location.replace('/pages/dashboard.html');
}

// ============================================================================
// Utility Functions
// ============================================================================

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function showError(input, message) {
  const formGroup = input.closest('.form-group');
  formGroup.classList.add('error');

  const errorEl = document.createElement('span');
  errorEl.className = 'error-message';
  errorEl.textContent = message;
  formGroup.appendChild(errorEl);
}

function clearErrors(form) {
  form.querySelectorAll('.form-group.error').forEach(group => {
    group.classList.remove('error');
  });
  form.querySelectorAll('.error-message').forEach(el => el.remove());
  form.querySelectorAll('.form-message').forEach(el => el.remove());
}

function showFormMessage(form, message, type) {
  const messageEl = document.createElement('div');
  messageEl.className = `form-message ${type}`;
  messageEl.innerHTML = message;
  form.insertBefore(messageEl, form.firstChild);
}

function setLoading(button, isLoading) {
  if (isLoading) {
    button.disabled = true;
    button.classList.add('loading');
    button.dataset.originalText = button.textContent;
    button.textContent = 'Please wait...';
  } else {
    button.disabled = false;
    button.classList.remove('loading');
    button.textContent = button.dataset.originalText || 'Submit';
  }
}

// Check authentication status
function isAuthenticated() {
  return !!localStorage.getItem('dat_auth_token');
}

// Get current user
function getCurrentUser() {
  const user = localStorage.getItem('dat_user');
  return user ? JSON.parse(user) : null;
}

// Logout
function logout() {
  localStorage.removeItem('dat_auth_token');
  localStorage.removeItem('dat_user');
  localStorage.removeItem('dat_org');
  localStorage.removeItem('dat_agents');
  sessionStorage.removeItem('dat_pending_email');
  sessionStorage.removeItem('dat_pending_name');
  sessionStorage.removeItem('dat_pending_org');
  document.cookie = 'dat_logged_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  window.location.replace('/pages/login.html');
}

// Protect dashboard pages
function requireAuth() {
  if (!isAuthenticated()) {
    window.location.replace('/pages/login.html');
    return false;
  }
  return true;
}

// Event delegation for dynamically created API key modal
document.addEventListener('click', function(e) {
    if (e.target.closest('.api-key-copy-btn')) copyApiKey();
    else if (e.target.closest('.close-api-key-modal-btn')) closeApiKeyModal();
});
