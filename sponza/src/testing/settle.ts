// For tests that run one long synchronous computation (tens of seconds on Intel's files).
//
// A vitest worker tells the runner about each test as it starts (an RPC with a fixed 60 s timeout,
// vitest 3.2). If the test then blocks the event loop for longer than that, the timer fires before
// the runner's answer can be read, and vitest reports "[vitest-worker]: Timeout calling
// onTaskUpdate" and exits non-zero although every test passed. Under load, the 39 s instance search
// on Intel's base file crossed 60 s. Waiting here first lets that call finish before the block.

/** Lets pending runner calls complete: a short timer (the runner batches updates every 100 ms), then one event-loop turn. */
export async function settleRunner(ms = 1000): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
  await new Promise((resolve) => setImmediate(resolve))
}
