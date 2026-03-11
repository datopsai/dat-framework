# SAML 2.0 SSO — Setup & Operations Guide

**Version**: 1.0.0
**Date**: February 2026
**Service**: identity-service (port 3001)

---

## Table of Contents

1. [What is SAML SSO?](#what-is-saml-sso)
2. [Architecture](#architecture)
3. [Setup Guide — Okta](#setup-guide--okta)
4. [Setup Guide — Azure AD](#setup-guide--azure-ad)
5. [Setup Guide — Generic SAML 2.0](#setup-guide--generic-saml-20)
6. [Configuration Reference](#configuration-reference)
7. [Security](#security)
8. [JIT User Provisioning](#jit-user-provisioning)
9. [Dashboard Settings](#dashboard-settings)
10. [API Reference](#api-reference)
11. [Troubleshooting](#troubleshooting)
12. [Deployment](#deployment)

---

## What is SAML SSO?

**Non-technical explanation**: SAML SSO (Security Assertion Markup Language Single Sign-On) lets your employees sign in to DAT using their existing corporate identity provider (like Okta or Azure AD). Instead of creating separate passwords for DAT, users click "Sign in with Okta" and are redirected to their company's login page. After authenticating there, they're automatically signed in to DAT.

**Why enterprises need it**:
- **Security**: Centralized authentication — disable an employee's Okta account and they lose DAT access immediately
- **Compliance**: SOC2, HIPAA, and most enterprise security frameworks require centralized identity management
- **User experience**: No additional passwords to remember — one login for everything
- **Audit trail**: All authentication events flow through your IdP's logs

**What it means for DAT users**:
- Admins configure their IdP once in Settings → Integrations → SAML SSO
- Users see a "Sign in with Okta/Azure AD" button on the login page when they enter their work email
- New users are automatically provisioned (JIT) with the correct role when they first sign in via SSO
- Admins can optionally enforce SSO-only login, disabling password authentication

---

## Architecture

### SP-Initiated Flow

DAT uses **SP-initiated SSO** (Service Provider initiated). The user starts on the DAT login page, not the IdP.

```
User                     DAT (SP)                    IdP (Okta/Azure)
  |                         |                              |
  |  1. Enter email         |                              |
  |------------------------>|                              |
  |                         |                              |
  |  2. Check domain        |                              |
  |  (SSO button appears)   |                              |
  |                         |                              |
  |  3. Click SSO button    |                              |
  |------------------------>|                              |
  |                         |  4. Generate AuthnRequest    |
  |                         |  Store RelayState in Redis   |
  |                         |----------------------------->|
  |                         |                              |
  |  5. Redirect to IdP     |                              |
  |<--------------------------------------------------------|
  |                         |                              |
  |  6. User authenticates  |                              |
  |-------------------------------------------------------->|
  |                         |                              |
  |                         |  7. POST SAMLResponse to ACS |
  |                         |<-----------------------------|
  |                         |                              |
  |                         |  8. Validate assertion       |
  |                         |  9. Check RelayState (CSRF)  |
  |                         |  10. Check replay protection |
  |                         |  11. JIT provision user      |
  |                         |  12. Create session          |
  |                         |                              |
  |  13. Redirect to        |                              |
  |  sso-callback.html      |                              |
  |<------------------------|                              |
  |                         |                              |
  |  14. Store in           |                              |
  |  localStorage           |                              |
  |  15. Redirect to        |                              |
  |  dashboard              |                              |
```

### Key Components

| Component | Responsibility |
|-----------|---------------|
| `samlService.ts` | SP key pair generation, AuthnRequest building, assertion validation, JIT provisioning, metadata generation |
| `saml.ts` routes | 7 HTTP endpoints (metadata, init, ACS, check-domain, config CRUD) |
| `SamlConfig` model | Per-org SAML configuration stored in PostgreSQL |
| `@node-saml/node-saml` | Core SAML library (underlying passport-saml, used directly to avoid middleware conflicts) |
| Redis | RelayState CSRF tokens (300s TTL), assertion replay protection (3600s TTL) |
| `sso-callback.html` | Bridge page between IdP POST and SPA (reads URL params, stores in localStorage) |

### Why `@node-saml/node-saml` instead of `passport-saml`?

DAT's identity service uses a custom Redis-based session system (not Express sessions). Passport middleware expects `req.session` and `req.login()` — integrating passport-saml would require significant middleware changes. `@node-saml/node-saml` is the core library that passport-saml wraps; using it directly gives full control over the SAML flow while reusing the existing session creation pattern.

---

## Setup Guide — Okta

### Step 1: Create SAML Application in Okta

1. Log in to your Okta Admin Console
2. Go to **Applications** → **Create App Integration**
3. Select **SAML 2.0** → **Next**
4. Configure:
   - **App name**: `DAT Platform`
   - **App logo**: (optional)
5. Click **Next** to configure SAML settings

### Step 2: SAML Settings

| Field | Value |
|-------|-------|
| **Single sign-on URL** | `https://www.datops.ai/api/v1/auth/saml/acs` |
| **Audience URI (SP Entity ID)** | Will be generated — use your SP Metadata URL after saving config |
| **Name ID format** | EmailAddress |
| **Application username** | Email |

**Attribute Statements**:

| Name | Value |
|------|-------|
| `email` | `user.email` |
| `firstName` | `user.firstName` |
| `lastName` | `user.lastName` |

### Step 3: Get IdP Values

After creating the app, go to the **Sign On** tab:

1. **IdP Entity ID**: Copy from "Identity Provider Issuer" (looks like `http://www.okta.com/exk...`)
2. **IdP SSO URL**: Copy from "Identity Provider Single Sign-On URL"
3. **IdP Certificate**: Click "Download certificate" → open the `.cert` file in a text editor → copy the PEM content

### Step 4: Configure DAT

1. Go to **Settings** → **Integrations** → **SAML SSO**
2. Select **Okta** as Identity Provider
3. Enter your **Email Domain** (e.g., `acme.com`)
4. Paste the **IdP Entity ID**, **IdP SSO URL**, and **IdP Certificate**
5. Enable **SSO** and optionally **Enforce SSO**
6. Click **Save**
7. Copy the **SP Metadata URL** and paste it back into Okta's Audience URI field

### Step 5: Assign Users

In Okta, go to the DAT application → **Assignments** → assign users or groups who should have SSO access.

---

## Setup Guide — Azure AD

### Step 1: Create Enterprise Application

1. Log in to [Azure Portal](https://portal.azure.com)
2. Go to **Azure Active Directory** → **Enterprise applications** → **New application**
3. Click **Create your own application**
4. Name: `DAT Platform`, select **Integrate any other application (Non-gallery)**
5. Click **Create**

### Step 2: Configure SAML

1. Go to the app → **Single sign-on** → select **SAML**
2. Edit **Basic SAML Configuration**:

| Field | Value |
|-------|-------|
| **Identifier (Entity ID)** | Will be generated — use your SP Metadata URL after saving config |
| **Reply URL (ACS URL)** | `https://www.datops.ai/api/v1/auth/saml/acs` |
| **Sign on URL** | `https://www.datops.ai/pages/login.html` |

3. Edit **Attributes & Claims**:
   - Ensure `emailaddress` claim maps to `user.mail`
   - Add `givenname` → `user.givenname`
   - Add `surname` → `user.surname`

### Step 3: Get IdP Values

From the SAML configuration page:

1. **IdP Entity ID**: Copy "Azure AD Identifier"
2. **IdP SSO URL**: Copy "Login URL"
3. **IdP Certificate**: Download "Certificate (Base64)" → open in text editor → copy PEM content

### Step 4: Configure DAT

Same as Okta Step 4, but select **Azure AD** as Identity Provider.

### Step 5: Assign Users

Go to the app → **Users and groups** → **Add user/group** → assign appropriate users.

---

## Setup Guide — Generic SAML 2.0

For any SAML 2.0 compliant IdP (OneLogin, Ping Identity, Google Workspace, etc.):

1. Create a new SAML application in your IdP
2. Set **ACS URL**: `https://www.datops.ai/api/v1/auth/saml/acs`
3. Set **SP Entity ID**: Use the SP Metadata URL generated after saving config
4. Set **Name ID format**: `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`
5. Map attributes: `email`, `firstName`/`givenName`, `lastName`/`surname`
6. Download your IdP's metadata/certificate
7. Configure in DAT Settings → Integrations → SAML SSO with **Generic SAML 2.0** selected

---

## Configuration Reference

### SamlConfig Model

| Field | Type | Description |
|-------|------|-------------|
| `idpType` | String | `"okta"`, `"azure"`, or `"generic"` |
| `idpEntityId` | String | Identity Provider's entity ID / issuer URL |
| `idpSsoUrl` | String | IdP's SSO login URL |
| `idpCertificate` | Text | IdP's X.509 signing certificate (PEM format) |
| `idpCertificateBackup` | Text? | Backup cert for rotation (not yet implemented) |
| `spEntityId` | String | Auto-generated: `https://www.datops.ai/saml/{orgId}` |
| `spCertificate` | Text | Auto-generated RSA-2048 X.509 SP signing cert |
| `spPrivateKeyEnc` | Text | AES-256-GCM encrypted SP private key |
| `emailDomain` | String | Unique domain binding (e.g., `acme.com`) |
| `enabled` | Boolean | Whether SSO is active (default: false) |
| `enforceSSO` | Boolean | Block password login for SAML users (default: false) |
| `jitProvisioning` | Boolean | Auto-create users on first SSO login (default: true) |
| `defaultRole` | String | Role for JIT-provisioned users: `viewer`, `member`, `admin` (default: `member`) |
| `attributeMapping` | JSON | Custom IdP attribute → DAT field mapping (default: `{}`) |

### IdP Type Presets

When selecting an IdP type, the system uses optimized defaults:

- **Okta**: Standard Okta attribute names, SHA-256 signing
- **Azure AD**: Azure-specific claim URIs (`http://schemas.xmlsoap.org/...`), SHA-256 signing
- **Generic**: Standard SAML attribute names, configurable via attributeMapping

---

## Security

### SP Certificate Management

- **Algorithm**: RSA-2048 (SAML requires X.509 RSA certificates, not Ed25519)
- **Generation**: Self-signed X.509 certificate created automatically on first config save
- **Storage**: Private key encrypted with AES-256-GCM + HKDF-SHA256 (same pattern as email-mcp token encryption)
- **Rotation**: Delete and re-save config to generate a new key pair (IdP must be updated with new SP metadata)

### Assertion Replay Protection

Each SAML assertion ID is stored in Redis with a 3600-second TTL (`dat:saml:assertion:{id}`). If the same assertion is presented again, it's rejected. This prevents replay attacks where an attacker captures a valid SAMLResponse and tries to reuse it.

### RelayState CSRF Protection

The `POST /init` endpoint generates a random RelayState value stored in Redis with a 300-second TTL (`dat:saml:relay:{state}`). This value is sent to the IdP and returned with the SAMLResponse. The ACS endpoint validates that the RelayState matches — preventing CSRF attacks where an attacker crafts a fake SAMLResponse.

### EnforceSSO

When `enforceSSO` is enabled:

1. Password login returns `403 SSO_REQUIRED` for users with `authMethod: 'saml'`
2. Users with `authMethod: 'both'` can still use either method
3. The login page hides the password field and shows only the SSO button
4. Admins retain password access to prevent lockout (configurable)

### Certificate Rotation

For IdP certificate rotation:
1. The `idpCertificateBackup` field stores a secondary certificate
2. During validation, both certificates are tried
3. This allows zero-downtime cert rotation: upload new cert as backup → IdP switches → move backup to primary

---

## JIT User Provisioning

When a user authenticates via SSO for the first time and `jitProvisioning` is enabled:

1. The SAML assertion's NameID (email) is checked against existing users
2. If no user exists with that email, a new account is created:
   - `email`: From SAML NameID
   - `firstName` / `lastName`: From SAML attributes (with fallback to email prefix)
   - `emailVerified`: `true` (IdP has already verified the email)
   - `authMethod`: `'saml'`
   - `samlNameId`: IdP's NameID value
   - `role`: From `defaultRole` config (default: `member`)
   - `organization`: Linked to the SamlConfig's organization
3. If a user already exists with that email but was created via password:
   - Their `authMethod` is updated to `'both'`
   - Their `samlNameId` is set
   - No other fields are changed

### Attribute Mapping

The system attempts to extract user attributes from multiple standard SAML attribute formats:

| DAT Field | Tried Attribute Names |
|-----------|----------------------|
| email | `email`, `Email`, `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` |
| firstName | `firstName`, `givenName`, `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname` |
| lastName | `lastName`, `surname`, `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname` |

Custom mappings can be configured via the `attributeMapping` JSON field.

---

## Dashboard Settings

The SAML SSO configuration card is in **Settings → Integrations** (admin-only).

### Fields

1. **Identity Provider**: Dropdown — Okta / Azure AD / Generic SAML 2.0
2. **Email Domain**: The domain to match for SSO (e.g., `acme.com`)
3. **IdP Entity ID**: From your IdP's SAML configuration
4. **IdP SSO URL**: The login endpoint from your IdP
5. **IdP Certificate**: PEM-formatted X.509 certificate from your IdP
6. **Enable SSO**: Toggle to activate SSO
7. **Enforce SSO**: Toggle to disable password login for SAML users
8. **JIT Provisioning**: Toggle to auto-create users on first SSO login
9. **Default Role**: Role assigned to JIT-provisioned users
10. **SP Metadata URL**: Read-only URL to provide to your IdP (copy button)

### Buttons

- **Save**: Creates or updates the SAML configuration (generates SP key pair on first save)
- **Test**: Opens SP metadata URL in a new tab for verification
- **Remove**: Deletes the entire SAML configuration (requires confirmation)

---

## API Reference

### Public Endpoints

#### `GET /api/v1/auth/saml/metadata/:orgId`
Returns SP metadata XML for IdP registration.

**Response**: `Content-Type: application/xml`
```xml
<EntityDescriptor entityID="https://www.datops.ai/saml/{orgId}">
  <SPSSODescriptor>
    <KeyDescriptor use="signing">...</KeyDescriptor>
    <AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST"
      Location="https://www.datops.ai/api/v1/auth/saml/acs"/>
  </SPSSODescriptor>
</EntityDescriptor>
```

#### `POST /api/v1/auth/saml/check-domain`
Check if an email domain has SAML SSO configured.

**Request**:
```json
{ "email": "user@acme.com" }
```

**Response**:
```json
{
  "success": true,
  "data": {
    "ssoEnabled": true,
    "enforceSSO": false,
    "idpType": "okta",
    "orgName": "Acme Corp"
  }
}
```

#### `POST /api/v1/auth/saml/init`
Initiate SSO login flow. Generates AuthnRequest and returns redirect URL.

**Request**:
```json
{ "email": "user@acme.com" }
```

**Response**:
```json
{
  "success": true,
  "data": {
    "redirectUrl": "https://acme.okta.com/app/.../sso/saml?SAMLRequest=...&RelayState=..."
  }
}
```

#### `POST /api/v1/auth/saml/acs`
Assertion Consumer Service. Receives SAMLResponse from IdP, validates, creates session, redirects to dashboard.

**Request**: `application/x-www-form-urlencoded` (sent by IdP)
- `SAMLResponse`: Base64-encoded signed XML assertion
- `RelayState`: CSRF token from init step

**Response**: `302 Redirect` to `/pages/sso-callback.html?token=...&user=...&org=...`

### Admin Endpoints (require session + admin role)

#### `GET /api/v1/auth/saml/config`
Get organization's SAML configuration.

**Response**:
```json
{
  "success": true,
  "data": {
    "idpType": "okta",
    "idpEntityId": "http://www.okta.com/exk...",
    "idpSsoUrl": "https://acme.okta.com/app/.../sso/saml",
    "emailDomain": "acme.com",
    "enabled": true,
    "enforceSSO": false,
    "jitProvisioning": true,
    "defaultRole": "member",
    "spEntityId": "https://www.datops.ai/saml/org_abc123",
    "organizationId": "org_abc123",
    "updatedAt": "2026-02-26T10:30:00.000Z"
  }
}
```

Note: `spPrivateKeyEnc` and full `idpCertificate` are not returned for security.

#### `PUT /api/v1/auth/saml/config`
Create or update SAML configuration.

**Request**:
```json
{
  "idpType": "okta",
  "emailDomain": "acme.com",
  "idpEntityId": "http://www.okta.com/exk...",
  "idpSsoUrl": "https://acme.okta.com/app/.../sso/saml",
  "idpCertificate": "-----BEGIN CERTIFICATE-----\nMIID...\n-----END CERTIFICATE-----",
  "enabled": true,
  "enforceSSO": false,
  "jitProvisioning": true,
  "defaultRole": "member"
}
```

#### `DELETE /api/v1/auth/saml/config`
Remove SAML configuration entirely.

---

## Troubleshooting

### Common Issues

#### "SAML assertion validation failed"
- **Clock skew**: Check that your IdP's server clock is synchronized. DAT allows 5 minutes of clock skew by default
- **Certificate mismatch**: Ensure you're using the correct IdP certificate. Download it again from your IdP
- **Wrong ACS URL**: Verify that your IdP is configured with exactly `https://www.datops.ai/api/v1/auth/saml/acs`

#### "RelayState validation failed"
- The SSO flow took longer than 5 minutes. Try again
- If persistent, check that Redis is healthy and the identity service can connect

#### "SSO button doesn't appear on login"
- Verify that the email domain matches the one configured in SAML settings
- Check that SSO is enabled (not just saved)
- Try a hard refresh (Ctrl+Shift+R) to clear cached JavaScript

#### "NameID mismatch"
- Your IdP must send the email address as the NameID value
- Set NameID format to `urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress`

#### "User created with wrong name"
- Check that your IdP is sending `firstName`/`lastName` or `givenName`/`surname` attributes
- For Azure AD, ensure the correct claim types are configured

#### Password login returns "SSO login required"
- The organization has `enforceSSO` enabled
- Users with `authMethod: 'both'` can still use password login
- Admin can change a user's `authMethod` to `'both'` via database if needed

#### "Certificate format invalid"
- The certificate must be in PEM format (starting with `-----BEGIN CERTIFICATE-----`)
- If you downloaded a `.cer` or `.der` file, convert it: `openssl x509 -inform DER -in cert.der -out cert.pem`
- Remove any trailing whitespace or newlines

---

## Deployment

### VPS Deployment Steps

```bash
# 1. Push schema changes
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && git pull"

# 2. Apply Prisma schema (creates saml_configs table + User columns)
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform/src/services/identity && \
  npx prisma db push --url postgresql://postgres:\$POSTGRES_PASSWORD@pgbouncer:6432/dat_identity"

# 3. Rebuild identity service
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml build identity-service && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d identity-service"

# 4. Restart nginx (picks up new ACS location block)
ssh root@<YOUR_VPS_IP> "cd /path/to/dat-platform && \
  docker compose -f docker-compose.yml -f docker-compose.prod.yml restart nginx"
```

### Verification

```bash
# Check identity service health
curl https://www.datops.ai/health

# Check SP metadata endpoint (should return XML once configured)
curl https://www.datops.ai/api/v1/auth/saml/metadata/{orgId}

# Check domain detection
curl -X POST https://www.datops.ai/api/v1/auth/saml/check-domain \
  -H "Content-Type: application/json" \
  -d '{"email": "test@acme.com"}'
```

### Environment Variables

No new environment variables required. SAML uses existing:
- `COOKIE_SECRET` — for session cookies
- `CREDENTIAL_ENCRYPTION_KEY` — for SP private key encryption (already used by other services)
- `REDIS_URL` — for RelayState and assertion replay protection

### Nginx Changes

Two new location blocks added (both server blocks):
- `/api/v1/auth/saml/acs` — `client_max_body_size 1m` (SAML assertions can be large with signed XML)
- `/api/v1/auth/saml/metadata` — public, no rate limiting (IdPs fetch this during setup)
