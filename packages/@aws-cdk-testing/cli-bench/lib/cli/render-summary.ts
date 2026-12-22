import { renderSummary } from '../report/markdown';
import { readResults } from '../results';

/** Usage: render-summary <results.json>; prints the markdown summary */
async function main() {
  process.stdout.write(renderSummary(readResults(process.argv[2])));
}

main().catch(e => {
  process.stderr.write(`${e?.stack ?? e}\n`);
  process.exitCode = 1;
});
