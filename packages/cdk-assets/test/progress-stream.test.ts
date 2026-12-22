import { EventType } from '@aws-cdk/cdk-assets-lib';
import { progressStream } from '../bin/logging';

// Typed as a full Record so that a new EventType member fails to compile until it is classified here.
const EXPECTED: Record<EventType, 'stdout' | 'stderr'> = {
  [EventType.START]: 'stderr',
  [EventType.SUCCESS]: 'stderr',
  [EventType.FAIL]: 'stderr',
  [EventType.CHECK]: 'stderr',
  [EventType.FOUND]: 'stderr',
  [EventType.CACHED]: 'stderr',
  [EventType.BUILD]: 'stderr',
  [EventType.UPLOAD]: 'stderr',
  [EventType.DEBUG]: 'stderr',
  [EventType.SHELL_OPEN]: 'stdout',
  [EventType.SHELL_STDOUT]: 'stdout',
  [EventType.SHELL_STDERR]: 'stderr',
  [EventType.SHELL_CLOSE]: 'stdout',
};

describe('progressStream', () => {
  test.each(Object.values(EventType).map((type) => [type, EXPECTED[type]]))(
    '%s is written to %s',
    (type, expected) => {
      expect(progressStream(type)).toBe(expected);
    },
  );
});
