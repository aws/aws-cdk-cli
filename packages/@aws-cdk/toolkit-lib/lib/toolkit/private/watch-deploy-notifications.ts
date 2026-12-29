import type { IoHelper } from '../../api/io/private';
import { IO } from '../../api/io/private';

export function watchDeployNotifications(ioHelper: IoHelper) {
  let consecutiveSkips = 0;
  return (stale: boolean) => {
    if (!stale) {
      consecutiveSkips = 0;
      return undefined;
    }

    consecutiveSkips++;
    if (consecutiveSkips === 3) {
      return Promise.resolve(ioHelper.notify(IO.CDK_TOOLKIT_W5317.msg(
        'Skipped three deployments in a row because files changed during synthesis. '
        + 'If synthesis or the build writes watched files, exclude them with watch.exclude or narrow watch.include.',
      )));
    }
    return Promise.resolve(ioHelper.notify(IO.CDK_TOOLKIT_I5316.msg(
      'Detected file changes during synthesis. Skipping deployment of the stale assembly.',
    )));
  };
}
