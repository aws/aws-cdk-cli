/**
 * Calculate differences of immutable elements
 */
export class DiffableCollection<T extends Eq<T>> {
  public readonly additions: T[] = [];
  public readonly removals: T[] = [];

  private readonly oldElements: T[] = [];
  private readonly newElements: T[] = [];
  private readonly sources = new Map<T, string>();

  public addOld(...elements: T[]) {
    this.oldElements.push(...elements);
  }

  public addNew(...elements: T[]) {
    this.newElements.push(...elements);
  }

  /**
   * Add old elements that are defined by the resource with the given logical ID
   */
  public addOldFrom(logicalId: string, ...elements: T[]) {
    elements.forEach(e => this.sources.set(e, logicalId));
    this.addOld(...elements);
  }

  /**
   * Add new elements that are defined by the resource with the given logical ID
   */
  public addNewFrom(logicalId: string, ...elements: T[]) {
    elements.forEach(e => this.sources.set(e, logicalId));
    this.addNew(...elements);
  }

  /**
   * The logical ID of the resource that defines an element, if known
   */
  public sourceOf(element: T): string | undefined {
    return this.sources.get(element);
  }

  public calculateDiff() {
    this.additions.push(...difference(this.newElements, this.oldElements));
    this.removals.push(...difference(this.oldElements, this.newElements));
  }

  public get hasChanges() {
    return this.additions.length + this.removals.length > 0;
  }

  public get hasAdditions() {
    return this.additions.length > 0;
  }

  public get hasRemovals() {
    return this.removals.length > 0;
  }
}

/**
 * Things that can be compared to themselves (by value)
 */
interface Eq<T> {
  equal(other: T): boolean;
}

/**
 * Whether a collection contains some element (by value)
 */
function contains<T extends Eq<T>>(element: T, xs: T[]): boolean {
  return xs.some(x => x.equal(element));
}

/**
 * Return collection except for elements
 */
function difference<T extends Eq<T>>(collection: T[], elements: T[]): T[] {
  return collection.filter(x => !contains(x, elements));
}
