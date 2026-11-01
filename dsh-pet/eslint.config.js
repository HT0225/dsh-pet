// ESLint 扁平配置（ESLint 9 flat config）
// 规则基调：js recommended + typescript-eslint recommended（未使用变量/类型相关规则）
// 忽略：构建产物 lib、发布前检查脚本 scripts、素材 assets（类型正确性交给 tsc，
//       因此 TS 文件关闭 no-undef，避免 window/fetch 等全局误报）
//
// 说明：本包已脱离 DSH 独立运行，原 DSH 浏览器半侧（src/client，React 代码）已整体删除，
// 因此不再需要 react-hooks 插件与对应覆盖块。
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // shell/ = Electron 桌面壳（CommonJS 主进程，独立于本工程的 TS/ESM 口径，有自己的 package.json）
  { ignores: ['lib/**', 'scripts/**', 'assets/**', 'runtime/**', 'shell/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // TS 文件：类型正确性由 tsc 负责，关闭 no-undef（避免 window/fetch 等全局误报）
    files: ['**/*.ts'],
    rules: {
      'no-undef': 'off',
    },
  },
  {
    // 配置文件本身用的 ESM import，无浏览器代码，no-undef 放开
    files: ['eslint.config.js'],
    rules: {
      'no-undef': 'off',
    },
  },
);
