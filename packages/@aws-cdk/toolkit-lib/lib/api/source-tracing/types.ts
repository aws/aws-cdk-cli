
/**
 * Enough information to locate a certain CloudFormation resource in a CDK app
 */
export interface SourceTrace {
  readonly constructPath: string;

  /**
   * Absolute path to the template file that contains the resource
   *
   * @default - unknown
   */
  readonly templateFile?: string;

  /**
   * Path to the template file that contains the resource, relative to the root Cloud Assembly directory
   *
   * @default - unknown
   */
  readonly assemblyRelativeTemplateFile?: string;
  readonly creationStackTrace?: string[];
  readonly mutationStackTraces?: string[][];
}
