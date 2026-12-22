/** p is 0-100; linearly interpolated between the closest ranks */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    throw new Error('Cannot compute statistics of no values');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

export function median(values: number[]): number {
  return percentile(values, 50);
}

/** (p90 - p10) / median, as a fraction */
export function spread(values: number[]): number {
  return (percentile(values, 90) - percentile(values, 10)) / median(values);
}

export function deltaPct(base: number, head: number): number {
  return ((head - base) / base) * 100;
}

/** Least-squares; undefined without two different x values */
export function slope(points: Array<readonly [x: number, y: number]>): number | undefined {
  if (new Set(points.map(([x]) => x)).size < 2) {
    return undefined;
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  const mx = mean(points.map(([x]) => x));
  const my = mean(points.map(([, y]) => y));
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  return sxy / sxx;
}
