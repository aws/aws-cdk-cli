import * as path from 'path';
import { MANIFEST_FILE } from '@aws-cdk/cloud-assembly-api';
import { VALIDATION_REPORT_FILE } from '@aws-cdk/cloud-assembly-schema';
import * as chokidar from 'chokidar';
import { SYNTH_LOCK_FILE } from '../api-private';

/**
 * The name of the construct tree metadata file emitted alongside the manifest.
 * Producer (`aws-cdk-lib`) hard-codes this filename in its `TreeMetadata`
 * synthesizer rather than importing a shared constant, so this is a
 * consumer-side label only.
 */
export const TREE_FILE = 'tree.json';

/**
 * Basenames whose change signals that the cloud assembly was (re)written.
 * The construct tree, manifest, and policy validation report cover everything
 * the explorer reads; other files in cdk.out (templates, asset files, RWLock
 * markers) are intentionally ignored to avoid spurious refreshes.
 */
const ASSEMBLY_SIGNAL_FILES = new Set([
  MANIFEST_FILE,
  TREE_FILE,
  VALIDATION_REPORT_FILE,
]);

// Debounce to coalesce a synth's burst of file writes into a single refresh.
// The refresh acquires its own read lock and retries on contention (see
// refreshFromAssembly), so this no longer needs to be tuned against the synth's
// lock-hold timing.
const DEBOUNCE_MS = 50;

/** A running assembly watcher. */
export interface AssemblyWatcher {
  /** Stop watching and release the underlying file handles. */
  close(): Promise<void>;
}

/**
 * Minimal file-watcher surface this module depends on, satisfied by chokidar's
 * `FSWatcher`. Declared explicitly so tests can inject a fake emitter and verify
 * debouncing/filtering without real filesystem events.
 */
export interface FileWatcher {
  on(event: 'all', listener: (eventName: string, filePath: string) => void): FileWatcher;
  on(event: 'error', listener: (error: unknown) => void): FileWatcher;
  close(): Promise<void>;
}

export interface AssemblyWatcherOptions {
  /** The cloud assembly directory to watch (e.g. `<project>/cdk.out`). */
  readonly assemblyDir: string;
  /** Invoked (debounced) when the assembly's signal files change. */
  readonly onChange: () => void;
  /**
   * Invoked when synth write-lock activity (`synth.lock`) first appears, i.e. a
   * synth started. `atMs` is the observation time. Lets a consumer date-stamp
   * source-file staleness against synth start rather than synth finish, which
   * catches edits made *during* a synth that it may not have picked up.
   *
   * Not debounced, and never also an assembly refresh.
   */
  readonly onSynthStart?: (atMs: number) => void;
  /** Receives non-fatal watcher errors. */
  readonly onError?: (error: unknown) => void;
  /**
   * Factory for the underlying file watcher. Defaults to chokidar; overridden
   * in tests with a fake so behavior is verified without real file IO.
   */
  readonly createWatcher?: (assemblyDir: string) => FileWatcher;
}

// AssetStaging writes asset.<sha256> with an optional extension, and uses
// asset.<sha256>-building while bundling. Neither contains assembly metadata.
const STAGED_ASSET = /^asset\.[a-f0-9]{64}(?:\..*|-building)?$/;

function defaultCreateWatcher(assemblyDir: string): FileWatcher {
  // Watch the assembly directory itself. chokidar tolerates the directory not
  // existing yet and emits events once synth creates it. `ignoreInitial` skips
  // the synthetic 'add' events for already-present files, because the caller
  // performs its own initial read separately.
  return chokidar.watch(assemblyDir, {
    ignoreInitial: true,
    // Filter before traversal. Ignoring events alone leaves a watcher on every
    // file in every staged copy. Nested stage assemblies still need watching.
    ignored: file => STAGED_ASSET.test(path.basename(path.relative(assemblyDir, file))),
  }) as unknown as FileWatcher;
}

/**
 * Watch a cloud assembly directory and fire `onChange` (debounced) whenever the
 * assembly is rewritten, regardless of which process produced it (an external
 * `cdk synth`/`cdk watch`, or a future in-process synth).
 *
 * Only the assembly signal files trigger a refresh. Template files are ignored,
 * and so are the RWLock marker files (`synth.lock` / `read.<pid>.lock`): their
 * rapid create/delete during a synth would otherwise cause spurious refreshes.
 * `synth.lock` appearing is instead reported as `onSynthStart`, the only
 * signal we get that a synth has started (the explorer never starts one itself).
 */
export function startAssemblyWatcher(options: AssemblyWatcherOptions): AssemblyWatcher {
  const createWatcher = options.createWatcher ?? defaultCreateWatcher;

  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const watcher = createWatcher(options.assemblyDir);

  watcher.on('all', (eventName, filePath) => {
    if (closed) return;
    const base = path.basename(filePath);
    if (base === SYNTH_LOCK_FILE) {
      // Only the lock appearing marks a start; its removal is the synth
      // finishing, which the signal-file refresh below already covers.
      if (eventName === 'add') {
        try {
          options.onSynthStart?.(Date.now());
        } catch (error) {
          options.onError?.(error);
        }
      }
      return;
    }
    if (!ASSEMBLY_SIGNAL_FILES.has(base)) return;
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      try {
        options.onChange();
      } catch (error) {
        options.onError?.(error);
      }
    }, DEBOUNCE_MS);
  });

  watcher.on('error', (error) => {
    options.onError?.(error);
  });

  return {
    async close() {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      await watcher.close();
    },
  };
}
