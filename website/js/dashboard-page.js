// Testnet banner - show once per session, dismissible
function dismissTestnetBanner() {
    document.getElementById('testnetBanner').style.display = 'none';
    sessionStorage.setItem('testnet_banner_dismissed', 'true');
}
if (sessionStorage.getItem('testnet_banner_dismissed')) {
    document.getElementById('testnetBanner').style.display = 'none';
}
