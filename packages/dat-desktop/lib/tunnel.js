// ============================================================================
// DAT Desktop — ngrok Tunnel Management
// ============================================================================

let ngrokListener = null;

/**
 * Start a built-in ngrok tunnel.
 * Returns the public URL on success, null on failure.
 */
async function startTunnel(port, authtoken, domain) {
  try {
    const ngrok = require('@ngrok/ngrok');
    console.log('  Starting ngrok tunnel...');

    const opts = { addr: port, authtoken };
    if (domain) opts.domain = domain;

    ngrokListener = await ngrok.forward(opts);

    const url = ngrokListener.url();
    console.log(`  Tunnel:   ${url}`);
    console.log('  \u2713 ngrok tunnel active (built-in \u2014 no separate terminal needed)');
    return url;
  } catch (err) {
    console.error(`  \u2717 ngrok tunnel failed: ${err.message}`);
    console.log('  Falling back to manual tunnel mode');
    console.log(`  Run: ngrok http ${port}`);
    return null;
  }
}

/**
 * Close the ngrok tunnel (for graceful shutdown).
 */
async function closeTunnel() {
  if (!ngrokListener) return;
  try {
    await ngrokListener.close();
    console.log('  \u2713 ngrok tunnel closed');
  } catch { /* best effort */ }
  ngrokListener = null;
}

module.exports = {
  startTunnel,
  closeTunnel,
};
