'use strict';

// Local artifact validation adapted from NingMeng123. Never uploads files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { author, build: { productName } } = require('../../package.json');
const { artifactNames, releaseTargets } = require('./config.cjs');

function prepareAssets(directory, version, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('A verified source commit is required.');
  const builds = [];
  const assets = [];
  const expected = new Set();
  const readFile = filename => {
    const file = path.join(directory, filename);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size) throw new Error(`Artifact must be a nonempty regular file: ${filename}`);
    return fs.readFileSync(file);
  };
  for (const { platform, arch } of releaseTargets(version)) {
    const filename = `build-${platform}-${arch}.json`;
    expected.add(filename);
    const metadata = JSON.parse(readFile(filename));
    const files = artifactNames(version, platform, arch);
    if (metadata.version !== version || metadata.sourceCommit !== sha || metadata.platform !== platform || metadata.arch !== arch || JSON.stringify(metadata.files) !== JSON.stringify(files)) {
      throw new Error(`Artifact provenance mismatch: ${filename}`);
    }
    if (!['unsigned', 'developer-id'].includes(metadata.signing) || typeof metadata.notarized !== 'boolean' || (metadata.notarized && metadata.signing !== 'developer-id') || (platform === 'win' && metadata.signing !== 'unsigned')) {
      throw new Error(`Invalid signing metadata: ${filename}`);
    }
    builds.push(metadata);
    for (const file of files) { expected.add(file); readFile(file); assets.push(file); }
  }
  for (const file of fs.readdirSync(directory)) if (!expected.has(file)) throw new Error(`Unexpected release artifact: ${file}`);
  const [installer] = assets;
  const digest = crypto.createHash('sha256').update(readFile(installer)).digest('hex');
  const checksum = installer + '.sha256';
  fs.writeFileSync(path.join(directory, checksum), `${digest}  ${installer}\n`, { flag: 'wx' });
  return { assets: [installer, checksum], builds };
}

function releaseNotes(version) {
  const [file] = artifactNames(version, 'win', 'x64');
  return [
    `# ${productName} v${version}`, '', `作者 · ${author}`, '',
    'Windows x64 安装程序未签名。请从本项目的 Releases 页面下载。', '',
    `使用 PowerShell 运行 \`Get-FileHash .\\${file} -Algorithm SHA256\`，与 \`${file}.sha256\` 中的校验值比对。`, '',
  ].join('\n');
}

module.exports = { prepareAssets, releaseNotes };
