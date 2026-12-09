import type { Client, ServiceException } from '@smithy/core/client';
import { isThrottlingError } from '@smithy/core/retry';
import { formatApiName, formatAttempts } from './sdk-logger';

/**
 * Add the CDK's middleware to an SDK client
 *
 * @param serviceException - the client's base exception class, e.g. `CloudFormationServiceException`
 */
export function applyMiddleware<C extends Client<any, any, any, any>>(client: C, serviceException: typeof ServiceException): C {
  client.middlewareStack.add(throttlingErrorContextMiddleware(serviceException), { step: 'initialize', name: 'cdkThrottlingErrorContext' });
  return client;
}

/**
 * Name the throttled API call in throttling errors
 *
 * A throttling error only says something like "Rate exceeded", so a user can't tell which call
 * was throttled. Only throttling errors are changed, because some code compares other SDK error
 * messages exactly.
 *
 * Added in the initialize step, the outermost one, so it wraps the retries and sees the final error
 * and the attempt count.
 *
 * The initialize step also wraps resolving the client's credentials, which can make calls to other
 * services, like STS AssumeRole. Their errors are left alone: only errors of this client's service
 * are changed, which the SDK creates as its base exception class or a subclass of it.
 */
function throttlingErrorContextMiddleware(serviceException: typeof ServiceException) {
  return (next: (args: any) => Promise<any>, context: { clientName?: string; commandName?: string }) => async (args: any) => {
    try {
      return await next(args);
    } catch (e: any) {
      if (isThrottlingError(e) && e instanceof serviceException) {
        e.message = `${e.message} (${formatApiName(context.clientName!, context.commandName!)}, ${formatAttempts(e.$metadata)})`;
      }
      throw e;
    }
  };
}
