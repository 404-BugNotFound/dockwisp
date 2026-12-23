# 文件转换

[← 返回 README](../README.md)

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

## 相关页面

- [工具窗口](tools.md)（图片压缩 / 缩放、文件哈希校验等）
- [搜索框](launcher.md)
- [隐私与联网](privacy.md)（转换组件下载地址）
