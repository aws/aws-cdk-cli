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
        'CloudFormation can create, update or delete at most 2,500 resources in a single operation on a stack and its nested stacks,',
        'and this deployment changes more than that. The quota applies to the whole deployment, not only to the stack named above,',
        'and cannot be raised. Split the change into several smaller deployments.',
      ],
      link: CLOUDFORMATION_QUOTAS_URL,
      linkLabel: 'Quotas',
    }];
  }
  return [];
}
