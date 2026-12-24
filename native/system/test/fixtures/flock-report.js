/** A separate process checks that the Linux libc probe excludes report network data. */
import assert from 'node:assert/strict';
import { closeSync, openSync } from 'node:fs';

const file = process.argv[2];
assert.equal(process.platform, 'linux');
assert.equal(typeof process.report.excludeNetwork, 'boolean');
const getReport = process.report.getReport;
const originalExcludeNetwork = process.report.excludeNetwork;
const { tryLockExclusive } = await import('../../packages/entry/lib/flock.js');
let observedExcludeNetwork;
process.report.excludeNetwork = false;
process.report.getReport = function reportWithoutNetworkFlag(...args) {
  observedExcludeNetwork = process.report.excludeNetwork;
  return getReport.apply(this, args);
};
const fd = openSync(file, 'a+');
try {
  await tryLockExclusive(fd);
  assert.equal(observedExcludeNetwork, true);
  assert.equal(process.report.excludeNetwork, false);
} finally {
  closeSync(fd);
  process.report.getReport = getReport;
  process.report.excludeNetwork = originalExcludeNetwork;
}
await new Promise((resolve, reject) => {
  process.send({ type: 'ready' }, (error) => error ? reject(error) : resolve());
});
process.disconnect();
