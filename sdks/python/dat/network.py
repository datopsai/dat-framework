"""
DAT SDK Network Security Module

Industry-standard network security implementations including:
- TLS certificate pinning
- DNS rebinding protection
- Secure connection management
- Proxy security
- IPv6 validation
"""

import hashlib
import ipaddress
import logging
import socket
import ssl
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse

security_logger = logging.getLogger("dat.network")


class NetworkSecurityError(Exception):
    """Raised when a network security validation fails."""
    pass


@dataclass
class TLSConfig:
    """
    TLS/SSL configuration for secure connections.

    Enforces minimum TLS version and allows certificate pinning.
    """

    # Minimum TLS version (1.2 or 1.3)
    min_tls_version: str = "TLSv1.2"

    # Certificate pins (SHA-256 hashes of public keys)
    # Format: ["sha256/BASE64_ENCODED_HASH", ...]
    certificate_pins: List[str] = field(default_factory=list)

    # Whether to verify hostname
    verify_hostname: bool = True

    # Whether to verify certificate chain
    verify_certificate: bool = True

    # Custom CA bundle path (optional)
    ca_bundle_path: Optional[str] = None

    # Allowed cipher suites (empty = use system defaults)
    allowed_ciphers: List[str] = field(default_factory=list)

    def create_ssl_context(self) -> ssl.SSLContext:
        """
        Create a secure SSL context with the configured settings.

        Returns:
            Configured SSL context
        """
        # Map version string to SSL constant
        version_map = {
            "TLSv1.2": ssl.TLSVersion.TLSv1_2,
            "TLSv1.3": ssl.TLSVersion.TLSv1_3,
        }

        min_version = version_map.get(self.min_tls_version, ssl.TLSVersion.TLSv1_2)

        # Create context with modern defaults
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.minimum_version = min_version

        # Disable older protocols
        context.options |= ssl.OP_NO_SSLv2
        context.options |= ssl.OP_NO_SSLv3
        context.options |= ssl.OP_NO_TLSv1
        context.options |= ssl.OP_NO_TLSv1_1

        # Hostname verification
        context.check_hostname = self.verify_hostname

        # Certificate verification
        if self.verify_certificate:
            context.verify_mode = ssl.CERT_REQUIRED
            if self.ca_bundle_path:
                context.load_verify_locations(self.ca_bundle_path)
            else:
                context.load_default_certs()
        else:
            context.verify_mode = ssl.CERT_NONE

        # Custom cipher suites
        if self.allowed_ciphers:
            context.set_ciphers(":".join(self.allowed_ciphers))

        return context


class CertificatePinner:
    """
    Certificate pinning implementation.

    Validates that the server's certificate matches expected pins.
    """

    def __init__(self, pins: List[str]):
        """
        Initialize certificate pinner.

        Args:
            pins: List of SHA-256 pins in format "sha256/BASE64_HASH"
        """
        self._pins: Set[str] = set()
        for pin in pins:
            if pin.startswith("sha256/"):
                self._pins.add(pin[7:])  # Remove prefix
            else:
                self._pins.add(pin)

    def verify_certificate(self, cert_der: bytes) -> bool:
        """
        Verify a certificate against the pins.

        Args:
            cert_der: Certificate in DER format

        Returns:
            True if certificate matches a pin
        """
        if not self._pins:
            return True  # No pins configured

        # Calculate SHA-256 hash of the certificate's public key
        # Note: This is a simplified version - production should extract SPKI
        cert_hash = hashlib.sha256(cert_der).digest()
        import base64
        cert_pin = base64.b64encode(cert_hash).decode()

        if cert_pin in self._pins:
            return True

        security_logger.warning(
            f"Certificate pin mismatch. Got: sha256/{cert_pin}"
        )
        return False


class DNSRebindingProtection:
    """
    Protection against DNS rebinding attacks.

    Caches DNS resolutions and validates consistency.
    """

    def __init__(
        self,
        cache_ttl_seconds: int = 300,
        max_cache_size: int = 1000,
    ):
        """
        Initialize DNS rebinding protection.

        Args:
            cache_ttl_seconds: Time to cache DNS resolutions
            max_cache_size: Maximum number of cached entries
        """
        self._cache: Dict[str, Tuple[str, float]] = {}
        self._cache_ttl = cache_ttl_seconds
        self._max_cache_size = max_cache_size

    def resolve_and_validate(self, hostname: str) -> str:
        """
        Resolve hostname and validate against cache.

        Args:
            hostname: Hostname to resolve

        Returns:
            Resolved IP address

        Raises:
            NetworkSecurityError: If DNS rebinding detected
        """
        current_time = time.time()

        # Clean expired entries
        self._cleanup_cache(current_time)

        # Check cache
        if hostname in self._cache:
            cached_ip, timestamp = self._cache[hostname]
            if current_time - timestamp < self._cache_ttl:
                # Re-resolve and compare
                try:
                    new_ip = socket.gethostbyname(hostname)
                    if new_ip != cached_ip:
                        security_logger.warning(
                            f"DNS rebinding detected for {hostname}: "
                            f"{cached_ip} -> {new_ip}"
                        )
                        raise NetworkSecurityError(
                            f"DNS rebinding attack detected for {hostname}"
                        )
                    return cached_ip
                except socket.gaierror:
                    # DNS resolution failed, use cached value
                    return cached_ip

        # New resolution
        try:
            ip = socket.gethostbyname(hostname)
            self._cache[hostname] = (ip, current_time)
            return ip
        except socket.gaierror as e:
            raise NetworkSecurityError(f"DNS resolution failed for {hostname}: {e}")

    def _cleanup_cache(self, current_time: float):
        """Remove expired cache entries."""
        if len(self._cache) > self._max_cache_size:
            # Remove oldest entries
            sorted_entries = sorted(
                self._cache.items(),
                key=lambda x: x[1][1]
            )
            self._cache = dict(sorted_entries[self._max_cache_size // 2:])

        # Remove expired
        expired = [
            host for host, (_, ts) in self._cache.items()
            if current_time - ts >= self._cache_ttl
        ]
        for host in expired:
            del self._cache[host]


class IPv6Validator:
    """
    Comprehensive IPv6 address validation.

    Validates IPv6 addresses and blocks dangerous ranges.
    """

    # Blocked IPv6 ranges
    BLOCKED_RANGES = [
        # Loopback
        ipaddress.ip_network("::1/128"),
        # Link-local
        ipaddress.ip_network("fe80::/10"),
        # Unique local (private)
        ipaddress.ip_network("fc00::/7"),
        # Documentation
        ipaddress.ip_network("2001:db8::/32"),
        # Deprecated site-local
        ipaddress.ip_network("fec0::/10"),
        # IPv4-mapped IPv6 (could bypass IPv4 blocks)
        ipaddress.ip_network("::ffff:0:0/96"),
        # Teredo tunneling (potential bypass)
        ipaddress.ip_network("2001::/32"),
    ]

    # Blocked IPv4 ranges (for IPv4-mapped addresses)
    BLOCKED_IPV4_RANGES = [
        ipaddress.ip_network("10.0.0.0/8"),
        ipaddress.ip_network("172.16.0.0/12"),
        ipaddress.ip_network("192.168.0.0/16"),
        ipaddress.ip_network("127.0.0.0/8"),
        ipaddress.ip_network("169.254.0.0/16"),  # Link-local
        ipaddress.ip_network("0.0.0.0/8"),
    ]

    @classmethod
    def validate_ip(cls, ip_string: str, allow_private: bool = False) -> Tuple[bool, Optional[str]]:
        """
        Validate an IP address (IPv4 or IPv6).

        Args:
            ip_string: IP address string
            allow_private: Whether to allow private/internal addresses

        Returns:
            Tuple of (is_valid, error_message)
        """
        try:
            ip = ipaddress.ip_address(ip_string)
        except ValueError as e:
            return False, f"Invalid IP address format: {e}"

        if allow_private:
            return True, None

        # Check IPv6
        if isinstance(ip, ipaddress.IPv6Address):
            for blocked_range in cls.BLOCKED_RANGES:
                if ip in blocked_range:
                    return False, f"Blocked IPv6 range: {blocked_range}"

            # Check for IPv4-mapped addresses
            if ip.ipv4_mapped:
                ipv4 = ip.ipv4_mapped
                for blocked_range in cls.BLOCKED_IPV4_RANGES:
                    if ipv4 in blocked_range:
                        return False, f"Blocked IPv4-mapped address: {ipv4}"

        # Check IPv4
        elif isinstance(ip, ipaddress.IPv4Address):
            for blocked_range in cls.BLOCKED_IPV4_RANGES:
                if ip in blocked_range:
                    return False, f"Blocked IPv4 range: {blocked_range}"

        return True, None

    @classmethod
    def validate_hostname_resolution(
        cls,
        hostname: str,
        allow_private: bool = False,
    ) -> Tuple[bool, Optional[str]]:
        """
        Resolve hostname and validate all returned IP addresses.

        Args:
            hostname: Hostname to resolve
            allow_private: Whether to allow private/internal addresses

        Returns:
            Tuple of (is_valid, error_message)
        """
        try:
            # Get all addresses (IPv4 and IPv6)
            infos = socket.getaddrinfo(
                hostname,
                None,
                socket.AF_UNSPEC,
                socket.SOCK_STREAM,
            )

            for info in infos:
                ip_string = info[4][0]
                is_valid, error = cls.validate_ip(ip_string, allow_private)
                if not is_valid:
                    return False, f"Hostname {hostname} resolves to blocked IP: {error}"

            return True, None

        except socket.gaierror as e:
            return False, f"DNS resolution failed: {e}"


@dataclass
class ProxyConfig:
    """
    Secure proxy configuration.
    """

    # Proxy URL (must be HTTPS in production)
    url: Optional[str] = None

    # Proxy authentication
    username: Optional[str] = None
    password: Optional[str] = None

    # Bypass rules (hostnames that should not use proxy)
    bypass_hosts: List[str] = field(default_factory=list)

    # Whether to allow HTTP proxies (only for development)
    allow_insecure_proxy: bool = False

    def validate(self) -> Tuple[bool, Optional[str]]:
        """
        Validate proxy configuration.

        Returns:
            Tuple of (is_valid, error_message)
        """
        if not self.url:
            return True, None

        try:
            parsed = urlparse(self.url)
        except Exception as e:
            return False, f"Invalid proxy URL: {e}"

        # Enforce HTTPS
        if parsed.scheme not in ("https", "socks5"):
            if not self.allow_insecure_proxy:
                return False, f"Proxy must use HTTPS or SOCKS5, got: {parsed.scheme}"

        return True, None

    def get_proxy_dict(self) -> Optional[Dict[str, str]]:
        """
        Get proxy configuration for requests library.

        Returns:
            Dict suitable for requests proxies parameter
        """
        if not self.url:
            return None

        proxy_url = self.url
        if self.username and self.password:
            parsed = urlparse(self.url)
            proxy_url = f"{parsed.scheme}://{self.username}:{self.password}@{parsed.netloc}{parsed.path}"

        return {
            "http": proxy_url,
            "https": proxy_url,
        }

    def should_bypass(self, hostname: str) -> bool:
        """
        Check if hostname should bypass proxy.

        Args:
            hostname: Hostname to check

        Returns:
            True if should bypass proxy
        """
        hostname_lower = hostname.lower()
        for bypass in self.bypass_hosts:
            if bypass.startswith("*."):
                # Wildcard match
                if hostname_lower.endswith(bypass[1:]):
                    return True
            elif hostname_lower == bypass.lower():
                return True
        return False


@dataclass
class TimeoutConfig:
    """
    Granular timeout configuration.
    """

    # DNS resolution timeout
    dns_timeout: float = 5.0

    # TCP connection timeout
    connect_timeout: float = 10.0

    # Time to first byte (server response start)
    read_timeout: float = 30.0

    # Total request timeout
    total_timeout: float = 60.0

    # Idle connection timeout (for keep-alive)
    idle_timeout: float = 30.0

    def get_requests_timeout(self) -> Tuple[float, float]:
        """
        Get timeout tuple for requests library.

        Returns:
            Tuple of (connect_timeout, read_timeout)
        """
        return (self.connect_timeout, self.read_timeout)


class SecureConnectionPool:
    """
    Secure connection pool management.
    """

    def __init__(
        self,
        max_connections: int = 10,
        max_connections_per_host: int = 5,
        tls_config: Optional[TLSConfig] = None,
        timeout_config: Optional[TimeoutConfig] = None,
    ):
        """
        Initialize secure connection pool.

        Args:
            max_connections: Maximum total connections
            max_connections_per_host: Maximum connections per host
            tls_config: TLS configuration
            timeout_config: Timeout configuration
        """
        self.max_connections = max_connections
        self.max_connections_per_host = max_connections_per_host
        self.tls_config = tls_config or TLSConfig()
        self.timeout_config = timeout_config or TimeoutConfig()

        self._active_connections: Dict[str, int] = {}
        self._total_connections = 0

    def can_connect(self, host: str) -> bool:
        """
        Check if a new connection can be made.

        Args:
            host: Target host

        Returns:
            True if connection is allowed
        """
        if self._total_connections >= self.max_connections:
            return False

        host_connections = self._active_connections.get(host, 0)
        if host_connections >= self.max_connections_per_host:
            return False

        return True

    def register_connection(self, host: str):
        """Register a new connection."""
        self._active_connections[host] = self._active_connections.get(host, 0) + 1
        self._total_connections += 1

    def release_connection(self, host: str):
        """Release a connection."""
        if host in self._active_connections:
            self._active_connections[host] = max(0, self._active_connections[host] - 1)
            if self._active_connections[host] == 0:
                del self._active_connections[host]
        self._total_connections = max(0, self._total_connections - 1)


class NetworkSecurityManager:
    """
    Central manager for all network security features.
    """

    def __init__(
        self,
        tls_config: Optional[TLSConfig] = None,
        proxy_config: Optional[ProxyConfig] = None,
        timeout_config: Optional[TimeoutConfig] = None,
        enable_dns_protection: bool = True,
        allow_private_ips: bool = False,
    ):
        """
        Initialize network security manager.

        Args:
            tls_config: TLS configuration
            proxy_config: Proxy configuration
            timeout_config: Timeout configuration
            enable_dns_protection: Enable DNS rebinding protection
            allow_private_ips: Allow private/internal IP addresses
        """
        self.tls_config = tls_config or TLSConfig()
        self.proxy_config = proxy_config
        self.timeout_config = timeout_config or TimeoutConfig()
        self.allow_private_ips = allow_private_ips

        self._dns_protection = (
            DNSRebindingProtection() if enable_dns_protection else None
        )
        self._cert_pinner = (
            CertificatePinner(self.tls_config.certificate_pins)
            if self.tls_config.certificate_pins
            else None
        )
        self._connection_pool = SecureConnectionPool(
            tls_config=self.tls_config,
            timeout_config=self.timeout_config,
        )

    def validate_url(self, url: str) -> Tuple[bool, Optional[str]]:
        """
        Perform comprehensive URL validation.

        Args:
            url: URL to validate

        Returns:
            Tuple of (is_valid, error_message)
        """
        try:
            parsed = urlparse(url)
        except Exception as e:
            return False, f"Invalid URL: {e}"

        hostname = parsed.hostname
        if not hostname:
            return False, "URL missing hostname"

        # Validate scheme
        if parsed.scheme != "https":
            if parsed.scheme == "http" and not self.allow_private_ips:
                return False, "HTTP not allowed in production"

        # Validate IP address or resolve hostname
        try:
            ip = ipaddress.ip_address(hostname)
            is_valid, error = IPv6Validator.validate_ip(
                str(ip), self.allow_private_ips
            )
            if not is_valid:
                return False, error
        except ValueError:
            # It's a hostname, validate resolution
            is_valid, error = IPv6Validator.validate_hostname_resolution(
                hostname, self.allow_private_ips
            )
            if not is_valid:
                return False, error

        # DNS rebinding check
        if self._dns_protection and hostname:
            try:
                self._dns_protection.resolve_and_validate(hostname)
            except NetworkSecurityError as e:
                return False, str(e)

        return True, None

    def get_ssl_context(self) -> ssl.SSLContext:
        """Get configured SSL context."""
        return self.tls_config.create_ssl_context()

    def get_timeout(self) -> Tuple[float, float]:
        """Get timeout tuple for requests."""
        return self.timeout_config.get_requests_timeout()

    def get_proxy(self, hostname: str) -> Optional[Dict[str, str]]:
        """Get proxy configuration if applicable."""
        if not self.proxy_config:
            return None
        if self.proxy_config.should_bypass(hostname):
            return None
        return self.proxy_config.get_proxy_dict()
