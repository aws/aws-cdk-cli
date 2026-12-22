import * as fs from 'fs';
import * as path from 'path';
import { EventType } from '@aws-cdk/cdk-assets-lib';

export type LogLevel = 'verbose' | 'info' | 'error';
let logThreshold: LogLevel = 'info';

export const VERSION = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'package.json'), { encoding: 'utf-8' }),
).version;

const LOG_LEVELS: Record<LogLevel, number> = {
  verbose: 1,
  info: 2,
  error: 3,
};

export function setLogThreshold(threshold: LogLevel) {
  logThreshold = threshold;
}

/**
 * Shell open, stdout and close events go to stdout; everything else goes to stderr.
 */
export function progressStream(type: EventType): 'stdout' | 'stderr' {
  return [EventType.SHELL_OPEN, EventType.SHELL_STDOUT, EventType.SHELL_CLOSE].includes(type)
    ? 'stdout'
    : 'stderr';
}

export function log(level: LogLevel, message: string, stream?: 'stdout' | 'stderr') {
  if (LOG_LEVELS[level] >= LOG_LEVELS[logThreshold]) {
    if (stream === 'stdout') {
      // eslint-disable-next-line no-console
      console.log(`${level.padEnd(7, ' ')}: ${message}`);
    } else {
      // eslint-disable-next-line no-console
      console.error(`${level.padEnd(7, ' ')}: ${message}`);
    }
  }
}
