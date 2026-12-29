import { describe } from 'node:test'

// The standalone release runs this entry with only YAML installed. Each case
// uses a private home, so independent CLI processes can run concurrently.
describe('Standalone Unidock', { concurrency: 3 }, async () => {
  await import('../test-support/cli-mcp.js')
  await import('../test-support/cli-setup.js')
  await import('../test-support/cli-package.js')
  await import('../test-support/cli-ssh.js')
})
