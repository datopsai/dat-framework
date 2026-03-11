#!/bin/bash

# ============================================================================
# DAT Platform - Dashboard Test Data Seeder
# ============================================================================
# This script generates a JavaScript file that can be used to seed
# localStorage with test data for dashboard pages that use client-side storage:
# - API Keys (dat_api_keys)
# - Credentials (dat_credentials)
# - Webhooks (dat_webhooks)
# ============================================================================

set -e

# Colors for output
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUTPUT_FILE="${SCRIPT_DIR}/../website/js/seed-test-data.js"

echo -e "${CYAN}============================================================================${NC}"
echo -e "${CYAN}  DAT Platform - Dashboard Test Data Seeder                                ${NC}"
echo -e "${CYAN}============================================================================${NC}"
echo ""

# Generate the JavaScript file
cat > "${OUTPUT_FILE}" << 'JSEOF'
// ============================================================================
// DAT Platform - Dashboard Test Data Seeder
// ============================================================================
// This script seeds localStorage with test data for dashboard pages.
// Run this in the browser console after logging into the dashboard.
// ============================================================================

(function seedDashboardData() {
  'use strict';

  console.log('%c DAT Dashboard Test Data Seeder', 'color: #6366f1; font-size: 16px; font-weight: bold;');
  console.log('Seeding test data for dashboards...\n');

  // Get organization info from localStorage
  const org = JSON.parse(localStorage.getItem('dat_org') || '{}');
  const orgDid = org.did || 'did:dat:testnet:org_dat_test';
  const orgApiKey = org.apiKey || 'dat_org_' + Math.random().toString(36).substr(2, 32);

  // Get agents from localStorage
  const agents = JSON.parse(localStorage.getItem('dat_agents') || '[]');

  // ============================================================================
  // Seed API Keys
  // ============================================================================
  console.log('%c Seeding API Keys...', 'color: #10b981;');

  const apiKeys = [
    {
      id: 'org_key',
      name: 'Organization API Key',
      key: orgApiKey,
      permissions: ['read', 'write', 'admin'],
      createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      status: 'active'
    },
    {
      id: 'key_' + Date.now() + '_1',
      name: 'Production API Key',
      key: 'dat_prod_' + Math.random().toString(36).substr(2, 32),
      permissions: ['read', 'write'],
      createdAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString(),
      status: 'active'
    },
    {
      id: 'key_' + Date.now() + '_2',
      name: 'Development API Key',
      key: 'dat_dev_' + Math.random().toString(36).substr(2, 32),
      permissions: ['read'],
      createdAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
      status: 'active'
    },
    {
      id: 'key_' + Date.now() + '_3',
      name: 'Testing API Key',
      key: 'dat_test_' + Math.random().toString(36).substr(2, 32),
      permissions: ['read', 'write'],
      createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      status: 'active'
    },
    {
      id: 'key_' + Date.now() + '_4',
      name: 'CI/CD Pipeline Key',
      key: 'dat_ci_' + Math.random().toString(36).substr(2, 32),
      permissions: ['read'],
      createdAt: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(),
      status: 'active'
    }
  ];

  // Keep any existing keys, but filter out duplicates by name
  const existingKeys = JSON.parse(localStorage.getItem('dat_api_keys') || '[]');
  const existingNames = new Set(existingKeys.map(k => k.name));
  const newKeys = apiKeys.filter(k => !existingNames.has(k.name) && k.id !== 'org_key');
  const mergedKeys = [...existingKeys, ...newKeys];

  localStorage.setItem('dat_api_keys', JSON.stringify(mergedKeys));
  console.log(`  - Created ${newKeys.length} new API keys (${mergedKeys.length} total)`);

  // ============================================================================
  // Seed Credentials
  // ============================================================================
  console.log('%c Seeding Credentials...', 'color: #10b981;');

  const credentialTypes = ['capability', 'verification', 'authorization', 'attestation'];
  const credentialNames = [
    'Data Access Permission',
    'API Gateway Access',
    'Financial Transaction Authority',
    'Identity Verification Certificate',
    'Service Integration Credential',
    'Admin Panel Access',
    'Read-Only Data Access',
    'External API Access'
  ];

  const credentials = [];
  const now = Date.now();

  // Create credentials for each agent (or use placeholder agents)
  const agentList = agents.length > 0 ? agents : [
    { did: orgDid.replace('org_', 'agent_') + '_001', name: 'Agent Alpha' },
    { did: orgDid.replace('org_', 'agent_') + '_002', name: 'Agent Beta' },
    { did: orgDid.replace('org_', 'agent_') + '_003', name: 'Agent Gamma' }
  ];

  agentList.forEach((agent, agentIndex) => {
    // 2-3 credentials per agent
    const numCredentials = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < numCredentials; i++) {
      const credType = credentialTypes[Math.floor(Math.random() * credentialTypes.length)];
      const credName = credentialNames[(agentIndex * 3 + i) % credentialNames.length];
      const daysAgo = Math.floor(Math.random() * 60) + 1;
      const expiryDays = [30, 90, 180, 365, 0][Math.floor(Math.random() * 5)];
      const isExpired = daysAgo > 90 && Math.random() > 0.8;
      const isRevoked = !isExpired && Math.random() > 0.9;

      credentials.push({
        id: 'cred_' + (now + agentIndex * 1000 + i),
        agentDid: agent.did,
        agentName: agent.name,
        type: credType,
        name: credName,
        description: `${credType} credential for ${agent.name}`,
        status: isRevoked ? 'revoked' : (isExpired ? 'expired' : 'active'),
        issuedAt: new Date(now - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
        expiresAt: expiryDays > 0 ? new Date(now - daysAgo * 24 * 60 * 60 * 1000 + expiryDays * 24 * 60 * 60 * 1000).toISOString() : null,
        revokedAt: isRevoked ? new Date(now - (daysAgo - 5) * 24 * 60 * 60 * 1000).toISOString() : null
      });
    }
  });

  // Merge with existing credentials
  const existingCredentials = JSON.parse(localStorage.getItem('dat_credentials') || '[]');
  const existingCredIds = new Set(existingCredentials.map(c => c.id));
  const newCredentials = credentials.filter(c => !existingCredIds.has(c.id));
  const mergedCredentials = [...existingCredentials, ...newCredentials];

  localStorage.setItem('dat_credentials', JSON.stringify(mergedCredentials));
  console.log(`  - Created ${newCredentials.length} new credentials (${mergedCredentials.length} total)`);

  // ============================================================================
  // Seed Webhooks
  // ============================================================================
  console.log('%c Seeding Webhooks...', 'color: #10b981;');

  const webhooks = [
    {
      id: 'wh_' + (now + 1),
      name: 'Production Events',
      url: 'https://api.myapp.com/webhooks/dat',
      secret: 'whsec_' + Math.random().toString(36).substr(2, 24),
      events: ['agent.registered', 'agent.verified', 'credential.issued'],
      active: true,
      createdAt: new Date(now - 20 * 24 * 60 * 60 * 1000).toISOString()
    },
    {
      id: 'wh_' + (now + 2),
      name: 'Security Alerts',
      url: 'https://security.myapp.com/alerts',
      secret: 'whsec_' + Math.random().toString(36).substr(2, 24),
      events: ['security.alert', 'agent.suspended', 'credential.revoked'],
      active: true,
      createdAt: new Date(now - 15 * 24 * 60 * 60 * 1000).toISOString()
    },
    {
      id: 'wh_' + (now + 3),
      name: 'Development Testing',
      url: 'https://dev.myapp.local:3000/webhook',
      secret: '',
      events: ['agent.registered', 'agent.trust_updated', 'api_key.created'],
      active: false,
      createdAt: new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString()
    }
  ];

  // Merge with existing webhooks
  const existingWebhooks = JSON.parse(localStorage.getItem('dat_webhooks') || '[]');
  const existingWebhookUrls = new Set(existingWebhooks.map(w => w.url));
  const newWebhooks = webhooks.filter(w => !existingWebhookUrls.has(w.url));
  const mergedWebhooks = [...existingWebhooks, ...newWebhooks];

  localStorage.setItem('dat_webhooks', JSON.stringify(mergedWebhooks));
  console.log(`  - Created ${newWebhooks.length} new webhooks (${mergedWebhooks.length} total)`);

  // ============================================================================
  // Summary
  // ============================================================================
  console.log('\n%c Test Data Seeding Complete!', 'color: #10b981; font-weight: bold;');
  console.log('%c Refresh the page to see the new data.', 'color: #6b7280;');
  console.log('\n%c Summary:', 'font-weight: bold;');
  console.log(`  - API Keys:     ${mergedKeys.length}`);
  console.log(`  - Credentials:  ${mergedCredentials.length}`);
  console.log(`  - Webhooks:     ${mergedWebhooks.length}`);

  return {
    apiKeys: mergedKeys.length,
    credentials: mergedCredentials.length,
    webhooks: mergedWebhooks.length
  };
})();
JSEOF

echo -e "${GREEN}Generated seed script: ${OUTPUT_FILE}${NC}"
echo ""
echo -e "${YELLOW}To use this script:${NC}"
echo ""
echo "  1. Open the dashboard in your browser"
echo "  2. Open Developer Tools (F12 or Cmd+Option+I)"
echo "  3. Go to the Console tab"
echo "  4. Copy and paste the contents of:"
echo "     ${OUTPUT_FILE}"
echo ""
echo "  Or include it in your page:"
echo "     <script src=\"/js/seed-test-data.js\"></script>"
echo ""
echo -e "${CYAN}============================================================================${NC}"
