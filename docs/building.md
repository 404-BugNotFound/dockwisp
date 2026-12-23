# 从源码构建

[← 返回 README](../README.md)

需要：Windows 10/11 x64、Node.js（仓库在 Node.js 24 上开发和验证）、Visual Studio C++ Build Tools（含 x64 MSVC 工具链，`vswhere` 能找到即可）。

```powershell
npm install
npm run fetch:ocr-models   # 下载并校验固定版本的 PP-OCR 模型
npm start                  # 构建并运行
npm run dist               # 完整校验后打包到 release/Dockwisp-<version>-x64.exe
```

原生助手（鼠标中键/窗口列表、Everything 查询）和第三方二进制不随仓库提交，构建前按说明放到本地：

- [native/sdk/README.md](../native/sdk/README.md) — Everything SDK（`Everything.h`、`Everything64.lib`、`Everything64.dll`）
- [native/portable/README.md](../native/portable/README.md) — Everything 便携版（`Everything.exe`、`Everything.lng`）
- [native/ocr-models/README.md](../native/ocr-models/README.md) — OCR 模型（`npm run fetch:ocr-models` 自动获取）

## npm 脚本

| 脚本 | 做什么 |
| --- | --- |
| `npm run build` | 校验 OCR 模型 → 清理 → 编译 C++ 助手 → 编译 TypeScript → 复制静态资源 |
| `npm start` / `npm run dev` | 构建后运行（`dev` 启动即呼出启动器，便于调试界面） |
| `npm test` | 单元测试（`tests/`，Node 内置 test runner） |
| `npm run test:native` | 原生助手的独立测试 |
| `npm run test:ocr` | 用样例图跑一次 OCR |
| `npm run verify` | 单元测试 + OCR + 构建 + 原生测试 + OCR/启动冒烟测试，`dist` 的前置 |
| `npm run dist` | 先 `verify`，再打包到 `temp/electron-builder/`，用打包产物跑一次 OCR 冒烟，最后只把安装包复制到 `release/` |
| `npm run clean` | 清理 `dist/`、`dist-test/`、`release/`；被占用的文件跳过并警告 |

## 目录结构

```
src/main/         Electron 主进程：窗口、IPC、搜索聚合、截图/录屏/转换/翻译控制器
src/renderer/     各窗口的 HTML / CSS / JS（启动器、截图、录屏、转换、对比、hosts、互传……）
src/core/         纯逻辑：匹配、计算与换算、文本工具、文件转换、hosts、diff、版本校验
src/translation/  翻译提供器与语言判定
src/preload/      暴露给渲染进程的受限 API
native/           C++ 助手（鼠标中键与窗口列表、Everything 查询）及其第三方依赖说明
scripts/          构建、打包、模型下载与校验、冒烟测试
tests/            单元测试
docs/             文档、兼容矩阵与截图
```

仓库只提交源码、文档和配置；安装包、`dist*`、`temp/*`、第三方二进制都被忽略。最终产物固定为 `release/Dockwisp-<version>-x64.exe`，且只保留一个。

## 相关页面

- [隐私与联网](privacy.md)
- [插件兼容矩阵](compatibility.md)
- [常见问题](faq.md)
