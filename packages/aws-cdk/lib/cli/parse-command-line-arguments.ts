// -------------------------------------------------------------------------------------------
// GENERATED FROM packages/aws-cdk/lib/cli/cli-config.ts.
// Do not edit by hand; all changes will be overwritten at build time from the config file.
// -------------------------------------------------------------------------------------------
/* eslint-disable @stylistic/max-len, @typescript-eslint/consistent-type-imports */
import { Argv } from 'yargs';
import * as helpers from './util/yargs-helpers';

// @ts-ignore TS6133
export function parseCommandLineArguments(args: Array<string>): any {
  return yargs
    .env('CDK')
    .usage('Usage: cdk -a <cdk-app> COMMAND')
    .middleware(helpers.yargsRejectRepeatedOptions, true)
    .option('app', {
      default: undefined,
      type: 'string',
      alias: 'a',
      desc: 'REQUIRED WHEN RUNNING APP: command-line for executing your app or a cloud assembly directory (e.g. "node bin/my-app.js"). Can also be specified in cdk.json or ~/.cdk.json',
      requiresArg: true,
    })
    .option('build', {
      default: undefined,
      type: 'string',
      desc: 'Command-line for a pre-synth build',
    })
    .option('context', {
      type: 'array',
      alias: 'c',
      desc: 'Add contextual string parameter (KEY=VALUE)',
      nargs: 1,
      requiresArg: true,
    })
    .option('plugin', {
      type: 'array',
      alias: 'p',
      desc: 'Name or path of a node package that extend the CDK features. Can be specified multiple times',
      nargs: 1,
      requiresArg: true,
    })
    .option('trace', {
      default: undefined,
      type: 'boolean',
      desc: 'Print trace for stack warnings',
    })
    .option('strict', {
      default: undefined,
      type: 'boolean',
      desc: 'Do not construct stacks with warnings',
    })
    .option('lookups', {
      default: true,
      type: 'boolean',
      desc: 'Perform context lookups (synthesis fails if this is disabled and context lookups need to be performed)',
    })
    .option('ignore-errors', {
      default: false,
      type: 'boolean',
      desc: 'Ignores synthesis errors, which will likely produce an invalid output',
    })
    .option('verbose', {
      default: false,
      type: 'boolean',
      alias: 'v',
      desc: 'Show debug logs (specify multiple times to increase verbosity)',
      count: true,
    })
    .option('debug', {
      default: false,
      type: 'boolean',
      desc: 'Produce more detailed output to help diagnose unexpected behavior for the CDK app and CDK CLI. Note that this will significantly slow down synthesis time.',
    })
    .middleware(helpers.yargsImplies('debug', ['debugApp', 'debugCli']), true)
    .option('debug-app', {
      default: false,
      type: 'boolean',
      desc: 'Debug the CDK app. Logs additional information during synthesis, such as creation stack traces and sets the CDK_DEBUG environment variable. Will slow down synthesis.',
    })
    .option('debug-cli', {
      default: false,
      type: 'boolean',
      desc: 'Debug the CDK CLI itself. Reports what is keeping the CLI process alive if it fails to exit, and raises the CLI log level to show that report. Will slow down execution.',
    })
    .option('profile', {
      default: undefined,
      type: 'string',
      desc: 'Use the indicated AWS profile as the default environment',
      requiresArg: true,
    })
    .option('region', {
      default: undefined,
      type: 'string',
      desc: 'Use the indicated AWS region as the default region',
      requiresArg: true,
    })
    .option('proxy', {
      default: undefined,
      type: 'string',
      desc: 'Use the indicated proxy. Will read from HTTPS_PROXY environment variable if not specified',
      requiresArg: true,
    })
    .option('ca-bundle-path', {
      default: undefined,
      type: 'string',
      desc: 'Path to CA certificate to use when validating HTTPS requests. If not specified, it is resolved from the AWS_CA_BUNDLE environment variable, then the ca_bundle setting of the AWS profile, then the REQUESTS_CA_BUNDLE environment variable',
      requiresArg: true,
    })
    .option('ec2creds', {
      default: undefined,
      type: 'boolean',
      alias: 'i',
      desc: 'Force trying to fetch EC2 instance credentials. Default: guess EC2 instance status',
    })
    .option('version-reporting', {
      default: undefined,
      type: 'boolean',
      desc: 'Disable CLI telemetry and do not include the "AWS::CDK::Metadata" resource in synthesized templates (enabled by default)',
      alias: 'telemetry',
    })
    .option('path-metadata', {
      default: undefined,
      type: 'boolean',
      desc: 'Include "aws:cdk:path" CloudFormation metadata for each resource (enabled by default)',
    })
    .option('asset-metadata', {
      default: undefined,
      type: 'boolean',
      desc: 'Include "aws:asset:*" CloudFormation metadata for resources that uses assets (enabled by default)',
    })
    .option('role-arn', {
      default: undefined,
      type: 'string',
      alias: 'r',
      desc: 'ARN of Role to use when invoking CloudFormation',
      requiresArg: true,
    })
    .option('staging', {
      default: true,
      type: 'boolean',
      desc: 'Copy assets to the output directory (use --no-staging to disable the copy of assets which allows local debugging via the SAM CLI to reference the original source files)',
    })
    .option('output', {
      default: undefined,
      type: 'string',
      alias: 'o',
      desc: 'Emits the synthesized cloud assembly into a directory (default: cdk.out)',
      requiresArg: true,
    })
    .option('notices', {
      default: undefined,
      type: 'boolean',
      desc: 'Show relevant notices',
    })
    .option('no-color', {
      default: false,
      type: 'boolean',
      desc: 'Removes colors and other style from console output',
    })
    .option('color', {
      default: undefined,
      type: 'boolean',
      desc: 'Force colored output even when stdout is not a TTY',
    })
    .option('ci', {
      default: helpers.isCI(),
      type: 'boolean',
      desc: 'Force CI detection. If CI=true then logs will be sent to stdout instead of stderr',
    })
    .option('unstable', {
      type: 'array',
      desc: 'Opt in to unstable features. The flag indicates that the scope and API of a feature might still change. Otherwise the feature is generally production ready and fully supported. Can be specified multiple times.',
      default: [],
      nargs: 1,
      requiresArg: true,
    })
    .option('telemetry-file', {
      default: undefined,
      type: 'string',
      desc: 'Send telemetry data to a local file.',
    })
    .option('yes', {
      default: false,
      type: 'boolean',
      alias: 'y',
      desc: 'Automatically answer interactive prompts with the recommended response. This includes confirming actions.',
    })
    .command(['list [STACKS..]', 'ls [STACKS..]'], 'Lists all stacks in the app', (yargs: Argv) =>
      yargs
        .option('long', {
          default: false,
          type: 'boolean',
          alias: 'l',
          desc: 'Display environment information for each stack',
        })
        .option('show-dependencies', {
          default: false,
          type: 'boolean',
          alias: 'd',
          desc: 'Display stack dependency information for each stack',
        })
        .option('json', {
          default: false,
          type: 'boolean',
          alias: 'j',
          desc: 'Use JSON output instead of YAML',
        }),
    )
    .command(['synth [STACKS..]', 'synthesize [STACKS..]'], 'Synthesizes and prints the CloudFormation template for this stack', (yargs: Argv) =>
      yargs
        .option('exclusively', {
          default: undefined,
          type: 'boolean',
          alias: 'e',
          desc: "Only synthesize requested stacks, don't include dependencies",
        })
        .option('validation', {
          default: true,
          type: 'boolean',
          desc: 'After synthesis, validate stacks with the "validateOnSynth" attribute set (can also be controlled with CDK_VALIDATION)',
        })
        .option('quiet', {
          default: false,
          type: 'boolean',
          alias: 'q',
          desc: 'Do not output CloudFormation Template to stdout',
        })
        .option('json', {
          default: false,
          type: 'boolean',
          alias: 'j',
          desc: 'Use JSON output instead of YAML when templates are printed to STDOUT',
        })
        .option('watch', {
          default: undefined,
          type: 'boolean',
          desc: 'Continuously observe the project files, and synthesize the given stack(s) automatically when changes are detected. Never deploys, and never prints templates to stdout (--quiet and --json have no effect)',
        }),
    )
    .command('bootstrap [ENVIRONMENTS..]', 'Deploys the CDK toolkit stack into an AWS environment, or destroys it with --destroy', (yargs: Argv) =>
      yargs
        .option('bootstrap-bucket-name', {
          default: undefined,
          type: 'string',
          alias: ['b', 'toolkit-bucket-name'],
          desc: 'The name of the CDK toolkit bucket; bucket will be created and must not exist',
        })
        .option('bootstrap-kms-key-id', {
          default: undefined,
          type: 'string',
          desc: 'AWS KMS master key ID used for the SSE-KMS encryption (specify AWS_MANAGED_KEY to use an AWS-managed key)',
          conflicts: 'bootstrap-customer-key',
        })
        .option('example-permissions-boundary', {
          default: undefined,
          type: 'boolean',
          alias: 'epb',
          desc: 'Use the example permissions boundary.',
          conflicts: 'custom-permissions-boundary',
        })
        .option('custom-permissions-boundary', {
          default: undefined,
          type: 'string',
          alias: 'cpb',
          desc: 'Use the permissions boundary specified by name.',
          conflicts: 'example-permissions-boundary',
        })
        .option('apply-permissions-boundary-to-all-roles', {
          default: undefined,
          type: 'boolean',
          desc: 'Apply the permissions boundary to all bootstrap roles (not just the CloudFormation execution role).',
        })
        .option('bootstrap-customer-key', {
          default: undefined,
          type: 'boolean',
          desc: 'Create a Customer Master Key (CMK) for the bootstrap bucket (you will be charged but can customize permissions, modern bootstrapping only)',
          conflicts: 'bootstrap-kms-key-id',
        })
        .option('qualifier', {
          default: undefined,
          type: 'string',
          desc: 'String which must be unique for each bootstrap stack. You must configure it on your CDK app if you change this from the default. With --destroy, if given, it must match the qualifier of the CDK toolkit stack.',
        })
        .option('public-access-block-configuration', {
          default: undefined,
          type: 'boolean',
          desc: 'Block public access configuration on CDK toolkit bucket (enabled by default) ',
        })
        .option('deny-external-id', {
          default: undefined,
          type: 'boolean',
          desc: 'Block AssumeRole access to all boostrapped roles if an ExternalId is provided (enabled by default) ',
        })
        .option('tags', {
          type: 'array',
          alias: 't',
          desc: 'Tags to add for the stack (KEY=VALUE)',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('execute', {
          default: true,
          type: 'boolean',
          desc: 'Whether to execute the change set (--no-execute will NOT execute the change set)',
        })
        .option('trust', {
          type: 'array',
          desc: 'The AWS account IDs that should be trusted to perform deployments into this environment (may be repeated, modern bootstrapping only)',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('trust-for-lookup', {
          type: 'array',
          desc: 'The AWS account IDs that should be trusted to look up values in this environment (may be repeated, modern bootstrapping only)',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('untrust', {
          type: 'array',
          desc: 'The AWS account IDs that should not be trusted by this environment (may be repeated, modern bootstrapping only)',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('cloudformation-execution-policies', {
          type: 'array',
          desc: 'The Managed Policy ARNs that should be attached to the role performing deployments into this environment (may be repeated, modern bootstrapping only)',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('force', {
          default: false,
          alias: 'f',
          type: 'boolean',
          desc: 'Always bootstrap even if it would downgrade template version',
        })
        .option('termination-protection', {
          default: undefined,
          type: 'boolean',
          desc: 'Toggle CloudFormation termination protection on the bootstrap stacks',
        })
        .option('show-template', {
          default: false,
          type: 'boolean',
          desc: "Instead of actual bootstrapping, print the current CLI's bootstrapping template to stdout for customization",
        })
        .option('json', {
          default: false,
          type: 'boolean',
          alias: 'j',
          desc: 'Use JSON output instead of YAML when the template is printed with --show-template',
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the CDK toolkit stack to create (or to destroy, with --destroy)',
          requiresArg: true,
        })
        .option('template', {
          default: undefined,
          type: 'string',
          requiresArg: true,
          desc: 'Use the template from the given file instead of the built-in one (use --show-template to obtain an example)',
        })
        .option('previous-parameters', {
          default: true,
          type: 'boolean',
          desc: 'Use previous values for existing parameters (you must specify all parameters on every deployment if this is disabled)',
        })
        .option('import-existing-resources', {
          default: true,
          type: 'boolean',
          desc: 'Whether to import existing resources into the bootstrap stack instead of failing if they already exist',
        })
        .option('express', {
          default: false,
          type: 'boolean',
          desc: 'Whether creation of bootstrap stack should use CloudFormation Express mode',
        })
        .option('destroy', {
          default: false,
          type: 'boolean',
          desc: 'Destroy the CDK toolkit stack and all assets in its staging bucket and ECR repository',
        }),
    )
    .command(
      'gc [ENVIRONMENTS..]',
      'Garbage collect assets. Options detailed here: https://github.com/aws/aws-cdk-cli/tree/main/packages/aws-cdk#cdk-gc',
      (yargs: Argv) =>
        yargs
          .option('action', {
            default: 'full',
            type: 'string',
            desc: 'The action (or sub-action) you want to perform. Valid entires are "print", "tag", "delete-tagged", "full".',
          })
          .option('type', {
            default: 'all',
            type: 'string',
            desc: 'Specify either ecr, s3, or all',
          })
          .option('rollback-buffer-days', {
            default: 0,
            type: 'number',
            desc: 'Delete assets that have been marked as isolated for this many days',
          })
          .option('created-buffer-days', {
            default: 1,
            type: 'number',
            desc: 'Never delete assets younger than this (in days)',
          })
          .option('confirm', {
            default: true,
            type: 'boolean',
            desc: 'Confirm via manual prompt before deletion',
          })
          .option('toolkit-stack-name', {
            default: undefined,
            type: 'string',
            desc: 'The name of the CDK toolkit stack, if different from the default "CDKToolkit"',
            requiresArg: true,
            conflicts: 'bootstrap-stack-name',
          })
          .option('bootstrap-stack-name', {
            default: undefined,
            type: 'string',
            desc: 'The name of the CDK toolkit stack, if different from the default "CDKToolkit" (deprecated, use --toolkit-stack-name)',
            deprecated: 'use --toolkit-stack-name',
            requiresArg: true,
            conflicts: 'toolkit-stack-name',
          }),
    )
    .command('flags [FLAGNAME..]', 'View and toggle feature flags.', (yargs: Argv) =>
      yargs
        .option('value', {
          default: undefined,
          type: 'string',
          desc: 'The value the user would like to set the feature flag configuration to',
          requiresArg: true,
        })
        .option('set', {
          default: undefined,
          type: 'boolean',
          desc: 'Signifies the user would like to modify their feature flag configuration',
          requiresArg: false,
        })
        .option('all', {
          default: undefined,
          type: 'boolean',
          desc: 'Modify or view all feature flags',
          requiresArg: false,
        })
        .option('unconfigured', {
          default: undefined,
          type: 'boolean',
          desc: 'Modify unconfigured feature flags',
          requiresArg: false,
        })
        .option('recommended', {
          default: undefined,
          type: 'boolean',
          desc: 'Change flags to recommended states',
          requiresArg: false,
        })
        .option('default', {
          default: undefined,
          type: 'boolean',
          desc: 'Change flags to default state',
          requiresArg: false,
        })
        .option('interactive', {
          default: undefined,
          type: 'boolean',
          alias: ['i'],
          desc: 'Interactive option for the flags command',
        })
        .option('safe', {
          default: undefined,
          type: 'boolean',
          desc: "Enable all feature flags that do not impact the user's application",
          requiresArg: false,
        })
        .option('concurrency', {
          default: 4,
          type: 'number',
          alias: ['n'],
          desc: 'Maximum number of simultaneous synths to execute.',
          requiresArg: true,
        }),
    )
    .command('deploy [STACKS..]', 'Deploys the stack(s) named STACKS into your AWS account', (yargs: Argv) =>
      yargs
        .option('all', {
          default: false,
          type: 'boolean',
          desc: 'Deploy all available stacks',
        })
        .option('build-exclude', {
          type: 'array',
          alias: 'E',
          desc: 'Do not rebuild asset with the given ID. Can be specified multiple times',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('exclusively', {
          default: undefined,
          type: 'boolean',
          alias: 'e',
          desc: "Only deploy requested stacks, don't include dependencies",
        })
        .option('require-approval', {
          default: undefined,
          type: 'string',
          choices: ['never', 'any-change', 'broadening', 'destructive'],
          desc: 'What changes require manual approval',
        })
        .option('allow-change', {
          type: 'array',
          requiresArg: true,
          desc: 'Allow a change, so that it does not make the deployment require approval: [CHECKS=]RESOURCE[#PROPERTY] (can be specified multiple times). RESOURCE is a resource type (e.g. AWS::ApiGateway::Deployment) or a construct path starting with the stack (e.g. MyStack/MyApi/**), PROPERTY a property path (e.g. Code.S3Key), both globs. CHECKS (any-change, broadening, destructive) limits the checks the change is allowed for',
          nargs: 1,
        })
        .option('notification-arns', {
          type: 'array',
          desc: "ARNs of SNS topics that CloudFormation will notify with stack related events. These will be added to ARNs specified with the 'notificationArns' stack property.",
          nargs: 1,
          requiresArg: true,
        })
        .option('rollback-trigger-alarm-arns', {
          type: 'array',
          desc: "ARNs of CloudWatch alarms that CloudFormation monitors during the deployment. If any alarm goes to ALARM state the deployment is rolled back. A maximum of 5 can be specified. Alarms are treated as metric alarms (AWS::CloudWatch::Alarm). Pass the single value 'none' to clear any rollback triggers previously configured on the stack.",
          nargs: 1,
          requiresArg: true,
        })
        .option('monitoring-time-minutes', {
          default: undefined,
          type: 'number',
          desc: 'The number of minutes CloudFormation continues to monitor the rollback trigger alarms after the deployment completes, before cleaning up old resources. Must be a whole number between 0 and 180. Must be used together with --rollback-trigger-alarm-arns.',
        })
        .option('tags', {
          type: 'array',
          alias: 't',
          desc: 'Tags to add to the stack (KEY=VALUE), overrides tags from Cloud Assembly (deprecated)',
          nargs: 1,
          requiresArg: true,
        })
        .option('execute', {
          default: undefined,
          type: 'boolean',
          desc: 'Whether to execute the change set (--no-execute will NOT execute the change set) (deprecated)',
          deprecated: true,
        })
        .option('change-set-name', {
          default: undefined,
          type: 'string',
          desc: 'Name of the CloudFormation change set to create (only if method is not direct)',
        })
        .option('method', {
          default: undefined,
          alias: 'm',
          type: 'string',
          choices: ['direct', 'change-set', 'prepare-change-set', 'execute-change-set'],
          requiresArg: true,
          desc: 'How to perform the deployment. "change-set" (default) creates and executes a change set. "prepare-change-set" creates a change set without executing it. "execute-change-set" executes a previously created change set, bypassing synthesis entirely. "direct" skips change sets for faster deployments but lacks progress information',
        })
        .option('import-existing-resources', {
          default: false,
          type: 'boolean',
          desc: 'Indicates if the stack set imports resources that already exist.',
        })
        .option('force', {
          default: false,
          alias: 'f',
          type: 'boolean',
          desc: 'Always deploy stack even if templates are identical',
        })
        .option('parameters', {
          type: 'array',
          desc: 'Additional parameters passed to CloudFormation at deploy time (STACK:KEY=VALUE)',
          default: {},
          nargs: 1,
          requiresArg: true,
        })
        .option('outputs-file', {
          default: undefined,
          type: 'string',
          alias: 'O',
          desc: 'Path to file where stack outputs will be written as JSON',
          requiresArg: true,
        })
        .option('previous-parameters', {
          default: true,
          type: 'boolean',
          desc: 'Use previous values for existing parameters (you must specify all parameters on every deployment if this is disabled)',
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the existing CDK toolkit stack (only used for app using legacy synthesis)',
          requiresArg: true,
        })
        .option('progress', {
          default: undefined,
          type: 'string',
          choices: ['bar', 'events', 'errors-only'],
          desc: 'Display mode for stack activity events',
        })
        .option('rollback', {
          default: undefined,
          type: 'boolean',
          desc: "Rollback stack to stable state on failure. Defaults to 'true' for non-express mode deployments, defaults to 'false' for express mode deploymentsiterate more rapidly with --no-rollback or -R. Note: do **not** disable this flag for deployments with resource replacements, as that will always fail",
        })
        .option('R', { type: 'boolean', hidden: true })
        .middleware(helpers.yargsNegativeAlias('R', 'rollback'), true)
        .option('hotswap', {
          default: undefined,
          type: 'boolean',
          desc: "Attempts to perform a 'hotswap' deployment, but does not fall back to a full deployment if that is not possible. Instead, changes to any non-hotswappable properties are ignored.Do not use this in production environments",
        })
        .option('hotswap-fallback', {
          default: undefined,
          type: 'boolean',
          desc: "Attempts to perform a 'hotswap' deployment, which skips CloudFormation and updates the resources directly, and falls back to a full deployment if that is not possible. Do not use this in production environments",
        })
        .option('hotswap-ecs-minimum-healthy-percent', {
          default: undefined,
          type: 'number',
          desc: "Lower limit on the number of your service's tasks that must remain in the RUNNING state during a deployment, as a percentage of the desiredCount",
        })
        .option('hotswap-ecs-maximum-healthy-percent', {
          default: undefined,
          type: 'number',
          desc: "Upper limit on the number of your service's tasks that are allowed in the RUNNING or PENDING state during a deployment, as a percentage of the desiredCount",
        })
        .option('hotswap-ecs-stabilization-timeout-seconds', {
          default: undefined,
          type: 'number',
          desc: 'Number of seconds to wait for a single service to reach stable state, where the desiredCount is equal to the runningCount',
        })
        .option('watch', {
          default: undefined,
          type: 'boolean',
          desc: 'Continuously observe the project files, and deploy the given stack(s) automatically when changes are detected. Implies --hotswap by default',
        })
        .option('logs', {
          default: true,
          type: 'boolean',
          desc: "Show CloudWatch log events from all resources in the selected Stacks in the terminal. 'true' by default, use --no-logs to turn off. Only in effect if specified alongside the '--watch' option",
        })
        .option('concurrency', {
          default: 1,
          type: 'number',
          desc: 'Maximum number of simultaneous deployments (dependency permitting) to execute.',
          requiresArg: true,
        })
        .option('asset-parallelism', {
          default: undefined,
          type: 'boolean',
          desc: 'Whether to build/publish assets in parallel',
        })
        .option('asset-build-concurrency', {
          default: 1,
          type: 'number',
          desc: 'Maximum number of asset builds to run in parallel',
          requiresArg: true,
        })
        .option('asset-prebuild', {
          default: true,
          type: 'boolean',
          desc: 'Whether to build all assets before deploying the first stack (useful for failing Docker builds)',
        })
        .option('ignore-no-stacks', {
          default: false,
          type: 'boolean',
          desc: 'Whether to deploy if the app contains no stacks',
        })
        .option('revert-drift', {
          default: false,
          type: 'boolean',
          desc: 'Create a drift-aware change set that brings actual resource states in line with template definitions',
        })
        .option('express', {
          default: false,
          type: 'boolean',
          desc: 'Perform the CloudFormation deployment using Express Mode, a faster mode of deployment which skips stabilization and has automatic rollback disabled by default',
        }),
    )
    .command('validate [STACKS..]', 'Validate synthesized CloudFormation templates against policy rules', (yargs: Argv) =>
      yargs
        .option('online', {
          default: true,
          type: 'boolean',
          desc: 'Submit templates to CloudFormation for early validation (requires AWS credentials)',
        })
        .option('online-warnings', {
          default: true,
          type: 'boolean',
          desc: 'Show warnings from CloudFormation early validation in the output of `cdk validate`',
        })
        .option('watch', {
          default: undefined,
          type: 'boolean',
          desc: 'Continuously observe the project files, and validate the given stack(s) automatically when changes are detected. Never deploys. Consider pairing with --no-online to skip CloudFormation validation on every change',
        }),
    )
    .command('diagnose [STACKS..]', 'Find the root cause(s) of stack deployment failures', (yargs: Argv) =>
      yargs
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the existing CDK toolkit stack (only used for app using legacy synthesis)',
          requiresArg: true,
        })
        .option('concurrency', {
          default: undefined,
          type: 'number',
          desc: 'How many stacks to diagnose in parallel',
          requiresArg: true,
        }),
    )
    .command('rollback [STACKS..]', 'Rolls back the stack(s) named STACKS to their last stable state', (yargs: Argv) =>
      yargs
        .option('all', {
          default: false,
          type: 'boolean',
          desc: 'Roll back all available stacks',
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the CDK toolkit stack the environment is bootstrapped with',
          requiresArg: true,
        })
        .option('force', {
          default: undefined,
          alias: 'f',
          type: 'boolean',
          desc: 'Orphan all resources for which the rollback operation fails.',
        })
        .option('validate-bootstrap-version', {
          default: undefined,
          type: 'boolean',
          desc: "Whether to validate the bootstrap stack version. Defaults to 'true', disable with --no-validate-bootstrap-version.",
        })
        .option('orphan', {
          type: 'array',
          desc: 'Orphan the given resources, identified by their logical ID (can be specified multiple times)',
          default: [],
          nargs: 1,
          requiresArg: true,
        }),
    )
    .command('publish-assets [STACKS..]', 'Publish assets for the given stack(s) without deploying', (yargs: Argv) =>
      yargs
        .option('all', {
          default: false,
          type: 'boolean',
          desc: 'Publish assets for all available stacks',
        })
        .option('exclusively', {
          default: undefined,
          type: 'boolean',
          alias: 'e',
          desc: "Only publish assets for requested stacks, don't include dependencies",
        })
        .option('force', {
          default: false,
          type: 'boolean',
          alias: 'f',
          desc: 'Always publish assets, even if they are already published',
        })
        .option('concurrency', {
          default: 4,
          type: 'number',
          desc: 'Maximum number of simultaneous asset operations (building and publishing, dependency permitting) to execute.',
          requiresArg: true,
        }),
    )
    .command('import [STACK]', 'Import existing resource(s) into the given STACK', (yargs: Argv) =>
      yargs
        .option('execute', {
          default: true,
          type: 'boolean',
          desc: 'Whether to execute the change set (--no-execute will NOT execute the change set)',
        })
        .option('change-set-name', {
          default: undefined,
          type: 'string',
          desc: 'Name of the CloudFormation change set to create',
        })
        .option('notification-arns', {
          type: 'array',
          desc: "ARNs of SNS topics that CloudFormation will notify with stack related events. These will be added to ARNs specified with the 'notificationArns' stack property.",
          nargs: 1,
          requiresArg: true,
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the CDK toolkit stack to create',
          requiresArg: true,
        })
        .option('rollback', {
          default: undefined,
          type: 'boolean',
          desc: "Rollback stack to stable state on failure. Defaults to 'true', iterate more rapidly with --no-rollback or -R. Note: do **not** disable this flag for deployments with resource replacements, as that will always fail",
        })
        .option('force', {
          default: undefined,
          alias: 'f',
          type: 'boolean',
          desc: "Do not abort if the template diff includes updates or deletes. This is probably safe but we're not sure, let us know how it goes.",
        })
        .option('record-resource-mapping', {
          default: undefined,
          type: 'string',
          requiresArg: true,
          desc: 'If specified, CDK will generate a mapping of existing physical resources to CDK resources to be imported as. The mapping will be written in the given file path. No actual import operation will be performed',
        })
        .option('resource-mapping', {
          default: undefined,
          type: 'string',
          alias: 'm',
          requiresArg: true,
          desc: 'If specified, CDK will use the given file to map physical resources to CDK resources for import, instead of interactively asking the user. Can be run from scripts',
        })
        .option('resource-mapping-inline', {
          default: undefined,
          type: 'string',
          requiresArg: true,
          desc: 'Inline JSON resource mapping, e.g. \'{"MyResource":{"TableName":"my-table"}}\'',
        }),
    )
    .command('watch [STACKS..]', "Shortcut for 'deploy --watch'", (yargs: Argv) =>
      yargs
        .option('outputs-file', {
          default: undefined,
          type: 'string',
          alias: 'O',
          desc: 'Path to file where stack outputs will be written as JSON',
          requiresArg: true,
        })
        .option('build-exclude', {
          type: 'array',
          alias: 'E',
          desc: 'Do not rebuild asset with the given ID. Can be specified multiple times',
          default: [],
          nargs: 1,
          requiresArg: true,
        })
        .option('exclusively', {
          default: undefined,
          type: 'boolean',
          alias: 'e',
          desc: "Only deploy requested stacks, don't include dependencies",
        })
        .option('change-set-name', {
          default: undefined,
          type: 'string',
          desc: 'Name of the CloudFormation change set to create',
        })
        .option('force', {
          default: false,
          alias: 'f',
          type: 'boolean',
          desc: 'Always deploy stack even if templates are identical',
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          desc: 'The name of the existing CDK toolkit stack (only used for app using legacy synthesis)',
          requiresArg: true,
        })
        .option('progress', {
          default: undefined,
          type: 'string',
          choices: ['bar', 'events', 'errors-only'],
          desc: 'Display mode for stack activity events',
        })
        .option('rollback', {
          default: undefined,
          type: 'boolean',
          desc: "Rollback stack to stable state on failure. Defaults to 'true', iterate more rapidly with --no-rollback or -R. Note: do **not** disable this flag for deployments with resource replacements, as that will always fail",
        })
        .option('R', { type: 'boolean', hidden: true })
        .middleware(helpers.yargsNegativeAlias('R', 'rollback'), true)
        .option('hotswap', {
          default: undefined,
          type: 'boolean',
          desc: "Attempts to perform a 'hotswap' deployment, but does not fall back to a full deployment if that is not possible. Instead, changes to any non-hotswappable properties are ignored.'true' by default, use --no-hotswap to turn off",
        })
        .option('hotswap-fallback', {
          default: undefined,
          type: 'boolean',
          desc: "Attempts to perform a 'hotswap' deployment, which skips CloudFormation and updates the resources directly, and falls back to a full deployment if that is not possible.",
        })
        .option('hotswap-ecs-minimum-healthy-percent', {
          default: undefined,
          type: 'number',
          desc: "Lower limit on the number of your service's tasks that must remain in the RUNNING state during a deployment, as a percentage of the desiredCount",
        })
        .option('hotswap-ecs-maximum-healthy-percent', {
          default: undefined,
          type: 'number',
          desc: "Upper limit on the number of your service's tasks that are allowed in the RUNNING or PENDING state during a deployment, as a percentage of the desiredCount",
        })
        .option('hotswap-ecs-stabilization-timeout-seconds', {
          default: undefined,
          type: 'number',
          desc: 'Number of seconds to wait for a single service to reach stable state, where the desiredCount is equal to the runningCount',
        })
        .option('logs', {
          default: true,
          type: 'boolean',
          desc: "Show CloudWatch log events from all resources in the selected Stacks in the terminal. 'true' by default, use --no-logs to turn off",
        })
        .option('concurrency', {
          default: 1,
          type: 'number',
          desc: 'Maximum number of simultaneous deployments (dependency permitting) to execute.',
          requiresArg: true,
        }),
    )
    .command('destroy [STACKS..]', 'Destroy the stack(s) named STACKS', (yargs: Argv) =>
      yargs
        .option('all', {
          default: false,
          type: 'boolean',
          desc: 'Destroy all available stacks',
        })
        .option('exclusively', {
          default: undefined,
          type: 'boolean',
          alias: 'e',
          desc: "Only destroy requested stacks, don't include dependees",
        })
        .option('force', {
          default: undefined,
          type: 'boolean',
          alias: 'f',
          desc: 'Do not ask for confirmation before destroying the stacks',
        })
        .option('concurrency', {
          default: 1,
          type: 'number',
          desc: 'Maximum number of simultaneous destroys (dependency permitting) to execute.',
          requiresArg: true,
        })
        .option('express', {
          default: false,
          type: 'boolean',
          desc: 'Destroy stack(s) using Express Mode, a faster mode of tearing down stacks which skips stabilization and has automatic rollback disabled by default',
        }),
    )
    .command(
      'diff [STACKS..]',
      'Compares the specified stack with the deployed stack or a local template file, and returns with status 1 if any difference is found',
      (yargs: Argv) =>
        yargs
          .option('parameters', {
            type: 'array',
            desc: 'Additional parameters passed to CloudFormation when creating the diff change set (STACK:KEY=VALUE)',
            default: {},
            nargs: 1,
            requiresArg: true,
          })
          .option('exclusively', {
            default: undefined,
            type: 'boolean',
            alias: 'e',
            desc: "Only diff requested stacks, don't include dependencies",
          })
          .option('context-lines', {
            default: 3,
            type: 'number',
            desc: 'Number of context lines to include in arbitrary JSON diff rendering',
            requiresArg: true,
          })
          .option('template', {
            default: undefined,
            type: 'string',
            desc: 'The path to the CloudFormation template to compare with. Implies --method=template',
            requiresArg: true,
          })
          .option('strict', {
            default: false,
            type: 'boolean',
            desc: 'Do not filter out AWS::CDK::Metadata resources, mangled non-ASCII characters, or the CheckBootstrapVersionRule',
          })
          .option('security-only', {
            default: false,
            type: 'boolean',
            desc: 'Only diff for broadened security changes',
          })
          .option('fail', {
            default: undefined,
            type: 'boolean',
            desc: 'Fail with exit code 1 in case of diff. Same as --fail-on=any-change',
          })
          .option('fail-on', {
            default: undefined,
            type: 'string',
            choices: ['never', 'any-change', 'broadening', 'destructive'],
            requiresArg: true,
            desc: 'Fail with exit code 1 when the diff contains the given kind of change. "any-change" fails on any difference, "broadening" only on changes that broaden security permissions, "destructive" only on changes that replace, delete or orphan a resource, "never" does not fail. Cannot be used with --fail',
          })
          .option('allow-change', {
            type: 'array',
            requiresArg: true,
            desc: 'Allow a change, so that it does not make the diff fail: [CHECKS=]RESOURCE[#PROPERTY] (can be specified multiple times). RESOURCE is a resource type (e.g. AWS::ApiGateway::Deployment) or a construct path starting with the stack (e.g. MyStack/MyApi/**), PROPERTY a property path (e.g. Code.S3Key), both globs. CHECKS (any-change, broadening, destructive) limits the checks the change is allowed for',
            nargs: 1,
          })
          .option('processed', {
            default: false,
            type: 'boolean',
            desc: 'Whether to compare against the template with Transforms already processed',
          })
          .option('quiet', {
            default: false,
            type: 'boolean',
            alias: 'q',
            desc: 'Do not print stack name and default message when there is no diff to stdout',
          })
          .option('change-set', {
            default: true,
            type: 'boolean',
            alias: 'changeset',
            desc: 'Whether to create a change set to analyze resource replacements. In this mode, diff will use the deploy role instead of the lookup role.',
            deprecated: 'use --method instead',
          })
          .option('change-set-name', {
            default: undefined,
            type: 'string',
            desc: 'Name of the CloudFormation change set to create (only if method is not template)',
          })
          .option('method', {
            default: 'auto',
            alias: 'm',
            type: 'string',
            choices: ['auto', 'change-set', 'template'],
            requiresArg: true,
            desc: 'How to compute the diff. "auto" attempts to create a change set and falls back to template-only on failure. "change-set" creates a change set and fails if it cannot be created. Both use the deploy role instead of the lookup role. "template" compares templates directly and uses the lookup role.',
          })
          .option('import-existing-resources', {
            default: false,
            type: 'boolean',
            desc: 'Whether or not the change set imports resources that already exist',
          })
          .option('include-moves', {
            default: false,
            type: 'boolean',
            desc: 'Whether to include moves in the diff',
          }),
    )
    .command('drift [STACKS..]', 'Detect drifts in the given CloudFormation stack(s)', (yargs: Argv) =>
      yargs.option('fail', {
        default: undefined,
        type: 'boolean',
        desc: 'Fail with exit code 1 if drift is detected',
      }),
    )
    .command('metadata [STACK]', 'Returns all metadata associated with this stack', (yargs: Argv) =>
      yargs.option('json', {
        default: false,
        type: 'boolean',
        alias: 'j',
        desc: 'Use JSON output instead of YAML',
      }),
    )
    .command(['acknowledge [ID]', 'ack [ID]'], 'Acknowledge a notice so that it does not show up anymore')
    .command('notices', 'Returns a list of relevant notices', (yargs: Argv) =>
      yargs.option('unacknowledged', {
        default: false,
        type: 'boolean',
        alias: 'u',
        desc: 'Returns a list of unacknowledged notices',
      }),
    )
    .command('init [TEMPLATE]', 'Create a new, empty CDK project from a template.', (yargs: Argv) =>
      yargs
        .option('language', {
          default: undefined,
          type: 'string',
          alias: 'l',
          desc: 'The language to be used for the new project (default can be configured in ~/.cdk.json)',
          choices: ['csharp', 'cs', 'fsharp', 'fs', 'go', 'java', 'javascript', 'js', 'python', 'py', 'typescript', 'ts'],
        })
        .option('list', {
          default: undefined,
          type: 'boolean',
          desc: 'List the available templates',
        })
        .option('generate-only', {
          default: false,
          type: 'boolean',
          desc: 'If true, only generates project files, without executing additional operations such as setting up a git repo, installing dependencies or compiling the project',
        })
        .option('lib-version', {
          default: undefined,
          type: 'string',
          alias: 'V',
          desc: 'The version of the CDK library (aws-cdk-lib) to initialize built-in templates with. Defaults to the version that was current when this CLI was built.',
        })
        .option('from-path', {
          default: undefined,
          type: 'string',
          desc: 'Path to a local custom template directory or multi-template repository',
          requiresArg: true,
          conflicts: ['lib-version'],
        })
        .option('template-path', {
          default: undefined,
          type: 'string',
          desc: 'Path to a specific template within a multi-template repository',
          requiresArg: true,
        })
        .option('package-manager', {
          default: undefined,
          type: 'string',
          desc: 'The package manager to use to install dependencies. Only applicable for TypeScript and JavaScript projects. Defaults to npm in TypeScript and JavaScript projects.',
          choices: ['npm', 'yarn', 'pnpm', 'bun'],
        })
        .option('project-name', {
          default: undefined,
          type: 'string',
          alias: 'n',
          desc: 'The name of the new project',
          requiresArg: true,
        }),
    )
    .command('migrate', 'Migrate existing AWS resources into a CDK app', (yargs: Argv) =>
      yargs
        .option('stack-name', {
          default: undefined,
          type: 'string',
          alias: 'n',
          desc: 'The name assigned to the stack created in the new project. The name of the app will be based off this name as well.',
          requiresArg: true,
        })
        .option('language', {
          default: 'typescript',
          type: 'string',
          alias: 'l',
          desc: 'The language to be used for the new project',
          choices: ['typescript', 'ts', 'go', 'java', 'python', 'py', 'csharp', 'cs'],
        })
        .option('account', {
          default: undefined,
          type: 'string',
          desc: 'The account to retrieve the CloudFormation stack template from',
        })
        .option('region', {
          default: undefined,
          type: 'string',
          desc: 'The region to retrieve the CloudFormation stack template from',
        })
        .option('from-path', {
          default: undefined,
          type: 'string',
          desc: 'The path to the CloudFormation template to migrate. Use this for locally stored templates',
        })
        .option('from-stack', {
          default: undefined,
          type: 'boolean',
          desc: 'Use this flag to retrieve the template for an existing CloudFormation stack',
        })
        .option('output-path', {
          default: undefined,
          type: 'string',
          desc: 'The output path for the migrated CDK app',
        })
        .option('from-scan', {
          default: undefined,
          type: 'string',
          desc: 'Determines if a new scan should be created, or the last successful existing scan should be used \n options are "new" or "most-recent"',
        })
        .option('filter', {
          type: 'array',
          desc: 'Filters the resource scan based on the provided criteria in the following format: "key1=value1,key2=value2"\n This field can be passed multiple times for OR style filtering: \n filtering options: \n resource-identifier: A key-value pair that identifies the target resource. i.e. {"ClusterName", "myCluster"}\n resource-type-prefix: A string that represents a type-name prefix. i.e. "AWS::DynamoDB::"\n tag-key: a string that matches resources with at least one tag with the provided key. i.e. "myTagKey"\n tag-value: a string that matches resources with at least one tag with the provided value. i.e. "myTagValue"',
          nargs: 1,
          requiresArg: true,
        })
        .option('compress', {
          default: undefined,
          type: 'boolean',
          desc: 'Use this flag to zip the generated CDK app',
        }),
    )
    .command('context', 'Manage cached context values', (yargs: Argv) =>
      yargs
        .option('reset', {
          default: undefined,
          alias: 'e',
          desc: 'The context key (or its index) to reset',
          type: 'string',
          requiresArg: true,
        })
        .option('force', {
          default: false,
          alias: 'f',
          desc: 'Ignore missing key error',
          type: 'boolean',
        })
        .option('clear', {
          default: false,
          desc: 'Clear all context',
          type: 'boolean',
        })
        .option('json', {
          default: false,
          alias: 'j',
          desc: 'Use JSON output instead of a table',
          type: 'boolean',
        }),
    )
    .command(['docs', 'doc'], 'Opens the reference documentation in a browser', (yargs: Argv) =>
      yargs.option('browser', {
        default: helpers.browserForPlatform(),
        alias: 'b',
        desc: 'the command to use to open the browser, using %u as a placeholder for the path of the file to open',
        type: 'string',
      }),
    )
    .command('doctor', 'Check your set-up for potential problems')
    .command('explore', 'Opens an interactive web explorer for your CDK app', (yargs: Argv) =>
      yargs.option('port', {
        default: undefined,
        type: 'number',
        desc: 'Port to bind the web server on',
      }),
    )
    .command('lsp', 'Start the CDK Language Server (LSP) over stdio for editor and AI-agent integration', (yargs: Argv) =>
      yargs.option('features', {
        default: false,
        type: 'boolean',
        desc: 'Print the LSP feature manifest as JSON and exit instead of starting the server. Lets a client probe LSP presence and capabilities without opening a session.',
      }),
    )
    .command('orphan [PATHS..]', 'Detach resources from a CloudFormation stack without deleting them', (yargs: Argv) => yargs)
    .command('refactor [STACKS..]', 'Moves resources between stacks or within the same stack', (yargs: Argv) =>
      yargs
        .option('additional-stack-name', {
          type: 'array',
          requiresArg: true,
          desc: 'Names of deployed stacks to be considered for resource comparison.',
          nargs: 1,
        })
        .option('dry-run', {
          default: false,
          type: 'boolean',
          desc: 'Do not perform any changes, just show what would be done',
        })
        .option('override-file', {
          default: undefined,
          type: 'string',
          requiresArg: true,
          desc: 'A file that declares overrides to be applied to the list of mappings computed by the CLI.',
        })
        .option('revert', {
          default: false,
          type: 'boolean',
          desc: 'If specified, the command will revert the refactor operation. This is only valid if a mapping file was provided.',
        })
        .option('force', {
          default: false,
          type: 'boolean',
          desc: 'Whether to do the refactor without asking for confirmation',
        })
        .option('toolkit-stack-name', {
          default: undefined,
          type: 'string',
          requiresArg: true,
          desc: 'The name of the existing CDK toolkit stack (used to find the staging bucket for templates that are too large to be sent inline)',
        }),
    )
    .command('cli-telemetry', 'Enable or disable anonymous telemetry', (yargs: Argv) =>
      yargs
        .option('enable', {
          default: undefined,
          type: 'boolean',
          desc: 'Enable anonymous telemetry',
          conflicts: 'disable',
        })
        .option('disable', {
          default: undefined,
          type: 'boolean',
          desc: 'Disable anonymous telemetry',
          conflicts: 'enable',
        })
        .option('status', {
          default: undefined,
          type: 'boolean',
          desc: 'Report telemetry opt-in/out status',
          conflicts: ['enable', 'disable'],
        }),
    )
    .version(helpers.cliVersion())
    .demandCommand(1, '')
    .recommendCommands()
    .help()
    .alias('h', 'help')
    .epilogue(
      'If your app has a single stack, there is no need to specify the stack name\n\nIf one of cdk.json or ~/.cdk.json exists, options specified there will be used as defaults. Settings in cdk.json take precedence.',
    )
    .parse(args);
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const yargs = require('yargs');
