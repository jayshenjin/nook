# Nook · 截图即记录

一款 macOS 桌面灵感收集小工具。看到想记下的东西，框一下、写一句，就收进桌面角落。记录与截图全部保存在本机，不上传任何服务器。

<p align="center">
  <img src="preview/展示-角落集合.png" width="240" alt="桌面角落集合" />
  <img src="preview/展示-输入面板.png" width="240" alt="截图后的输入面板" />
</p>

<p align="center">
  <img src="preview/展示-胶囊.png" width="260" alt="收起态的桌面胶囊" />
</p>

## 它能做什么

- **三种方式随手记**：系统截图落盘自动捕获、截图到剪贴板自动识别、`⌘⇧8` 框选截图
- **读得懂截图**：本机 Apple Vision OCR 提取图中网址、翻译图中外文，译文直接覆盖在图片对应位置
- **收得进角落**：桌面右下角胶囊常驻，悬停展开成卡片列表，离开自动收回；支持大图预览、备注、标签、待办勾选、灰调完成态
- **像一个正经 macOS 应用**：Dock 图标、深浅色自适应菜单栏图标、开机自启、系统圆角图标网格
- **数据全本地**：记录和截图存在 `~/Library/Application Support/nook/`

## 快速开始

要求 macOS（Apple Silicon）、Node.js 18+、Xcode Command Line Tools。

```bash
git clone https://github.com/jayshenjin/nook.git
cd nook
npm install
npm start
```

`nookocr/nookocr` 是已编译好的 Swift 二进制，开箱即用。如需重新编译：

```bash
swiftc -O nookocr/main.swift -o nookocr/nookocr
```

打包成独立 `.app`：

```bash
npm run package:mac     # 产物：dist/Nook.app
```

> 若打包后要装到 `/Applications`，注意 `src/login-item.js` 里的 `APP_PATH` 与 `scripts/set-icon.sh` 里的 `APP` 默认指向 `/Applications/Nook.app`，改成你的实际路径即可。

## 使用

### 三种方式触发（截图后自动弹出输入面板）

1. **系统截图自动捕获（最省事）**：用 `⌘⇧3` 全屏 / `⌘⇧4` 框选，图片一落盘 Nook 就弹出输入面板。截图存到其它目录也能识别（自动读取系统的截图保存位置）。
2. **剪贴板截图**：用 `⌃⇧⌘4` 把截图截到剪贴板，检测到新图片同样自动弹出。
3. **Nook 框选截图**：按 `⌘⇧8`，屏幕变暗后拖动框选区域，松手即弹出输入面板（可顺带抓取当前网页链接）。

> Nook 常驻运行，菜单栏有单色剪刀图标，Dock 里也有应用图标（点 Dock 图标可唤出角落集合）。菜单栏可开关「截图后自动弹出」。

### 输入面板

- 顶部按原始比例完整显示截图，**点击图片查看大图**：大图铺满整个画布，右上角关闭
- 写备注（第一行会作为卡片标题），点标签快速分类（灵感 / 待读 / 参考 / 问题）
- **提取图中链接**：本机 OCR 识别截图文字，自动把网址填入链接框，多个链接会全部填入
- **翻译图中文字**：识别后翻译，译文按 OCR 坐标直接覆盖在图片对应位置，不再另开显示区
  - OCR 完全在本机运行（Apple Vision），结果会缓存，提取链接和翻译共用一次识别
  - 翻译走网络（MyMemory 免费接口），长文本自动分段处理
- 链接也可手动粘贴，或点「抓取当前网页」读取 Safari / Chrome / Edge 当前标签页
- 左下角齿轮：开机自动启动开关
- `⌘ + Enter` 保存，或点「收进角落」；`Esc` 取消

### 角落集合

- 默认在屏幕右下角，收起时是一个纯圆角小胶囊，显示记录条数
- **悬停展开 / 离开收起**：鼠标移到胶囊上自动展开成卡片列表，移开约 0.6 秒后缩回（看详情、拖拽缩放、截图时不会收起）；可在菜单栏关掉「悬停展开·离开收起」
- 点标题栏「—」手动收起；胶囊右侧的电源图标、或展开态底栏小字旁的退出按钮可直接退出，**胶囊上右键**也有「展开 Nook / 退出 Nook」菜单
- 拖动顶部横条可移动到屏幕任意角落；拖动右下角自由缩放，尺寸会被记住
- 点卡片看大图和完整备注，可返回、打开链接、在 Finder 中显示原图、修改备注、删除（删除有与整体风格统一的二次确认）
- 勾选完成的项目整体转灰（灰纸底、灰图钉、灰勾、灰度缩略图、删除线）
- 位置、大小、收起 / 展开状态都会记住

### 菜单栏

右上角的单色剪刀图标（template 图标，自动适配深浅色菜单栏）：框选截图、显示 / 隐藏集合、开机自动启动、悬停展开·离开收起、截图后自动弹出、打开数据文件夹、权限设置、退出。

### 开机自启

在输入面板左下角齿轮，或菜单栏菜单里切换。开启时写入 LaunchAgent `~/Library/LaunchAgents/app.nook.plist`，登录时自动在后台启动；关闭时删除该文件。

## 首次使用需要授权

框选截图（`⌘⇧8`）依赖 macOS 屏幕录制权限：

1. 第一次按 `⌘⇧8` 时系统会弹出权限提示，点「允许」；
2. 若没弹窗或被拒绝，打开「系统设置 → 隐私与安全性 → 屏幕录制」，把 Nook 打开。

抓取网页链接依赖「自动化」权限，第一次点「抓取当前网页」时允许即可。

> 不想授权屏幕录制，用系统截图到剪贴板（`⌃⇧⌘4`）即可，功能完全一样。

## 数据位置

- 记录：`~/Library/Application Support/nook/items.json`
- 截图：`~/Library/Application Support/nook/images/`

## 快捷键

| 操作 | 快捷键 |
|---|---|
| 框选截图 | `⌘ ⇧ 8` |
| 保存输入 | `⌘ Enter` |
| 取消 | `Esc` |

## 项目结构

```
nook/
├── src/
│   ├── main.js          主进程：窗口、快捷键、截图监听、OCR/翻译、存储
│   ├── preload.js       IPC 桥接
│   ├── login-item.js    LaunchAgent 开机自启
│   ├── overlay.html     框选遮罩
│   ├── panel.html       截图后的输入面板
│   └── collection.html  桌面角落集合与详情
├── nookocr/             Swift + Vision OCR 工具（含编译好的二进制）
├── assets/              应用图标 icns / iconset / 菜单栏模板图标
├── scripts/set-icon.sh  图标替换（macOS 图标网格 + Dock 缓存刷新）
├── preview/             界面截图
└── package.json
```

## 实现要点

- Electron 主进程 + `preload.js` contextBridge IPC，渲染层关闭 `nodeIntegration`
- 所有窗口无边框，`-webkit-app-region: drag` 交互元素需 `no-drag`；拖动靠主进程轮询 `screen.getCursorScreenPoint()` + `setPosition`
- 胶囊态窗口 `hasShadow: false`，避免 44px 小窗口出现叠加外框
- Swift Vision 输出归一化 boundingBox（原点左下），CSS 换算 `top = (1 - y - h) × 100%`
- MyMemory 翻译 API 不支持 `auto` 源语言，固定 `en|zh-CN`（反向为 `zh-CN|en`）
- 应用图标按 macOS 网格：1024 画布内 824×824 实体、四周各留 100px 透明，圆角复用系统 Finder 图标的 alpha 轮廓
- 菜单栏使用 22pt 纯黑 + alpha 的 template 图标并 `setTemplateImage(true)`，与应用大图标严格区分
- 图标替换脚本会同步更新应用包内多处图标、重新 ad-hoc 签名，并重写 Dock 固定项的书签快照以刷新缓存

## License

MIT
