import type * as https from 'node:https';
import type { IBaseCredentialsProvider } from './base-credentials';

/**
 * Options for the default SDK provider
 */
export interface SdkConfig {
  /**
   * The base credentials and region used to seed the Toolkit with
   *
   * @default BaseCredentials.awsCliCompatible()
   */
  readonly baseCredentials?: IBaseCredentialsProvider;

  /**
   * HTTP options for SDK
   */
  readonly httpOptions?: SdkHttpOptions;

  /**
   * Retry settings for SDK calls
   *
   * The `AWS_MAX_ATTEMPTS` and `AWS_RETRY_MODE` environment variables and the shared config
   * file are not read.
   *
   * @default - the toolkit's per-client defaults
   */
  readonly retry?: SdkRetrySettings;
}

/**
 * Retry settings for SDK calls
 *
 * The backoff schedule between attempts is not configurable.
 */
export interface SdkRetrySettings {
  /**
   * Total number of attempts, including the initial call
   *
   * Values below 2 disable retries.
   *
   * @default - a per-client default chosen by the toolkit
   */
  readonly maxAttempts?: number;

  /**
   * The retry mode
   *
   * @default 'standard'
   */
  readonly mode?: 'standard' | 'adaptive';
}

/**
 * Options for individual SDKs
 */
export interface SdkHttpOptions {
  /**
   * The agent responsible for making the network requests.
   *
   * Use this so set up a proxy connection.
   *
   * @default - Uses the shared global node agent
   */
  readonly agent?: https.Agent;
}
