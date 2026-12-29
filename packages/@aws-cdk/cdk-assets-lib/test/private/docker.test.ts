import { Docker } from '../../lib/private/docker';
import type { ShellOptions, ProcessFailedError } from '../../lib/private/shell';

type ShellExecuteMock = jest.SpyInstance<
  ReturnType<Docker['execute']>,
  Parameters<Docker['execute']>
>;

let docker: Docker;

const makeShellExecuteMock = (fn: (params: string[]) => void): ShellExecuteMock =>
  jest
    .spyOn<{ execute: Docker['execute'] }, 'execute'>(Docker.prototype as any, 'execute')
    .mockImplementation(
      async (params: string[], _options?: Omit<ShellOptions, 'shellEventPublisher'>) => fn(params),
    );

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  docker = new Docker(() => {
  }, 'ignore');
});

describe('Docker', () => {
  describe('exists', () => {
    test('returns true when image inspect command does not throw', async () => {
      const spy = makeShellExecuteMock(() => undefined);

      const imageExists = await docker.exists('foo');

      expect(imageExists).toBe(true);
      expect(spy.mock.calls[0][0]).toEqual(['inspect', 'foo']);
    });

    test('throws when an arbitrary error is caught', async () => {
      makeShellExecuteMock(() => {
        throw new Error();
      });

      await expect(docker.exists('foo')).rejects.toThrow();
    });

    test('throws when the error is a shell failure but the exit code is unrecognized', async () => {
      makeShellExecuteMock(() => {
        throw new (class extends Error implements ProcessFailedError {
          public readonly code = 'PROCESS_FAILED';
          public readonly exitCode = 47;
          public readonly signal = null;

          constructor() {
            super('foo');
          }
        })();
      });

      await expect(docker.exists('foo')).rejects.toThrow();
    });

    test('returns false when the error is a shell failure and the exit code is 1 (Docker)', async () => {
      makeShellExecuteMock(() => {
        throw new (class extends Error implements ProcessFailedError {
          public readonly code = 'PROCESS_FAILED';
          public readonly exitCode = 1;
          public readonly signal = null;

          constructor() {
            super('foo');
          }
        })();
      });

      const imageExists = await docker.exists('foo');

      expect(imageExists).toBe(false);
    });

    test('returns false when the error is a shell failure and the exit code is 125 (Podman)', async () => {
      makeShellExecuteMock(() => {
        throw new (class extends Error implements ProcessFailedError {
          public readonly code = 'PROCESS_FAILED';
          public readonly exitCode = 125;
          public readonly signal = null;

          constructor() {
            super('foo');
          }
        })();
      });

      const imageExists = await docker.exists('foo');

      expect(imageExists).toBe(false);
    });
  });

  describe('build', () => {
    test('missing container client names the binary and CDK_DOCKER', async () => {
      const missing = 'cdk-docker-missing-binary-xyz';
      const previous = process.env.CDK_DOCKER;
      process.env.CDK_DOCKER = missing;
      try {
        await expect(docker.build({ directory: __dirname, tag: 'bar' })).rejects.toThrow(
          new RegExp(`Failed to find and execute '${missing}'.*set the 'CDK_DOCKER' environment variable`),
        );
      } finally {
        if (previous === undefined) {
          delete process.env.CDK_DOCKER;
        } else {
          process.env.CDK_DOCKER = previous;
        }
      }
    });

    test('includes BUILDX_NO_DEFAULT_ATTESTATIONS env variable in commands', async () => {
      const spy = makeShellExecuteMock(() => undefined);

      await docker.build({
        directory: 'foo',
        tag: 'bar',
      });

      // Verify the options passed to build
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          env: expect.objectContaining({
            BUILDX_NO_DEFAULT_ATTESTATIONS: '1',
          }),
        }),
      );
    });

    test('forwards redact flags so --build-arg/--secret values are masked in logs', async () => {
      const spy = makeShellExecuteMock(() => undefined);

      await docker.build({
        directory: 'foo',
        tag: 'bar',
        buildArgs: { SECRET: 'supersecret' },
      });

      // Without this, the generic redaction in shell() is never engaged and the
      // build command (with --build-arg/--secret values) leaks into logs/errors.
      expect(spy).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          redactFlags: ['--build-arg', '--secret'],
        }),
      );
    });

    test('includes --build-context flags when buildContexts are provided', async () => {
      const spy = makeShellExecuteMock(() => undefined);

      await docker.build({
        directory: 'foo',
        tag: 'bar',
        buildContexts: {
          mycontext: '../context',
          alpine: 'docker-image://alpine:latest',
        },
      });

      expect(spy.mock.calls[0][0]).toEqual([
        'build',
        '--build-context',
        'mycontext=../context',
        '--build-context',
        'alpine=docker-image://alpine:latest',
        '--tag',
        'bar',
        '.',
      ]);
    });
  });
});
