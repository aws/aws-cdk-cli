import * as yaml from 'yaml';

/**
 * Serializes the given data structure into valid YAML.
 *
 * @param obj - the data structure to serialize
 * @returns a string containing the YAML representation of {@param obj}
 */
export function serialize(obj: any): string {
  return yaml.stringify(obj, {
    schema: 'yaml-1.1',
    lineWidth: 0,
  });
}

/**
 * Deserialize the YAML into the appropriate data structure.
 *
 * @param str - the string containing YAML
 * @returns the data structure the YAML represents
 *   (most often in case of CloudFormation, an object)
 */
export function deserialize(str: string): any {
  try {
    return parseYamlStrWithCfnTags(str);
  } catch (e) {
    try {
      return parseYamlStrWithCfnTags(indentQuotedStrings(str));
    } catch {
      // Indentation is not the problem, report the original error
      throw e;
    }
  }
}

/**
 * Creates the tags for a CloudFormation short-form intrinsic (e.g. `!Sub`).
 *
 * In yaml v2 a tag only applies to one node type, so we need three tags per
 * intrinsic: one each for scalars (`!Ref X`), sequences (`!Join [...]`)
 * and maps (`!Transform {...}`).
 *
 * The tag value has already been parsed by the time `resolve` is called
 * (including any nested short-form tags), so we only need to wrap it in
 * the long-form `{ "Fn::Xyz": value }` object.
 */
function makeTagsForCfnIntrinsic(intrinsicName: string, addFnPrefix: boolean): yaml.Tags {
  const tag = `!${intrinsicName}`;
  const key = addFnPrefix ? `Fn::${intrinsicName}` : intrinsicName;

  // For collections, keep the parsed node as the map value so it is converted
  // to JS (incl. nested tags and aliases) together with the rest of the document
  const wrap = (value: yaml.Node) => {
    const map = new yaml.YAMLMap();
    map.items.push(new yaml.Pair(new yaml.Scalar(key), value));
    return map;
  };

  return [
    {
      tag,
      // Scalar tags must return a plain value; yaml wraps it in a Scalar node itself
      resolve: (value: string) => ({ [key]: value }),
    } satisfies yaml.ScalarTag,
    {
      tag,
      collection: 'seq',
      resolve: (value) => wrap(value as yaml.YAMLSeq),
    } satisfies yaml.CollectionTag,
    {
      tag,
      collection: 'map',
      resolve: (value) => wrap(value as yaml.YAMLMap),
    } satisfies yaml.CollectionTag,
  ];
}

const shortForms: yaml.Tags = [
  'Base64', 'Cidr', 'FindInMap', 'GetAZs', 'ImportValue', 'Join', 'Sub',
  'Select', 'Split', 'Transform', 'And', 'Equals', 'If', 'Not', 'Or', 'GetAtt',
].flatMap(name => makeTagsForCfnIntrinsic(name, true)).concat(
  makeTagsForCfnIntrinsic('Ref', false),
  makeTagsForCfnIntrinsic('Condition', false),
);

function parseYamlStrWithCfnTags(text: string): any {
  return yaml.parse(text, {
    customTags: shortForms,
    schema: 'core',
    // revert a new v2 default
    maxAliasCount: -1,
    // CloudFormation accepts duplicate keys in both JSON and YAML templates and uses the last value.
    // Verified by deploying templates with duplicate keys to CFN. So we do the same.
    uniqueKeys: false,
  });
}

/**
 * Tokens that the lexer adds to mark its state, they are not part of the source text
 */
const LEXER_MARKERS: string[] = [yaml.CST.DOCUMENT, yaml.CST.FLOW_END, yaml.CST.SCALAR];

/**
 * Indents the continuation lines of multi-line quoted strings as far as their opening quote.
 *
 * YAML requires these lines to be indented further than the parent of the string, and `yaml`
 * rejects them otherwise. CloudFormation is less strict and only looks for the closing quote.
 * Leading whitespace on a continuation line is not part of the string, so adding more of it
 * does not change the value.
 */
function indentQuotedStrings(text: string): string {
  const lexer = new yaml.Lexer();
  const lines = text.split(/(?<=\n)/);

  // Lines to pass to the lexer next
  let input = '';
  // Text that the lexer has not returned as a token yet
  let pending = '';
  // The opening quote while we are inside of a quoted string, and the whitespace to add to its lines
  let quote: string | undefined;
  let indent = '';

  for (let i = 0; i < lines.length; i++) {
    if (quote) {
      lines[i] = indent + lines[i];
    }
    input += lines[i];
    if (quote && !lines[i].includes(quote)) {
      // The string does not end on this line
      continue;
    }

    pending += input;
    for (const token of lexer.lex(input, true)) {
      if (!LEXER_MARKERS.includes(token)) {
        pending = pending.slice(token.length);
      }
    }
    input = '';

    // The lexer holds back a quoted string until it has seen its closing quote
    quote = /^['"]/.exec(pending)?.[0];
    if (quote && pending.length <= lines[i].length) {
      // The string starts on this line
      indent = ' '.repeat(lines[i].length - pending.length);
    }
  }

  return lines.join('');
}
