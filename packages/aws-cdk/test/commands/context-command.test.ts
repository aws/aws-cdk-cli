/* eslint-disable import/order */
import { contextHandler } from '../../lib/commands/context';
import { Settings } from '../../lib/api/settings';
import { Context } from '../../lib/api/context';
import { Configuration } from '../../lib/cli/user-configuration';
import { TestIoHost } from '../_helpers/io-host';

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper('context');

describe('context --list', () => {
  test('runs', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
    });
  });

  test('header lists the files the context comes from', async () => {
    // GIVEN
    ioHost.notifySpy.mockClear();
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      sourceFiles: ['cdk.json', 'cdk.context.json'],
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('Context found in'),
    }));
    const header = ioHost.notifySpy.mock.calls
      .map(([msg]) => msg.message as string)
      .find((m) => m.includes('Context found in'))!;
    expect(header).toContain('cdk.json');
    expect(header).toContain('cdk.context.json');
  });

  test('header does not name any file when the source files are unknown', async () => {
    // GIVEN
    ioHost.notifySpy.mockClear();
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Context found:',
    }));
  });
});

describe('context --reset', () => {
  test('can remove a context key', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');
    configuration.context.set('baz', 'quux');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
      baz: 'quux',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'foo',
    });

    // THEN
    expect(configuration.context.all).toEqual({
      baz: 'quux',
    });
  });

  test('can remove a context key using number', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');
    configuration.context.set('baz', 'quux');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
      baz: 'quux',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      reset: '1',
    });

    // THEN
    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });
  });

  test('can reset matched pattern', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');
    configuration.context.set('match-a', 'baz');
    configuration.context.set('match-b', 'qux');

    expect(configuration.context.all).toEqual({
      'foo': 'bar',
      'match-a': 'baz',
      'match-b': 'qux',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'match-*',
    });

    // THEN
    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });
  });

  describe('patterns match keys that contain slashes', () => {
    const az = 'availability-zones:account=123456789012:region=eu-west-1';
    const key = 'key-provider:account=123456789012:aliasName=alias/my-key:region=eu-west-1';
    const publicParam = 'ssm:account=123456789012:parameterName=/aws/service/my-ami:region=eu-west-1';
    const myParam = 'ssm:account=123456789012:parameterName=/my/.param:region=eu-west-1';
    const flatParam = 'ssm:account=123456789012:parameterName=param:region=eu-west-1';

    test.each([
      ['ssm:*', [az, key]],
      ['key-provider:*', [az, publicParam, myParam, flatParam]],
      ['*:parameterName=/my/*', [az, key, publicParam, flatParam]],
      ['*:region=eu-west-1', []],
      ['!ssm:*', [publicParam, myParam, flatParam]],
    ])('%s', async (reset, remaining) => {
      // GIVEN
      const configuration = await Configuration.fromArgs(ioHelper);
      for (const contextKey of [az, key, publicParam, myParam, flatParam]) {
        configuration.context.set(contextKey, 'value');
      }

      // WHEN
      await contextHandler({
        ioHelper,
        context: configuration.context,
        reset,
      });

      // THEN
      expect(Object.keys(configuration.context.all).sort()).toEqual(remaining);
    });
  });

  test('prefers an exact match', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');
    configuration.context.set('fo*', 'baz');

    expect(configuration.context.all).toEqual({
      'foo': 'bar',
      'fo*': 'baz',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'fo*',
    });

    // THEN
    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });
  });

  test('doesn\'t throw when at least one match is reset', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    const readOnlySettings = new Settings({
      'foo': 'bar',
      'match-a': 'baz',
    }, true);
    configuration.context = new Context({ bag: readOnlySettings }, { bag: new Settings() });
    configuration.context.set('match-b', 'quux');

    // When
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'match-*',
    }));

    // Then
    expect(configuration.context.all).toEqual({
      'foo': 'bar',
      'match-a': 'baz',
    });
  });

  test('throws when key not found', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });

    // THEN
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'baz',
    })).rejects.toThrow(/No context value matching key/);
  });

  test('Doesn\'t throw when key not found and --force is set', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });

    // THEN
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'baz',
      force: true,
    }));
  });

  test('throws when no key of index found', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });

    // THEN
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: '2',
    })).rejects.toThrow(/No context key with number/);
  });

  test('throws when resetting read-only values', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    const readOnlySettings = new Settings({
      foo: 'bar',
    }, true);
    configuration.context = new Context({ bag: readOnlySettings });

    expect(configuration.context.all).toEqual({
      foo: 'bar',
    });

    // THEN
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'foo',
    })).rejects.toThrow(/Cannot reset readonly context value with key/);
  });

  test('throws when no matches could be reset', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    const readOnlySettings = new Settings({
      'foo': 'bar',
      'match-a': 'baz',
      'match-b': 'quux',
    }, true);
    configuration.context = new Context({ bag: readOnlySettings });

    expect(configuration.context.all).toEqual({
      'foo': 'bar',
      'match-a': 'baz',
      'match-b': 'quux',
    });

    // THEN
    await expect(contextHandler({
      ioHelper,
      context: configuration.context,
      reset: 'match-*',
    })).rejects.toThrow(/None of the matched context values could be reset/);
  });
});

describe('context --clear', () => {
  test('can clear all context keys', async () => {
    // GIVEN
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('foo', 'bar');
    configuration.context.set('baz', 'quux');

    expect(configuration.context.all).toEqual({
      foo: 'bar',
      baz: 'quux',
    });

    // WHEN
    await contextHandler({
      ioHelper,
      context: configuration.context,
      clear: true,
    });

    // THEN
    expect(configuration.context.all).toEqual({});
  });
});
