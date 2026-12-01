#!/usr/bin/env node
/**
 * 下载小小桌宠 v1.1.0 完整源码包（含 9 个角色素材）。
 *
 * 为什么不用 curl / Invoke-WebRequest：本机沙箱下 Windows schannel 报
 * `SEC_E_NO_CREDENTIALS`，而 Node 的 TLS 走 OpenSSL、直连可用（已实测 200）。
 * GitHub release 下载会 302 跳到 objects.githubusercontent.com，这里手动跟随。
 *
 * 用法：
 *   node scripts/fetch-xiaoxiao-assets.mjs           # 已存在且校验通过则跳过
 *   node scripts/fetch-xiaoxiao-assets.mjs --force   # 强制重下
 */
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { request } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const DEST_DIR = join(REPO_ROOT, '.refs', 'xiaoxiao-zhuochong');

/** 固定到标签 v1.1.0；size / sha256 取自该 release 资产在 GitHub API 中的记录 */
const ASSET = {
  tag: 'xiaoxiao2-v1.1.0',
  name: 'xiaoxiao2-android-v0.4.8-source.zip',
  size: 183061075,
  sha256: '4cbf6aa6795294479794474c8692a6d6accf0d2ba2acbdde4f1413e10169e940',
};

/** 发 GET 并手动跟随重定向，resolve 200 的响应流 */
function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) {
      reject(new Error('重定向次数过多'));
      return;
    }
    const target = new URL(url);
    const req = request(
      {
        hostname: target.hostname,
        path: target.pathname + target.search,
        method: 'GET',
        headers: { 'user-agent': 'dsh-pet-asset-fetch/1.0', accept: '*/*' },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          resolve(get(new URL(res.headers.location, url).href, redirects + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode} ${res.statusMessage}`));
          return;
        }
        resolve(res);
      },
    );
    req.on('error', reject);
    req.setTimeout(120_000, () => req.destroy(new Error('请求超时')));
    req.end();
  });
}

/** 校验已存在文件的 size + sha256 */
async function verify(file) {
  const size = statSync(file).size;
  if (size !== ASSET.size) return false;
  const hash = createHash('sha256');
  const { createReadStream } = await import('node:fs');
  await new Promise((resolve, reject) => {
    createReadStream(file)
      .on('data', (c) => hash.update(c))
      .on('end', resolve)
      .on('error', reject);
  });
  return hash.digest('hex') === ASSET.sha256;
}

async function main() {
  const force = process.argv.includes('--force');
  mkdirSync(DEST_DIR, { recursive: true });
  const out = join(DEST_DIR, ASSET.name);

  if (!force && existsSync(out)) {
    console.log('发现已存在的文件，校验中…');
    if (await verify(out)) {
      console.log(`✓ 已校验通过，跳过下载：${out}`);
      return;
    }
    console.log('校验未通过，重新下载');
  }

  const url = `https://github.com/yshuang722-spec/xiaoxiao-zhuochong/releases/download/${ASSET.tag}/${ASSET.name}`;
  console.log(`下载 ${url}`);
  const res = await get(url);
  const part = `${out}.part`;
  const hash = createHash('sha256');
  const sink = createWriteStream(part);
  let received = 0;
  let lastTick = 0;

  await new Promise((resolve, reject) => {
    res.on('data', (chunk) => {
      hash.update(chunk);
      received += chunk.length;
      if (!sink.write(chunk)) res.pause();
      const now = Date.now();
      if (now - lastTick > 2000) {
        lastTick = now;
        const pct = ((received / ASSET.size) * 100).toFixed(1);
        process.stdout.write(
          `\r  ${(received / 1048576).toFixed(1)} / ${(ASSET.size / 1048576).toFixed(1)} MB (${pct}%)`,
        );
      }
    });
    sink.on('drain', () => res.resume());
    res.on('end', resolve);
    res.on('error', reject);
    sink.on('error', reject);
  });
  await new Promise((r) => sink.end(r));

  const digest = hash.digest('hex');
  console.log(`\n  实际大小 ${received}（期望 ${ASSET.size}）`);
  console.log(`  SHA256   ${digest}`);
  if (received !== ASSET.size) {
    if (existsSync(part)) unlinkSync(part);
    throw new Error('大小校验失败');
  }
  if (digest !== ASSET.sha256) {
    if (existsSync(part)) unlinkSync(part);
    throw new Error(`SHA256 校验失败，期望 ${ASSET.sha256}`);
  }
  renameSync(part, out);
  console.log('  ✓ 大小与 SHA256 均通过');
  console.log(`  落地：${out}`);
}

main().catch((error) => {
  console.error(`下载失败：${error.message}`);
  process.exitCode = 1;
});
