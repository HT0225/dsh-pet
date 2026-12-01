#!/usr/bin/env node
/**
 * 探测小小桌宠桌面安装包的打包格式，为提取素材做准备。
 *
 * 只读扫描，不执行安装包、不改任何文件。用流式搜索找常见自解压签名：
 *   - 7z  SFX        : 37 7A BC AF 27 1C
 *   - RAR  SFX       : 52 61 72 21 1A 07 00
 *   - ZIP            : 50 4B 03 04
 *   - NSIS           : "NullsoftInst" 字符串
 *   - electron-builder NSIS: "app-64.7z" 等
 */
import { createReadStream, statSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/probe-installer.mjs <installer.exe>');
  process.exit(2);
}

const size = statSync(file).size;
console.log(`文件：${file}`);
console.log(`大小：${size} 字节 (${(size / 1048576).toFixed(1)} MB)`);

const SIGNATURES = [
  { name: '7z SFX', hex: '377abcaf271c' },
  { name: 'RAR SFX', hex: '526172211a0700' },
  { name: 'ZIP', hex: '504b0304' },
];
const STRINGS = ['NullsoftInst', 'app-64.7z', 'app-32.7z', 'resources', 'engine', 'xiaoxiao', 'electron'];

const bufs = SIGNATURES.map((s) => ({ ...s, buf: Buffer.from(s.hex, 'hex'), hits: [] }));
const found = new Map();
const OVERLAP = 64;
let carry = Buffer.alloc(0);
let pos = 0;

const stream = createReadStream(file, { highWaterMark: 8 * 1024 * 1024 });
for await (const chunk of stream) {
  const data = Buffer.concat([carry, chunk]);
  for (const s of bufs) {
    let idx = 0;
    while ((idx = data.indexOf(s.buf, idx)) !== -1) {
      const abs = pos - carry.length + idx;
      if (s.hits.length < 8) s.hits.push(abs);
      idx += 1;
    }
  }
  for (const needle of STRINGS) {
    if (found.has(needle)) continue;
    const idx = data.indexOf(needle);
    if (idx !== -1) found.set(needle, pos - carry.length + idx);
  }
  carry = data.subarray(Math.max(0, data.length - OVERLAP));
  pos += chunk.length;
}

console.log('\n=== 二进制签名 ===');
for (const s of bufs) {
  console.log(`${s.name.padEnd(8)} ${s.hits.length ? s.hits.map((h) => '0x' + h.toString(16)).join(', ') : '未找到'}`);
}
console.log('\n=== 字符串标记 ===');
if (found.size === 0) console.log('未找到');
for (const [k, v] of found) console.log(`${k.padEnd(20)} 首次出现于 0x${v.toString(16)}`);
