// -------------------------------------------------------------------------------------------
// GENERATED FROM packages/aws-cdk/lib/cli/cli-config.ts.
// Do not edit by hand; all changes will be overwritten at build time from the config file.
// -------------------------------------------------------------------------------------------
/* eslint-disable @stylistic/max-len, @typescript-eslint/consistent-type-imports */
import { Command } from './user-configuration';
import { GlobalOptions, UserInput } from './user-input';

// @ts-ignore TS6133
export function convertYargsToUserInput(args: any): UserInput {
  const globalOptions: GlobalOptions = {
    app: args.app,
    build: args.build,
    context: args.context,
    plugin: args.plugin,
    trace: args.trace,
    strict: args.strict,
    lookups: args.lookups,
    ignoreErrors: args.ignoreErrors,
    verbose: args.verbose,
    debug: args.debug,
    debugApp: args.debugApp,
    debugCli: args.debugCli,
    profile: args.profile,
    region: args.region,
    proxy: args.proxy,
    caBundlePath: args.caBundlePath,
    ec2creds: args.ec2creds,
    versionReporting: args.versionReporting,
    pathMetadata: args.pathMetadata,
    assetMetadata: args.assetMetadata,
    roleArn: args.roleArn,
    staging: args.staging,
    output: args.output,
    notices: args.notices,
    noColor: args.noColor,
    color: args.color,
    ci: args.ci,
    unstable: args.unstable,
    telemetryFile: args.telemetryFile,
    yes: args.yes,
  };
  let commandOptions;
  switch (args._[0] as Command) {
    case 'list':
    case 'ls':
      commandOptions = {
        long: args.long,
        showDependencies: args.showDependencies,
        json: args.json,
        STACKS: args.STACKS,
      };
      break;

    case 'synth':
    case 'synthesize':
      commandOptions = {
        exclusively: args.exclusively,
        validation: args.validation,
        quiet: args.quiet,
        json: args.json,
        watch: args.watch,
        STACKS: args.STACKS,
      };
      break;

    case 'bootstrap':
      commandOptions = {
        bootstrapBucketName: args.bootstrapBucketName,
        bootstrapKmsKeyId: args.bootstrapKmsKeyId,
        examplePermissionsBoundary: args.examplePermissionsBoundary,
        customPermissionsBoundary: args.customPermissionsBoundary,
        applyPermissionsBoundaryToAllRoles: args.applyPermissionsBoundaryToAllRoles,
        bootstrapCustomerKey: args.bootstrapCustomerKey,
        qualifier: args.qualifier,
        publicAccessBlockConfiguration: args.publicAccessBlockConfiguration,
        denyExternalId: args.denyExternalId,
        tags: args.tags,
        execute: args.execute,
        trust: args.trust,
        trustForLookup: args.trustForLookup,
        untrust: args.untrust,
        cloudformationExecutionPolicies: args.cloudformationExecutionPolicies,
        force: args.force,
        terminationProtection: args.terminationProtection,
        showTemplate: args.showTemplate,
        json: args.json,
        toolkitStackName: args.toolkitStackName,
        template: args.template,
        previousParameters: args.previousParameters,
        importExistingResources: args.importExistingResources,
        express: args.express,
        destroy: args.destroy,
        ENVIRONMENTS: args.ENVIRONMENTS,
      };
      break;

    case 'gc':
      commandOptions = {
        action: args.action,
        type: args.type,
        rollbackBufferDays: args.rollbackBufferDays,
        createdBufferDays: args.createdBufferDays,
        confirm: args.confirm,
        toolkitStackName: args.toolkitStackName,
        bootstrapStackName: args.bootstrapStackName,
        ENVIRONMENTS: args.ENVIRONMENTS,
      };
      break;

    case 'flags':
      commandOptions = {
        value: args.value,
        set: args.set,
        all: args.all,
        unconfigured: args.unconfigured,
        recommended: args.recommended,
        default: args.default,
        interactive: args.interactive,
        safe: args.safe,
        concurrency: args.concurrency,
        FLAGNAME: args.FLAGNAME,
      };
      break;

    case 'deploy':
      commandOptions = {
        all: args.all,
        buildExclude: args.buildExclude,
        exclusively: args.exclusively,
        requireApproval: args.requireApproval,
        allowChange: args.allowChange,
        notificationArns: args.notificationArns,
        rollbackTriggerAlarmArns: args.rollbackTriggerAlarmArns,
        monitoringTimeMinutes: args.monitoringTimeMinutes,
        tags: args.tags,
        execute: args.execute,
        changeSetName: args.changeSetName,
        method: args.method,
        importExistingResources: args.importExistingResources,
        force: args.force,
        parameters: args.parameters,
        outputsFile: args.outputsFile,
        previousParameters: args.previousParameters,
        toolkitStackName: args.toolkitStackName,
        progress: args.progress,
        rollback: args.rollback,
        hotswap: args.hotswap,
        hotswapFallback: args.hotswapFallback,
        hotswapEcsMinimumHealthyPercent: args.hotswapEcsMinimumHealthyPercent,
        hotswapEcsMaximumHealthyPercent: args.hotswapEcsMaximumHealthyPercent,
        hotswapEcsStabilizationTimeoutSeconds: args.hotswapEcsStabilizationTimeoutSeconds,
        watch: args.watch,
        logs: args.logs,
        concurrency: args.concurrency,
        assetParallelism: args.assetParallelism,
        assetBuildConcurrency: args.assetBuildConcurrency,
        assetPrebuild: args.assetPrebuild,
        ignoreNoStacks: args.ignoreNoStacks,
        revertDrift: args.revertDrift,
        express: args.express,
        STACKS: args.STACKS,
      };
      break;

    case 'validate':
      commandOptions = {
        online: args.online,
        onlineWarnings: args.onlineWarnings,
        watch: args.watch,
        STACKS: args.STACKS,
      };
      break;

    case 'diagnose':
      commandOptions = {
        toolkitStackName: args.toolkitStackName,
        concurrency: args.concurrency,
        STACKS: args.STACKS,
      };
      break;

    case 'rollback':
      commandOptions = {
        all: args.all,
        toolkitStackName: args.toolkitStackName,
        force: args.force,
        validateBootstrapVersion: args.validateBootstrapVersion,
        orphan: args.orphan,
        STACKS: args.STACKS,
      };
      break;

    case 'publish-assets':
      commandOptions = {
        all: args.all,
        exclusively: args.exclusively,
        force: args.force,
        concurrency: args.concurrency,
        STACKS: args.STACKS,
      };
      break;

    case 'import':
      commandOptions = {
        execute: args.execute,
        changeSetName: args.changeSetName,
        notificationArns: args.notificationArns,
        toolkitStackName: args.toolkitStackName,
        rollback: args.rollback,
        force: args.force,
        recordResourceMapping: args.recordResourceMapping,
        resourceMapping: args.resourceMapping,
        resourceMappingInline: args.resourceMappingInline,
        STACK: args.STACK,
      };
      break;

    case 'watch':
      commandOptions = {
        outputsFile: args.outputsFile,
        buildExclude: args.buildExclude,
        exclusively: args.exclusively,
        changeSetName: args.changeSetName,
        force: args.force,
        toolkitStackName: args.toolkitStackName,
        progress: args.progress,
        rollback: args.rollback,
        hotswap: args.hotswap,
        hotswapFallback: args.hotswapFallback,
        hotswapEcsMinimumHealthyPercent: args.hotswapEcsMinimumHealthyPercent,
        hotswapEcsMaximumHealthyPercent: args.hotswapEcsMaximumHealthyPercent,
        hotswapEcsStabilizationTimeoutSeconds: args.hotswapEcsStabilizationTimeoutSeconds,
        logs: args.logs,
        concurrency: args.concurrency,
        STACKS: args.STACKS,
      };
      break;

    case 'destroy':
      commandOptions = {
        all: args.all,
        exclusively: args.exclusively,
        force: args.force,
        concurrency: args.concurrency,
        express: args.express,
        STACKS: args.STACKS,
      };
      break;

    case 'diff':
      commandOptions = {
        parameters: args.parameters,
        exclusively: args.exclusively,
        contextLines: args.contextLines,
        template: args.template,
        strict: args.strict,
        securityOnly: args.securityOnly,
        fail: args.fail,
        failOn: args.failOn,
        allowChange: args.allowChange,
        processed: args.processed,
        quiet: args.quiet,
        changeSet: args.changeSet,
        changeSetName: args.changeSetName,
        method: args.method,
        importExistingResources: args.importExistingResources,
        includeMoves: args.includeMoves,
        STACKS: args.STACKS,
      };
      break;

    case 'drift':
      commandOptions = {
        fail: args.fail,
        STACKS: args.STACKS,
      };
      break;

    case 'metadata':
      commandOptions = {
        json: args.json,
        STACK: args.STACK,
      };
      break;

    case 'acknowledge':
    case 'ack':
      commandOptions = {
        ID: args.ID,
      };
      break;

    case 'notices':
      commandOptions = {
        unacknowledged: args.unacknowledged,
      };
      break;

    case 'init':
      commandOptions = {
        language: args.language,
        list: args.list,
        generateOnly: args.generateOnly,
        libVersion: args.libVersion,
        fromPath: args.fromPath,
        templatePath: args.templatePath,
        packageManager: args.packageManager,
        projectName: args.projectName,
        TEMPLATE: args.TEMPLATE,
      };
      break;

    case 'migrate':
      commandOptions = {
        stackName: args.stackName,
        language: args.language,
        account: args.account,
        region: args.region,
        fromPath: args.fromPath,
        fromStack: args.fromStack,
        outputPath: args.outputPath,
        fromScan: args.fromScan,
        filter: args.filter,
        compress: args.compress,
      };
      break;

    case 'context':
      commandOptions = {
        reset: args.reset,
        force: args.force,
        clear: args.clear,
        json: args.json,
      };
      break;

    case 'docs':
    case 'doc':
      commandOptions = {
        browser: args.browser,
      };
      break;

    case 'doctor':
      commandOptions = {};
      break;

    case 'explore':
      commandOptions = {
        port: args.port,
      };
      break;

    case 'lsp':
      commandOptions = {
        features: args.features,
      };
      break;

    case 'orphan':
      commandOptions = {
        PATHS: args.PATHS,
      };
      break;

    case 'refactor':
      commandOptions = {
        additionalStackName: args.additionalStackName,
        dryRun: args.dryRun,
        overrideFile: args.overrideFile,
        revert: args.revert,
        force: args.force,
        toolkitStackName: args.toolkitStackName,
        STACKS: args.STACKS,
      };
      break;

    case 'cli-telemetry':
      commandOptions = {
        enable: args.enable,
        disable: args.disable,
        status: args.status,
      };
      break;
  }
  const userInput: UserInput = {
    command: args._[0],
    globalOptions,
    [args._[0]]: commandOptions,
  };

  return userInput;
}

// @ts-ignore TS6133
export function convertConfigToUserInput(config: any): UserInput {
  const globalOptions: GlobalOptions = {
    app: config.app,
    build: config.build,
    context: config.context,
    plugin: config.plugin,
    trace: config.trace,
    strict: config.strict,
    lookups: config.lookups,
    ignoreErrors: config.ignoreErrors,
    verbose: config.verbose,
    debug: config.debug,
    debugApp: config.debugApp,
    debugCli: config.debugCli,
    profile: config.profile,
    region: config.region,
    proxy: config.proxy,
    caBundlePath: config.caBundlePath,
    ec2creds: config.ec2creds,
    versionReporting: config.versionReporting,
    pathMetadata: config.pathMetadata,
    assetMetadata: config.assetMetadata,
    roleArn: config.roleArn,
    staging: config.staging,
    output: config.output,
    notices: config.notices,
    noColor: config.noColor,
    color: config.color,
    ci: config.ci,
    unstable: config.unstable,
    telemetryFile: config.telemetryFile,
    yes: config.yes,
  };
  const listOptions = {
    long: config.list?.long,
    showDependencies: config.list?.showDependencies,
    json: config.list?.json,
  };
  const synthOptions = {
    exclusively: config.synth?.exclusively,
    validation: config.synth?.validation,
    quiet: config.synth?.quiet,
    json: config.synth?.json,
    watch: config.synth?.watch,
  };
  const bootstrapOptions = {
    bootstrapBucketName: config.bootstrap?.bootstrapBucketName,
    bootstrapKmsKeyId: config.bootstrap?.bootstrapKmsKeyId,
    examplePermissionsBoundary: config.bootstrap?.examplePermissionsBoundary,
    customPermissionsBoundary: config.bootstrap?.customPermissionsBoundary,
    applyPermissionsBoundaryToAllRoles: config.bootstrap?.applyPermissionsBoundaryToAllRoles,
    bootstrapCustomerKey: config.bootstrap?.bootstrapCustomerKey,
    qualifier: config.bootstrap?.qualifier,
    publicAccessBlockConfiguration: config.bootstrap?.publicAccessBlockConfiguration,
    denyExternalId: config.bootstrap?.denyExternalId,
    tags: config.bootstrap?.tags,
    execute: config.bootstrap?.execute,
    trust: config.bootstrap?.trust,
    trustForLookup: config.bootstrap?.trustForLookup,
    untrust: config.bootstrap?.untrust,
    cloudformationExecutionPolicies: config.bootstrap?.cloudformationExecutionPolicies,
    force: config.bootstrap?.force,
    terminationProtection: config.bootstrap?.terminationProtection,
    showTemplate: config.bootstrap?.showTemplate,
    json: config.bootstrap?.json,
    toolkitStackName: config.bootstrap?.toolkitStackName,
    template: config.bootstrap?.template,
    previousParameters: config.bootstrap?.previousParameters,
    importExistingResources: config.bootstrap?.importExistingResources,
    express: config.bootstrap?.express,
    destroy: config.bootstrap?.destroy,
  };
  const gcOptions = {
    action: config.gc?.action,
    type: config.gc?.type,
    rollbackBufferDays: config.gc?.rollbackBufferDays,
    createdBufferDays: config.gc?.createdBufferDays,
    confirm: config.gc?.confirm,
    toolkitStackName: config.gc?.toolkitStackName,
    bootstrapStackName: config.gc?.bootstrapStackName,
  };
  const flagsOptions = {
    value: config.flags?.value,
    set: config.flags?.set,
    all: config.flags?.all,
    unconfigured: config.flags?.unconfigured,
    recommended: config.flags?.recommended,
    default: config.flags?.default,
    interactive: config.flags?.interactive,
    safe: config.flags?.safe,
    concurrency: config.flags?.concurrency,
  };
  const deployOptions = {
    all: config.deploy?.all,
    buildExclude: config.deploy?.buildExclude,
    exclusively: config.deploy?.exclusively,
    requireApproval: config.deploy?.requireApproval,
    allowChange: config.deploy?.allowChange,
    notificationArns: config.deploy?.notificationArns,
    rollbackTriggerAlarmArns: config.deploy?.rollbackTriggerAlarmArns,
    monitoringTimeMinutes: config.deploy?.monitoringTimeMinutes,
    tags: config.deploy?.tags,
    execute: config.deploy?.execute,
    changeSetName: config.deploy?.changeSetName,
    method: config.deploy?.method,
    importExistingResources: config.deploy?.importExistingResources,
    force: config.deploy?.force,
    parameters: config.deploy?.parameters,
    outputsFile: config.deploy?.outputsFile,
    previousParameters: config.deploy?.previousParameters,
    toolkitStackName: config.deploy?.toolkitStackName,
    progress: config.deploy?.progress,
    rollback: config.deploy?.rollback,
    hotswap: config.deploy?.hotswap,
    hotswapFallback: config.deploy?.hotswapFallback,
    hotswapEcsMinimumHealthyPercent: config.deploy?.hotswapEcsMinimumHealthyPercent,
    hotswapEcsMaximumHealthyPercent: config.deploy?.hotswapEcsMaximumHealthyPercent,
    hotswapEcsStabilizationTimeoutSeconds: config.deploy?.hotswapEcsStabilizationTimeoutSeconds,
    watch: config.deploy?.watch,
    logs: config.deploy?.logs,
    concurrency: config.deploy?.concurrency,
    assetParallelism: config.deploy?.assetParallelism,
    assetBuildConcurrency: config.deploy?.assetBuildConcurrency,
    assetPrebuild: config.deploy?.assetPrebuild,
    ignoreNoStacks: config.deploy?.ignoreNoStacks,
    revertDrift: config.deploy?.revertDrift,
    express: config.deploy?.express,
  };
  const validateOptions = {
    online: config.validate?.online,
    onlineWarnings: config.validate?.onlineWarnings,
    watch: config.validate?.watch,
  };
  const diagnoseOptions = {
    toolkitStackName: config.diagnose?.toolkitStackName,
    concurrency: config.diagnose?.concurrency,
  };
  const rollbackOptions = {
    all: config.rollback?.all,
    toolkitStackName: config.rollback?.toolkitStackName,
    force: config.rollback?.force,
    validateBootstrapVersion: config.rollback?.validateBootstrapVersion,
    orphan: config.rollback?.orphan,
  };
  const publishAssetsOptions = {
    all: config.publishAssets?.all,
    exclusively: config.publishAssets?.exclusively,
    force: config.publishAssets?.force,
    concurrency: config.publishAssets?.concurrency,
  };
  const importOptions = {
    execute: config.import?.execute,
    changeSetName: config.import?.changeSetName,
    notificationArns: config.import?.notificationArns,
    toolkitStackName: config.import?.toolkitStackName,
    rollback: config.import?.rollback,
    force: config.import?.force,
    recordResourceMapping: config.import?.recordResourceMapping,
    resourceMapping: config.import?.resourceMapping,
    resourceMappingInline: config.import?.resourceMappingInline,
  };
  const watchOptions = {
    outputsFile: config.watch?.outputsFile,
    buildExclude: config.watch?.buildExclude,
    exclusively: config.watch?.exclusively,
    changeSetName: config.watch?.changeSetName,
    force: config.watch?.force,
    toolkitStackName: config.watch?.toolkitStackName,
    progress: config.watch?.progress,
    rollback: config.watch?.rollback,
    hotswap: config.watch?.hotswap,
    hotswapFallback: config.watch?.hotswapFallback,
    hotswapEcsMinimumHealthyPercent: config.watch?.hotswapEcsMinimumHealthyPercent,
    hotswapEcsMaximumHealthyPercent: config.watch?.hotswapEcsMaximumHealthyPercent,
    hotswapEcsStabilizationTimeoutSeconds: config.watch?.hotswapEcsStabilizationTimeoutSeconds,
    logs: config.watch?.logs,
    concurrency: config.watch?.concurrency,
  };
  const destroyOptions = {
    all: config.destroy?.all,
    exclusively: config.destroy?.exclusively,
    force: config.destroy?.force,
    concurrency: config.destroy?.concurrency,
    express: config.destroy?.express,
  };
  const diffOptions = {
    parameters: config.diff?.parameters,
    exclusively: config.diff?.exclusively,
    contextLines: config.diff?.contextLines,
    template: config.diff?.template,
    strict: config.diff?.strict,
    securityOnly: config.diff?.securityOnly,
    fail: config.diff?.fail,
    failOn: config.diff?.failOn,
    allowChange: config.diff?.allowChange,
    processed: config.diff?.processed,
    quiet: config.diff?.quiet,
    changeSet: config.diff?.changeSet,
    changeSetName: config.diff?.changeSetName,
    method: config.diff?.method,
    importExistingResources: config.diff?.importExistingResources,
    includeMoves: config.diff?.includeMoves,
  };
  const driftOptions = {
    fail: config.drift?.fail,
  };
  const metadataOptions = {
    json: config.metadata?.json,
  };
  const acknowledgeOptions = {};
  const noticesOptions = {
    unacknowledged: config.notices?.unacknowledged,
  };
  const initOptions = {
    language: config.init?.language,
    list: config.init?.list,
    generateOnly: config.init?.generateOnly,
    libVersion: config.init?.libVersion,
    fromPath: config.init?.fromPath,
    templatePath: config.init?.templatePath,
    packageManager: config.init?.packageManager,
    projectName: config.init?.projectName,
  };
  const migrateOptions = {
    stackName: config.migrate?.stackName,
    language: config.migrate?.language,
    account: config.migrate?.account,
    region: config.migrate?.region,
    fromPath: config.migrate?.fromPath,
    fromStack: config.migrate?.fromStack,
    outputPath: config.migrate?.outputPath,
    fromScan: config.migrate?.fromScan,
    filter: config.migrate?.filter,
    compress: config.migrate?.compress,
  };
  const contextOptions = {
    reset: config.context?.reset,
    force: config.context?.force,
    clear: config.context?.clear,
    json: config.context?.json,
  };
  const docsOptions = {
    browser: config.docs?.browser,
  };
  const doctorOptions = {};
  const exploreOptions = {
    port: config.explore?.port,
  };
  const lspOptions = {
    features: config.lsp?.features,
  };
  const orphanOptions = {};
  const refactorOptions = {
    additionalStackName: config.refactor?.additionalStackName,
    dryRun: config.refactor?.dryRun,
    overrideFile: config.refactor?.overrideFile,
    revert: config.refactor?.revert,
    force: config.refactor?.force,
    toolkitStackName: config.refactor?.toolkitStackName,
  };
  const cliTelemetryOptions = {
    enable: config.cliTelemetry?.enable,
    disable: config.cliTelemetry?.disable,
    status: config.cliTelemetry?.status,
  };
  const userInput: UserInput = {
    globalOptions,
    list: listOptions,
    synth: synthOptions,
    bootstrap: bootstrapOptions,
    gc: gcOptions,
    flags: flagsOptions,
    deploy: deployOptions,
    validate: validateOptions,
    diagnose: diagnoseOptions,
    rollback: rollbackOptions,
    publishAssets: publishAssetsOptions,
    import: importOptions,
    watch: watchOptions,
    destroy: destroyOptions,
    diff: diffOptions,
    drift: driftOptions,
    metadata: metadataOptions,
    acknowledge: acknowledgeOptions,
    notices: noticesOptions,
    init: initOptions,
    migrate: migrateOptions,
    context: contextOptions,
    docs: docsOptions,
    doctor: doctorOptions,
    explore: exploreOptions,
    lsp: lspOptions,
    orphan: orphanOptions,
    refactor: refactorOptions,
    cliTelemetry: cliTelemetryOptions,
  };

  return userInput;
}
