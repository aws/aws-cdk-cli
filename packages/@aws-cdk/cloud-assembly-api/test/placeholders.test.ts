import type { EnvironmentPlaceholderValues, IEnvironmentPlaceholderProvider } from '../lib';
import { EnvironmentPlaceholders } from '../lib';

test('complex placeholder substitution', async () => {
  const replacer: IEnvironmentPlaceholderProvider = {
    accountId: () => Promise.resolve('current_account'),
    region: () => Promise.resolve('current_region'),
    partition: () => Promise.resolve('current_partition'),
  };

  expect(await EnvironmentPlaceholders.replaceAsync({
    destinations: {
      theDestination: {
        assumeRoleArn: 'arn:${AWS::Partition}:role-${AWS::AccountId}',
        bucketName: 'some_bucket-${AWS::AccountId}-${AWS::Region}',
        objectKey: 'some_key-${AWS::AccountId}-${AWS::Region}',
      },
    },
  }, replacer)).toEqual({
    destinations: {
      theDestination: {
        assumeRoleArn: 'arn:current_partition:role-current_account',
        bucketName: 'some_bucket-current_account-current_region',
        objectKey: 'some_key-current_account-current_region',
      },
    },
  });
});

test('async placeholder substitution when the token is at or near the start of a value', async () => {
  const provider: IEnvironmentPlaceholderProvider = {
    accountId: jest.fn(() => Promise.resolve('current_account')),
    region: jest.fn(() => Promise.resolve('current_region')),
    partition: jest.fn(() => Promise.resolve('current_partition')),
  };

  expect(await EnvironmentPlaceholders.replaceAsync({
    a: '${AWS::Region}',
    b: 'x${AWS::AccountId}',
    c: '${AWS::Partition}',
  }, provider)).toEqual({
    a: 'current_region',
    b: 'xcurrent_account',
    c: 'current_partition',
  });
});

test('async placeholder substitution does not call the provider when there is no token', async () => {
  const accountId = jest.fn(() => Promise.resolve('current_account'));
  const region = jest.fn(() => Promise.resolve('current_region'));
  const partition = jest.fn(() => Promise.resolve('current_partition'));
  const provider: IEnvironmentPlaceholderProvider = { accountId, region, partition };

  expect(await EnvironmentPlaceholders.replaceAsync({
    a: 'no_tokens_here',
  }, provider)).toEqual({
    a: 'no_tokens_here',
  });
  expect(region).not.toHaveBeenCalled();
  expect(accountId).not.toHaveBeenCalled();
  expect(partition).not.toHaveBeenCalled();
});

test('sync placeholder substitution', () => {
  const replacer: EnvironmentPlaceholderValues = {
    accountId: 'current_account',
    region: 'current_region',
    partition: 'current_partition',
  };

  expect(EnvironmentPlaceholders.replace({
    destinations: {
      theDestination: {
        assumeRoleArn: 'arn:${AWS::Partition}:role-${AWS::AccountId}',
        bucketName: 'some_bucket-${AWS::AccountId}-${AWS::Region}',
        objectKey: 'some_key-${AWS::AccountId}-${AWS::Region}',
      },
    },
  }, replacer)).toEqual({
    destinations: {
      theDestination: {
        assumeRoleArn: 'arn:current_partition:role-current_account',
        bucketName: 'some_bucket-current_account-current_region',
        objectKey: 'some_key-current_account-current_region',
      },
    },
  });
});
