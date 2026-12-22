const path = require('path');

/** @type {import('jest').Config} */
module.exports = {
  // Rooted at benchmarks/ so jest never crawls a node_modules directory
  rootDir: path.resolve(__dirname, '..', 'benchmarks'),
  testMatch: ['**/*.bench.js'],
  moduleFileExtensions: ['js'],

  testEnvironment: 'node',

  // One worker: setup in a parallel worker (copying apps, installing packages)
  // would compete for CPU with the command being measured.
  maxWorkers: 1,
  testTimeout: 30 * 60 * 1000,

  // Both of the following things are necessary to discover benchmark files when
  // this package is itself installed into `node_modules`.
  testPathIgnorePatterns: [],
  haste: {
    retainAllFiles: true,
  },
};
