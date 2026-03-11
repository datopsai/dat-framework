// ============================================================================
// Express 5 Type Compatibility
//
// Express 5 (@types/express-serve-static-core@5.x) changed ParamsDictionary
// values from `string` to `string | string[]`. This override patches it back.
//
// NOTE: TypeScript declaration merging cannot narrow index signatures.
// Instead, we use a postinstall script to patch the installed type definition.
// This file documents the intent; the actual fix is in scripts/patch-express-types.sh
// ============================================================================

export {};
