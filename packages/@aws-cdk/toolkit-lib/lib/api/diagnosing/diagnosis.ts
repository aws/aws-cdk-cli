import { stripAnsi } from '@aws-cdk/cloud-assembly-api';
import { formatDiagnosisReport, formatProblemSource, violationReportFromDiagnosis } from './diagnosis-formatting';
import type { StackDiagnosis, StackProblemSource, TracedResourceError } from '../../actions/diagnose';
import { DeploymentError } from '../../toolkit/toolkit-error';

/**
 * The outcome of diagnosing a stack, and what to do about it.
 *
 * This is the internal counterpart of the public `StackDiagnosis` type: it carries the same
 * information (available as `result`, which is what we hand out at the API boundary) plus the
 * behavior that belongs with it.
 */
export class Diagnosis {
  /**
   * No problem was found with the stack.
   */
  public static noProblem(warnings?: TracedResourceError[]): Diagnosis {
    return new Diagnosis({ type: 'no-problem', ...warningsField(warnings) });
  }

  /**
   * A problem was found with the stack.
   */
  public static problem(detectedBy: StackProblemSource, problems: TracedResourceError[], warnings?: TracedResourceError[]): Diagnosis {
    return new Diagnosis({ type: 'problem', detectedBy, problems, ...warningsField(warnings) });
  }

  /**
   * Diagnosing the stack itself failed, so we cannot say whether there is a problem.
   */
  public static errorDiagnosing(message: string): Diagnosis {
    return new Diagnosis({ type: 'error-diagnosing', message });
  }

  private constructor(public readonly result: StackDiagnosis) {
  }

  public get type(): StackDiagnosis['type'] {
    return this.result.type;
  }

  /**
   * Whether this diagnosis represents a healthy stack.
   *
   * Stacks with warnings (and no errors) will also have this designation.
   */
  public get isNoProblem(): boolean {
    return this.result.type === 'no-problem';
  }

  /**
   * The findings that do not cause failed operations.
   */
  public get warnings(): TracedResourceError[] {
    return this.result.warnings ?? [];
  }

  /**
   * Return true if the diagnosis has issues to report
   */
  public get hasIssuesToReport(): boolean {
    return (this.result.warnings && this.result.warnings.length > 0) || (this.result.type == 'problem' && this.result.problems.length > 0);
  }

  /**
   * Throw a `DeploymentError` describing the diagnosis, unless there is no problem.
   *
   * If `messageStyle` is set to 'summary', only a single line caption describing the type
   * of errors will be included. This is appropriate if the details of the errors have been
   * emitted as a host message already.
   *
   * Otherwise, `messageStyle` set to `include-errors` will include the full
   * details of the errors (but not the warnings) in the thrown message.
   */
  public throwOnError(messageStyle: ExceptionMessageStyle): void {
    switch (this.result.type) {
      case 'no-problem':
        return;

      case 'error-diagnosing':
        throw new DeploymentError(this.result.message, 'ErrorDiagnosisFailed');

      case 'problem':
        break;
    }

    const errorCode = this.result.problems[0]?.errorCode;
    let defaultErrorCode;
    switch (this.result.detectedBy.type) {
      case 'change-set':
        defaultErrorCode = 'ChangeSetCreationFailed';
        break;

      case 'change-set-not-ready':
        defaultErrorCode = 'ChangeSetNotReady';
        break;

      case 'early-validation':
        defaultErrorCode = 'EarlyValidationFailure';
        break;

      case 'deployment':
        defaultErrorCode = 'StackDeployFailed';
        break;
    }

    let message;
    switch (messageStyle) {
      case 'summary':
        message = formatProblemSource(this.result.detectedBy);
        break;
      case 'include-errors':
        const report = {
          ...violationReportFromDiagnosis({ ...this.result, warnings: undefined }),
          preamble: formatProblemSource(this.result.detectedBy),
        };
        message = stripAnsi(formatDiagnosisReport(process.cwd(), report));
    }

    throw new DeploymentError(message, errorCode ?? defaultErrorCode);
  }
}

export type ExceptionMessageStyle = 'summary' | 'include-errors';

/**
 * Only carry a `warnings` key if there are any warnings.
 *
 * `StackDiagnosis` is handed out at the API boundary and documents `warnings` as absent
 * by default, so an empty array should not show up in the result.
 */
function warningsField(warnings?: TracedResourceError[]): { warnings?: TracedResourceError[] } {
  return warnings?.length ? { warnings } : {};
}
