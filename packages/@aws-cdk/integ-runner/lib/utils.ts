// Helper functions for CDK Exec
// eslint-disable-next-line no-restricted-imports -- integ-runner is test tooling; exec() spawns an argv array with no shell, so this is safe. Migrating onto the shared subprocess tool is deferred follow-up work.
import { spawnSync } from 'child_process';

interface ExecOptions {
  readonly cwd?: string;
  readonly verbose?: boolean;
  readonly env?: any;
  /** Include stderr in the thrown error instead of forwarding it. */
  readonly quiet?: boolean;
}

export class QuietExecError extends Error {
  constructor(readonly commandLine: string[], reason: string, readonly stderr: string) {
    super(stderr ? `${reason}: ${stderr}` : reason);
  }
}

/**
 * Our own execute function which doesn't use shells and strings.
 */
export function exec(commandLine: string[], options: ExecOptions = { }): any {
  const proc = spawnSync(commandLine[0], commandLine.slice(1), {
    stdio: ['ignore', 'pipe', options.verbose && !options.quiet ? 'inherit' : 'pipe'],
    env: {
      ...process.env,
      ...options.env,
    },
    cwd: options.cwd,
  });

  if (proc.error) {
    throw proc.error;
  }
  if (proc.status !== 0) {
    const reason = `Command exited with ${proc.status ? `status ${proc.status}` : `signal ${proc.signal}`}`;
    if (options.quiet) {
      throw new QuietExecError(commandLine, reason, proc.stderr?.toString('utf-8').trim() ?? '');
    }
    if (proc.stderr) {
      process.stderr.write(proc.stderr);
    }
    throw new Error(reason);
  }

  const output = proc.stdout.toString('utf-8').trim();

  return output;
}

type Command = Array<string | Command>;

/**
 * Like exec, but any arrays encountered inside the command array are pull out and executed first, than their value is inserted again.
 * This mimics execution a command with sub shell behavior.
 *
 * For example this input:
 * ```
 * ["git", "checkout", ["git", "merge-base", "HEAD"], "--," "path/to/file"]
 * ```
 * will run something like this:
 * ```
 * git checkout $(git merge-base HEAD) -- path/to/file
 * ```
 *
 * Note that the algorithm will detect sub shells first, exec them and then
 * substitute the return values in.
 */
export function execWithSubShell(command: Command, options: ExecOptions = { }): any {
  const resolvedCommand: string[] = command.map((cmd) => {
    if (Array.isArray(cmd)) {
      return execWithSubShell(cmd, options);
    }
    return cmd;
  });

  return exec(resolvedCommand, options);
}

/**
 * Takes the same input as `execWithSubShell` and returns a string with sub shells.
 */
export function renderCommand(command: Command): string {
  return command.map((cmd) => {
    if (Array.isArray(cmd)) {
      return `$(${renderCommand(cmd)})`;
    }
    return cmd;
  }).join(' ');
}

/**
 * Flatten a list of lists into a list of elements
 */
export function flatten<T>(xs: T[][]): T[] {
  return Array.prototype.concat.apply([], xs);
}

/**
 * Chain commands
 */
export function chain(commands: string[]): string {
  return commands.filter(c => !!c).join(' && ');
}

/**
 * Split command to chunks by space
 */
export function chunks(command: string): string[] {
  const result = command.match(/(?:[^\s"]+|"[^"]*")+/g);
  return result ?? [];
}

/**
 * A class holding a set of items which are being crossed off in time
 *
 * If it takes too long to cross off a new item, print the list.
 */
export class WorkList<A> {
  private readonly remaining: Set<A>;
  private readonly timeout: number;
  private timer?: NodeJS.Timeout;

  constructor(private readonly items: A[], private readonly options: WorkListOptions<A> = {}) {
    this.remaining = new Set(this.items);
    this.timeout = options.timeout ?? 60_000;
    this.scheduleTimer();
  }

  public crossOff(item: A) {
    this.remaining.delete(item);
    this.stopTimer();
    if (this.remaining.size > 0) {
      this.scheduleTimer();
    }
  }

  public done() {
    this.remaining.clear();
    this.stopTimer();
  }

  private stopTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private scheduleTimer() {
    this.timer = setTimeout(() => this.report(), this.timeout);
  }

  private report() {
    this.options.onTimeout?.(this.remaining);
  }
}

export interface WorkListOptions<A> {
  /**
   * When to reply with remaining items
   *
   * @default 60000
   */
  readonly timeout?: number;

  /**
   * Function to call when timeout hits
   */
  readonly onTimeout?: (x: Set<A>) => void;
}

/**
 * A backport of Promiser.withResolvers
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/withResolvers
 */
export function promiseWithResolvers<A>(): PromiseAndResolvers<A> {
  let resolve: PromiseAndResolvers<A>['resolve'], reject: PromiseAndResolvers<A>['reject'];
  const promise = new Promise<A>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve: resolve!, reject: reject! };
}

interface PromiseAndResolvers<A> {
  promise: Promise<A>;
  resolve: (value: A) => void;
  reject: (reason: any) => void;
}

/**
 * Split a string on the first occurrence of a separator.
 *
 * The second element is everything after the first separator (so it may itself contain
 * the separator), or `undefined` if the separator does not occur.
 */
export function splitFirst(str: string, separator: string): [string, string | undefined] {
  const index = str.indexOf(separator);
  if (index === -1) {
    return [str, undefined];
  }
  return [str.slice(0, index), str.slice(index + separator.length)];
}
