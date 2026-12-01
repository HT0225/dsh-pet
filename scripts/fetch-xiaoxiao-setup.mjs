#!/usr/bin/env node
/**
 * 下载小小桌宠 v1.1.0 桌面版安装包，用于从中提取已转好的 VP9-alpha WebM 素材。
 *
 * 为什么不用 android 源包的 mp4：那是「RGB 打包 + 红通道当 alpha mask」的安卓格式，
 * 桌面端 Chromium 需要真正的 VP9-alpha WebM，直接改后缀会得到黑底不透明素材。
 * 上游桌面安装包里带的是作者自己转好的桌面素材，最保真。
 *
 * 用法：
 *   node scripts/fetch-xiaoxiao-setup.mjs          # 已存在且校验通过则跳过
 *   node scripts/fetch-xiaoxiao-setup.mjs --force  # 强制重下
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { request } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const DEST_DIR = join(REPO_ROOT, '.refs', 'xiaoxiao-zhuochong');

/** 固定到标签 v1.1.0；size / sha256 取自该 release 资产在 GitHub API 中的记录 */
const ASSET = {
  tag: 'xiaoxiao2-v1.1.0',
  name: 'xiaoxiao2-setup-win-x64.exe',
  size: 625600118,
  sha256: 'd056b641a1816b117112b644735befa38af3826aff586dde9062ee4746c2fe85',
};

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
    req.setTimeout(180_000, () => req.destroy(new Error('请求超时')));
    req.end();
  });
}

async function verify(file) {
  if (statSync(file).size !== ASSET.size) return false;
  const hash = createHash('sha256');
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
    console.log('发现已存在的安装包，校验中…');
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
      if (now - lastTick > 3000) {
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
  if (received !== ASSET.size || digest !== ASSET.sha256) {
    if (existsSync(part)) unlinkSync(part);
    throw new Error('校验失败');
  }
  renameSync(part, out);
  console.log('  ✓ 大小与 SHA256 均通过');
  console.log(`  落地：${out}`);
}

main().catch((error) => {
  console.error(`下载失败：${error.message}`);
  process.exitCode = 1;
});
