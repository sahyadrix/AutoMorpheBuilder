#!/usr/bin/env node
'use strict';

/**
 * @file verify-unpinned-signer.js
 * @description
 * Cross-checks an unpinned APK's SHA-256 signing certificate against upstream
 * `patches-list.json` `signatures[]` (when available) before TOFU captures it
 * into `.github/scripts/apk-signers.json`.
 *
 * - Upstream signatures present + match    → exit 0 (verified!)
 * - Upstream signatures present + mismatch → exit 1 (hard fail — blocks tampered APK!)
 * - Upstream signatures absent             → exit 0 (logs notice; TOFU proceeds)
 */

const fs = require('node:fs');
const path = require('node:path');
const { upstreamSignatures, judgeUnpinnedSigner } = require('../../../src/download/signer');

function readPatchList(toolsDir) {
  const candidates = [
    path.join(toolsDir, 'patches-list.json'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }
  return null;
}

function verifyUnpinnedSigner({ pkgId, sha256, patchList }) {
  const upstreamDigests = upstreamSignatures(patchList, pkgId);
  if (upstreamDigests.length === 0) {
    return {
      ok: true,
      tier: 'tofu',
      message: `No upstream signatures[] listed for ${pkgId}; proceeding with TOFU pin.`,
    };
  }
  const verdict = judgeUnpinnedSigner([sha256], { upstreamDigests });
  return {
    ok: verdict.trusted,
    tier: verdict.tier,
    message: verdict.trusted
      ? `Verified signer for ${pkgId} against upstream patches-list.json (${sha256})`
      : `Signer mismatch for ${pkgId}: ${verdict.reason}`,
  };
}

function main() {
  const pkgId = String(process.env.PKG_ID || '').trim();
  const sha256 = String(process.env.SHA256 || '').trim().toLowerCase();
  const toolsDir = process.env.TOOLS_DIR || 'tools';

  if (!pkgId || !/^[0-9a-f]{64}$/.test(sha256)) {
    console.error('::error::verify-unpinned-signer requires valid PKG_ID and 64-hex SHA256.');
    process.exit(2);
  }

  const patchList = readPatchList(toolsDir);
  const result = verifyUnpinnedSigner({ pkgId, sha256, patchList });
  if (!result.ok) {
    console.error(`::error::${result.message}`);
    process.exit(1);
  }
  console.log(`::notice::${result.message}`);
}

if (require.main === module) {
  main();
}

module.exports = { verifyUnpinnedSigner, readPatchList };
