# 插件

[← 返回 README](../README.md)

兼容 uTools 风格的 `plugin.json` 插件：

- 在「Dockwisp 中心 → 插件」里添加插件目录（可多个），或安装 `.upx` / `.upxs` 离线插件包（gzip-ASAR 格式，校验文件数、体积和路径，拒绝越界与未知私有格式；同名插件不会被覆盖）。
- 插件页顶部有搜索框，可按名称或描述筛选插件卡片；已安装插件和内置工具以网格排列，内置工具标着「内置」。
- 插件可用 `features`、`cmds`、`base`/`regex`/`over` 匹配规则、preload（CommonJS）、本地 JSON 文档存储等能力。
- 完整支持情况见 [插件兼容矩阵](compatibility.md)：`ubrowser`、账号、支付、AI、云同步这类官方私有服务不在兼容范围内。

> **安全提醒**：兼容模式给插件的是真实的 Node.js 与 Electron 能力，插件能读写你的文件。请只安装来源可信的插件。

## 相关页面

- [插件兼容矩阵](compatibility.md)
- [Dockwisp 中心（设置）](settings.md)
