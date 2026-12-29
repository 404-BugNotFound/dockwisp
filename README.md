<div align="center">

<img src="build/icon.png" width="88" alt="Dockwisp" />

# Dockwisp

**按一下 `Alt+Space`，想打开的、想查的、想顺手处理的，都在这一个输入框里。**

Windows 10 / 11 · 键盘优先 · 本地优先 · MIT 开源 · 不需要账号

[![release](https://img.shields.io/github/v/release/404-BugNotFound/dockwisp?style=flat-square&label=release&color=2DD4BF)](../../releases/latest)
![Windows 10/11](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=flat-square)
[![license](https://img.shields.io/badge/license-MIT-3DA639?style=flat-square)](LICENSE)
[![offline first](https://img.shields.io/badge/offline--first-local%20data-2DD4BF?style=flat-square)](docs/privacy.md)

[下载最新版](../../releases/latest) · [功能一览](#功能一览) · [快捷键](docs/shortcuts.md) · [从源码构建](docs/building.md) · [许可证](#许可证)

</div>

![Dockwisp 启动器：在搜索框输入「文件」](docs/images/hero.png)

Dockwisp 把「找应用、找文件、切窗口、做小工具、截图识字、翻译、转格式」收进同一个输入框。大部分能力在你自己的电脑上完成：应用搜索、全盘文件检索、截图、文字识别、文件预览、格式转换都不上传；只有在线翻译、汇率、查询新版本和首次下载转换组件会联网。

## 快速上手

- **找东西**：按 `Alt+Space` 直接输入名字，`wx` 命中微信、`vs` 命中 Visual Studio Code；`文件 关键词` 搜整块硬盘，`窗口 关键词` 切窗口，`剪贴板` 或 `Alt+V` 找复制过的内容。
- **算一下**：输入 `(12+8)*3.5`、`100 USD to CNY`、`#ff8800`、`md5 文本`、`json 文本`，第一条结果就是答案，回车复制。
- **截个图**：按 `Alt+Shift+S`，移动鼠标自动框住窗口，按住拖动自选区域；工具栏里可以标注、提取文字、原地翻译、钉图、长截图或开始录屏。
- **取个色**：搜「取色」打开取色器，点「屏幕取色」或按 `Space` 进入吸管，鼠标经过哪里气泡就显示哪里的像素、HEX 与 RGB，单击即复制。
- **翻译与选中内容**：选中文字长按鼠标中键弹出译文；选中文字、链接或文件按 `Ctrl+Alt+Space` 打开超级面板。
- **转格式**：把文件拖进搜索框，第一屏就是「转换为 X」；也可以搜「文件转换」批量处理、合并 PDF。
- **录屏与查网络**：搜「录屏」开始录制，可选系统声音或麦克风；输入 `端口 8080` 查占用进程，输入 `ip` 复制内网地址，输入 `外网ip` 才按需联网查询。

## 0.4.3 亮点

- **吸管取色**：取色器点「屏幕取色」进入吸管，实时放大预览，单击复制；`Shift`+单击连续取色，滚轮切换 5× / 10× / 15×，方向键逐像素微调。
- **取色器改版**：大色块、HEX / RGB / HSL 一键复制、最近 16 色，可设默认复制 HEX 或 RGB。
- **设置页重新设计**：12 个分类侧栏，一行一个设置，列表表格化并支持行内编辑。

## 功能一览

六个入口，每个都有对应的文档页面可以继续往下看。

### <img src="docs/images/icons/search.png" width="26" alt="" align="absmiddle" /> [一个输入框](docs/launcher.md)

应用、文件、窗口、剪贴板、快捷短语、网页快开、别名与快捷键、系统命令、计算与文本小工具，都在同一次搜索里出现。

- 应用来自开始菜单、桌面和商店；文件检索走 Everything 索引，输入即出结果，滚动继续加载。
- 剪贴板历史（DPAPI 加密）、快捷短语（支持 `{date}` 等变量）、网页快开（`bd` `gh` `bili`…）都在这里；任意结果右键可设别名与全局快捷键。
- 输入表达式或前缀直接出答案：计算、单位与汇率、时间戳、JSON、Base64、哈希、正则、颜色、进制、UUID、密码、日期；搜「端口 8080」「ip」还能查网络。
- 50 个系统命令中英文都能命中；搜「翻译」打开翻译窗口，搜「录屏」「便签」「取色」等直接进入对应工具。

### <img src="docs/images/icons/capture.png" width="26" alt="" align="absmiddle" /> [截图、录屏与吸管取色](docs/screenshot.md)

![吸管取色：实时放大、单击复制](docs/images/eyedropper.png)

- 窗口自动框选、标注、钉图、长截图；`Ctrl+S` 保存、`Ctrl+C` 复制；内置 PP-OCRv5 + PP-OCRv6 离线识字，截图原地翻译。
- 录屏可选系统声音或麦克风，输出 MP4（系统不支持时用 WebM）；画质在「设置 → 截图与录屏」调整。
- 吸管取色实时放大预览，单击复制并提示「已复制」，`Shift`+单击连续取色，滚轮 5× / 10× / 15× 缩放，方向键逐像素微调，`Esc` 或右键取消；取色器保留最近 16 个颜色，可设默认复制 HEX 或 RGB。详见[吸管取色](docs/tools.md#吸管取色)。
- 截图快捷键、录屏画质与 FFmpeg 路径在「设置 → 快捷键」和「设置 → 截图与录屏」里调整；远程桌面会话下会自动尝试兼容捕获。

### <img src="docs/images/icons/translate.png" width="26" alt="" align="absmiddle" /> [超级面板与划词翻译](docs/superpanel.md)

<img src="docs/images/translation.png" width="620" alt="即时翻译" />

- 选中文字、链接或文件按 `Ctrl+Alt+Space`，超级面板只列出对这份内容有用的动作；也可在「设置 → 快捷键」开启长按右键呼出。
- 任意程序里长按鼠标中键（默认 550 ms），译文在光标旁弹出，可固定、可复制；支持进程黑名单与自建 LibreTranslate。
- 搜索框直接输入英文句子也能翻译；翻译窗口支持长段落左右对照，`Ctrl+Enter` 立即翻译。
- 超级面板按内容给出计算、JSON 格式化、翻译、二维码、URL 编解码、打开、哈希、压缩图片、文件转换等动作，RDP 会话内也能用。

### <img src="docs/images/icons/toolbox.png" width="26" alt="" align="absmiddle" /> [文件转换与工具箱](docs/conversion.md)

把文件拖进搜索框，或搜「文件转换」打开完整窗口：图片、JSON / YAML / CSV / XML、Markdown、Office、PDF 互转；Office 与 PDF 组件首次使用时才下载（约 358 MB / 100 MB，均校验 SHA-256）。

- 工具窗口：文本对比、hosts 切换、预览、局域网互传、取色器、屏幕尺子、二维码、正则测试、JSON 格式化、便签、环境变量、批量重命名、文件哈希校验、图片压缩 / 缩放。
- 这些工具都能在搜索框直接搜名字打开，部分也可以从搜索结果右键或拖入文件进入；完整列表见[工具窗口](docs/tools.md)。
- 图片可批量转 PDF，GIF / WebP 互转保留动画；同名输出不会覆盖，会追加 ` (1)`、` (2)`。

### <img src="docs/images/icons/plugins.png" width="26" alt="" align="absmiddle" /> [插件](docs/plugins.md)

兼容 uTools 风格的 `plugin.json` 插件：在「Dockwisp 中心 → 插件」添加插件目录，或安装 `.upx` / `.upxs` 离线包；支持 `features`、`cmds`、preload、本地 JSON 文档存储等能力。

- 兼容范围与安全边界见[插件兼容矩阵](docs/compatibility.md)。
- 插件运行在真实的 Node.js / Electron 能力下，请只安装来源可信的插件。
- 插件页顶部可搜索筛选，内置工具也会以卡片列出并标着「内置」；同名插件不会被离线包覆盖。

### <img src="docs/images/icons/settings.png" width="26" alt="" align="absmiddle" /> [Dockwisp 中心](docs/settings.md)

设置、插件和快捷开关合并到同一条侧栏，共 12 个分类：通用、快捷键、翻译、剪贴板、截图与录屏、本地内容、快捷短语、网页快开、别名与快捷键、插件、快捷开关、关于与更新。

- 每页一行一个设置；关闭总开关后，下属设置只是变灰，仍然可以修改。
- 快捷短语、网页快开、别名与快捷键用表格加行内编辑；把应用拖到设置窗口任意位置即可添加并跳到「本地内容」。
- 打开「本地内容」页时不会因为点到别处而消失，可以从资源管理器或桌面直接把 exe / 快捷方式拖进来；其他设置页点到别处仍会收起。
- 侧栏直接显示本地内容、快捷短语、网页快开、别名与快捷键、插件的数量。
- 底部状态栏会显示「已自动保存」；插件页与快捷开关页已并入侧栏，不用再切换一级导航。

<p align="center">
  <img src="docs/images/settings-light.png" width="49%" alt="Dockwisp 中心 · 浅色 · 通用" />
  <img src="docs/images/settings-dark.png" width="49%" alt="Dockwisp 中心 · 深色 · 快捷键" />
</p>

## 安装

1. 到 [Releases](../../releases/latest) 下载最新的 `Dockwisp-<版本号>-x64.exe`。
2. 运行安装程序。安装包目前没有商业代码签名，Windows SmartScreen 可能提示「未知发布者」；确认文件来自本仓库后点「更多信息 → 仍要运行」。
3. 装好后按 `Alt+Space` 呼出。程序常驻托盘，点托盘图标也能呼出，右键托盘可以截图、进设置或退出。

**系统要求**：Windows 10 / 11（64 位）。日常使用不需要管理员权限；只有切换 hosts、部分要改系统设置的快捷开关，才会主动请求提权。

新版本可以在「Dockwisp 中心 → 关于与更新」里检查：安装包会先校验 SHA-256，发布页没提供摘要时界面会明确警告；更新复用安装器的静默升级，不弹安装向导。

安装包未做商业代码签名，首次运行可能出现 SmartScreen 提示，请只从本仓库的 Releases 下载。卸载时下载的转换引擎和便携版 Everything 会被清掉，个人配置会先询问是否保留。

## 常用快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Alt+Space` | 呼出 / 收起启动器 |
| `Alt+Shift+S` | 截图 |
| `Ctrl+Alt+T` | 切换前台窗口置顶 |
| `Ctrl+Alt+Space` | 打开超级面板（对选中内容列动作） |
| 长按右键 1–5 秒 | 打开超级面板（默认关闭，默认 2 秒） |
| `Alt+V` | 打开剪贴板历史 |
| 长按鼠标中键 | 翻译选中的文字 |
| 吸管取色 单击 / `Shift`+单击 | 取色并复制 / 连续取色 |
| 吸管取色 `Esc` / 右键 | 取消并退出吸管 |
| 吸管取色 滚轮 / 方向键 / `Shift`+方向键 | 5× / 10× / 15× 缩放 / 移动 1 像素 / 移动 10 像素 |
| 取色器 `Space` | 进入屏幕取色 |
| 超级面板 `↑` `↓` `Home` `End` `Enter` `Esc` | 选择 / 跳到首尾 / 执行 / 关闭 |
| 截图内 `R` `E` `A` `P` `M` `T` | 矩形 / 椭圆 / 箭头 / 画笔 / 马赛克 / 文字 |
| 截图内 `Ctrl+Z` / `Ctrl+C` / `Ctrl+S` | 撤销 / 复制 / 保存 |
| 文本对比 `F3` / `Shift+F3` | 下一处 / 上一处差异 |
| 翻译窗口 `Ctrl+Enter` / `Esc` | 翻译 / 关闭 |
| `↑` `↓` / `Enter` / `Esc` | 选择 / 执行 / 收起启动器 |

全局快捷键可在「设置 → 快捷键」修改；完整列表（含超级面板、尺子、截图、文本对比、翻译窗口、便签等）见[快捷键](docs/shortcuts.md)。

## 隐私与联网

不需要账号，不收集使用数据，没有遥测。应用搜索、文件检索、截图、OCR、录屏、文件预览、图片与数据格式转换、文本对比、hosts 方案管理和局域网互传都在本机完成；使用统计只存在本机，可在「设置 → 本地内容」清空。

会联网的只有在线翻译、汇率换算、手动查询外网 IP、在「关于与更新」里手动检查新版本，以及首次下载 Office / PDF 转换组件。完整清单与数据存放位置见[隐私与联网](docs/privacy.md)。

数据默认放在 `%APPDATA%\Dockwisp`；日志只记录阶段名称、耗时和结果数量，不记录搜索框查询内容或剪贴板内容。

## 从源码构建

需要 Windows 10/11 x64、Node.js（在 Node.js 24 上开发和验证）和 Visual Studio C++ Build Tools（含 x64 MSVC 工具链）。

```powershell
npm install
npm run fetch:ocr-models   # 下载并校验固定版本的 PP-OCR 模型
npm start                  # 构建并运行
npm run dist               # 完整校验后打包到 release/Dockwisp-<version>-x64.exe
```

原生助手和第三方二进制按[构建说明](docs/building.md)放到本地；npm 脚本、目录结构与依赖说明都在那里。仓库只提交源码、文档和配置，最终产物固定为 `release/Dockwisp-<version>-x64.exe`，且只保留一个。

## 常见问题

- **`Alt+Space` 没反应？** 多半被其它程序占用了，Dockwisp 会另注册 `Ctrl+Space` 作为后备，也可以在「设置 → 快捷键」里修改。
- **截图和 OCR 会上传吗？** 不会。OCR 模型随安装包分发，识别在本机完成，截图不会离开电脑。
- **转 Office / PDF 时提示要下载？** 组件按需下载并校验 SHA-256，装在当前用户目录，不需要管理员权限。
- **长按鼠标中键没反应？** 部分程序不响应模拟选区读取，可以在「设置 → 翻译」调低阈值、查看中键诊断，或把进程加入黑名单。
- **粘贴文件没反应？** 剪贴板可能被同步或远控软件占用，先退出这类程序再试，或者直接把文件拖进搜索框。
- **安装时提示「未知发布者」？** 安装包还没有商业代码签名，请只从本仓库的 Releases 下载。更多问题见[常见问题](docs/faq.md)。

## 文档

README 只保留概览，完整说明按功能拆在 `docs/` 里：

| 文档 | 内容 |
| --- | --- |
| [搜索框](docs/launcher.md) | 应用、文件、窗口、剪贴板、快捷短语、网页快开、别名与快捷键、系统命令、网络工具、输入框小工具 |
| [截图与录屏](docs/screenshot.md) | 截图标注、原地翻译、离线 OCR、钉图、长截图、录屏 |
| [翻译](docs/translation.md) | 划词翻译、搜索框翻译、翻译窗口、提供器与黑名单 |
| [超级面板](docs/superpanel.md) | 选中文字、链接、文件后的动作；长按右键 |
| [文件转换](docs/conversion.md) | 图片、数据、Markdown、Office、PDF 互转与按需组件 |
| [工具窗口](docs/tools.md) | 吸管取色、文本对比、hosts、互传、尺子、二维码、便签等 |
| [插件](docs/plugins.md) | 插件目录、离线包、安全提醒 |
| [Dockwisp 中心](docs/settings.md) | 12 个设置分类、插件页与快捷开关 |
| [快捷键](docs/shortcuts.md) | 完整快捷键表 |
| [隐私与联网](docs/privacy.md) | 联网清单、数据存放、卸载与迁移 |
| [从源码构建](docs/building.md) | 环境、npm 脚本、目录结构 |
| [常见问题](docs/faq.md) | 常见故障与排查 |
| [插件兼容矩阵](docs/compatibility.md) | 插件能力支持情况与安全边界 |

## English

**Dockwisp** is a keyboard-first launcher for Windows 10/11. Press `Alt+Space` to launch apps, search the whole disk through Everything, switch windows, run inline tools (calculator, unit and currency conversion, JSON/Base64/hash/timestamp/regex), capture and annotate screenshots, record the screen, translate selected text with a long middle-click, act on any selection from a super panel (`Ctrl+Alt+Space`), pick colors with the eyedropper, convert files between image / data / Office / PDF formats, and run uTools-style plugins. Offline OCR is built in. No account, no telemetry, MIT licensed.

- [Search](docs/launcher.md) · [Screenshot & recording](docs/screenshot.md) · [Translation](docs/translation.md) · [Super panel](docs/superpanel.md) · [Conversion](docs/conversion.md) · [Tools](docs/tools.md) · [Plugins](docs/plugins.md) · [Settings](docs/settings.md) · [Shortcuts](docs/shortcuts.md) · [Privacy](docs/privacy.md) · [Building](docs/building.md) · [FAQ](docs/faq.md)

## 参与

- 发现问题或想要新功能，欢迎开 [Issue](../../issues)；提 bug 时附上版本号、复现步骤，以及「设置 → 翻译」里的中键诊断或 `logs` 目录里的相关日志。
- 改动请保持现有结构：纯逻辑放 `src/core`，窗口相关放 `src/main` + `src/renderer`，并补上 `tests/` 里对应的用例；提交前跑 `npm test`，合并前跑 `npm run verify`。

## 许可证

Dockwisp 基于 [MIT License](LICENSE) 开源。随应用分发的第三方组件及其许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，插件兼容范围见 [docs/compatibility.md](docs/compatibility.md)。
