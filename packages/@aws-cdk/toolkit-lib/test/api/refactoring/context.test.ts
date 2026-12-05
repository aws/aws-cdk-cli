import type {
  ResourceLocation as CfnResourceLocation,
  ResourceMapping as CfnResourceMapping,
} from '@aws-sdk/client-cloudformation/dist-types/models/models_0';
import { expect } from '@jest/globals';
import type { ResourceLocation, ResourceMapping } from '../../../lib/api/refactoring/cloudformation';
import { RefactoringContext } from '../../../lib/api/refactoring/context';

describe('typed mappings', () => {
  // The environment isn't important for these tests
  // Using the same for all stacks
  const environment = {
    name: 'prod',
    account: '123456789012',
    region: 'us-east-1',
  };

  test('returns empty mappings for identical sets of stacks', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.mappings).toEqual([]);
  });

  test('resource removal is not allowed', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        // Resource was removed
        Resources: {},
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('resource addition is not allowed', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {},
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        // Resource was added
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('resource update is not allowed', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'old value' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      // Same stack name
      stackName: 'Foo',
      template: {
        Resources: {
          // Same resource name
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            // Updated property
            Properties: { Prop: 'new value' },
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('moving resources across stacks', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Bar',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.mappings.map(toCfnMapping)).toEqual([
      {
        Source: { LogicalResourceId: 'Bucket1', StackName: 'Foo' },
        Destination: { LogicalResourceId: 'Bucket1', StackName: 'Bar' },
      },
    ]);
  });

  test('renaming resources in the same stack', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          OldName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          NewName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };
    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.mappings.map(toCfnMapping)).toEqual([
      {
        Source: { LogicalResourceId: 'OldName', StackName: 'Foo' },
        Destination: { LogicalResourceId: 'NewName', StackName: 'Foo' },
      },
    ]);
  });

  test('moving and renaming resources across stacks', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          OldName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Bar',
      template: {
        Resources: {
          NewName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'XXXXXXXXX' },
          },
        },
      },
    };

    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.mappings.map(toCfnMapping)).toEqual([
      {
        Source: { LogicalResourceId: 'OldName', StackName: 'Foo' },
        Destination: { LogicalResourceId: 'NewName', StackName: 'Bar' },
      },
    ]);
  });

  test('type is also part of the resources contents', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          OldName: {
            Type: 'AWS::S3::Bucket',
            Properties: {
              Xyz: 123,
            },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Bar',
      template: {
        Resources: {
          NewName: {
            Type: 'AWS::EC2::Instance',
            Properties: {
              Xyz: 123,
            },
          },
        },
      },
    };

    // We don't consider that a resource was moved from Foo.OldName to Bar.NewName,
    // even though they have the same properties. Since they have different types,
    // they are considered different resources.
    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('ambiguous resources from multiple stacks', () => {
    const stack1 = {
      environment,
      stackName: 'Stack1',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Stack2',
      template: {
        Resources: {
          Bucket2: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
        },
      },
    };

    const stack3 = {
      environment,
      stackName: 'Stack3',
      template: {
        Resources: {
          Bucket3: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1, stack2],
      localStacks: [stack3],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('ambiguous pairs', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Bucket2: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Bar',
      template: {
        Resources: {
          Bucket3: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Bucket4: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
        },
      },
    };

    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.ambiguousPaths).toEqual([
      [
        ['Foo.Bucket1', 'Foo.Bucket2'],
        ['Bar.Bucket3', 'Bar.Bucket4'],
      ],
    ]);
  });

  test('ambiguous pairs that can be disambiguated by the structure', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Bucket2: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Depender1: {
            Type: 'AWS::Foo::Foo',
            Properties: {
              SomeProp: { Ref: 'Bucket1' },
            },
          },
          Depender2: {
            Type: 'AWS::Bar::Bar',
            Properties: {
              SomeProp: { Ref: 'Bucket2' },
            },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Bar',
      template: {
        Resources: {
          Bucket3: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Bucket4: {
            Type: 'AWS::S3::Bucket',
            Properties: {},
          },
          Depender1: {
            Type: 'AWS::Foo::Foo',
            Properties: {
              SomeProp: { Ref: 'Bucket3' },
            },
          },
          Depender2: {
            Type: 'AWS::Bar::Bar',
            Properties: {
              SomeProp: { Ref: 'Bucket4' },
            },
          },
        },
      },
    };

    const context = new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    });
    expect(context.ambiguousPaths.length).toEqual(0);
    expect(context.mappings.map(toCfnMapping)).toEqual([
      // Despite Bucket1 and Bucket2 being identical, we could still disambiguate
      // them based on the resources that depend on them.
      {
        Destination: {
          LogicalResourceId: 'Bucket3',
          StackName: 'Bar',
        },
        Source: {
          LogicalResourceId: 'Bucket1',
          StackName: 'Foo',
        },
      },
      {
        Destination: {
          LogicalResourceId: 'Bucket4',
          StackName: 'Bar',
        },
        Source: {
          LogicalResourceId: 'Bucket2',
          StackName: 'Foo',
        },
      },
      {
        Destination: {
          LogicalResourceId: 'Depender1',
          StackName: 'Bar',
        },
        Source: {
          LogicalResourceId: 'Depender1',
          StackName: 'Foo',
        },
      },
      {
        Destination: {
          LogicalResourceId: 'Depender2',
          StackName: 'Bar',
        },
        Source: {
          LogicalResourceId: 'Depender2',
          StackName: 'Foo',
        },
      },
    ]);
  });

  test('disambiguates identical resources across stacks regardless of localStacks array order', () => {
    const buildStacks = (suffix: string) => {
      const stackA = {
        environment,
        stackName: 'StackA',
        template: {
          Outputs: {
            O1: { Value: { Ref: `B1${suffix}` }, Export: { Name: `E1${suffix}` } },
            O2: { Value: { Ref: `B2${suffix}` }, Export: { Name: `E2${suffix}` } },
          },
          Resources: {
            [`B1${suffix}`]: { Type: 'AWS::S3::Bucket' },
            [`B2${suffix}`]: { Type: 'AWS::S3::Bucket' },
            [`A1${suffix}`]: { Type: 'AWS::SNS::Topic', Properties: { DisplayName: 'a1', X: { Ref: `B1${suffix}` } } },
            [`A2${suffix}`]: { Type: 'AWS::SNS::Topic', Properties: { DisplayName: 'a2', X: { Ref: `B2${suffix}` } } },
          },
        },
      };
      const stackB = {
        environment,
        stackName: 'StackB',
        template: {
          Resources: {
            [`B1Dep${suffix}`]: { Type: 'AWS::SNS::Topic', Properties: { DisplayName: 'b1', X: { 'Fn::ImportValue': `E1${suffix}` } } },
            [`B2Dep${suffix}`]: { Type: 'AWS::SNS::Topic', Properties: { DisplayName: 'b2', X: { 'Fn::ImportValue': `E2${suffix}` } } },
          },
        },
      };
      return [stackA, stackB];
    };

    const deployedStacks = buildStacks('Old');
    const [localA, localB] = buildStacks('New');

    const context = new RefactoringContext({
      environment,
      deployedStacks,
      localStacks: [localB, localA],
    });
    expect(context.ambiguousPaths).toEqual([]);
  });

  test('resource update error message lists updated resources separately', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'old value' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'new value' },
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/The following resources are different in your CDK application and the AWS environment:\n {2}\[~] Foo\.Bucket1/);
  });

  test('resource update error message does not list updated resources as only-deployed or only-local', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'old value' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'new value' },
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).not.toThrow(/present only in the AWS environment/);

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).not.toThrow(/present only in your CDK application/);
  });

  test('combines addition, deletion, update, and rename', () => {
    const stack1 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          OldName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'OldBucket' },
          },
          ToBeDeleted: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'DeleteMe' },
          },
          ToBeUpdated: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'UpdateMe' },
          },
        },
      },
    };

    const stack2 = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          NewName: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'OldBucket' },
          },
          ToBeAdded: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'NewBucket' },
          },
          ToBeUpdated: {
            Type: 'AWS::S3::Bucket',
            Properties: { Prop: 'UpdatedBucket' },
          },
        },
      },
    };

    expect(() => new RefactoringContext({
      environment,
      deployedStacks: [stack1],
      localStacks: [stack2],
    })).toThrow(/A refactor operation cannot add, remove or update resources/);
  });

  test('error message separates updated, only-deployed, and only-local resources', () => {
    // Bucket1: updated (same path, different content)
    // Bucket2: only deployed (removed locally)
    // Bucket3: only local (added locally)
    const deployed = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: { Type: 'AWS::S3::Bucket', Properties: { Prop: 'old' } },
          Bucket2: { Type: 'AWS::S3::Bucket', Properties: { Prop: 'deployed-only' } },
        },
      },
    };

    const local = {
      environment,
      stackName: 'Foo',
      template: {
        Resources: {
          Bucket1: { Type: 'AWS::S3::Bucket', Properties: { Prop: 'new' } },
          Bucket3: { Type: 'AWS::S3::Bucket', Properties: { Prop: 'local-only' } },
        },
      },
    };

    const thrower = () => new RefactoringContext({
      environment,
      deployedStacks: [deployed],
      localStacks: [local],
    });

    expect(thrower).toThrow(/present only in the AWS environment:\n {2}\[-] Foo\.Bucket2/);
    expect(thrower).toThrow(/present only in your CDK application:\n {2}\[\+] Foo\.Bucket3/);
    expect(thrower).toThrow(/different in your CDK application and the AWS environment:\n {2}\[~] Foo\.Bucket1/);
  });
});

function toCfnMapping(m: ResourceMapping): CfnResourceMapping {
  return {
    Source: toCfnLocation(m.source),
    Destination: toCfnLocation(m.destination),
  };
}

function toCfnLocation(loc: ResourceLocation): CfnResourceLocation {
  return {
    LogicalResourceId: loc.logicalResourceId,
    StackName: loc.stack.stackName,
  };
}
