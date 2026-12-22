import * as fs from 'fs';
import * as path from 'path';
import * as tjs from 'typescript-json-schema';

/**
 * Writes results.schema.json from the ResultsFile type, so the type is the one source of the schema.
 *
 * Types are inlined (no `$ref`): jsonschema 1.5.0 fails on local refs on Node >= 24.20 ("Invalid URL").
 * Objects accept properties the schema does not know, so later versions can extend the file.
 */
const program = tjs.getProgramFromFiles([path.join(__dirname, '..', 'lib', 'results.ts')], {
  target: 'es2022',
  strictNullChecks: true,
  skipLibCheck: true,
});
const schema = tjs.generateSchema(program, 'ResultsFile', { required: true, ref: false, noExtraProps: false });
if (!schema) {
  throw new Error('Could not generate the results schema, see the TypeScript errors above');
}
fs.writeFileSync(path.join(__dirname, '..', 'schema', 'results.schema.json'), `${JSON.stringify(schema, undefined, 2)}\n`);
