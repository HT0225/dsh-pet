#!/usr/bin/env node
/**
 * 在工作区内生成启动快捷方式 `dsh-pet 桌宠.lnk`。
 *
 * 为什么放工作区：用户明确要求快捷方式留在项目里作为统一入口，
 * **不往桌面或开始菜单写任何东西**。
 *
 * 快捷方式指向 `启动桌宠.cmd`（见该文件的注释：包一层是为了清环境变量并留住错误窗口）。
 * 图标使用 `dsh-pet/shell/icon.png`（若存在则转成 .ico 放 data/；否则用默认图标）。
 *
 * 用法：node scripts/make-shortcut.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const CMD = join(REPO_ROOT, '启动桌宠.cmd');
const LNK = join(REPO_ROOT, 'dsh-pet 桌宠.lnk');

function main() {
  if (!existsSync(CMD)) {
    process.stdout.write(`✗ 找不到启动脚本：${CMD}\n`);
    return 1;
  }

  // 用 PowerShell 的 WScript.Shell 创建 .lnk（Node 没有内置的快捷方式 API）
  const script = `
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut('${LNK.replace(/'/g, "''")}')
$lnk.TargetPath = '${CMD.replace(/'/g, "''")}'
$lnk.WorkingDirectory = '${REPO_ROOT.replace(/'/g, "''")}'
$lnk.Description = '启动 dsh-pet 本地桌宠（不依赖服务器）'
$lnk.WindowStyle = 7
$lnk.Save()
Write-Output 'ok'
`;
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
    });
    if (!out.includes('ok')) throw new Error(out);
  } catch (err) {
    process.stdout.write(`✗ 创建快捷方式失败：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  process.stdout.write(`✓ 已生成快捷方式：${LNK}\n`);
  process.stdout.write(`  目标：${CMD}\n`);
  process.stdout.write(`  工作目录：${REPO_ROOT}\n`);
  return 0;
}

process.exit(main());
