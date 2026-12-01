'use strict';

// 候选包只写全新 dist 子目录，不读取旧客户端配置，不启动应用，不部署。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { build, Platform, Arch } = require('electron-builder');
const asar = require('@electron/asar');
const archiver = require('archiver');
const pkg = require('./package.json');
const { CANDIDATE_IDENTITY, assertCandidateMetadata } = require('./candidate-runtime.cjs');

function createCandidateBuildContract(output) {
  const files = [...new Set([...pkg.build.files, 'candidate-runtime.cjs'])];
  return {
    files,
    executableFile: CANDIDATE_IDENTITY.executableName + '.exe',
    config: {
      appId: CANDIDATE_IDENTITY.appId,
      productName: CANDIDATE_IDENTITY.productName,
      extraMetadata: CANDIDATE_IDENTITY,
      files,
      directories: { output },
      electronDist: path.join(__dirname, 'node_modules', 'electron', 'dist'),
      npmRebuild: false,
      // 未签名测试包：避免签名/资源编辑工具的额外下载，不冒充正式签名版。
      win: {
        executableName: CANDIDATE_IDENTITY.executableName,
        signAndEditExecutable: false,
      },
    },
  };
}

function createCandidateManifest(details) {
  return {
    ...details,
    candidateIdentity: CANDIDATE_IDENTITY,
    isolation: {
      dataRoot: 'candidate-data',
      userData: true,
      config: true,
      logs: true,
      singleInstanceLock: true,
      loginItemsDisabled: true,
      globalShortcutsDisabled: true,
      loopbackEndpointsOnly: true,
      productionAccess: false,
    },
    launched: false,
  };
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const output = path.resolve(__dirname, '../../.tools/shell-candidates', 'candidate-' + stamp);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output); // 已存在则失败，绝不清空/覆盖别人的目录
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  const contract = createCandidateBuildContract(output);
  await build({
    projectDir: __dirname,
    targets: Platform.WINDOWS.createTarget(['dir'], Arch.x64),
    publish: 'never',
    config: contract.config,
  });
  const unpacked = path.join(output, 'win-unpacked');
  const archive = path.join(unpacked, 'resources', 'app.asar');
  const allowed = new Set([...contract.files, 'package.json']);
  const entries = asar.listPackage(archive).map((name) => name.replace(/^[/\\]+/, ''));
  assert.deepEqual(new Set(entries), allowed, 'app.asar 必须只含白名单文件');
  const hashes = {};
  for (const name of contract.files) {
    const packed = asar.extractFile(archive, name);
    assert.deepEqual(packed, fs.readFileSync(path.join(__dirname, name)), '打包内容不一致: ' + name);
    hashes[name] = crypto.createHash('sha256').update(packed).digest('hex');
  }
  const packedPackage = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  assert.equal(packedPackage.version, pkg.version);
  assertCandidateMetadata(packedPackage);
  assert.equal(fs.existsSync(path.join(unpacked, 'config.json')), false);
  assert.equal(fs.existsSync(path.join(unpacked, 'shell.log')), false);
  const zipName = `dsh-pet-shell-${pkg.version}-candidate-win-x64.zip`;
  const zipPath = path.join(output, zipName);
  const stream = fs.createWriteStream(zipPath, { flags: 'wx' });
  const zip = archiver('zip', { zlib: { level: 6 } });
  zip.on('error', (error) => stream.destroy(error));
  zip.pipe(stream);
  zip.directory(unpacked, false);
  const closed = once(stream, 'close');
  await zip.finalize();
  await closed;
  const manifest = createCandidateManifest({
    version: pkg.version,
    electron: require('electron/package.json').version,
    builtAt: new Date().toISOString(),
    unsigned: true,
    iconAndVersionResourcesEdited: false,
    verifiedAppFiles: hashes,
    exeSha256: await sha256(path.join(unpacked, contract.executableFile)),
    asarSha256: await sha256(archive),
    zip: zipName,
    zipSha256: await sha256(zipPath),
  });
  fs.writeFileSync(path.join(output, 'candidate-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
  });
  console.log(JSON.stringify({ output, ...manifest }, null, 2));
}

module.exports = { createCandidateBuildContract, createCandidateManifest };

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
