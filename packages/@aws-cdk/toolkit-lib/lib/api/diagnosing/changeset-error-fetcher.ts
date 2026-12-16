import type { OperationEvent } from '@aws-sdk/client-cloudformation';
import type { SDK } from '../aws-auth/sdk';
import type { EnvironmentResources } from '../environment';
import type { IoHelper } from '../io/private/io-helper';

/**
 * Uses `DescribeEvents` to get the detailed reasons for why a changeset failed to create, if available.
 */
export class ChangeSetResourceErrorFetcher {
  constructor(private readonly sdk: SDK, private readonly envResources?: EnvironmentResources) {
  }

  /**
   * Fetch the details and return them as a string.
   *
   * If the details could not be fetched, log that as a warning using the IoHelper.
   *
   * (This method will only ever be used for early validation, so we are not generalizing
   * the error message in here).
   */
  public async fetchDetailsString(changeSetName: string, stackName: string, ioHelper: IoHelper): Promise<string> {
    const summary = `Early validation failed for stack '${stackName}' (ChangeSet '${changeSetName}')`;
    const result = await this.fetchDetailsStructured(changeSetName, stackName);

    switch (result.type) {
      case 'could-not-check':
        await ioHelper.defaults.warn(result.message);
        return summary;

      case 'resource-errors':
        if (result.errors.length === 0) {
          return summary;
        }
        return [
          `${summary}:`,
          ...result.errors.map(e => `  - ${e.message} (at ${e.documentPath})`),
        ].join('\n');
    }
  }

  /**
   * Fetch the details and return them in structured form.
   */
  public async fetchDetailsStructured(changeSetName: string, stackName: string): Promise<ChangeSetErrorCheckResult> {
    let operationEvents: OperationEvent[] = [];
    try {
      operationEvents = await this.getFailedEvents(stackName, changeSetName);
    } catch (error) {
      return {
        type: 'could-not-check',
        message: `Could not retrieve additional details about change set creation errors (${error}). ${await describeEventsUnavailableAdvice(this.envResources)}`,
      };
    }

    return {
      type: 'resource-errors',
      errors: operationEvents.filter(ev => ev.ValidationFailureMode !== 'WARN').map(changeSetResourceError),
      warnings: operationEvents.filter(ev => ev.ValidationFailureMode === 'WARN').map(changeSetResourceError),
    };
  }

  private async getFailedEvents(stackName: string, changeSetName: string) {
    return this.sdk.cloudFormation().paginatedDescribeEvents({
      StackName: stackName,
      ChangeSetName: changeSetName,
      Filters: {
        FailedEvents: true,
      },
    });
  }
}

/**
 * What the user can do when the `DescribeEvents` API cannot be called
 *
 * The permission to call it comes with bootstrap stack version 30 and later, so an older
 * bootstrap stack is the likely cause. Includes the environment's current bootstrap version
 * when it can be looked up.
 */
export async function describeEventsUnavailableAdvice(envResources?: EnvironmentResources): Promise<string> {
  let currentVersion: number | undefined = undefined;
  try {
    currentVersion = (await envResources?.lookupToolkit())?.version;
  } catch (e) {
  }

  return `Make sure you have permissions to call the DescribeEvents API, or re-bootstrap your environment by running 'cdk bootstrap' to update the Bootstrap CDK Toolkit stack. Bootstrap toolkit stack version 30 or later is needed; current version: ${currentVersion ?? 'unknown'}.`;
}

/**
 * Convert a `DescribeEvents` operation event into a resource error
 */
export function resourceErrorFromOperationEvent(ev: OperationEvent): ChangeSetResourceError {
  return {
    eventType: ev.EventType ?? '',
    logicalId: ev.LogicalResourceId ?? '',
    message: ev.ValidationStatusReason ?? '',
    physicalId: ev.PhysicalResourceId ? ev.PhysicalResourceId : undefined,
    validationName: ev.ValidationName ?? '',
    documentPath: ev.ValidationPath ?? '',
    resourceType: ev.ResourceType,
  };
}

function changeSetResourceError(ev: OperationEvent): ChangeSetResourceError {
  return {
    eventType: ev.EventType ?? '',
    logicalId: ev.LogicalResourceId ?? '',
    message: ev.ValidationStatusReason ?? '',
    physicalId: ev.PhysicalResourceId ? ev.PhysicalResourceId : undefined,
    validationName: ev.ValidationName ?? '',
    documentPath: ev.ValidationPath ?? '',
    resourceType: ev.ResourceType,
  };
}

export type ChangeSetErrorCheckResult =
  | { type: 'could-not-check'; message: string }
  | { type: 'resource-errors'; errors: ChangeSetResourceError[]; warnings: ChangeSetResourceError[] };

export interface ChangeSetResourceError {
  readonly logicalId: string;
  readonly physicalId?: string;
  readonly message: string;

  readonly resourceType?: string;

  /**
   * Example: `VALIDATION_ERROR`
   */
  readonly eventType: string;

  /**
   * Example: `NAME_CONFLICT_VALIDATION`
   */
  readonly validationName: string;

  /**
   * Example: `/Resources/SomeBucketD5B70704`
   */
  readonly documentPath: string;
}
