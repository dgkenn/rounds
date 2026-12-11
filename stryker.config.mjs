// Mutation testing (StrykerJS, dev only; `npm run mutation`). It breaks the money arithmetic one small change at a time
// and reruns the tests that guard it; a mutant that no test catches is a check we are missing (AGENTS.md: test the
// financial invariants). Slow, so it covers the pure money code only and is run by hand, not in `npm test`.
export default {
  testRunner: 'tap',
  tap: {
    testFiles: ['test/domain.test.mjs', 'test/comps.test.mjs', 'test/payments-break.test.mjs', 'test/tabs.test.mjs', 'test/square-connect.test.mjs', 'test/closeout.test.mjs'],
  },
  plugins: ['@stryker-mutator/tap-runner'],
  coverageAnalysis: 'off',
  // The money tests need only src/ and test/: leave the app projects, docs and media out of Stryker's copy.
  ignorePatterns: ['ios-app', 'docs', 'demo/dist', 'test-results', 'scripts/demo-video', '.claude'],
  disableTypeChecks: false,
  mutate: [
    'src/money.mjs',
    // roundsShare, then compShares, compFor, priceCheckout and paymentPostings.
    'src/domain.mjs:58-61',
    'src/domain.mjs:254-296',
  ],
  concurrency: 2,
  timeoutMS: 60_000,
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: 'test-results/mutation/mutation.json' },
  tempDirName: '.stryker-tmp',
  cleanTempDir: 'always',
};
