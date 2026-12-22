/** The app whose stack count and pattern come from context, and whose sizes the nightly growth is measured across */
export const GENERATED_APP = 'generated';

/** The generated app's context: its stack count, and its pattern (`default` when not given) */
export function generatedContext(stacks: number, pattern?: string): Record<string, string> {
  return { stacks: `${stacks}`, ...pattern ? { pattern } : {} };
}

/** A generated app context of the default pattern: the stack count and no other key */
export function isDefaultGeneratedContext(context: { [name: string]: string }): boolean {
  const { stacks: _stacks, pattern = 'default', ...rest } = context;
  return pattern === 'default' && Object.keys(rest).length === 0;
}
