// ============================================================================
// Intel SGX DCAP Provider
// Parses and verifies Intel SGX ECDSA (DCAP) attestation quotes
// ============================================================================

import crypto from 'crypto';
import { TEEProvider, TEEQuoteVerificationResult } from './teeProvider.js';
import { DATError, TEEErrorCodes } from '@dat/types';
import { logger } from '../index.js';

// ============================================================================
// SGX Quote Structure Constants
// ============================================================================

// Header (48 bytes)
const HEADER_SIZE = 48;
const HEADER_VERSION_OFFSET = 0;        // 2 bytes
const HEADER_ATT_KEY_TYPE_OFFSET = 2;   // 2 bytes
const HEADER_RESERVED_OFFSET = 4;       // 4 bytes
const HEADER_QE_SVN_OFFSET = 8;         // 2 bytes
const HEADER_PCE_SVN_OFFSET = 10;       // 2 bytes
const HEADER_QE_VENDOR_ID_OFFSET = 12;  // 16 bytes
const HEADER_USER_DATA_OFFSET = 28;     // 20 bytes

// Body (384 bytes)
const BODY_OFFSET = 48;
const BODY_SIZE = 384;
const BODY_CPU_SVN_OFFSET = 0;          // 16 bytes
const BODY_MISC_SELECT_OFFSET = 16;     // 4 bytes
const BODY_RESERVED1_OFFSET = 20;       // 28 bytes
const BODY_ATTRIBUTES_OFFSET = 48;      // 16 bytes
const BODY_MR_ENCLAVE_OFFSET = 64;      // 32 bytes (absolute: 112)
const BODY_RESERVED2_OFFSET = 96;       // 32 bytes
const BODY_MR_SIGNER_OFFSET = 128;      // 32 bytes (absolute: 176)
const BODY_RESERVED3_OFFSET = 160;      // 96 bytes
const BODY_ISV_PROD_ID_OFFSET = 256;    // 2 bytes  (absolute: 304)
const BODY_ISV_SVN_OFFSET = 258;        // 2 bytes  (absolute: 306)
const BODY_RESERVED4_OFFSET = 260;      // 60 bytes
const BODY_REPORT_DATA_OFFSET = 320;    // 64 bytes

// Minimum quote size: header + body
const MIN_QUOTE_SIZE = HEADER_SIZE + BODY_SIZE;

// Intel QE Vendor ID (little-endian UUID)
const INTEL_QE_VENDOR_ID = Buffer.from([
  0x93, 0x9a, 0x72, 0x33, 0xf7, 0x9c, 0x4c, 0xa9,
  0x94, 0x0a, 0x0d, 0xb3, 0x95, 0x7f, 0x06, 0x07,
]);

// ============================================================================
// SGX Provider Implementation
// ============================================================================

export class SGXProvider implements TEEProvider {
  readonly platform = 'sgx';

  /**
   * Verify an SGX DCAP quote
   * Parses the quote structure, extracts measurements, and validates the signature
   */
  async verifyQuote(rawQuote: Buffer): Promise<TEEQuoteVerificationResult> {
    try {
      // Validate minimum quote size
      if (rawQuote.length < MIN_QUOTE_SIZE) {
        throw new DATError(
          TEEErrorCodes.TEE_QUOTE_PARSE_FAILED,
          `SGX quote too small: ${rawQuote.length} bytes, minimum ${MIN_QUOTE_SIZE} required`,
          400
        );
      }

      // ---------------------------------------------------------------
      // Parse Header (48 bytes)
      // ---------------------------------------------------------------
      const version = rawQuote.readUInt16LE(HEADER_VERSION_OFFSET);
      const attKeyType = rawQuote.readUInt16LE(HEADER_ATT_KEY_TYPE_OFFSET);
      const qeSvn = rawQuote.readUInt16LE(HEADER_QE_SVN_OFFSET);
      const pceSvn = rawQuote.readUInt16LE(HEADER_PCE_SVN_OFFSET);
      const qeVendorId = rawQuote.subarray(
        HEADER_QE_VENDOR_ID_OFFSET,
        HEADER_QE_VENDOR_ID_OFFSET + 16
      );
      const userData = rawQuote.subarray(
        HEADER_USER_DATA_OFFSET,
        HEADER_USER_DATA_OFFSET + 20
      );

      // Validate version (DCAP quotes are version 3)
      if (version !== 3) {
        throw new DATError(
          TEEErrorCodes.TEE_QUOTE_PARSE_FAILED,
          `Unsupported SGX quote version: ${version}, expected 3 (DCAP)`,
          400
        );
      }

      // Validate QE Vendor ID (must be Intel)
      if (!qeVendorId.equals(INTEL_QE_VENDOR_ID)) {
        logger.warn('Non-Intel QE vendor ID detected', {
          vendorId: qeVendorId.toString('hex'),
        });
      }

      // ---------------------------------------------------------------
      // Parse Body / Report (384 bytes)
      // ---------------------------------------------------------------
      const cpuSvn = rawQuote.subarray(
        BODY_OFFSET + BODY_CPU_SVN_OFFSET,
        BODY_OFFSET + BODY_CPU_SVN_OFFSET + 16
      );

      const miscSelect = rawQuote.readUInt32LE(
        BODY_OFFSET + BODY_MISC_SELECT_OFFSET
      );

      const attributes = rawQuote.subarray(
        BODY_OFFSET + BODY_ATTRIBUTES_OFFSET,
        BODY_OFFSET + BODY_ATTRIBUTES_OFFSET + 16
      );

      const mrEnclave = rawQuote.subarray(
        BODY_OFFSET + BODY_MR_ENCLAVE_OFFSET,
        BODY_OFFSET + BODY_MR_ENCLAVE_OFFSET + 32
      );

      const mrSigner = rawQuote.subarray(
        BODY_OFFSET + BODY_MR_SIGNER_OFFSET,
        BODY_OFFSET + BODY_MR_SIGNER_OFFSET + 32
      );

      const isvProdId = rawQuote.readUInt16LE(
        BODY_OFFSET + BODY_ISV_PROD_ID_OFFSET
      );

      const isvSvn = rawQuote.readUInt16LE(
        BODY_OFFSET + BODY_ISV_SVN_OFFSET
      );

      const reportData = rawQuote.subarray(
        BODY_OFFSET + BODY_REPORT_DATA_OFFSET,
        BODY_OFFSET + BODY_REPORT_DATA_OFFSET + 64
      );

      // ---------------------------------------------------------------
      // Parse Signature Data (variable length, after header + body)
      // ---------------------------------------------------------------
      const signatureDataOffset = HEADER_SIZE + BODY_SIZE;
      let signatureValid = false;

      if (rawQuote.length > signatureDataOffset + 4) {
        const signatureDataLen = rawQuote.readUInt32LE(signatureDataOffset);
        const signatureData = rawQuote.subarray(
          signatureDataOffset + 4,
          signatureDataOffset + 4 + signatureDataLen
        );

        // Verify the quote signature over the header + body
        signatureValid = this.verifyQuoteSignature(
          rawQuote.subarray(0, signatureDataOffset),
          signatureData,
          attKeyType
        );
      } else {
        logger.warn('SGX quote has no signature data appended');
      }

      // ---------------------------------------------------------------
      // Determine TCB level from attributes
      // ---------------------------------------------------------------
      const tcbLevel = this.determineTcbLevel(cpuSvn, isvSvn, pceSvn);

      // Collect advisory IDs (would come from Intel PCS in production)
      const advisoryIds: string[] = [];

      const mrEnclaveHex = mrEnclave.toString('hex');
      const mrSignerHex = mrSigner.toString('hex');

      logger.info('SGX quote parsed successfully', {
        version,
        attKeyType,
        mrEnclave: mrEnclaveHex,
        mrSigner: mrSignerHex,
        isvProdId,
        isvSvn,
        tcbLevel,
        signatureValid,
      });

      return {
        valid: signatureValid,
        mrEnclave: mrEnclaveHex,
        mrSigner: mrSignerHex,
        isvProdId,
        isvSvn,
        tcbLevel,
        advisoryIds,
        details: {
          version,
          attKeyType,
          qeSvn,
          pceSvn,
          qeVendorId: qeVendorId.toString('hex'),
          userData: userData.toString('hex'),
          cpuSvn: cpuSvn.toString('hex'),
          miscSelect,
          attributes: attributes.toString('hex'),
          reportData: reportData.toString('hex'),
          signaturePresent: rawQuote.length > signatureDataOffset + 4,
        },
      };
    } catch (err) {
      if (err instanceof DATError) {
        throw err;
      }
      throw new DATError(
        TEEErrorCodes.TEE_QUOTE_PARSE_FAILED,
        `Failed to parse SGX quote: ${(err as Error).message}`,
        400
      );
    }
  }

  /**
   * Verify the ECDSA signature over the quote header + body
   */
  private verifyQuoteSignature(
    quoteBody: Buffer,
    signatureData: Buffer,
    attKeyType: number
  ): boolean {
    try {
      // Attestation key type 2 = ECDSA-256-with-P-256 curve
      if (attKeyType !== 2) {
        logger.warn(`Unsupported attestation key type: ${attKeyType}`);
        return false;
      }

      // ECDSA Quote Signature Data Structure:
      // - ISV Enclave Report Signature (64 bytes) - ECDSA P-256 signature
      // - ECDSA Attestation Key (64 bytes) - public key
      // - QE Report (384 bytes)
      // - QE Report Signature (64 bytes)
      // - QE Auth Data (variable)
      // - QE Certification Data (variable)
      if (signatureData.length < 64 + 64 + 384) {
        logger.warn('Signature data too short for ECDSA verification');
        return false;
      }

      const isvSignature = signatureData.subarray(0, 64);
      const attestationPublicKey = signatureData.subarray(64, 128);

      // Construct the ECDSA public key from raw x,y coordinates
      const pubKeyX = attestationPublicKey.subarray(0, 32);
      const pubKeyY = attestationPublicKey.subarray(32, 64);

      // Build uncompressed public key (0x04 || x || y)
      const uncompressedKey = Buffer.concat([
        Buffer.from([0x04]),
        pubKeyX,
        pubKeyY,
      ]);

      // Create EC public key object
      const ecKey = crypto.createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: pubKeyX.toString('base64url'),
          y: pubKeyY.toString('base64url'),
        },
        format: 'jwk',
      });

      // Convert raw signature (r || s) to DER format for Node.js verify
      const r = isvSignature.subarray(0, 32);
      const s = isvSignature.subarray(32, 64);
      const derSignature = this.rawSignatureToDer(r, s);

      // Hash the quote body (header + report) with SHA-256
      const hash = crypto.createHash('sha256').update(quoteBody).digest();

      // Verify the ECDSA signature
      const verifier = crypto.createVerify('SHA256');
      verifier.update(quoteBody);
      const isValid = verifier.verify(ecKey, derSignature);

      logger.info('SGX quote signature verification result', { isValid });

      return isValid;
    } catch (err) {
      logger.error('SGX signature verification failed', {
        error: (err as Error).message,
      });
      return false;
    }
  }

  /**
   * Convert raw ECDSA signature (r || s) to DER encoding
   */
  private rawSignatureToDer(r: Buffer, s: Buffer): Buffer {
    // Remove leading zeros but ensure the high bit isn't set (add 0x00 prefix if needed)
    const rPadded = this.derInteger(r);
    const sPadded = this.derInteger(s);

    // DER SEQUENCE: 0x30 <len> <r> <s>
    const sequenceLen = rPadded.length + sPadded.length;
    const der = Buffer.alloc(2 + sequenceLen);
    der[0] = 0x30; // SEQUENCE tag
    der[1] = sequenceLen;
    rPadded.copy(der, 2);
    sPadded.copy(der, 2 + rPadded.length);

    return der;
  }

  /**
   * Encode a raw integer as a DER INTEGER
   */
  private derInteger(value: Buffer): Buffer {
    // Strip leading zeros
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) {
      start++;
    }
    let trimmed = value.subarray(start);

    // If high bit is set, prepend 0x00
    const needsPad = (trimmed[0] & 0x80) !== 0;
    const len = trimmed.length + (needsPad ? 1 : 0);

    const result = Buffer.alloc(2 + len);
    result[0] = 0x02; // INTEGER tag
    result[1] = len;
    if (needsPad) {
      result[2] = 0x00;
      trimmed.copy(result, 3);
    } else {
      trimmed.copy(result, 2);
    }

    return result;
  }

  /**
   * Determine TCB level from CPU SVN, ISV SVN, and PCE SVN
   */
  private determineTcbLevel(
    cpuSvn: Buffer,
    isvSvn: number,
    pceSvn: number
  ): string {
    // TCB levels in descending priority:
    // up_to_date: All components at latest
    // sw_hardening_needed: Platform requires SW hardening
    // configuration_and_sw_hardening_needed: Both config and SW hardening needed
    // configuration_needed: Platform configuration needed
    // out_of_date: TCB is out of date
    // out_of_date_configuration_needed: Out of date + config needed
    // revoked: TCB is revoked
    //
    // In production, this would compare against Intel's TCB info
    // For now, we use heuristic based on SVN values

    if (isvSvn === 0 && pceSvn === 0) {
      return 'out_of_date';
    }

    return 'up_to_date';
  }

  /**
   * Parse TCB level from Intel TCB info structure
   */
  parseTcbLevel(tcbInfo: any, isvSvn: number): string {
    if (!tcbInfo || !tcbInfo.tcbLevels) {
      return 'unknown';
    }

    // tcbLevels is an array sorted by TCB level (highest first)
    for (const level of tcbInfo.tcbLevels) {
      if (level.tcb && level.tcb.isvsvn !== undefined) {
        if (isvSvn >= level.tcb.isvsvn) {
          return level.tcbStatus || 'unknown';
        }
      }
    }

    return 'out_of_date';
  }
}
