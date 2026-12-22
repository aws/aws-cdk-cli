import { Process } from '../lib/process';

// Code that only spawns non-TTY processes imports lib/shell on machines where the node-pty native module is not built.
jest.mock('node-pty', () => {
  throw new Error('node-pty native module not available');
});

test('lib/shell loads without the node-pty native module', () => {
  expect(() => jest.requireActual('../lib/shell')).not.toThrow();
});

test('a spawned process has the pid of the command, and reports the signal that ended it', async () => {
  const child = Process.spawn(process.execPath, ['-e', 'require("fs").writeSync(1, String(process.pid)); process.kill(process.pid, "SIGTERM")']);
  const stdout = new Array<Buffer>();
  child.onStdout(chunk => stdout.push(chunk));
  const [code, signal] = await new Promise<unknown[]>(resolve => child.onExit((...exit) => resolve(exit)));

  expect(Buffer.concat(stdout).toString()).toBe(String(child.pid));
  expect(code).toBeNull();
  expect(signal).toBe('SIGTERM');
});
