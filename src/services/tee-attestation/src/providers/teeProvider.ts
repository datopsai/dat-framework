// ============================================================================
// TEE Provider Interface
// Abstract interface for TEE platform-specific quote verification
// ============================================================================

export interface TEEQuoteVerificationResult {
  valid: boolean;
  mrEnclave: string;
  mrSigner: string;
  isvProdId: number;
  isvSvn: number;
  tcbLevel: string;
  advisoryIds: string[];
  details?: Record<string, unknown>;
}

export interface TEEProvider {
  readonly platform: string;
  verifyQuote(rawQuote: Buffer): Promise<TEEQuoteVerificationResult>;
  parseTcbLevel(tcbInfo: any, isvSvn: number): string;
}
