import { once } from 'events';
import * as path from 'path';
import { MANIFEST_FILE } from '@aws-cdk/cloud-assembly-api';
import { VALIDATION_REPORT_FILE } from '@aws-cdk/cloud-assembly-schema';
import * as chokidar from 'chokidar';
import { startAssemblyWatcher, TREE_FILE, type FileWatcher } from '../../lib/core/assembly-watcher';
import { AssemblyFixture } from '../_helpers/assembly';

// `any[]` rather than `unknown[]`: the stored listeners are invoked with
// whatever the emitting helper passes, and `unknown[]` params are not
// contravariantly compatible with FileWatcher's typed overloads.
type AnyListener = (...args: any[]) => void;

/** A controllable in-memory stand-in for chokidar's FSWatcher. */
class FakeWatcher implements FileWatcher {
  public closed = false;
  private readonly listeners: Record<string, AnyListener[]> = {};

  // Mirror FileWatcher's overloads so the class satisfies the interface; the
  // implementation signature stays permissive because the registry is untyped.
  public on(event: 'all', listener: (eventName: string, filePath: string) => void): FileWatcher;
  public on(event: 'error', listener: (error: unknown) => void): FileWatcher;
  public on(event: string, listener: AnyListener): FileWatcher {
    (this.listeners[event] ??= []).push(listener);
    return this;
  }

  /** Simulate a chokidar 'all' event for the given file. */
  public emitFile(eventName: string, filePath: string): void {
    for (const listener of this.listeners.all ?? []) {
      listener(eventName, filePath);
    }
  }

  /** Simulate any emitted event (e.g. 'error'). */
  public emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners[event] ?? []) {
      listener(...args);
    }
  }

  public async close(): Promise<void> {
    this.closed = true;
  }
}

function setup() {
  const fake = new FakeWatcher();
  const onChange = jest.fn();
  const onError = jest.fn();
  const onSynthStart = jest.fn();
  const watcher = startAssemblyWatcher({
    assemblyDir: '/p/cdk.out',
    onChange,
    onError,
    onSynthStart,
    createWatcher: () => fake,
  });
  return { fake, onChange, onError, onSynthStart, watcher };
}

test('watches nested assemblies without traversing staged assets', async () => {
  const asset = `asset.${'a'.repeat(64)}`;
  const fixture = AssemblyFixture.create({
    sourceFiles: {
      [`cdk.out/${asset}/package/manifest.json`]: '{}',
      [`cdk.out/${asset}-building/manifest.json`]: '{}',
      [`cdk.out/assembly-Prod/${asset}.zip`]: 'data',
      'cdk.out/assembly-Prod/manifest.json': '{}',
      'cdk.out/asset.project/manifest.json': '{}',
    },
  });
  const watch = jest.spyOn(chokidar, 'watch');
  const watcher = startAssemblyWatcher({ assemblyDir: fixture.assemblyDir, onChange: jest.fn() });
  try {
    const underlying = watch.mock.results[0].value as chokidar.FSWatcher;
    await once(underlying, 'ready');
    const watched = underlying.getWatched();
    expect(watched[fixture.assemblyDir]).toContain(MANIFEST_FILE);
    expect(watched[path.join(fixture.assemblyDir, 'assembly-Prod')]).toEqual([MANIFEST_FILE]);
    expect(watched[path.join(fixture.assemblyDir, 'asset.project')]).toContain(MANIFEST_FILE);
    expect(watched[path.join(fixture.assemblyDir, asset)]).toBeUndefined();
    expect(watched[path.join(fixture.assemblyDir, `${asset}-building`)]).toBeUndefined();
  } finally {
    await watcher.close();
    watch.mockRestore();
    fixture.cleanup();
  }
});

describe('Assembly Watcher', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('coalesces a burst of assembly file changes into a single onChange', () => {
    const { fake, onChange } = setup();

    fake.emitFile('change', `/p/cdk.out/${MANIFEST_FILE}`);
    fake.emitFile('change', `/p/cdk.out/${TREE_FILE}`);
    fake.emitFile('change', `/p/cdk.out/${VALIDATION_REPORT_FILE}`);
    expect(onChange).not.toHaveBeenCalled();

    jest.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('ignores RWLock marker files', () => {
    const { fake, onChange } = setup();

    fake.emitFile('add', '/p/cdk.out/synth.lock');
    fake.emitFile('add', '/p/cdk.out/read.12345.1.lock');
    fake.emitFile('unlink', '/p/cdk.out/synth.lock');

    jest.advanceTimersByTime(500);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('reports the write lock (synth.lock) appearing as synth activity', () => {
    const { fake, onChange, onSynthStart } = setup();

    fake.emitFile('add', '/p/cdk.out/synth.lock');

    expect(onSynthStart).toHaveBeenCalledTimes(1);
    expect(onSynthStart).toHaveBeenCalledWith(expect.any(Number));
    // The write lock is never an assembly refresh.
    jest.advanceTimersByTime(500);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('does not report synth activity for a read lock or a lock removal', () => {
    const { fake, onSynthStart } = setup();

    fake.emitFile('add', '/p/cdk.out/read.12345.1.lock');
    fake.emitFile('unlink', '/p/cdk.out/synth.lock');

    expect(onSynthStart).not.toHaveBeenCalled();
  });

  test('reports a throwing onSynthStart through onError', () => {
    const { fake, onError, onSynthStart } = setup();
    onSynthStart.mockImplementation(() => {
      throw new Error('boom');
    });

    fake.emitFile('add', '/p/cdk.out/synth.lock');

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
  });

  test('ignores non-signal files such as templates', () => {
    const { fake, onChange } = setup();

    fake.emitFile('change', '/p/cdk.out/MyStack.template.json');

    jest.advanceTimersByTime(500);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('reacts to nested stage assembly manifests', () => {
    const { fake, onChange } = setup();

    fake.emitFile('add', `/p/cdk.out/assembly-Prod/${MANIFEST_FILE}`);

    jest.advanceTimersByTime(200);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test('close stops a pending onChange and closes the underlying watcher', async () => {
    const { fake, onChange, watcher } = setup();

    fake.emitFile('change', `/p/cdk.out/${MANIFEST_FILE}`);
    await watcher.close();

    jest.advanceTimersByTime(500);
    expect(onChange).not.toHaveBeenCalled();
    expect(fake.closed).toBe(true);
  });

  test('forwards watcher errors to onError', () => {
    const fake = new FakeWatcher();
    const onError = jest.fn();
    startAssemblyWatcher({
      assemblyDir: '/p/cdk.out',
      onChange: jest.fn(),
      createWatcher: () => fake,
      onError,
    });

    fake.emit('error', new Error('boom'));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  test('forwards an onChange throw to onError instead of leaking from the timer', () => {
    const fake = new FakeWatcher();
    const onError = jest.fn();
    const failure = new Error('refresh blew up');
    startAssemblyWatcher({
      assemblyDir: '/p/cdk.out',
      onChange: () => {
        throw failure;
      },
      createWatcher: () => fake,
      onError,
    });

    fake.emitFile('change', `/p/cdk.out/${MANIFEST_FILE}`);
    expect(() => jest.advanceTimersByTime(200)).not.toThrow();

    expect(onError).toHaveBeenCalledWith(failure);
  });
});
