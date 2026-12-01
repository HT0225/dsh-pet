#!/usr/bin/env node
/**
 * 下载一份**官方** Electron 到 data/electron（用于替换可疑的旧运行时）
 *
 * 为什么可能需要这个：当前 data/electron 的 43.3.0 是从 ~/.dsh/electron 复制来的，
 * 在本机实测 GUI 模式下固定 EXCEPTION_BREAKPOINT（0x80000003），无法创建窗口。
 * 用官方发布包重新解压一份，可排除「运行时文件被改坏/不完整」的可能。
 *
 * 用法：
 *     node scripts/fetch-electron-official.mjs            # 默认 43.3.0（与 dsh-pet 一致）
 *     node scripts/fetch-electron-official.mjs 38.2.0     # 指定版本
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const DATA = join(REPO_ROOT, 'data');
const TARGET = join(DATA, 'electron');
const CACHE = join(DATA, '.electron-download');

const version = process.argv[2] || '43.3.0';
const asset = `electron-v${version}-win32-x64.zip`;
const MIRRORS = [
  `https://github.com/electron/electron/releases/download/v${version}/${asset}`,
  `https://npmmirror.com/mirrors/electron/${version}/${asset}`,
];

function get(url, redirects = 0) {
  return new Promise((res, rej) => {
    if (redirects > 10) return rej(new Error('重定向过多'));
    const u = new URL(url);
    const req = request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        headers: { 'user-agent': 'dsh-pet-electron-fetch/1.0' },
      },
      (r) => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          r.resume();
          return res(get(new URL(r.headers.location, url).href, redirects + 1));
        }
        if (r.statusCode !== 200) {
          r.resume();
          return rej(new Error(`HTTP ${r.statusCode}`));
        }
        res(r);
      },
    );
    req.on('error', rej);
    req.setTimeout(180000, () => req.destroy(new Error('超时')));
    req.end();
  });
}

async function download(url, dest) {
  const res = await get(url);
  const hash = createHash('sha256');
  const sink = createWriteStream(dest);
  await new Promise((resolve2, reject) => {
    res.on('data', (c) => {
      hash.update(c);
      if (!sink.write(c)) res.pause();
    });
    sink.on('drain', () => res.resume());
    res.on('end', resolve2);
    res.on('error', reject);
    sink.on('error', reject);
  });
  await new Promise((r) => sink.end(r));
  return hash.digest('hex');
}

async function main() {
  mkdirSync(CACHE, { recursive: true });
  const zip = join(CACHE, asset);

  if (!existsSync(zip)) {
    let lastErr = null;
    for (const url of MIRRORS) {
      try {
        process.stdout.write(`下载 ${url}\n`);
        const h = await download(url, zip);
        process.stdout.write(`  ✓ ${(statSync(zip).size / 1048576).toFixed(1)} MB  sha256=${h.slice(0, 16)}…\n`);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        process.stdout.write(`  ✗ ${e.message}\n`);
      }
    }
    if (lastErr) throw lastErr;
  } else {
    process.stdout.write(`使用缓存 ${zip}\n`);
  }

  // 解压到临时目录再整体替换，避免半成品
  const tmp = join(CACHE, 'unpack');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  process.stdout.write('解压中…\n');
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${tmp}' -Force`,
  ]);

  const src = join(tmp, `electron-v${version}-win32-x64`);
  const exe = join(src, 'electron.exe');
  if (!existsSync(exe)) throw new Error(`解压结果里没有 electron.exe：${exe}`);

  process.stdout.write(`替换 ${TARGET}\n`);
  rmSync(TARGET, { recursive: true, force: true });
  // 用 robocopy 保留结构地复制（比 cpSync 快）
  execFileSync('robocopy', [src, TARGET, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/nc', '/ns'], {
    stdio: 'ignore',
  });
  rmSync(tmp, { recursive: true, force: true });

  process.stdout.write(`✓ Electron ${version} 已就位：${join(TARGET, 'electron.exe')}\n`);
  return 0;
}

main().then((c) => process.exit(c ?? 0)).catch((e) => {
  process.stdout.write(`✗ 失败：${e.message}\n`);
  process.exit(1);
});
