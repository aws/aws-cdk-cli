import { deltaPct, median, percentile, slope, spread } from '../lib/stats';

test('median of odd and even length arrays, order independent', () => {
  expect(median([5, 1, 3])).toEqual(3);
  expect(median([4, 1, 3, 2])).toEqual(2.5);
});

test('percentile interpolates between the closest ranks', () => {
  expect(percentile([10, 20, 30, 40, 50], 10)).toBeCloseTo(14);
  expect(percentile([10, 20, 30, 40, 50], 90)).toBeCloseTo(46);
  expect(percentile([7], 90)).toEqual(7);
});

test('spread is (p90 - p10) / median', () => {
  expect(spread([10, 20, 30, 40, 50])).toBeCloseTo(32 / 30);
  expect(spread([100, 100, 100])).toEqual(0);
});

test('deltaPct is the change from base to head in percent', () => {
  expect(deltaPct(200, 230)).toBeCloseTo(15);
  expect(deltaPct(200, 190)).toBeCloseTo(-5);
});

test('statistics of no values are rejected', () => {
  expect(() => median([])).toThrow(/no values/);
});

test('slope is the least-squares fit of y over x', () => {
  // y = 2x + 1 with residuals +1, -2, +1 around it
  expect(slope([[0, 2], [1, 1], [2, 6]])).toBeCloseTo(2);
  expect(slope([[10, 5], [50, 5], [1000, 5]])).toEqual(0);
});

test('slope needs two different x values', () => {
  expect(slope([[10, 1], [10, 3]])).toBeUndefined();
  expect(slope([])).toBeUndefined();
});

test('median sorts numerically and ignores one outlier', () => {
  expect(median([980, 1020, 1000])).toEqual(1000);
  expect(median([700, 710, 720, 730, 5000])).toEqual(720);
});
