// 设置项索引：自动化测试的控件清单，也是以后设置搜索的数据源。
// 每个条目对应 index.html 里的一个控件；page 必须与控件所在的
// [data-settings-page] 一致；key 为 AppSettings 字段路径，动作按钮用 null。
(function (global) {
  const SETTINGS_INDEX = [
    // 通用
    { key: "launchAtLogin", selector: "#launch-at-login", page: "general", title: "开机启动", keywords: ["启动", "登录", "自启动", "login"] },
    { key: null, selector: "#reset-position", page: "general", title: "还原默认位置", keywords: ["窗口位置", "位置", "重置"] },
    { key: "windowDragEnabled", selector: "#window-drag-choices", page: "general", title: "窗口拖动", keywords: ["拖动", "移动", "drag"] },
    { key: null, selector: "#helper-state", page: "general", title: "输入服务状态", keywords: ["输入", "辅助", "helper"] },
    { key: "theme", selector: "#theme-choices", page: "general", title: "外观", keywords: ["主题", "浅色", "深色", "theme"] },
    { key: "panelTransparency", selector: "#panel-transparency", page: "general", title: "面板透明度", keywords: ["透明", "透明度", "transparency"] },

    // 快捷键
    { key: "hotkey", selector: "#hotkey", page: "hotkeys", title: "呼出 Dockwisp", keywords: ["快捷键", "呼出", "全局"] },
    { key: "screenshotHotkey", selector: "#screenshot-hotkey", page: "hotkeys", title: "截图快捷键", keywords: ["快捷键", "截图", "长截图"] },
    { key: "topmostHotkey", selector: "#topmost-hotkey", page: "hotkeys", title: "窗口置顶快捷键", keywords: ["快捷键", "置顶", "topmost"] },
    { key: "clipboardHotkey", selector: "#clipboard-hotkey", page: "hotkeys", title: "打开剪贴板历史", keywords: ["快捷键", "剪贴板", "clipboard"] },
    { key: "superPanelHotkey", selector: "#super-panel-hotkey", page: "hotkeys", title: "超级面板快捷键", keywords: ["快捷键", "超级面板", "super panel"] },
    { key: "rightLongPressSuperPanel", selector: "#right-long-press", page: "hotkeys", title: "长按右键呼出超级面板", keywords: ["鼠标", "右键", "长按", "超级面板"] },
    { key: "rightLongPressMs", selector: "#right-long-press-ms", page: "hotkeys", title: "长按右键触发时间", keywords: ["鼠标", "右键", "长按", "触发时间"] },

    // 翻译
    { key: "translationEnabled", selector: "#translation-enabled", page: "translation", title: "启用自动翻译", keywords: ["翻译", "中键", "长按"] },
    { key: "longPressMs", selector: "#long-press", page: "translation", title: "长按阈值", keywords: ["翻译", "阈值", "长按", "毫秒"] },
    { key: "processBlacklist", selector: "#process-blacklist", page: "translation", title: "进程黑名单", keywords: ["翻译", "黑名单", "进程", "exe"] },
    { key: "translation.provider", selector: "#translation-provider", page: "translation", title: "翻译提供器", keywords: ["翻译", "提供器", "MyMemory", "LibreTranslate"] },
    { key: "translation.endpoint", selector: "#translation-endpoint", page: "translation", title: "翻译接口地址", keywords: ["翻译", "接口", "地址", "endpoint", "url"] },
    { key: "translation.apiKey", selector: "#translation-key", page: "translation", title: "翻译 API Key", keywords: ["翻译", "密钥", "key", "token"] },
    { key: null, selector: "#translation-diagnostics", page: "translation", title: "中键诊断", keywords: ["翻译", "诊断", "中键"] },

    // 剪贴板
    { key: "clipboardEnabled", selector: "#clipboard-enabled", page: "clipboard", title: "记录剪贴板历史", keywords: ["剪贴板", "历史", "记录", "clipboard"] },
    { key: null, selector: "#clear-clipboard", page: "clipboard", title: "清空剪贴板历史", keywords: ["剪贴板", "清空", "删除"] },

    // 截图与录屏
    { key: "recordQuality", selector: "#record-quality", page: "record", title: "录屏画质", keywords: ["录屏", "画质", "视频", "比特率"] },
    { key: "ffmpegPath", selector: "#ffmpeg-path", page: "record", title: "FFmpeg 路径", keywords: ["ffmpeg", "路径", "视频"] },
    { key: null, selector: "#browse-ffmpeg", page: "record", title: "选择 ffmpeg.exe", keywords: ["ffmpeg", "浏览", "路径"] },

    // 本地内容
    { key: null, selector: "#add-item", page: "content", title: "添加本地应用", keywords: ["本地内容", "添加", "应用", "exe"] },
    { key: null, selector: "#add-directory", page: "content", title: "添加索引目录", keywords: ["本地内容", "目录", "索引"] },
    { key: null, selector: "#refresh-index", page: "content", title: "刷新索引", keywords: ["本地内容", "刷新", "索引"] },
    { key: null, selector: "#clear-usage", page: "content", title: "清空使用统计", keywords: ["本地内容", "使用统计", "频率"] },
    { key: null, selector: "#content-drop-zone", page: "content", title: "拖放添加应用", keywords: ["本地内容", "拖放", "添加", "应用"] },
    { key: "customLaunchItems", selector: "#custom-items-list", page: "content", title: "已添加项目", keywords: ["本地内容", "自定义", "应用", "索引目录"] },

    // 快捷短语 / 网页快开 / 别名
    { key: "quickPhrases", selector: "#phrase-form", page: "phrases", title: "快捷短语", keywords: ["短语", "缩写", "文本", "粘贴"] },
    { key: "webShortcuts", selector: "#web-form", page: "web", title: "网页快开", keywords: ["网页", "搜索", "关键字", "网址"] },
    { key: null, selector: "#web-reset", page: "web", title: "恢复默认网页快开", keywords: ["网页快开", "恢复默认", "重置"] },
    { key: "shortcutBindings", selector: "#binding-list", page: "bindings", title: "别名与快捷键", keywords: ["别名", "快捷键", "绑定", "结果"] },

    // 插件 / 快捷开关 / 关于与更新
    { key: null, selector: "#add-plugin", page: "plugins", title: "添加插件目录", keywords: ["插件", "目录", "添加"] },
    { key: null, selector: "#install-plugin", page: "plugins", title: "安装离线插件", keywords: ["插件", "安装", "离线"] },
    { key: null, selector: "#refresh-plugins", page: "plugins", title: "刷新插件", keywords: ["插件", "刷新"] },
    { key: null, selector: "#plugin-search", page: "plugins", title: "搜索插件", keywords: ["插件", "搜索", "筛选"] },
    { key: null, selector: "#quick-toggle-list", page: "toggles", title: "快捷开关", keywords: ["快捷开关", "系统设置", "Windows"] },
    { key: null, selector: "#check-update", page: "about", title: "检查更新", keywords: ["更新", "版本", "升级", "release"] },
  ];
  global.DOCKWISP_SETTINGS_INDEX = SETTINGS_INDEX;
  if (typeof module !== "undefined" && module.exports) module.exports = SETTINGS_INDEX;
})(typeof window !== "undefined" ? window : globalThis);
