const { node: range } = require('../package.json').engines;
const [major, minor, patch] = process.versions.node.split('.').map(Number);
const [requiredMajor, requiredMinor, requiredPatch] = range
  .replace(/^\^/, '')
  .split('.')
  .map(Number);

if (
  major !== requiredMajor ||
  minor < requiredMinor ||
  (minor === requiredMinor && patch < requiredPatch)
) {
  console.error(
    `Unsupported Node.js ${process.versions.node}. Expected ${range}. Run nvm install from the repo root.`,
  );
  process.exit(1);
}

