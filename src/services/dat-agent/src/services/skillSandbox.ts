// ============================================================================
// Skill Sandbox — QuickJS WASM isolated execution
// Security layer 2 of 6 (defense in depth).
//
// Provides isolated JavaScript execution for dynamic skill `transform` and
// `filter` pipeline steps. Uses quickjs-emscripten (WebAssembly runtime):
//   - Zero access to Node.js APIs, filesystem, network, env vars, process
//   - Memory limit: 50MB (prevents memory bombs)
//   - CPU timeout: 5s (prevents infinite loops)
//   - Input/output serialized as JSON (no prototype pollution)
//   - Fresh context per execution (no state leaks)
// ============================================================================

import { logger } from '../index';

// Use require() for CJS module compatibility
const { getQuickJS } = require('quickjs-emscripten') as typeof import('quickjs-emscripten');

/** Maximum memory for a single sandbox execution (50MB) */
const MEMORY_LIMIT_BYTES = 50 * 1024 * 1024;

/** Maximum CPU time for a single sandbox execution (5 seconds) */
const CPU_TIMEOUT_MS = 5000;

/** Maximum output size from sandbox (100KB) */
const MAX_OUTPUT_SIZE = 100 * 1024;

// ============================================================================
// Public API
// ============================================================================

export interface SandboxResult {
  success: boolean;
  output: unknown;
  error?: string;
  durationMs: number;
}

/**
 * Execute JavaScript code in an isolated QuickJS WASM sandbox.
 * Used for `transform` and `filter` pipeline steps in dynamic skills.
 *
 * @param code - JavaScript code string (max 500 chars, pre-validated by skillValidator)
 * @param input - JSON-serializable input data injected as `input` global
 * @returns Sandbox execution result with output or error
 */
export async function executeSandboxed(
  code: string,
  input: Record<string, unknown>,
): Promise<SandboxResult> {
  const startTime = Date.now();

  try {
    // Load the QuickJS WASM module (cached after first load)
    const QuickJS = await getQuickJS();

    // Create a fresh runtime with resource limits
    const runtime = QuickJS.newRuntime();

    // Set memory limit (50MB)
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);

    // Set CPU timeout via interrupt handler
    const deadline = Date.now() + CPU_TIMEOUT_MS;
    runtime.setInterruptHandler(() => {
      if (Date.now() > deadline) {
        return true; // Interrupt — triggers InternalError
      }
      return false; // Continue execution
    });

    // Create execution context
    const context = runtime.newContext();

    try {
      // Inject input as a global variable (JSON-serialized for safety)
      const inputJson = JSON.stringify(sanitizeInput(input));
      const setInputResult = context.evalCode(`var input = ${inputJson};`);

      // Check if injecting input failed
      if (setInputResult.error) {
        const errorDump = context.dump(setInputResult.error);
        setInputResult.error.dispose();
        const errorStr = (errorDump && typeof errorDump === 'object')
          ? (errorDump as any).message || JSON.stringify(errorDump)
          : String(errorDump);
        return {
          success: false,
          output: null,
          error: `Failed to inject input: ${errorStr}`,
          durationMs: Date.now() - startTime,
        };
      }
      setInputResult.value.dispose();

      // Wrap user code to capture the result
      // The code should return a value — we wrap it in a function
      const wrappedCode = `(function() { ${code} })()`;

      // Execute the sandboxed code
      const result = context.evalCode(wrappedCode);

      if (result.error) {
        const errorValue = context.dump(result.error);
        result.error.dispose();

        // Properly serialize error — context.dump() may return an object, not a string.
        // String({message: "TypeError"}) gives "[object Object]" — extract the message instead.
        let errorStr: string;
        if (errorValue && typeof errorValue === 'object') {
          errorStr = (errorValue as any).message || (errorValue as any).stack || JSON.stringify(errorValue);
        } else {
          errorStr = String(errorValue);
        }
        if (errorStr.includes('interrupted') || errorStr.includes('InternalError')) {
          return {
            success: false,
            output: null,
            error: `Sandbox execution timed out (${CPU_TIMEOUT_MS}ms limit)`,
            durationMs: Date.now() - startTime,
          };
        }

        return {
          success: false,
          output: null,
          error: `Sandbox execution error: ${errorStr.slice(0, 500)}`,
          durationMs: Date.now() - startTime,
        };
      }

      // Extract result value
      const rawOutput = context.dump(result.value);
      result.value.dispose();

      // Sanitize output (JSON roundtrip strips non-serializable values, prevents prototype pollution)
      const output = sanitizeOutput(rawOutput);

      return {
        success: true,
        output,
        durationMs: Date.now() - startTime,
      };
    } finally {
      // Always clean up — prevents memory leaks
      context.dispose();
      runtime.dispose();
    }
  } catch (error: any) {
    logger.error('Sandbox execution failed', { error: error.message });
    return {
      success: false,
      output: null,
      error: `Sandbox error: ${error.message}`,
      durationMs: Date.now() - startTime,
    };
  }
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Sanitize input before injection into sandbox.
 * Strips non-JSON-serializable values (functions, Buffers, Promises).
 */
function sanitizeInput(input: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(input));
  } catch {
    // If serialization fails, return empty object
    return {};
  }
}

/**
 * Sanitize output from sandbox execution.
 * JSON roundtrip strips prototypes, functions, circular refs.
 */
function sanitizeOutput(raw: unknown): unknown {
  try {
    const json = JSON.stringify(raw);

    // Enforce output size limit
    if (json && json.length > MAX_OUTPUT_SIZE) {
      return JSON.parse(json.slice(0, MAX_OUTPUT_SIZE));
    }

    return JSON.parse(json);
  } catch {
    // If output isn't serializable, convert to string
    return String(raw).slice(0, MAX_OUTPUT_SIZE);
  }
}
