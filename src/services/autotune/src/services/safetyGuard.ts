// ============================================================================
// Safety Guard — Parameter bounds, monotonic ordering, sum constraints
// Validates all proposed changes before applying
// ============================================================================

import {
  ParameterBound,
  SumConstraintGroup,
  BoundViolation,
  SafetyCheckResult,
  MAX_STEP_CHANGE_PCT,
  MAX_EXPERIMENT_RANGE_PCT,
} from '../types/index.js';

// ============================================================================
// Validate a single parameter change
// ============================================================================

export function validateBounds(
  paramName: string,
  proposedValue: number,
  bounds: Record<string, ParameterBound>,
): SafetyCheckResult {
  const bound = bounds[paramName];
  if (!bound) {
    return { valid: true, violations: [] };
  }

  if (proposedValue >= bound.min && proposedValue <= bound.max) {
    return { valid: true, violations: [] };
  }

  const clamped = Math.max(bound.min, Math.min(bound.max, proposedValue));
  return {
    valid: false,
    violations: [{
      paramName,
      proposedValue,
      min: bound.min,
      max: bound.max,
    }],
    clampedValue: clamped,
  };
}

// ============================================================================
// Validate max step change (no single step moves > 20% of current value)
// ============================================================================

export function validateStepChange(
  paramName: string,
  currentValue: number,
  proposedValue: number,
): SafetyCheckResult {
  if (currentValue === 0) {
    return { valid: true, violations: [] };
  }

  const changePct = Math.abs((proposedValue - currentValue) / currentValue);
  if (changePct <= MAX_STEP_CHANGE_PCT) {
    return { valid: true, violations: [] };
  }

  // Clamp to max allowed change
  const maxDelta = Math.abs(currentValue * MAX_STEP_CHANGE_PCT);
  const direction = proposedValue > currentValue ? 1 : -1;
  const clamped = currentValue + (direction * maxDelta);

  return {
    valid: false,
    violations: [{
      paramName,
      proposedValue,
      min: currentValue - maxDelta,
      max: currentValue + maxDelta,
    }],
    clampedValue: clamped,
  };
}

// ============================================================================
// Validate cumulative experiment change (total < 50% of parameter range)
// ============================================================================

export function validateCumulativeChange(
  paramName: string,
  baselineValue: number,
  proposedValue: number,
  bounds: Record<string, ParameterBound>,
): SafetyCheckResult {
  const bound = bounds[paramName];
  if (!bound) {
    return { valid: true, violations: [] };
  }

  const range = bound.max - bound.min;
  const totalChange = Math.abs(proposedValue - baselineValue);
  const maxChange = range * MAX_EXPERIMENT_RANGE_PCT;

  if (totalChange <= maxChange) {
    return { valid: true, violations: [] };
  }

  const direction = proposedValue > baselineValue ? 1 : -1;
  const clamped = baselineValue + (direction * maxChange);

  return {
    valid: false,
    violations: [{
      paramName,
      proposedValue,
      min: baselineValue - maxChange,
      max: baselineValue + maxChange,
    }],
    clampedValue: clamped,
  };
}

// ============================================================================
// Enforce sum-to-1 constraints (redistributes proportionally)
// ============================================================================

export function enforceSumConstraint(
  changedParam: string,
  newValue: number,
  currentParams: Record<string, number>,
  constraint: SumConstraintGroup,
  bounds: Record<string, ParameterBound>,
): Record<string, number> {
  const result = { ...currentParams };
  result[changedParam] = newValue;

  const currentSum = constraint.params.reduce((sum, p) => sum + result[p], 0);
  const diff = currentSum - constraint.targetSum;

  if (Math.abs(diff) < 0.0001) {
    return result; // Already balanced
  }

  // Redistribute diff proportionally among other params
  const otherParams = constraint.params.filter(p => p !== changedParam);
  const otherSum = otherParams.reduce((sum, p) => sum + result[p], 0);

  if (otherSum === 0) {
    // Equal distribution as fallback
    const each = diff / otherParams.length;
    for (const p of otherParams) {
      result[p] = Math.max(
        bounds[p]?.min || 0.01,
        Math.min(bounds[p]?.max || 1.0, result[p] - each),
      );
    }
  } else {
    for (const p of otherParams) {
      const proportion = result[p] / otherSum;
      result[p] = Math.max(
        bounds[p]?.min || 0.01,
        Math.min(bounds[p]?.max || 1.0, result[p] - (diff * proportion)),
      );
    }
  }

  return result;
}

// ============================================================================
// Enforce monotonic ordering (e.g., risk thresholds: low < medium < high)
// ============================================================================

export function enforceMonotonicOrder(
  params: Record<string, number>,
  orderedKeys: string[],
  minGap: number = 0.05,
): Record<string, number> {
  const result = { ...params };

  for (let i = 1; i < orderedKeys.length; i++) {
    const prev = orderedKeys[i - 1];
    const curr = orderedKeys[i];
    if (result[curr] <= result[prev] + minGap) {
      result[curr] = result[prev] + minGap;
    }
  }

  return result;
}

// ============================================================================
// Full safety check — combines all validations
// ============================================================================

export function fullSafetyCheck(
  paramName: string,
  currentValue: number,
  proposedValue: number,
  baselineValue: number,
  bounds: Record<string, ParameterBound>,
): { finalValue: number; violations: BoundViolation[] } {
  const allViolations: BoundViolation[] = [];
  let value = proposedValue;

  // Check bounds
  const boundsCheck = validateBounds(paramName, value, bounds);
  if (!boundsCheck.valid) {
    allViolations.push(...boundsCheck.violations);
    value = boundsCheck.clampedValue!;
  }

  // Check step change
  const stepCheck = validateStepChange(paramName, currentValue, value);
  if (!stepCheck.valid) {
    allViolations.push(...stepCheck.violations);
    value = stepCheck.clampedValue!;
  }

  // Check cumulative change
  const cumCheck = validateCumulativeChange(paramName, baselineValue, value, bounds);
  if (!cumCheck.valid) {
    allViolations.push(...cumCheck.violations);
    value = cumCheck.clampedValue!;
  }

  return { finalValue: value, violations: allViolations };
}
