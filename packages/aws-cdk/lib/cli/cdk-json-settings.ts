// eslint-disable-next-line import/no-extraneous-dependencies
import type { CdkJsonSettings } from '@aws-cdk/user-input-gen';

/**
 * The settings of `cdk.json`, and where each one gets its schema from.
 *
 * `cdk.json` is merged into the same settings object as the command line
 * arguments (see `commandLineArgumentsToSettings` in `user-configuration.ts`).
 * A key belongs here if setting it in `cdk.json` changes what the CLI does.
 * Options the CLI only reads from `argv` have no effect in `cdk.json` and are
 * left out, and so are settings that the default of their command line option
 * always overrides.
 *
 * `test/cli/cdk-json-settings.test.ts` fails when the default of a command line
 * option overrides a setting in this table, and when `commandLineArgumentsToSettings`
 * produces a setting that is neither in this table nor on the list of settings
 * `cdk.json` cannot set. No test checks that the CLI still reads a key in this table.
 *
 * A setting that only some commands read names them in `readBy`, or in its
 * description if that is written here.
 *
 * New settings are not named after a command. Those names are kept free for
 * settings of that command. `context`, `notices`, `rollback` and `watch` were
 * settings before that rule and keep their meaning.
 *
 * `schema/cdk-config.schema.json` is generated from this table and `cli-config.ts`.
 */
export const CDK_JSON_SETTINGS: CdkJsonSettings = {
  app: {
    schema: {
      type: ['string', 'array'],
      items: { type: 'string' },
      description: 'The command that executes the CDK app, or a cloud assembly directory (e.g. "node bin/my-app.js")',
    },
  },
  allowChange: {
    // A number is accepted and read as a string, see `validateAllowChange`
    schema: {
      type: 'array',
      items: { type: ['string', 'number'] },
      description: 'Changes that do not make "cdk deploy" require approval and do not make "cdk diff" fail: [CHECKS=]RESOURCE[#PROPERTY]. '
        + 'RESOURCE is a resource type (e.g. AWS::ApiGateway::Deployment) or a construct path starting with the stack (e.g. MyStack/MyApi/**), '
        + 'PROPERTY a property path (e.g. Code.S3Key), both globs. '
        + 'CHECKS (any-change, broadening, destructive) limits the checks the change is allowed for',
    },
  },
  assetMetadata: { option: 'asset-metadata' },
  assetParallelism: { command: 'deploy', option: 'asset-parallelism', readBy: ['deploy'] },
  build: {
    // The CLI fails with `BuildKeyInUserConfig` if the user configuration has this key
    option: 'build',
    description: 'Command-line for a pre-synth build. Only for cdk.json, the CLI fails if ~/.cdk.json sets it',
  },
  caBundlePath: { option: 'ca-bundle-path' },
  context: {
    schema: {
      type: 'object',
      description: 'Context values for the CDK app. This is also the place for your own values.',
      additionalProperties: true,
    },
  },
  debug: {
    // In a configuration file this only switches on `debugApp`. The CLI reads `--debug-cli` from the command line.
    option: 'debug',
    description: 'Produce more detailed output to help diagnose unexpected behavior of the CDK app. '
      + 'In a configuration file this does not debug the CDK CLI. Note that this will significantly slow down synthesis time.',
  },
  hotswap: {
    description: 'EXPERIMENTAL. Settings for hotswap deployments. Read by "cdk deploy", "cdk watch"',
    properties: {
      ecs: {
        description: 'Settings for hotswapping ECS services',
        properties: {
          minimumHealthyPercent: { command: 'deploy', option: 'hotswap-ecs-minimum-healthy-percent' },
          maximumHealthyPercent: { command: 'deploy', option: 'hotswap-ecs-maximum-healthy-percent' },
          stabilizationTimeoutSeconds: { command: 'deploy', option: 'hotswap-ecs-stabilization-timeout-seconds' },
        },
      },
    },
  },
  language: {
    command: 'init',
    option: 'language',
    description: 'The language to be used for new projects',
    readBy: ['init'],
  },
  notices: {
    // The CLI reads the string "false" as false, see `cli.ts`
    schema: {
      type: ['boolean', 'string'],
      description: 'Show relevant notices. The string "false" also turns them off',
    },
  },
  output: { option: 'output' },
  outputsFile: { command: 'deploy', option: 'outputs-file', readBy: ['deploy', 'watch'] },
  pathMetadata: { option: 'path-metadata' },
  plugin: {
    option: 'plugin',
    description: 'Names or paths of node packages that extend the CDK features',
  },
  profile: { option: 'profile' },
  progress: { command: 'deploy', option: 'progress', readBy: ['deploy', 'import', 'watch'] },
  proxy: { option: 'proxy' },
  quiet: { command: 'synth', option: 'quiet', readBy: ['synth'] },
  region: { option: 'region' },
  requireApproval: { command: 'deploy', option: 'require-approval', readBy: ['deploy'] },
  rollback: {
    command: 'deploy',
    option: 'rollback',
    description: 'Rollback stack to stable state on failure',
    readBy: ['deploy', 'import', 'watch'],
  },
  tags: {
    schema: {
      type: 'array',
      description: 'Tags to add to the stacks, overrides tags from the cloud assembly. Read by "cdk bootstrap", "cdk deploy"',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['Key', 'Value'],
        properties: {
          Key: { type: 'string' },
          Value: { type: 'string' },
        },
      },
    },
  },
  toolkitBucket: {
    description: 'Settings for the CDK toolkit bucket that "cdk bootstrap" creates',
    properties: {
      bucketName: { command: 'bootstrap', option: 'bootstrap-bucket-name' },
      kmsKeyId: { command: 'bootstrap', option: 'bootstrap-kms-key-id' },
    },
  },
  toolkitStackName: {
    command: 'bootstrap',
    option: 'toolkit-stack-name',
    description: 'The name of the CDK toolkit stack',
  },
  validation: {
    // `cdk synth` is the one command with a `--validation` option, and the default of that option overrides this setting
    command: 'synth',
    option: 'validation',
    description: 'After synthesis, validate stacks with the "validateOnSynth" attribute set (can also be controlled with CDK_VALIDATION). '
      + 'Has no effect on "cdk synth", use --no-validation there',
  },
  versionReporting: {
    option: 'version-reporting',
    description: 'Include the "AWS::CDK::Metadata" resource in synthesized templates (enabled by default)',
  },
  watch: {
    description: 'The files "cdk watch" monitors for changes',
    properties: {
      include: {
        schema: {
          type: ['string', 'array'],
          items: { type: 'string' },
          description: 'Glob patterns of the files to watch, relative to the directory of cdk.json (default: all files)',
        },
      },
      exclude: {
        schema: {
          type: ['string', 'array'],
          items: { type: 'string' },
          description: 'Glob patterns of the files to ignore, relative to the directory of cdk.json',
        },
      },
    },
  },
};
