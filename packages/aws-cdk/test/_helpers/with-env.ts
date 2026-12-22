/**
 * Run code with additional environment variables
 */
export async function withEnv(block: () => Promise<any>, env: Record<string, string | undefined> = {}) {
  const originalEnv = process.env;
  try {
    process.env = {
      ...originalEnv,
      ...env,
    };

    return await block();
  } finally {
    process.env = originalEnv;
  }
}

/**
 * Run code with only the given environment variables (plus PATH and HOME)
 *
 * Use this when the test must not see variables of the system that runs the
 * tests, like the ones a CI system sets.
 */
export async function withOnlyEnv(block: () => Promise<any>, env: Record<string, string | undefined> = {}) {
  const originalEnv = process.env;
  try {
    process.env = {
      PATH: originalEnv.PATH,
      HOME: originalEnv.HOME,
      ...env,
    };

    return await block();
  } finally {
    process.env = originalEnv;
  }
}
