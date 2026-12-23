# 隐私与联网

[← 返回 README](../README.md)

默认离线的工作：应用搜索、文件搜索（Everything 在本机）、窗口切换、端口占用查询（本机 netstat）、本机 IP / 网卡信息、超级面板取词（本机 UI Automation 与模拟复制）、截图与标注、OCR、长截图、录屏、文件预览、图片与数据格式转换、文本对比、hosts 方案管理、局域网互传（仅局域网内）。

会联网的只有这些：

| 功能 | 目标 | 触发时机 |
| --- | --- | --- |
| 在线翻译 | `api.mymemory.translated.net`，或你自建的 LibreTranslate | 每次翻译 |
| 汇率换算 | `open.er-api.com` | 汇率缓存超过 12 小时后的首次换算 |
| 查询外网 IP | `api.ipify.org` | 只在选中「查询外网 IP」时 |
| 检查更新 | GitHub Releases（`api.github.com`） | 只在「设置 → 关于与更新」点「检查更新」时 |
| 文档转换组件 | `download.documentfoundation.org` | 首次把 Office 文件转成其它格式 |
| PDF 转换组件 | `python.org`、`files.pythonhosted.org` | 首次做 PDF → Word / 图片（约 100 MB） |

不需要账号，不收集使用数据，没有遥测。使用统计（频次、最近使用）只存在本机，随时可在「设置 → 本地内容」点「清空使用统计」清空。

## 数据存放

所有配置都在 `%APPDATA%\Dockwisp`：

| 路径 | 内容 |
| --- | --- |
| `settings.json` | 快捷键、主题、翻译、固定项、自定义应用、剪贴板/超级面板开关、快捷短语、网页快开、别名与快捷键绑定等全部设置 |
| `start-apps.json`、`usage.json` | 应用索引缓存、使用频次 |
| `hosts\profiles.json` | 你的 hosts 方案（系统 hosts 只在点「应用到系统」时改写，并留备份） |
| `plugins\`、`plugin-data\`、`plugin-files\` | 插件本体与插件数据 |
| `engines\` | 下载的 LibreOffice 与 pdf2docx 运行时 |
| `everything\`、`currency-rates.json` | 便携版 Everything 的可写副本、汇率缓存 |
| `logs\` | 诊断日志 |
| `clipboard\` | 剪贴板历史（DPAPI 加密的索引与图片） |
| `notes\notes.json` | 便签内容（系统支持时 DPAPI 加密） |

搜索输入与绘制耗时记录在 `%APPDATA%\Dockwisp\logs\search.log`。该日志只记录阶段名称、耗时和结果数量，不记录搜索框查询内容或剪贴板内容。

卸载时：下载的转换引擎和便携版 Everything 会被清掉；`settings.json`、插件和使用记录会先问你要不要一起删，静默卸载则保留。应用内更新走静默升级，不会触发这些清理。

从早期版本（数据目录叫 `OpenDock`）升级时，设置、使用记录、插件、固定项和 Everything 配置会自动迁移过来。

## 相关页面

- [Dockwisp 中心（设置）](settings.md)
- [文件转换](conversion.md)
- [常见问题](faq.md)
