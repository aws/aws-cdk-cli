import * as fs from 'fs';
import { integTest, withTemporaryDirectory, ShellHelper, withPackages } from '../../lib';

['app', 'sample-app'].forEach(template => {
  integTest(`init go ${template}`, withTemporaryDirectory(withPackages(async (context) => {
    const isCanary = !!process.env.IS_CANARY;
    context.library.assertJsiiPackagesAvailable();

    const shell = ShellHelper.fromContext(context);
    await context.cli.makeCliAvailable();

    await shell.shell(['go', 'version']);
    await shell.shell(['cdk', 'init', '--lib-version', context.library.requestedVersion(), '-l', 'go', template]);

    // Canaries will use the generated go.mod as is
    // For pipeline tests we replace the source with the locally build one
    if (!isCanary) {
      const dir = process.env.CODEBUILD_SRC_DIR ?? process.env.GITHUB_WORKSPACE;
      if (!dir) {
        // Not in the pipeline: keep the published aws-cdk-go that `cdk init` put in go.mod
        context.log(`no local Go build found; testing against the published aws-cdk-go v${context.library.requestedVersion()}\n`);
      } else {
        const localGo = `${dir}/go/awscdk`;
        // A missing build in CI is a pipeline misconfiguration: fail rather than silently test the published version
        if (!fs.existsSync(localGo)) {
          throw new Error(`CI checkout ${dir} has no Go build at ${localGo}; build it, or set IS_CANARY=1 to test the published aws-cdk-go`);
        }
        await shell.shell(['go', 'mod', 'edit', '-replace', `github.com/aws/aws-cdk-go/awscdk/v2=${localGo}`]);
        await shell.shell(['go', 'mod', 'tidy']);
      }
    }

    await shell.shell(['go', 'test']);
    await shell.shell(['cdk', 'synth']);
  })), 240_000);
});
