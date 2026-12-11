import type { AdditionalDiagnosticContext } from '../../actions/diagnose';
import type { ResourceError } from '../stack-events/resource-errors';

const RESOURCES_PER_OPERATION_QUOTA_EXCEEDED = 'Limit on the number of resources in a single stack operation exceeded';

const CLOUDFORMATION_QUOTAS_URL = 'https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cloudformation-limits.html';

/**
 * Explain CloudFormation errors whose message alone doesn't tell the user what to do.
 *
 * Returns additional diagnostic context for the error, or an empty array if the error is not one we know.
 */
export function explainKnownError(err: ResourceError): AdditionalDiagnosticContext[] {
  if (err.message.includes(RESOURCES_PER_OPERATION_QUOTA_EXCEEDED)) {
    return [{
      source: 'CloudFormation quota',
      messages: [
        'This deployment creates, updates or deletes more than 2,500 resources, which is the most a single stack operation allows.',
        'The quota counts the root stack and all of its nested stacks together, not only the nested stack named above.',
        'Split the change into several smaller deployments.',
      ],
      link: CLOUDFORMATION_QUOTAS_URL,
      linkLabel: 'Quotas',
    }];
  }
  return [];
}
