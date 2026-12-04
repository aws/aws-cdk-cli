import * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { PolicyViolationJson, SuppressedViolationJson } from '@aws-cdk/cloud-assembly-schema';

/**
 * The metadata entry type the framework records an acknowledgement under.
 */
export const ACKNOWLEDGED_RULES_METADATA_TYPE = 'aws:cdk:acknowledged-rules';

/**
 * The plugin name the early validation findings are reported under.
 */
export const EARLY_VALIDATION_PLUGIN_NAME = 'CloudFormation';

/**
 * The rule name used for a finding CloudFormation does not have a name for.
 */
export const UNNAMED_EARLY_VALIDATION_RULE = 'CloudFormationValidation';

/**
 * An acknowledgement declared in the CDK app.
 */
export interface EarlyValidationAcknowledgement {
  /**
   * The acknowledged rule ID, as the framework normalized it (`CloudFormation::MyRule`).
   */
  readonly id: string;

  /**
   * The construct path the acknowledgement was declared on, without a leading slash.
   */
  readonly acknowledgedAt: string;

  /**
   * The reason given for the acknowledgement, if any.
   */
  readonly reason?: string;

  /**
   * Where in the user's code the acknowledgement was declared, if the app recorded a trace.
   */
  readonly acknowledgedStackTrace?: string;
}

/**
 * Derive the error code of an early validation finding from the name CloudFormation gave it.
 *
 * The error code doubles as the rule ID a user names in an acknowledgement, so it must identify
 * the rule and nothing else: not the event it was reported on, and not the type of the control it
 * came from. A validation that comes from a control is named `<CONTROL_ID> | <ControlType>`, and
 * gets the control ID. Anything else keeps the name as given.
 *
 * A finding CloudFormation did not name gets a code to display, but cannot be acknowledged: the
 * only name we could offer is shared by every unnamed finding, so acknowledging one would silence
 * all other findings that are missing a name.
 */
export function earlyValidationErrorCode(validationName: string | undefined): string {
  const name = validationName?.trim();
  if (!name) {
    return UNNAMED_EARLY_VALIDATION_RULE;
  }

  const [controlId] = name.split(' | ');

  return cxapi.escapeValidationRuleName(controlId.trim() || name);
}

/**
 * The rule fields to report an early validation finding under.
 *
 * The finding's error code is the rule ID, and marks an unnamed finding unsuppressible.
 */
export function violationRuleFields(errorCode: string | undefined): Pick<PolicyViolationJson, 'ruleName' | 'ruleMetadata'> {
  const ruleName = errorCode ? cxapi.escapeValidationRuleName(errorCode) : UNNAMED_EARLY_VALIDATION_RULE;

  return {
    ruleName,
    ...(ruleName === UNNAMED_EARLY_VALIDATION_RULE ? { ruleMetadata: { [cxapi.NOT_SUPPRESSIBLE_RULE_METADATA_KEY]: 'true' } } : {}),
  };
}

/**
 * Read the acknowledgements that were declared inside the given stack.
 */
export function readAcknowledgements(stack: cxapi.CloudFormationStackArtifact): EarlyValidationAcknowledgement[] {
  const ret: EarlyValidationAcknowledgement[] = [];

  for (const entry of stack.findMetadataByType(ACKNOWLEDGED_RULES_METADATA_TYPE)) {
    // Metadata paths have a leading slash; construct paths elsewhere in the assembly do not.
    const acknowledgedAt = entry.path.replace(/^\//, '');
    const acknowledgedStackTrace = entry.trace?.join('\n');

    for (const [id, reason] of Object.entries((entry.data ?? {}) as Record<string, unknown>)) {
      ret.push({
        id,
        acknowledgedAt,
        reason: typeof reason === 'string' && reason !== '' ? reason : undefined,
        acknowledgedStackTrace,
      });
    }
  }

  return ret;
}

/**
 * Split violations into the ones still to report and the ones an acknowledgement covers.
 *
 * An acknowledgement applies to a violation when it names the violation's rule and was declared on
 * the construct the violation is about, or on one of its ancestors. A violation about the stack
 * rather than a specific construct is covered by any acknowledgement of its rule in that stack.
 */
export function partitionAcknowledged(
  violations: PolicyViolationJson[],
  acknowledgements: EarlyValidationAcknowledgement[],
): { violations: PolicyViolationJson[]; suppressedViolations: SuppressedViolationJson[] } {
  if (acknowledgements.length === 0) {
    return { violations, suppressedViolations: [] };
  }

  const pluginNs = cxapi.namespaceFromPluginName(EARLY_VALIDATION_PLUGIN_NAME);

  const kept: PolicyViolationJson[] = [];
  const suppressed: SuppressedViolationJson[] = [];

  for (const violation of violations) {
    const ack = findAcknowledgement(violation, acknowledgements, pluginNs);
    if (!ack) {
      kept.push(violation);
      continue;
    }

    suppressed.push({
      ...violation,
      acknowledgedId: ack.id,
      ...(ack.reason !== undefined ? { reason: ack.reason } : {}),
      acknowledgedAt: ack.acknowledgedAt,
      ...(ack.acknowledgedStackTrace !== undefined ? { acknowledgedStackTrace: ack.acknowledgedStackTrace } : {}),
    });
  }

  return { violations: kept, suppressedViolations: suppressed };
}

/**
 * The acknowledgement that covers this violation, if any.
 *
 * When several apply, the one declared closest to the violating construct wins, so the reason and
 * the source location reported for the suppression are the ones the user would expect.
 */
function findAcknowledgement(
  violation: PolicyViolationJson,
  acknowledgements: EarlyValidationAcknowledgement[],
  pluginNs: cxapi.Namespace,
): EarlyValidationAcknowledgement | undefined {
  if (!cxapi.isSuppressibleViolation(violation)) {
    return undefined;
  }

  const ruleId = cxapi.normalizeValidationId(violation.ruleName, pluginNs);
  const candidates = acknowledgements.filter((ack) => cxapi.normalizeValidationId(ack.id, pluginNs) === ruleId);
  if (candidates.length === 0) {
    return undefined;
  }

  const constructPath = violation.violatingConstructs
    .map((c) => c.constructPath)
    .find((p): p is string => p !== undefined && p !== '');

  // A finding about the stack itself has no construct to scope against, so any acknowledgement of
  // its rule in this stack covers it.
  if (constructPath === undefined) {
    return candidates[0];
  }

  const applicable = candidates.filter((ack) => coversPath(ack.acknowledgedAt, constructPath));

  return applicable.sort((a, b) => b.acknowledgedAt.length - a.acknowledgedAt.length)[0];
}

/**
 * Whether an acknowledgement declared at `ackPath` covers a construct at `constructPath`.
 */
function coversPath(ackPath: string, constructPath: string): boolean {
  return ackPath === '' || constructPath === ackPath || constructPath.startsWith(`${ackPath}/`);
}
