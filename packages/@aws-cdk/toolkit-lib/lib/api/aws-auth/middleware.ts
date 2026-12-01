import type { Client } from '@smithy/core/client';
import { isThrottlingError } from '@smithy/core/retry';
import { formatApiName, formatAttempts } from './sdk-logger';

/**
 * Add the CDK's middleware to an SDK client
 */
export function applyMiddleware<C extends Client<any, any, any, any>>(client: C): C {
  client.middlewareStack.add(throttlingErrorContextMiddleware, { step: 'initialize', name: 'cdkThrottlingErrorContext' });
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
 */
export function throttlingErrorContextMiddleware(next: (args: any) => Promise<any>, context: { clientName?: string; commandName?: string }) {
  return async (args: any) => {
    try {
      return await next(args);
    } catch (e: any) {
      if (isThrottlingError(e)) {
        e.message = `${e.message} (${formatApiName(context.clientName!, context.commandName!)}, ${formatAttempts(e.$metadata)})`;
      }
      throw e;
    }
  };
}
