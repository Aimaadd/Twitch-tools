const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;

function parseSemver(value) {
  const match = SEMVER_RE.exec(String(value || '').trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function computeNextReleaseVersion(pkgVersion, existingTags = []) {
  const base = parseSemver(pkgVersion) || { major: 1, minor: 0, patch: 0 };
  let highest = null;

  for (const tag of existingTags) {
    const parsed = parseSemver(tag);
    if (!parsed) continue;
    if (!highest || compareSemver(parsed, highest) > 0) {
      highest = parsed;
    }
  }

  if (!highest || compareSemver(base, highest) > 0) {
    return `${base.major}.${base.minor}.${base.patch}`;
  }
  return `${highest.major}.${highest.minor}.${highest.patch + 1}`;
}

function run() {
  const pkgPath = path.join(process.cwd(), 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  let tags = [];
  try {
    const out = execFileSync('git', ['tag', '-l', 'v*'], { encoding: 'utf8' });
    tags = out.split(/\r?\n/).map((t) => t.trim()).filter(Boolean);
  } catch {
    tags = [];
  }

  const resolved = computeNextReleaseVersion(pkg.version, tags);
  if (resolved !== pkg.version) {
    pkg.version = resolved;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  }
  process.stdout.write(`${resolved}\n`);
}

if (require.main === module) {
  run();
}

module.exports = { parseSemver, compareSemver, computeNextReleaseVersion };
