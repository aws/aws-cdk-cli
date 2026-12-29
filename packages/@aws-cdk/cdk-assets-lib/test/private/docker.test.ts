import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Docker } from '../../lib/private/docker';
import type { ShellOptions, ProcessFailedError } from '../../lib/private/shell';
import { EventType } from '../../lib/progress';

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
    // A fake docker executable (via CDK_DOCKER) that prints the attestation
    // setting it was started with, so the tests observe the real process.
    let fakeDockerDir: string;
    let originalCdkDocker: string | undefined;

    beforeAll(() => {
      fakeDockerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-docker'));
      const fakeDocker = path.join(fakeDockerDir, 'docker');
      fs.writeFileSync(fakeDocker, '#!/bin/sh\necho "BUILDX_NO_DEFAULT_ATTESTATIONS=$BUILDX_NO_DEFAULT_ATTESTATIONS"\n');
      fs.chmodSync(fakeDocker, 0o755);
      originalCdkDocker = process.env.CDK_DOCKER;
      process.env.CDK_DOCKER = fakeDocker;
    });

    afterAll(() => {
      if (originalCdkDocker === undefined) {
        delete process.env.CDK_DOCKER;
      } else {
        process.env.CDK_DOCKER = originalCdkDocker;
      }
      fs.rmSync(fakeDockerDir, { recursive: true, force: true });
    });

    function recordingDocker() {
      const events = new Array<[EventType, string]>();
      const d = new Docker((type, message) => events.push([type, message]), 'publish');
      return { docker: d, events };
    }

    test('runs docker build with BUILDX_NO_DEFAULT_ATTESTATIONS=1', async () => {
      const { docker: d, events } = recordingDocker();

      await d.build({ directory: fakeDockerDir, tag: 'bar' });

      const stdout = events.filter(([type]) => type === EventType.SHELL_STDOUT).map(([, m]) => m).join('');
      expect(stdout).toContain('BUILDX_NO_DEFAULT_ATTESTATIONS=1');
    });

    test('masks --build-arg values in the logged build command', async () => {
      const { docker: d, events } = recordingDocker();

      await d.build({
        directory: fakeDockerDir,
        tag: 'bar',
        buildArgs: { SECRET: 'supersecret' },
      });

      const open = events.find(([type]) => type === EventType.SHELL_OPEN)![1];
      expect(open).toContain('SECRET=<redacted>');
      expect(open).not.toContain('supersecret');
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
  });
});
