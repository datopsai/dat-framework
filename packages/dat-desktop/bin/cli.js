#!/usr/bin/env node
// ============================================================================
// DAT Desktop — CLI Entry Point
// Usage: npx @datplatform/dat-desktop
//    or: dat-desktop (if installed globally)
// ============================================================================

const path = require('path');
const { loadConfig, validateForRegistration } = require('../lib/config');
const { startServer, stopServer } = require('../lib/server');

// ============================================================================
// Main
// ============================================================================

async function main() {
  // Load configuration from .env in current working directory
  const config = loadConfig();

  // Validate minimum config
  if (!config.NGROK_AUTHTOKEN && !config.TUNNEL_URL) {
    console.log(`
╔══════════════════════════════════════════════════╗
║           DAT Desktop v1.0.0                     ║
╚══════════════════════════════════════════════════╝

  ⚠  No tunnel configured.

  DAT Desktop needs a public URL (via ngrok) so the DAT agent
  can reach your local tools. To get started:

  1. Sign up for a free ngrok account: https://ngrok.com/signup
  2. Create a .env file in this directory with:

     NGROK_AUTHTOKEN=your_ngrok_authtoken_here
     DAT_AGENT_URL=https://www.datops.ai
     DAT_ADMIN_SECRET=your_admin_secret
     ORG_DID=your_org_did

  3. Run again: dat-desktop

  Tip: Copy .env.example from the package for all options.
`);
    // Still start — works locally without tunnel
  }

  const missing = validateForRegistration(config);
  if (missing.length > 0 && (config.NGROK_AUTHTOKEN || config.TUNNEL_URL)) {
    console.log(`  ⚠  Auto-registration needs: ${missing.join(', ')}`);
    console.log(`     Set these in .env to auto-register with DAT agent.\n`);
  }

  // Start the server
  await startServer(config);

  // ---- Graceful Shutdown ----

  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n  Received ${signal}, shutting down gracefully...`);
    try {
      await stopServer(config);
    } catch (err) {
      console.error(`  ✗ Shutdown error: ${err.message}`);
    }
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Handle uncaught errors gracefully
  process.on('uncaughtException', (err) => {
    console.error(`\n  ✗ Uncaught exception: ${err.message}`);
    console.error(err.stack);
    shutdown('uncaughtException');
  });

  process.on('unhandledRejection', (err) => {
    console.error(`\n  ✗ Unhandled rejection: ${err?.message || err}`);
  });
}

// Run
main().catch(err => {
  console.error(`\n  ✗ Failed to start: ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});
