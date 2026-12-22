import { AdaptiveRetryStrategy, type ConfiguredRetryStrategy } from '@smithy/util-retry';
import {
  cappedExponentialBackoff,
  retrySettings,
  sdkRetryStrategy,
} from '../../../lib/api/aws-auth/private';
import bockfs from '../../_helpers/bockfs';
import { withEnv } from '../../_helpers/env';

/**
 * The top of the jitter window is the delay the schedule asks for, so mocking
 * `Math.random()` to 1 lets the schedule be asserted without jitter arithmetic.
 */
function mockTopOfJitterWindow() {
  jest.spyOn(Math, 'random').mockReturnValue(1);
}

/**
 * The delay for `attempt` before jitter is applied
 */
function scheduled(attempt: number, baseMs = 1000, capMs = 15_000) {
  return Math.min(baseMs * (2 ** attempt), capMs);
}

afterEach(() => {
  // `clearMocks` does not restore a spy's implementation, and two tests below rely
  // on real randomness.
  jest.restoreAllMocks();
});

describe(cappedExponentialBackoff, () => {
  test('returns exponentially growing delays while below the cap', () => {
    mockTopOfJitterWindow();
    const backoff = cappedExponentialBackoff(1000, 15_000);

    expect(backoff(1)).toBe(2000);
    expect(backoff(2)).toBe(4000);
    expect(backoff(3)).toBe(8000);
  });

  test('clamps delays to the provided maximum', () => {
    mockTopOfJitterWindow();
    const backoff = cappedExponentialBackoff(1000, 15_000);

    // Uncapped would be 16_000, 32_000, 1024 * 1000, 2048 * 1000 etc.
    expect(backoff(4)).toBe(15_000);
    expect(backoff(5)).toBe(15_000);
    expect(backoff(10)).toBe(15_000);
    expect(backoff(20)).toBe(15_000);
  });

  test('never waits less than half the scheduled delay', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const backoff = cappedExponentialBackoff(1000, 15_000);

    expect(backoff(1)).toBe(1000);
    expect(backoff(4)).toBe(7500);
    expect(backoff(20)).toBe(7500);
  });

  test('stays within the jitter window for every attempt', () => {
    const backoff = cappedExponentialBackoff(1000, 15_000);

    for (let attempt = 1; attempt <= 10; attempt++) {
      for (let i = 0; i < 100; i++) {
        const delay = backoff(attempt);
        expect(delay).toBeGreaterThanOrEqual(Math.floor(scheduled(attempt) / 2));
        expect(delay).toBeLessThan(scheduled(attempt));
      }
    }
  });

  test('disperses callers that retry at the same moment', () => {
    // Requests throttled together retry together, so identical inputs must not
    // produce identical delays; otherwise the herd stays synchronized.
    const backoff = cappedExponentialBackoff(1000, 15_000);

    const delays = new Set(Array.from({ length: 50 }, () => backoff(4)));

    expect(delays.size).toBeGreaterThan(1);
  });

  test('bounds total retry time for the CloudFormation client configuration', () => {
    // This mirrors the actual production config: 7 retries, 1s base, 15s cap.
    // Without the cap the total retry time was ~34 minutes, which manifests as
    // a hang to CLI users when CloudFormation returns InternalFailure.
    mockTopOfJitterWindow();
    const backoff = cappedExponentialBackoff(1000, 15_000);

    let total = 0;
    for (let attempt = 1; attempt <= 6; attempt++) {
      total += backoff(attempt);
    }

    // 2 + 4 + 8 + 15 + 15 + 15 = 59 seconds
    expect(total).toBe(59_000);
    expect(total).toBeLessThan(120_000);
  });

  test('scales the schedule with the configured base', () => {
    mockTopOfJitterWindow();
    const backoff = cappedExponentialBackoff(100, 10_000);

    expect(backoff(1)).toBe(200);
    expect(backoff(2)).toBe(400);
  });
});

/**
 * The configured max attempts; the two strategies expose it under different names
 */
function maxAttemptsOf(strategy: ConfiguredRetryStrategy | AdaptiveRetryStrategy) {
  return strategy instanceof AdaptiveRetryStrategy ? strategy.maxAttemptsProvider() : strategy.maxAttempts();
}

describe(sdkRetryStrategy, () => {
  /**
   * A zero-delay backoff, so retries in these tests don't actually sleep
   */
  let backoffMs: jest.Mock;

  beforeEach(() => {
    backoffMs = jest.fn().mockReturnValue(0);
  });

  /**
   * Ask the strategy for a retry after one failed attempt
   */
  async function retryOnce(strategy: ConfiguredRetryStrategy | AdaptiveRetryStrategy) {
    const token = await strategy.acquireInitialRetryToken('scope');
    return strategy.refreshRetryTokenForRetry(token as any, { errorType: 'TRANSIENT' } as any);
  }

  test('standard mode uses the configured attempts and our backoff', async () => {
    const strategy = sdkRetryStrategy(7, backoffMs, { maxAttempts: 2 });

    await expect(maxAttemptsOf(strategy)).resolves.toBe(2);
    await retryOnce(strategy);
    expect(backoffMs).toHaveBeenCalledWith(1);
  });

  test('adaptive mode uses the configured attempts and our backoff', async () => {
    const strategy = sdkRetryStrategy(7, backoffMs, { mode: 'adaptive', maxAttempts: 2 });

    expect(strategy).toBeInstanceOf(AdaptiveRetryStrategy);
    await expect(maxAttemptsOf(strategy)).resolves.toBe(2);
    await retryOnce(strategy);
    // Same attempt numbering as ConfiguredRetryStrategy
    expect(backoffMs).toHaveBeenCalledWith(1);
  });
});

describe(retrySettings, () => {
  afterEach(() => {
    bockfs.restore();
  });

  /**
   * Write an AWS config file and return its path, for AWS_CONFIG_FILE
   */
  function configFile(contents: string) {
    bockfs({ '/home/me/.aws/config': contents });
    return bockfs.path('/home/me/.aws/config');
  }

  test('reads settings from the profile in the config file', () => withEnv(async () => {
    await expect(retrySettings('ci')).resolves.toEqual({ maxAttempts: 4, mode: 'adaptive' });
  }, {
    AWS_CONFIG_FILE: configFile('[profile ci]\nmax_attempts = 4\nretry_mode = adaptive\n'),
  }));

  test('environment variables take precedence over the profile, per setting', () => withEnv(async () => {
    await expect(retrySettings('ci')).resolves.toEqual({ maxAttempts: 2, mode: 'adaptive' });
  }, {
    AWS_CONFIG_FILE: configFile('[profile ci]\nmax_attempts = 4\nretry_mode = adaptive\n'),
    AWS_MAX_ATTEMPTS: '2',
  }));

  test('empty environment variables fall back to the profile', () => withEnv(async () => {
    await expect(retrySettings('ci')).resolves.toEqual({ maxAttempts: 4, mode: 'adaptive' });
  }, {
    AWS_CONFIG_FILE: configFile('[profile ci]\nmax_attempts = 4\nretry_mode = adaptive\n'),
    AWS_MAX_ATTEMPTS: '',
    AWS_RETRY_MODE: '',
  }));

  test('rejects an invalid max attempts', () => withEnv(async () => {
    await expect(retrySettings('default')).rejects.toThrow("invalid value provided for max attempts: 'lots', must be a whole number of at least 1");
  }, { AWS_MAX_ATTEMPTS: 'lots' }));

  test('rejects an invalid retry mode', () => withEnv(async () => {
    await expect(retrySettings('default')).rejects.toThrow(
      "invalid value provided for retry mode: 'adaptve', must be one of 'standard' or 'adaptive'",
    );
  }, { AWS_RETRY_MODE: 'adaptve' }));

  test('rejects legacy retry mode, like the AWS CLI v2', () => withEnv(async () => {
    await expect(retrySettings('default')).rejects.toThrow(
      "invalid value provided for retry mode: 'legacy', must be one of 'standard' or 'adaptive'",
    );
  }, { AWS_RETRY_MODE: 'legacy' }));

  test('validates settings from the profile', () => withEnv(async () => {
    await expect(retrySettings('ci')).rejects.toThrow("invalid value provided for max attempts: '0', must be a whole number of at least 1");
  }, {
    AWS_CONFIG_FILE: configFile('[profile ci]\nmax_attempts = 0\n'),
  }));
});
