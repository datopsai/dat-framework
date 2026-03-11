// ============================================================================
// SAML 2.0 SSO Service — SP-initiated SSO with Okta / Azure AD / Generic SAML
// ============================================================================
//
// Uses @node-saml/node-saml (core of passport-saml) directly — no passport
// middleware to avoid conflicts with existing Redis session system.
//
// Flow: User enters email → resolve org from email domain → generate AuthnRequest
//       → redirect to IdP → IdP authenticates → POSTs SAMLResponse to ACS
//       → validate assertion → JIT provision user → create session → dashboard
// ============================================================================

import * as crypto from 'crypto';
import { SAML, generateServiceProviderMetadata } from '@node-saml/node-saml';
import type { SamlConfig as NodeSamlConfig, Profile, CacheProvider } from '@node-saml/node-saml';
import { prisma } from '../lib/prisma.js';
import { logger } from '../index.js';
import RedisModule from 'ioredis';
const Redis = (RedisModule as any).default || RedisModule;

// ============================================================================
// Redis client (reuse same connection pattern as auth.ts)
// ============================================================================

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
  retryStrategy: (times: number) => Math.min(times * 50, 2000),
  maxRetriesPerRequest: 3,
});

redis.on('error', (err: Error) => {
  logger.error('SAML Redis error:', err.message);
});

// ============================================================================
// Constants
// ============================================================================

const SAML_INFO = 'dat-saml-sp-key-encryption'; // HKDF info string for SP private key encryption
const RELAY_STATE_PREFIX = 'dat:saml:relay:';
const RELAY_STATE_TTL = 300; // 5 minutes
const ASSERTION_ID_PREFIX = 'dat:saml:assertion:';
const ASSERTION_ID_TTL = 3600; // 1 hour (replay protection)

const BASE_URL = process.env.BASE_URL || 'https://www.datops.ai';

// ============================================================================
// Encryption — AES-256-GCM with HKDF (same pattern as email-mcp)
// ============================================================================

function deriveEncryptionKey(rawKey: string, info: string): Buffer {
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(rawKey, 'utf8'),
    Buffer.alloc(0),
    info,
    32,
  );
  return Buffer.from(derived);
}

export function encryptSpPrivateKey(privateKey: string): string {
  const encryptionKey = process.env.CREDENTIAL_ENCRYPTION_KEY || 'default-key-change-in-production-32b';
  const iv = crypto.randomBytes(16);
  const derivedKey = deriveEncryptionKey(encryptionKey, SAML_INFO);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
  let encrypted = cipher.update(privateKey, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

export function decryptSpPrivateKey(encryptedPayload: string): string {
  const encryptionKey = process.env.CREDENTIAL_ENCRYPTION_KEY || 'default-key-change-in-production-32b';
  const parts = encryptedPayload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted SP private key format');
  }
  const [ivHex, authTagHex, ciphertext] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const derivedKey = deriveEncryptionKey(encryptionKey, SAML_INFO);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

// ============================================================================
// SP Key Pair Generation — RSA-2048 self-signed X.509
// ============================================================================

interface SpKeyPair {
  certificate: string; // PEM X.509 certificate
  privateKey: string;  // PEM private key (plaintext)
}

/**
 * Generate an RSA-2048 self-signed X.509 certificate for SAML SP signing.
 * SAML requires X.509 (RSA), not Ed25519.
 */
export function generateSpKeyPair(): SpKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // Create self-signed X.509 certificate
  // Node.js 19+ has crypto.X509Certificate but no native self-sign.
  // We generate a minimal self-signed cert using the RSA key.
  const cert = generateSelfSignedCert(publicKey, privateKey);

  return { certificate: cert, privateKey };
}

/**
 * Generate a minimal self-signed X.509 certificate from RSA key pair.
 * Uses Node.js crypto to create a DER-encoded certificate then PEM-encode it.
 */
function generateSelfSignedCert(publicKeyPem: string, privateKeyPem: string): string {
  // For SAML SP metadata, we need an X.509 cert wrapping the public key.
  // Since Node.js doesn't have a built-in X.509 cert builder, we construct
  // a minimal ASN.1 DER structure and self-sign it.
  //
  // Structure: TBSCertificate → sign with private key → wrap in Certificate

  const publicKeyObj = crypto.createPublicKey(publicKeyPem);
  const publicKeyDer = publicKeyObj.export({ type: 'spki', format: 'der' });

  const now = new Date();
  const notBefore = now;
  const notAfter = new Date(now.getTime() + 10 * 365.25 * 24 * 60 * 60 * 1000); // 10 years

  // Build TBS (To Be Signed) Certificate in ASN.1 DER
  const serial = crypto.randomBytes(16);
  serial[0] = serial[0]! & 0x7f; // Ensure positive serial number

  // Subject/Issuer DN: CN=DAT SAML SP
  const cn = 'DAT SAML SP';
  const cnBytes = Buffer.from(cn, 'utf8');

  // OID for commonName: 2.5.4.3
  const cnOid = Buffer.from([0x55, 0x04, 0x03]);

  // Build Name: SEQUENCE { SET { SEQUENCE { OID, UTF8String } } }
  const attrValue = derTag(0x0c, cnBytes); // UTF8String
  const attrTypeAndValue = derSequence(Buffer.concat([derTag(0x06, cnOid), attrValue]));
  const rdnSet = derTag(0x31, attrTypeAndValue); // SET
  const name = derSequence(rdnSet);

  // Validity: SEQUENCE { UTCTime, UTCTime }
  const validity = derSequence(Buffer.concat([
    derUtcTime(notBefore),
    derUtcTime(notAfter),
  ]));

  // Version: [0] EXPLICIT INTEGER 2 (v3)
  const version = derTag(0xa0, derTag(0x02, Buffer.from([0x02])));

  // Serial Number: INTEGER
  const serialNum = derTag(0x02, serial);

  // Signature Algorithm: sha256WithRSAEncryption (1.2.840.113549.1.1.11)
  const sha256RsaOid = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]);
  const sigAlg = derSequence(Buffer.concat([derTag(0x06, sha256RsaOid), Buffer.from([0x05, 0x00])]));

  // TBSCertificate
  const tbs = derSequence(Buffer.concat([
    version,
    serialNum,
    sigAlg,
    name, // issuer (self-signed = same as subject)
    validity,
    name, // subject
    publicKeyDer, // subjectPublicKeyInfo (already DER SEQUENCE)
  ]));

  // Sign TBS with private key
  const signer = crypto.createSign('SHA256');
  signer.update(tbs);
  const signature = signer.sign(privateKeyPem);

  // Wrap signature in BIT STRING (prepend 0x00 for unused bits)
  const sigBitString = derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]));

  // Certificate: SEQUENCE { TBSCertificate, SignatureAlgorithm, Signature }
  const cert = derSequence(Buffer.concat([tbs, sigAlg, sigBitString]));

  // PEM encode
  const certBase64 = cert.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < certBase64.length; i += 64) {
    lines.push(certBase64.substring(i, i + 64));
  }
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

// ASN.1 DER helpers
function derTag(tag: number, content: Buffer): Buffer {
  const len = derLength(content.length);
  const result = Buffer.alloc(1 + len.length + content.length);
  result[0] = tag;
  len.copy(result, 1);
  content.copy(result, 1 + len.length);
  return result;
}

function derSequence(content: Buffer): Buffer {
  return derTag(0x30, content);
}

function derLength(length: number): Buffer {
  if (length < 0x80) {
    return Buffer.from([length]);
  } else if (length < 0x100) {
    return Buffer.from([0x81, length]);
  } else if (length < 0x10000) {
    return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff]);
  }
  throw new Error(`DER length too large: ${length}`);
}

function derUtcTime(date: Date): Buffer {
  const y = date.getUTCFullYear() % 100;
  const m = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  const h = date.getUTCHours();
  const min = date.getUTCMinutes();
  const s = date.getUTCSeconds();
  const str = `${pad2(y)}${pad2(m)}${pad2(d)}${pad2(h)}${pad2(min)}${pad2(s)}Z`;
  return derTag(0x17, Buffer.from(str, 'ascii'));
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

// ============================================================================
// Redis-backed SAML Cache Provider (for assertion ID replay protection)
// ============================================================================

const redisCacheProvider: CacheProvider = {
  async saveAsync(key: string, value: string) {
    const redisKey = `${ASSERTION_ID_PREFIX}${key}`;
    await redis.setex(redisKey, ASSERTION_ID_TTL, value);
    return { value, createdAt: Date.now() };
  },
  async getAsync(key: string) {
    const redisKey = `${ASSERTION_ID_PREFIX}${key}`;
    return redis.get(redisKey);
  },
  async removeAsync(key: string | null) {
    if (!key) return null;
    const redisKey = `${ASSERTION_ID_PREFIX}${key}`;
    const val = await redis.get(redisKey);
    await redis.del(redisKey);
    return val;
  },
};

// ============================================================================
// Build SAML Instance from DB config
// ============================================================================

interface SamlConfigRecord {
  id: string;
  organizationId: string;
  idpType: string;
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificate: string;
  idpCertificateBackup: string | null;
  spEntityId: string;
  spCertificate: string;
  spPrivateKeyEnc: string;
  emailDomain: string;
  enabled: boolean;
  enforceSSO: boolean;
  jitProvisioning: boolean;
  defaultRole: string;
  attributeMapping: any;
}

/**
 * Build a node-saml SAML instance from a database SamlConfig record.
 */
export function buildSamlInstance(config: SamlConfigRecord): SAML {
  const spPrivateKey = decryptSpPrivateKey(config.spPrivateKeyEnc);

  // Support IdP cert rotation — use both primary + backup
  const idpCerts: string[] = [config.idpCertificate];
  if (config.idpCertificateBackup) {
    idpCerts.push(config.idpCertificateBackup);
  }

  const samlConfig: NodeSamlConfig = {
    issuer: config.spEntityId,
    callbackUrl: `${BASE_URL}/api/v1/auth/saml/acs`,
    idpCert: idpCerts.length === 1 ? idpCerts[0]! : idpCerts,
    entryPoint: config.idpSsoUrl,
    privateKey: spPrivateKey,
    publicCert: config.spCertificate,
    signatureAlgorithm: 'sha256',
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    acceptedClockSkewMs: 300000, // 5 minute clock skew tolerance
    cacheProvider: redisCacheProvider,
    validateInResponseTo: 'ifPresent' as any,
  };

  return new SAML(samlConfig);
}

// ============================================================================
// Generate AuthnRequest — returns URL to redirect user to IdP
// ============================================================================

/**
 * Generate SAML AuthnRequest and store RelayState for CSRF protection.
 * Returns the IdP redirect URL.
 */
export async function generateAuthRequest(config: SamlConfigRecord): Promise<string> {
  const saml = buildSamlInstance(config);

  // Generate RelayState token for CSRF
  const relayState = crypto.randomBytes(32).toString('hex');
  const relayKey = `${RELAY_STATE_PREFIX}${relayState}`;
  await redis.setex(relayKey, RELAY_STATE_TTL, JSON.stringify({
    organizationId: config.organizationId,
    emailDomain: config.emailDomain,
    createdAt: Date.now(),
  }));

  // Generate authorization URL with RelayState
  const url = await saml.getAuthorizeUrlAsync(relayState, undefined, {});
  return url;
}

// ============================================================================
// Validate SAML Assertion — returns user profile from IdP response
// ============================================================================

interface ValidateResult {
  profile: Profile;
  organizationId: string;
  emailDomain: string;
}

/**
 * Validate the SAML assertion from the IdP ACS POST.
 * Checks: signature, RelayState CSRF, assertion replay, audience, timestamps.
 */
export async function validateAssertion(
  body: { SAMLResponse: string; RelayState?: string },
  config: SamlConfigRecord,
): Promise<ValidateResult> {
  // Validate RelayState (CSRF protection)
  if (!body.RelayState) {
    throw new Error('Missing RelayState — possible CSRF attack');
  }

  const relayKey = `${RELAY_STATE_PREFIX}${body.RelayState}`;
  const relayData = await redis.get(relayKey);
  if (!relayData) {
    throw new Error('Invalid or expired RelayState — possible CSRF attack or stale request');
  }

  // Consume RelayState (one-time use)
  await redis.del(relayKey);
  const relay = JSON.parse(relayData);

  // Verify RelayState belongs to this org
  if (relay.organizationId !== config.organizationId) {
    throw new Error('RelayState organization mismatch');
  }

  // Build SAML instance and validate the response
  const saml = buildSamlInstance(config);
  const result = await saml.validatePostResponseAsync(body);

  if (!result.profile) {
    throw new Error('SAML assertion validation failed — no profile returned');
  }

  return {
    profile: result.profile,
    organizationId: config.organizationId,
    emailDomain: config.emailDomain,
  };
}

// ============================================================================
// Resolve Organization by SAML Email Domain
// ============================================================================

/**
 * Look up SAML config by email domain.
 * Returns null if no SAML config found for this domain.
 */
export async function resolveOrgBySamlDomain(emailDomain: string) {
  const config = await prisma.samlConfig.findUnique({
    where: { emailDomain: emailDomain.toLowerCase() },
    include: { organization: true },
  });

  if (!config || !config.enabled) {
    return null;
  }

  return config;
}

// ============================================================================
// JIT (Just-In-Time) User Provisioning from SAML Assertion
// ============================================================================

/**
 * Find-or-create a user from SAML assertion attributes.
 * If user doesn't exist and JIT is enabled, creates one.
 * Sets authMethod='saml', emailVerified=true.
 */
export async function jitProvisionUser(
  config: SamlConfigRecord & { organization: { id: string; did: string; name: string } },
  profile: Profile,
) {
  // Extract user attributes from SAML profile
  const nameId = profile.nameID;
  const email = (profile.email || profile.mail || profile['urn:oid:0.9.2342.19200300.100.1.3'] || nameId) as string;

  // Try to extract first/last name from various SAML attribute formats
  const mapping = (config.attributeMapping || {}) as Record<string, string>;
  const firstName = extractAttribute(profile, mapping['firstName'] || 'firstName',
    ['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
     'urn:oid:2.5.4.42', 'givenName', 'first_name']) || 'SSO';
  const lastName = extractAttribute(profile, mapping['lastName'] || 'lastName',
    ['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
     'urn:oid:2.5.4.4', 'sn', 'last_name', 'surname']) || 'User';

  if (!email) {
    throw new Error('SAML assertion missing email attribute — cannot provision user');
  }

  // Check if user exists by samlNameId or email
  let user = await prisma.user.findFirst({
    where: {
      OR: [
        { samlNameId: nameId },
        { email: email.toLowerCase() },
      ],
    },
    include: { organization: true },
  });

  if (user) {
    // Update existing user — link SAML identity if not already linked
    if (!user.samlNameId || user.authMethod === 'password') {
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          samlNameId: nameId,
          authMethod: user.authMethod === 'password' ? 'both' : user.authMethod,
          lastLoginAt: new Date(),
        },
        include: { organization: true },
      });
    } else {
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
    }
    return user;
  }

  // JIT provisioning — create new user
  if (!config.jitProvisioning) {
    throw new Error('User not found and JIT provisioning is disabled for this organization');
  }

  // Generate a random password hash (user won't use it — SAML only)
  const randomPassword = crypto.randomBytes(32).toString('hex');
  const salt = crypto.randomBytes(32).toString('hex');
  const iterations = 310000;
  const hash = crypto.pbkdf2Sync(randomPassword, salt, iterations, 64, 'sha512').toString('hex');
  const passwordHash = `${salt}:${hash}:${iterations}`;

  // Validate defaultRole against CustomRole, fall back to 'member'
  const jitRole = config.defaultRole || 'member';
  let validatedRole = jitRole;
  try {
    const customRole = await prisma.customRole.findUnique({
      where: { organizationDid_name: { organizationDid: config.organization.did, name: jitRole } },
    });
    if (!customRole) validatedRole = 'member';
  } catch {
    validatedRole = 'member';
  }

  user = await prisma.user.create({
    data: {
      email: email.toLowerCase(),
      passwordHash,
      firstName,
      lastName,
      organizationId: config.organization.id,
      role: validatedRole,
      roleName: validatedRole,
      emailVerified: true, // SAML-verified = email-verified
      authMethod: 'saml',
      samlNameId: nameId,
      lastLoginAt: new Date(),
    },
    include: { organization: true },
  });

  logger.info(`JIT provisioned SAML user: ${email} for org ${config.organization.name}`);
  return user;
}

/**
 * Extract an attribute from SAML profile, trying multiple common attribute names.
 */
function extractAttribute(profile: Profile, primaryKey: string, fallbackKeys: string[]): string | null {
  // Try primary (from attribute mapping)
  if (profile[primaryKey] && typeof profile[primaryKey] === 'string') {
    return profile[primaryKey] as string;
  }
  // Try fallback keys (common SAML attribute URIs)
  for (const key of fallbackKeys) {
    if (profile[key] && typeof profile[key] === 'string') {
      return profile[key] as string;
    }
  }
  return null;
}

// ============================================================================
// Generate SP Metadata XML
// ============================================================================

/**
 * Generate SAML SP metadata XML for IdP registration.
 * Returns XML string (Content-Type: application/xml).
 */
export function generateSpMetadataXml(config: SamlConfigRecord): string {
  const spPrivateKey = decryptSpPrivateKey(config.spPrivateKeyEnc);

  // Strip PEM headers for the cert — metadata wants raw cert
  const certBody = config.spCertificate
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s/g, '');

  const metadata = generateServiceProviderMetadata({
    issuer: config.spEntityId,
    callbackUrl: `${BASE_URL}/api/v1/auth/saml/acs`,
    publicCerts: config.spCertificate,
    privateKey: spPrivateKey,
    signatureAlgorithm: 'sha256',
    wantAssertionsSigned: true,
    signMetadata: true,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  });

  return metadata;
}

// ============================================================================
// Utility: Extract email domain
// ============================================================================

export function extractEmailDomain(email: string): string | null {
  const parts = email.split('@');
  if (parts.length !== 2) return null;
  return parts[1]!.toLowerCase();
}
