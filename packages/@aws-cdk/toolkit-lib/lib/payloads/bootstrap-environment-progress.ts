import type * as cxapi from '@aws-cdk/cloud-assembly-api';

export interface BootstrapEnvironmentProgress {
  /**
   * The total number of environments being processed
   */
  readonly total: number;
  /**
   * The count of the environment currently processed
   *
   * This is counting value, not an identifier.
   */
  readonly current: number;
  /**
   * The environment that's currently being processed
   */
  readonly environment: cxapi.Environment;
}
