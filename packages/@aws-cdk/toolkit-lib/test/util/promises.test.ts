import { promiseWithResolvers, waitFor } from '../../lib/util/promises';

afterEach(() => {
  jest.useRealTimers();
});

describe('waitFor', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  test('returns the first value that is not undefined', async () => {
    const provider = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('found');

    const result = waitFor(provider, 1000);
    await jest.advanceTimersByTimeAsync(1000);

    await expect(result).resolves.toBe('found');
    expect(provider).toHaveBeenCalledTimes(2);
  });

  test('returns undefined without polling again when the provider returns null', async () => {
    const provider = jest.fn().mockResolvedValue(null);

    await expect(waitFor(provider)).resolves.toBeUndefined();
    expect(provider).toHaveBeenCalledTimes(1);
  });

  test.each([0, '', false])('returns falsy value %p without polling again', async (value) => {
    const provider = jest.fn().mockResolvedValue(value);

    await expect(waitFor(provider)).resolves.toBe(value);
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
  test('resolve settles the promise with the given value', async () => {
    const { promise, resolve } = promiseWithResolvers<number>();

    resolve(42);

    await expect(promise).resolves.toBe(42);
  });

  test('reject settles the promise with the given reason', async () => {
    const { promise, reject } = promiseWithResolvers<number>();

    reject(new Error('boom'));

    await expect(promise).rejects.toThrow('boom');
  });
});
