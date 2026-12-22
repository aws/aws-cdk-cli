import { Writable } from 'stream';
import stringWidth from 'string-width';
import { fullDiff, formatSecurityChanges } from '../../lib';
import { poldoc, resource, template } from '../util';

describe('broadening is', () => {
  test('adding of positive statements', () => {
    // WHEN
    const diff = fullDiff({}, template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc({
          Effect: 'Allow',
          Action: 'sqs:SendMessage',
          Resource: '*',
          Principal: { Service: 'sns.amazonaws.com' },
        }),
      }),
    }));

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });

  test('permissions diff fits a narrow terminal', () => {
    // GIVEN
    const diff = fullDiff({}, template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc({
          Effect: 'Allow',
          Action: 'sqs:SendMessage',
          Resource: '*',
          Principal: { Service: 'sns.amazonaws.com' },
        }),
      }),
    }));

    // WHEN
    // A real stream (so chunk types are checked like on process.stderr), 80 columns wide
    const output: string[] = [];
    const narrowTerminal = Object.assign(new Writable({
      write(chunk, _encoding, callback) {
        output.push(chunk.toString());
        callback();
      },
    }), { columns: 80 });
    formatSecurityChanges(narrowTerminal, diff);

    // THEN
    const tableLines = output.join('').split('\n').filter(line => /[┌│├└]/.test(line));
    expect(tableLines.length).toBeGreaterThan(0);
    expect(tableLines.join('\n')).toContain('Allow');
    for (const line of tableLines) {
      expect(stringWidth(line)).toBeLessThanOrEqual(80);
    }
  });

  test('adding of positive statements to an existing policy', () => {
    // WHEN
    const diff = fullDiff(template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }), template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
          {
            Effect: 'Allow',
            Action: 'sqs:LookAtMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }));

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });

  test('removal of not-statements', () => {
    // WHEN
    const diff = fullDiff(template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc({
          Effect: 'Allow',
          Action: 'sqs:SendMessage',
          Resource: '*',
          NotPrincipal: { Service: 'sns.amazonaws.com' },
        }),
      }),
    }), {});

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });

  test('changing of resource target', () => {
    // WHEN
    const diff = fullDiff(template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }), template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyOtherQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }));

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });

  test('addition of ingress rules', () => {
    // WHEN
    const diff = fullDiff(
      template({
      }),
      template({
        SG: resource('AWS::EC2::SecurityGroup', {
          SecurityGroupIngress: [
            {
              CidrIp: '1.2.3.4/8',
              FromPort: 80,
              ToPort: 80,
              IpProtocol: 'tcp',
            },
          ],
        }),
      }));

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });

  test('addition of egress rules', () => {
    // WHEN
    const diff = fullDiff(
      template({
      }),
      template({
        SG: resource('AWS::EC2::SecurityGroup', {
          SecurityGroupEgress: [
            {
              DestinationSecurityGroupId: { 'Fn::GetAtt': ['ThatOtherGroup', 'GroupId'] },
              FromPort: 80,
              ToPort: 80,
              IpProtocol: 'tcp',
            },
          ],
        }),
      }));

    // THEN
    expect(diff.permissionsBroadened).toBe(true);
  });
});

describe('broadening is not', () => {
  test('removal of positive statements from an existing policy', () => {
    // WHEN
    const diff = fullDiff(template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
          {
            Effect: 'Allow',
            Action: 'sqs:LookAtMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }), template({
      QueuePolicy: resource('AWS::SQS::QueuePolicy', {
        Queues: [{ Ref: 'MyQueue' }],
        PolicyDocument: poldoc(
          {
            Effect: 'Allow',
            Action: 'sqs:SendMessage',
            Resource: '*',
            Principal: { Service: 'sns.amazonaws.com' },
          },
        ),
      }),
    }));

    // THEN
    expect(diff.permissionsBroadened).toBe(false);
  });
});
