<div align="center">

<img src="build/icon.png" width="88" alt="Dockwisp" />

# Dockwisp

**按一下 `Alt+Space`，想打开的、想查的、想顺手处理的，都在这一个输入框里。**

面向 Windows 10 / 11 的键盘优先启动器 · 免费开源（MIT）· 本地优先 · 不需要账号

[下载](../../releases/latest) · [从源码构建](#从源码构建) · [许可证](#许可证)

</div>

![Dockwisp 启动器](docs/images/launcher.png)

Dockwisp 把「找应用、找文件、切窗口、做小工具、截图识字、翻译、转格式」收进同一个输入框。大部分能力在你自己的电脑上完成：应用搜索、全盘文件检索、截图、文字识别、文件预览、格式转换都不上传；只有在线翻译、汇率、检查更新和首次下载转换组件会联网。

<sub>**English** — Dockwisp is a keyboard-first launcher for Windows 10/11. Press `Alt+Space` to launch apps, search the whole disk through Everything, switch windows, run inline tools (calculator, unit and currency conversion, JSON/Base64/hash/timestamp/regex), capture and annotate screenshots, record the screen, translate selected text with a long middle-click, convert files between image / data / Office / PDF formats, and run uTools-style plugins. Offline OCR is built in. No account, no telemetry, MIT licensed.</sub>

## 一眼看懂

- **一个框，五类结果**：应用、文件、窗口、系统命令、计算与文本小工具，都在同一次搜索里出现。
- **不用等**：应用来自开始菜单、桌面和商店应用；文件检索走 Everything 索引，输入即出结果，滚动继续加载。
- **截图能直接出活**：窗口自动框选、标注、原地翻译、提取文字、钉在桌面、滚动截长图，还能顺手录屏。
- **翻译不打断手**：选中文字长按鼠标中键，译文在光标旁弹出；也能把英文句子直接打进搜索框。
- **转换不装全家桶**：图片、JSON/YAML/CSV/XML、Markdown、Office、PDF 互转；Office 与 PDF 组件首次使用时才下载。
- **可以放心用**：MIT 许可，配置都在本地，卸载时由你决定是否保留数据。

## 目录

[安装](#安装) · [搜索框](#搜索框) · [截图与录屏](#截图与录屏) · [翻译](#翻译) · [文件转换](#文件转换) · [工具窗口](#工具窗口) · [插件](#插件) · [Dockwisp 中心](#dockwisp-中心) · [快捷键](#快捷键) · [隐私与联网](#隐私与联网) · [数据存放](#数据存放) · [从源码构建](#从源码构建) · [常见问题](#常见问题)

## 安装

1. 到 [Releases](../../releases/latest) 下载最新的 `Dockwisp-<版本号>-x64.exe`。
2. 运行安装程序。安装包目前没有商业代码签名，Windows SmartScreen 可能提示「未知发布者」；确认文件来自本仓库后点「更多信息 → 仍要运行」。
3. 装好后按 `Alt+Space` 呼出。程序常驻托盘，点托盘图标也能呼出，右键托盘可以截图、进设置或退出。

在「Dockwisp 中心 → 设置 → 检查更新」里可以一键下载并安装新版本：安装包会先校验 SHA-256，发布页没提供摘要时界面会明确警告。更新过程复用安装器的静默升级，不弹安装向导。

**系统要求**：Windows 10 / 11（64 位）。日常使用不需要管理员权限；只有切换 hosts、部分要改系统设置的快捷开关，才会主动请求提权。

## 搜索框

输入什么都不用切换模式：Dockwisp 同时给出应用、命令、工具和「要不要搜文件」的建议，按 `↑` `↓` 选，`Enter` 执行，`Esc` 收起。

### 应用

开始菜单程序、桌面快捷方式、Microsoft Store 应用、系统工具都在索引里，可直接运行的类型包括 `.lnk`、`.exe`、`.url`、`.appref-ms`、`.msc`、`.cpl`。匹配依次看：完全一致 → 名称前缀 → 分词 → 词边界/子串 → 拼音 → 首字母 → 模糊子序列，所以 `wx` 能命中微信、`vs` 能命中 Visual Studio Code。排序还会叠加你的使用频次和最近使用时间，常用的自然靠前。

在「中心 → 设置 → 内容与索引」里可以添加本地应用（EXE、快捷方式）或整个索引目录，也可以把 EXE / 快捷方式直接拖到设置页。搜索结果右键的菜单：文件和可执行文件有打开、打开所在目录、复制路径、复制文件名，`.exe` / `.lnk` / `.appref-ms` 还能以管理员身份运行，文件可以预览；任何结果都能固定到主页（最多 50 个）——清空输入框看到的就是主页。

### 文件

```
文件 关键词          file keyword
```

用 Everything 检索整块硬盘，秒级返回，往下滚自动加载下一页。优先使用你已安装的 Everything；没有就用随应用分发的便携版；两者都不可用时退回到常用目录的有限索引，并在结果里说明。首次建立索引可能需要几分钟，这期间结果区会显示索引进度，而不是假装没有结果。

任何普通查询的末尾也会出现一条「搜索文件 “…”」，选中即转入文件模式。

### 窗口

```
窗口 关键词          win keyword
```

从当前打开的窗口里筛，回车直接切过去。窗口列表由原生助手直接枚举，不依赖 Alt+Tab 的顺序。

### 系统命令

内置 50 个常用入口，中英文关键词都能命中，比如：

| 类别 | 例子 |
| --- | --- |
| 电源与会话 | 锁屏、睡眠、关机、重启、静音、音量 +/- |
| 系统工具 | 任务管理器、资源监视器、事件查看器、服务、任务计划程序、系统配置 |
| 设备与磁盘 | 设备管理器、磁盘管理、计算机管理、系统信息、DirectX 诊断工具、Windows 版本 |
| 设置页 | 显示、声音、网络、蓝牙、个性化、隐私、日期和时间、鼠标、存储、Windows 更新、默认应用、字体、打印机、远程桌面、防火墙、安全中心 |
| 其它 | 清空回收站、注册表编辑器、控制面板、终端、PowerShell、Windows 终端、组策略、程序和功能、电源选项、网络连接、系统属性 |

关机、重启会先弹确认；清空回收站不可撤销，选中后会直接执行。

### 输入框里的小工具

输入表达式或前缀，第一条结果就是答案，`Enter` 复制到剪贴板。

| 想做的事 | 输入示例 | 说明 |
| --- | --- | --- |
| 计算 | `(12+8)*3.5` | 支持 `+ - * / ^ %`、括号、`sqrt sin cos tan abs round floor ceil`、`pi`、`e` |
| 单位换算 | `10 km to mi`、`100 km/h mph` | 长度、质量、数据、时间、速度、面积、体积、温度 |
| 汇率换算 | `100 USD to CNY` | 16 种常用货币；汇率缓存 12 小时，过期才联网 |
| 时间戳互转 | `1735660800`、`2026-01-01 08:00`、`ts …` | 10/13 位时间戳和日期都能识别 |
| 格式化 JSON | 直接粘贴 `{"a":1}`，或 `json 文本` | 以 `{` 或 `[` 开头且能解析时自动格式化 |
| Base64 | `b64 文本`、`b64d 编码` | 解码会校验还原是否一致 |
| 计算哈希 | `md5 文本`、`sha1 …`、`sha256 …` | 文本按 UTF-8 处理 |
| 测试正则 | `regex \d+::abc123` | 用法是 `regex 正则::测试文本`，也可以写成 `regex /pattern/flags::文本`；列出全部匹配 |

英文句子会被识别成翻译请求：`how are you` 的第一条结果直接给译文；单个英文单词排在应用结果之后，不会挡住 `chrome` 这类搜索。

## 截图与录屏

按 `Alt+Shift+S`（可在设置里改）：

- **窗口自动框选**：鼠标所在的窗口被自动框住，移动鼠标切换目标；移到桌面或任务栏上是整个屏幕；按住拖动则自己拉框。
- **标注**：矩形（`R`）、椭圆（`E`）、箭头（`A`）、画笔（`P`）、马赛克（`M`）、文字（`T`）、表情。画好的标注可以选中后移动、缩放、删除，`Ctrl+Z` 撤销。
- **翻译**：译文直接写回原图原位，复制出去的图片就是翻译后的样子。混排文本只替换需要翻译的片段，已经是目标语言的文字保持原样；目标语言可选中文（默认）、英文、日文、韩文。
- **提取文字**：内置 PP-OCRv5 + PP-OCRv6 模型，**全程离线**，截图不会离开你的电脑；识别面板可以再翻译或复制。
- **钉图**：把截图钉在桌面上当参考。
- **长截图**：滚动窗口时自动拼接，实时预览，上限 20000 像素。
- **保存/复制**：`Ctrl+S` 保存（默认文件名 `Dockwisp-截图-<日期>-<时间>.png`）、`Ctrl+C` 复制、`Enter` 完成、`Esc` 取消。

![截图编辑器](docs/images/screenshot-editor.png)

点工具栏的「录屏」可以录选中的区域或整个屏幕：

- 开始前选声音：不录声音、录系统声音、系统声音 + 麦克风。
- 录制时选区四周有闪烁红框，控制条显示计时，可暂停、继续、停止。
- 停止后选保存位置，默认存到「视频」文件夹，格式为 MP4（系统不支持时改用 WebM）。
- 在搜索框里搜「录屏」「record」「录像」也能开始；录制中再选一次即结束。

> 全屏录制时，红框和控制条会出现在画面里；录区域则不会。

## 翻译

三种入口，共用一套翻译提供器设置：

| 入口 | 怎么用 | 特点 |
| --- | --- | --- |
| 划词翻译 | 在任意程序中选中文字，**长按鼠标中键** | 译文在光标旁弹出，可固定、可复制；默认长按 550 ms，可在设置里调到 250–3000 ms |
| 搜索框 | 直接输入英文句子 | 第一条结果就是译文，回车复制 |
| 翻译窗口 | 搜「翻译」或 `translate` | 左右对照编辑长段落，可选源语言/目标语言、交换方向、自动翻译，复制译文，`Ctrl+Enter` 立即翻译 |

**提供器**：默认 [MyMemory](https://mymemory.translated.net/)，免费、不需要 Key。介意隐私或需要稳定额度时，可在设置里改用自建的 [LibreTranslate](https://github.com/LibreTranslate/LibreTranslate)，填接口地址（可选 API Key）。

语言方向自动判断：中文译成英文，其余默认译成中文（翻译窗口还能识别日文、韩文）。设置里还能配置**进程黑名单**（每行一个 exe）——在游戏或某些受保护程序里不想触发划词时，把进程加进去即可。设置页底部有中键诊断信息，长按没反应时先看这里。

![即时翻译](docs/images/translation.png)

## 文件转换

把文件**拖进搜索框**，或在资源管理器里复制后**粘贴**到搜索框，结果列表第一屏就是「转换为 X」；也可以搜「文件转换」打开完整的转换窗口，选输出目录、批量添加、合并 PDF。

| 来源 | 可转换为 | 说明 |
| --- | --- | --- |
| 图片 `png jpg jpeg webp avif tiff gif bmp svg ico` | `png jpg webp avif tiff gif bmp ico`、PDF | 按照片 EXIF 方向自动转正；GIF/WebP 互转保留动画；JPG/WebP/AVIF 可选质量；单文件上限 120 MB |
| 图片批量 → PDF | 一个多页 PDF | 每页一张，A4 居中缩放，横图自动横向排版 |
| `json` | `yaml`、`csv`、`xml` | |
| `yaml` / `yml` | `json` | |
| `csv` | `json`、`xlsx`、PDF | 读取时识别 BOM、UTF-16 和 GBK/GB18030；写出 CSV 带 BOM，中文 Windows 的 Excel 直接打开不乱码 |
| `md` / `markdown` | `html`、PDF | 表格、任务列表等 GFM 语法可用 |
| `html` / `htm`、`txt` | PDF | |
| `doc docx odt rtf` | PDF、DOCX、ODT、TXT、HTML | 需要文档转换组件（首次使用下载） |
| `xls xlsx ods` | PDF、XLSX、ODS、CSV | 转 PDF 可勾选「每个工作表缩到一页」；转 CSV 时每个工作表各输出一个文件 |
| `ppt pptx odp` | PDF、PPTX、ODP | 需要文档转换组件 |
| `pdf` | DOCX、PNG、JPG | 需要 PDF 转换组件；文字按段落还原、可编辑，扫描页先用内置 OCR 识别；转图片时每页一张，输出到同名文件夹 |

**关于两个按需下载的组件**（都装在当前用户目录，不需要管理员权限，不依赖本机 Office）：

- **文档转换组件**：LibreOffice 26.8.1，约 358 MB，来自 Document Foundation 官方镜像，下载后校验 SHA-256 再解包。
- **PDF 转换组件**：pdf2docx 及其 Python 运行环境，约 100 MB，来自 python.org 与 PyPI，每个文件都校验 SHA-256。

转换是串行的（一个 LibreOffice 配置不能并发），复杂表格、多栏排版、竖排文字仍可能需要手动调整。同名输出不会覆盖，会追加 ` (1)`、` (2)`。

## 工具窗口

| 工具 | 能力 |
| --- | --- |
| **文本对比** | 左右两栏对比，行级差异高亮并统计新增/删除；`F3` / `Shift+F3` 跳转差异；支持交换、清空、复制差异报告、两侧搜索；可直接把文本文件拖进来 |
| **hosts 切换** | 保存多套方案，勾选后「应用到系统」合并写入受控区块；支持互斥模式（同时只启用一套）、从 URL 导入远程方案、改动前备份原文件、权限不足时请求提权 |
| **预览** | 文件右键 →「预览」：图片、纯文本/代码、音频、视频、PDF 直接在窗口里看，不用打开别的程序 |
| **局域网互传** | 电脑开一个本地 HTTP 服务，手机扫码即用；手机上传的文件默认存到 `下载\Dockwisp`（可改），电脑端拖放即可把文件发给手机；下载打包成 zip 时上限 4 GB，上传上限 20 GB。服务只接受本机与同一局域网内的私有地址，访问链接里带随机令牌 |

## 插件

兼容 uTools 风格的 `plugin.json` 插件：

- 在「中心 → 插件」里添加插件目录（可多个），或安装 `.upx` / `.upxs` 离线插件包（gzip-ASAR 格式，校验文件数、体积和路径，拒绝越界与未知私有格式；同名插件不会被覆盖）。
- 插件可用 `features`、`cmds`、`base`/`regex`/`over` 匹配规则、preload（CommonJS）、本地 JSON 文档存储等能力。
- 完整支持情况见 [插件兼容矩阵](docs/compatibility.md)：`ubrowser`、账号、支付、AI、云同步这类官方私有服务不在兼容范围内。

> **安全提醒**：兼容模式给插件的是真实的 Node.js 与 Electron 能力，插件能读写你的文件。请只安装来源可信的插件。

## Dockwisp 中心

点搜索栏右侧的火苗图标，或按托盘菜单里的「设置」。左侧三页：

**设置**

| 卡片 | 可调项 |
| --- | --- |
| 呼出与启动 | 全局快捷键、截图快捷键、开机启动、窗口位置（可拖动并记住）、是否允许拖动窗口、主题（跟随系统/浅色/深色）、面板透明度 0–40%、快捷键与输入服务的健康状态 |
| 长按中键翻译 | 是否启用、长按阈值、翻译提供器、接口地址、API Key、进程黑名单、中键诊断 |
| 内容与索引 | 添加本地应用、添加索引目录、刷新索引、清空使用统计、已添加项目列表 |
| 检查更新 | 当前版本、最新版本、发布说明、下载并安装（校验 SHA-256）、查看发布页 |

**插件**：已安装插件网格、搜索、添加目录、安装离线包、刷新。

**快捷开关**：18 个系统开关，改注册表后按需广播设置变更或重启资源管理器。

| 分组 | 开关 |
| --- | --- |
| 桌面与资源管理器 | 隐藏「了解此图片」图标、恢复经典右键菜单、显示文件扩展名、显示隐藏文件、默认打开「此电脑」、不记录最近使用的文件 |
| 开始菜单与任务栏 | 关闭开始菜单网页搜索、任务栏时钟显示秒、关闭开始菜单推荐和广告、关闭提示与建议 |
| 输入与游戏 | 关闭粘滞键快捷方式、关闭鼠标加速、关闭 Xbox Game Bar |
| 系统 | 关闭系统自动更新、更新时不安装驱动、关闭快速启动、关闭休眠、启用长路径 |

部分开关需要管理员授权（关闭网页搜索、关闭自动更新等），切换后可能提示重启资源管理器或下次开机生效，界面会直接标出来。

## 快捷键

| 快捷键 | 作用 | 可改 |
| --- | --- | --- |
| `Alt+Space` | 呼出 / 收起启动器 | 是 |
| `Alt+Shift+S` | 截图 | 是 |
| 长按鼠标中键 | 翻译选中的文字 | 阈值可改，可禁用 |
| `↑` `↓` / `Enter` | 选择 / 执行结果 | 否 |
| `Esc` | 收起启动器（粘贴/拖入文件时第一次先清除文件标签） | 否 |
| 结果上右键 | 文件：预览、打开、打开所在目录、复制路径/文件名；可执行文件另有「以管理员身份运行」；任何结果都能「固定到主页」 | 否 |
| 截图内 `R` `E` `A` `P` `M` `T` | 矩形 / 椭圆 / 箭头 / 画笔 / 马赛克 / 文字 | 否 |
| 截图内 `Ctrl+Z` `Ctrl+C` `Ctrl+S` `Enter` `Esc` | 撤销 / 复制 / 保存 / 完成 / 取消 | 否 |
| 文本对比 `F3` `Shift+F3` | 下一处 / 上一处差异 | 否 |
| 翻译窗口 `Ctrl+Enter` `Esc` | 翻译 / 关闭 | 否 |

## 隐私与联网

默认离线的工作：应用搜索、文件搜索（Everything 在本机）、窗口切换、截图与标注、OCR、长截图、录屏、文件预览、图片与数据格式转换、文本对比、hosts 方案管理、局域网互传（仅局域网内）。

会联网的只有这些：

| 功能 | 目标 | 触发时机 |
| --- | --- | --- |
| 在线翻译 | `api.mymemory.translated.net`，或你自建的 LibreTranslate | 每次翻译 |
| 汇率换算 | `open.er-api.com` | 汇率缓存超过 12 小时后的首次换算 |
| 检查更新 | GitHub Releases（`api.github.com`） | 只在点「检查更新」时 |
| 文档转换组件 | `download.documentfoundation.org` | 首次把 Office 文件转成其它格式 |
| PDF 转换组件 | `python.org`、`files.pythonhosted.org` | 首次做 PDF → Word / 图片（约 100 MB） |

不需要账号，不收集使用数据，没有遥测。使用统计（频次、最近使用）只存在本机，随时可在设置里清空。

## 数据存放

所有配置都在 `%APPDATA%\Dockwisp`：

| 路径 | 内容 |
| --- | --- |
| `settings.json` | 快捷键、主题、翻译、固定项、自定义应用等全部设置 |
| `start-apps.json`、`usage.json` | 应用索引缓存、使用频次 |
| `hosts\profiles.json` | 你的 hosts 方案（系统 hosts 只在点「应用到系统」时改写，并留备份） |
| `plugins\`、`plugin-data\`、`plugin-files\` | 插件本体与插件数据 |
| `engines\` | 下载的 LibreOffice 与 pdf2docx 运行时 |
| `everything\`、`currency-rates.json` | 便携版 Everything 的可写副本、汇率缓存 |
| `logs\` | 诊断日志 |

卸载时：下载的转换引擎和便携版 Everything 会被清掉；`settings.json`、插件和使用记录会先问你要不要一起删，静默卸载则保留。应用内更新走静默升级，不会触发这些清理。

从早期版本（数据目录叫 `OpenDock`）升级时，设置、使用记录、插件、固定项和 Everything 配置会自动迁移过来。

## 从源码构建

需要：Windows 10/11 x64、Node.js（仓库在 Node.js 24 上开发和验证）、Visual Studio C++ Build Tools（含 x64 MSVC 工具链，`vswhere` 能找到即可）。

```powershell
npm install
npm run fetch:ocr-models   # 下载并校验固定版本的 PP-OCR 模型
npm start                  # 构建并运行
npm run dist               # 完整校验后打包到 release/Dockwisp-<version>-x64.exe
```

原生助手（鼠标中键/窗口列表、Everything 查询）和第三方二进制不随仓库提交，构建前按说明放到本地：

- [native/sdk/README.md](native/sdk/README.md) — Everything SDK（`Everything.h`、`Everything64.lib`、`Everything64.dll`）
- [native/portable/README.md](native/portable/README.md) — Everything 便携版（`Everything.exe`、`Everything.lng`）
- [native/ocr-models/README.md](native/ocr-models/README.md) — OCR 模型（`npm run fetch:ocr-models` 自动获取）

常用的 npm 脚本：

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

目录结构：

```
src/main/         Electron 主进程：窗口、IPC、搜索聚合、截图/录屏/转换/翻译控制器
src/renderer/     各窗口的 HTML / CSS / JS（启动器、截图、录屏、转换、对比、hosts、互传……）
src/core/         纯逻辑：匹配、计算与换算、文本工具、文件转换、hosts、diff、版本校验
src/translation/  翻译提供器与语言判定
src/preload/      暴露给渲染进程的受限 API
native/           C++ 助手（鼠标中键与窗口列表、Everything 查询）及其第三方依赖说明
scripts/          构建、打包、模型下载与校验、冒烟测试
tests/            单元测试
docs/             兼容矩阵与截图
```

仓库只提交源码、文档和配置；安装包、`dist*`、`temp/*`、第三方二进制都被忽略。最终产物固定为 `release/Dockwisp-<version>-x64.exe`，且只保留一个。

## 常见问题

**`Alt+Space` 没反应？**
多半被其它程序占用了。Dockwisp 会另外注册 `Ctrl+Space` 作为后备，也可以在设置里改成别的组合；设置页的「快捷键状态」会显示是否注册成功。

**第一次搜文件很慢？**
文件检索依赖 Everything 索引。没装 Everything 时用的是便携版，首次建立索引要几分钟，这期间界面显示索引进度；也可以在设置里添加索引目录，先用有限索引顶住。

**截图和 OCR 会上传吗？**
不会。OCR 模型随安装包分发，识别在本机完成，截图不会离开电脑。

**转 Office / PDF 时提示要下载？**
Office 与 PDF 互转依赖外部引擎，为了不让安装包涨到几百 MB，改成首次使用时下载，并校验 SHA-256。装好后长期有效，卸载时清理。

**长按中键没反应？**
部分程序（游戏、以管理员身份运行的窗口）不响应模拟选区读取。可以在设置里调低阈值、看诊断信息，或把这些进程加入黑名单避免误触发。

**粘贴文件没反应？**
从资源管理器复制的文件会显示成输入框里的文件标签。如果剪贴板被剪贴板同步、远程控制一类工具占用，可能读不到文件列表，先退出这类程序再试；直接用拖放也能达到同样效果。

**安装时提示「未知发布者」？**
安装包还没有商业代码签名，这是预期行为。请只从本仓库的 Releases 下载。

## 参与

- 发现问题或想要新功能，欢迎开 [Issue](../../issues)；提 bug 时附上版本号、复现步骤和「设置 → 中键诊断 / `logs`」里的相关日志。
- 改动请保持现有结构：纯逻辑放 `src/core`，窗口相关放 `src/main` + `src/renderer`，并补上 `tests/` 里对应的用例；提交前跑 `npm test`，合并前跑 `npm run verify`。

## 许可证

Dockwisp 基于 [MIT License](LICENSE) 开源。随应用分发的第三方组件及其许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，插件兼容范围见 [docs/compatibility.md](docs/compatibility.md)。
