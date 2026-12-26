import { Process } from '../lib/process';

// Mocked after lib/process is imported, so spawnTTY only gets this fake if it loads node-pty when it is called
let ptyExit: { exitCode: number; signal?: number };
const spawn = jest.fn(() => ({ onExit: (listener: (e: typeof ptyExit) => void) => listener(ptyExit) }));
jest.doMock('node-pty', () => ({ spawn }));

test('spawnTTY loads node-pty when it is called', () => {
  Process.spawnTTY('cmd', []);

  expect(spawn).toHaveBeenCalledTimes(1);
});

test('a TTY process that a signal ended exits with code null', () => {
  const codes = new Array<number | null>();

  ptyExit = { exitCode: 0, signal: 15 };
  Process.spawnTTY('cmd', []).onExit(code => codes.push(code));
  ptyExit = { exitCode: 2, signal: 0 };
  Process.spawnTTY('cmd', []).onExit(code => codes.push(code));

  expect(codes).toEqual([null, 2]);
});
