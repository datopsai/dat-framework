      // Handle token-based verification from email link
      (function() {
        const urlParams = new URLSearchParams(window.location.search);
        const token = urlParams.get('token');
        if (token) {
          // Auto-verify using the token from the email link
          const apiBase = window.location.port === '8080' || window.location.port === ''
            ? window.location.origin
            : 'http://localhost:8080';

          fetch(`${apiBase}/api/v1/auth/verify-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token })
          })
          .then(r => r.json())
          .then(data => {
            if (data.success && data.data) {
              const d = data.data;
              if (d.user) {
                localStorage.setItem('dat_user', JSON.stringify({
                  id: d.user.id, email: d.user.email,
                  name: d.user.firstName + ' ' + d.user.lastName,
                  firstName: d.user.firstName, lastName: d.user.lastName,
                  role: d.user.role, emailVerified: true,
                }));
              }
              if (d.organization) {
                localStorage.setItem('dat_org', JSON.stringify({
                  id: d.organization.id, did: d.organization.did,
                  name: d.organization.name, apiKey: d.apiKey,
                }));
              }
              if (d.apiKey) {
                localStorage.setItem('dat_auth_token', d.apiKey);
                showApiKeyModal(d.apiKey, d.organization?.did);
              } else {
                window.location.replace('/pages/dashboard.html');
              }
            } else if (data.data?.alreadyVerified) {
              window.location.replace('/pages/login.html');
            }
          })
          .catch(err => {
            console.error('Token verification failed:', err);
          });
        }
      })();
