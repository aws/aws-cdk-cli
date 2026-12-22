import { promiseWithResolvers, waitFor } from '../../lib/util/promises';

afterEach(() => {
  jest.useRealTimers();
});

describe('waitFor', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  test.each([
    [null, undefined],
    [0, 0],
    ['', ''],
    [false, false],
  ])('returns %p as %p without polling again', async (value, expected) => {
    const provider = jest.fn().mockResolvedValue(value);

    await expect(waitFor(provider)).resolves.toBe(expected);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  test('rejects when the provider throws', async () => {
    const provider = jest.fn().mockRejectedValue(new Error('provider failed'));

    await expect(waitFor(provider)).rejects.toThrow('provider failed');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  test('calls the provider again after the default timeout when it returns undefined', async () => {
    const provider = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('found');

    const result = waitFor(provider);
    await jest.advanceTimersByTimeAsync(4999);
    expect(provider).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe('found');
    expect(provider).toHaveBeenCalledTimes(2);
  });

  test('respects a custom timeout between polls', async () => {
    const provider = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('found');

    const result = waitFor(provider, 250);

    await jest.advanceTimersByTimeAsync(249);
    expect(provider).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(provider).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toBe('found');
    expect(provider).toHaveBeenCalledTimes(3);
  });
});

describe('promiseWithResolvers', () => {
  test('resolve and reject settle the promise', async () => {
    const resolved = promiseWithResolvers<number>();
    const rejected = promiseWithResolvers<number>();

    resolved.resolve(42);
    rejected.reject(new Error('boom'));

    await expect(resolved.promise).resolves.toBe(42);
    await expect(rejected.promise).rejects.toThrow('boom');
  });
});
