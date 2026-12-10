// Test-only preload (node --import): moves this process's Date.now() forward by ROUNDS_TEST_CLOCK_OFFSET_MS.
// The crash tests use it to restart the real server "a minute later", after the dead process's 60-second payment lease
// has run out, without waiting a real minute. Nothing in src/ reads this variable.
const offset = Number(process.env.ROUNDS_TEST_CLOCK_OFFSET_MS ?? 0);
if (Number.isSafeInteger(offset) && offset > 0) {
  const realNow = Date.now;
  Date.now = () => realNow() + offset;
}
