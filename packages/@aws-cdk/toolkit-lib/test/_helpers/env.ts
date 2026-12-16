/**
 * Run code with some environment variables set, or unset where the value is `undefined`
 *
 * Only the given variables are touched, and each is restored to its original value afterwards.
 */
export async function withEnv<T>(block: () => Promise<T>, env: Record<string, string | undefined>): Promise<T> {
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  setEnv(env);
  try {
    return await block();
  } finally {
    setEnv(original);
  }
}

function setEnv(env: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}
