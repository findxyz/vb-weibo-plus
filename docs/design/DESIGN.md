---
version: alpha
name: vb-weibo-plus
description: >-
  微博辅助客户端 vb-weibo-plus 的双皮肤设计体系：“蔚蓝拟物”桌面窗格皮肤（chat.css）
  与“现代极简 shadcn/ui”博文阅读皮肤（post.css）。chat 令牌沿用源码，post 采用
  UI SDK 无样式组件与 shadcn/ui 预设 b1ZjA4vKa（base-lyra、taupe 暖灰中性色与皇家蓝主强调色）
  浅色／深色 OKLCH 语义令牌，作为界面扩展与一致性的唯一令牌依据。
colors:
  primary: "#086ce0"
  primary-strong: "#034fbf"
  primary-soft: "#dff0ff"
  surface: "#ffffff"
  surface-subtle: "#f3f8fc"
  border: "#98bde0"
  border-strong: "#6f9fc9"
  text: "#101820"
  muted: "#607486"
  danger: "#b42318"
  focus: "#ffb020"
  frame: "#075fd2"
  link: "#1677ff"
  success-hint: "#52c41a"
  error-hint: "#f5222d"
  mark: "#fff0a8"
  amber: "#f4a51d"
  amber-deep: "#e5a11b"
  amber-bg: "#fff8d9"
  paused-text: "#9a6200"
  paused-bg: "#fff7e6"
  titlebar-top: "#1394fa"
  titlebar-upper: "#0879ed"
  titlebar-deep: "#0060d8"
  titlebar-bottom: "#006bea"
  titlebar-text-shadow: "#003692"
  sidebar-from: "#dcefff"
  sidebar-to: "#bedcf3"
  sidebar-text: "#16375a"
  heading-from: "#fafdff"
  heading-to: "#d8eafa"
  heading-alt-to: "#e1effa"
  active-to: "#eaf6ff"
  avatar-from: "#4ba7ec"
  avatar-to: "#0864c6"
  avatar-border-sm: "#789bb8"
  avatar-border-md: "#6c9ec7"
  avatar-border-lg: "#6494bd"
  bubble-border: "#a7bdcd"
  bubble-text: "#16242f"
  meta-text: "#637889"
  chip-text: "#486b88"
  system-bg: "#e1e3e6"
  system-text: "#45494d"
  admin-bg: "#fff3e0"
  admin-border: "#f0c78a"
  bar-bg: "#edf6fc"
  filter-text: "#355b7c"
  row-line: "#d5e4ef"
  row-line-soft: "#d2e1ec"
  result-hover: "#edf7ff"
  tool-to: "#dceaf5"
  tool-border: "#7f9fba"
  close-from: "#ff9a73"
  close-to: "#e63c20"
  window-from: "#70bcf8"
  window-to: "#176fce"
  immersive-from: "#7cc6f7"
  immersive-to: "#0f6cbd"
  immersive-active-from: "#fcd34d"
  immersive-active-to: "#d97706"
  toggle-from: "#86efac"
  toggle-to: "#16a34a"
  desktop-backdrop: "#b9d8f2"
  search-border: "#8badca"
  search-bg: "#e8f3fb"
  media-border: "#91abc0"
  media-bg: "#16232d"
  emoji-hover: "#eef4fb"
  filter-panel-from: "#e7f3fc"
  filter-panel-to: "#d1e6f7"
  post-background: "oklch(1 0 0)"
  post-sidebar: "oklch(0.986 0.002 67.8)"
  post-card: "oklch(1 0 0)"
  post-popover: "oklch(1 0 0)"
  post-foreground: "oklch(0.147 0.004 49.3)"
  post-primary: "oklch(0.488 0.243 264.376)"
  post-primary-foreground: "oklch(0.97 0.014 254.604)"
  post-primary-hover: "oklch(0.424 0.199 265.638)"
  post-primary-soft: "oklch(0.955 0.028 258)"
  post-sidebar-primary: "oklch(0.546 0.245 262.881)"
  post-muted: "oklch(0.96 0.002 17.2)"
  post-muted-foreground: "oklch(0.51 0.02 43.1)"
  post-accent: "oklch(0.96 0.002 17.2)"
  post-border: "oklch(0.922 0.005 34.3)"
  post-border-strong: "oklch(0.84 0.008 38)"
  post-ring: "oklch(0.546 0.245 262.881)"
  post-link: "oklch(0.488 0.243 264.376)"
  post-destructive: "oklch(0.577 0.245 27.325)"
  post-destructive-soft: "oklch(0.971 0.013 17.38)"
  post-destructive-border: "oklch(0.885 0.062 18.334)"
  post-verified: "oklch(0.666 0.179 58.318)"
  post-success: "oklch(0.527 0.154 150.069)"
  post-mark-bg: "oklch(0.945 0.129 101.54)"
  post-mark-fg: "oklch(0.147 0.004 49.3)"
  post-highlight: "oklch(0.945 0.036 258)"
  post-surface-hover: "oklch(0.935 0.004 34.3)"
  post-text-secondary: "oklch(0.214 0.009 43.1)"
  post-placeholder: "oklch(0.547 0.021 43.1)"
  post-ring-soft: "oklch(0.546 0.245 262.881 / 20%)"
  post-success-border: "oklch(0.871 0.15 154.449)"
  post-backdrop: "rgb(9 9 11 / 50%)"
  post-viewer-backdrop: "rgb(9 9 11 / 90%)"
  post-overlay-control-bg: "rgb(24 24 27 / 78%)"
  post-overlay-control-fg: "#fafafa"
  post-overlay-control-border: "rgb(255 255 255 / 22%)"
  post-dark-background: "oklch(0.147 0.004 49.3)"
  post-dark-sidebar: "oklch(0.214 0.009 43.1)"
  post-dark-card: "oklch(0.214 0.009 43.1)"
  post-dark-popover: "oklch(0.214 0.009 43.1)"
  post-dark-foreground: "oklch(0.986 0.002 67.8)"
  post-dark-primary: "oklch(0.424 0.199 265.638)"
  post-dark-primary-foreground: "oklch(0.97 0.014 254.604)"
  post-dark-primary-hover: "oklch(0.488 0.243 264.376)"
  post-dark-primary-soft: "oklch(0.28 0.075 262)"
  post-dark-sidebar-primary: "oklch(0.623 0.214 259.815)"
  post-dark-muted: "oklch(0.268 0.011 36.5)"
  post-dark-muted-foreground: "oklch(0.714 0.014 41.2)"
  post-dark-accent: "oklch(0.268 0.011 36.5)"
  post-dark-border: "oklch(1 0 0 / 10%)"
  post-dark-border-strong: "oklch(1 0 0 / 18%)"
  post-dark-ring: "oklch(0.623 0.214 259.815)"
  post-dark-link: "oklch(0.707 0.165 254.624)"
  post-dark-destructive: "oklch(0.704 0.191 22.216)"
  post-dark-destructive-soft: "oklch(0.24 0.06 20)"
  post-dark-destructive-border: "oklch(0.42 0.12 22)"
  post-dark-verified: "oklch(0.769 0.188 70.08)"
  post-dark-success: "oklch(0.792 0.209 151.711)"
  post-dark-highlight: "oklch(0.26 0.068 262)"
  post-dark-mark-bg: "oklch(0.476 0.114 61.907)"
  post-dark-mark-fg: "oklch(0.987 0.026 102.212)"
  post-dark-surface-hover: "oklch(0.315 0.012 38)"
  post-dark-text-secondary: "oklch(0.85 0.008 45)"
  post-dark-placeholder: "oklch(0.714 0.014 41.2)"
  post-dark-ring-soft: "oklch(0.623 0.214 259.815 / 26%)"
  post-dark-success-border: "oklch(0.42 0.12 150)"
  post-dark-backdrop: "rgb(0 0 0 / 70%)"
  post-dark-viewer-backdrop: "rgb(0 0 0 / 92%)"
  post-dark-overlay-control-bg: "rgb(24 24 27 / 88%)"
  post-dark-overlay-control-fg: "#fafafa"
  post-dark-overlay-control-border: "rgb(255 255 255 / 20%)"

typography:
  app-title:
    fontFamily: 'Tahoma, "Microsoft YaHei", "Microsoft JhengHei", SimSun, sans-serif'
    fontSize: 18px
    fontWeight: 700
    letterSpacing: "0.4px"
  panel-title:
    fontFamily: 'Tahoma, "Microsoft YaHei", "Microsoft JhengHei", SimSun, sans-serif'
    fontSize: 17px
    fontWeight: 700
  group-title:
    fontFamily: 'Tahoma, "Microsoft YaHei", "Microsoft JhengHei", SimSun, sans-serif'
    fontSize: 20px
    fontWeight: 700
  body-text:
    fontFamily: 'Tahoma, "Microsoft YaHei", "Microsoft JhengHei", SimSun, sans-serif'
    fontSize: 15px
    lineHeight: 1.55
  meta-text:
    fontFamily: 'Tahoma, "Microsoft YaHei", "Microsoft JhengHei", SimSun, sans-serif'
    fontSize: 12px
    lineHeight: 1.4
  post-content:
    fontFamily: 'QuoteFallback, system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif'
    fontSize: 15px
    lineHeight: 24px
  retweet-content:
    fontFamily: 'QuoteFallback, system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif'
    fontSize: 14px
    lineHeight: 24px
  post-ui:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 14px
    fontWeight: 500
  post-heading:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
    fontSize: 16px
    fontWeight: 600
rounded:
  sm: 3px
  md: 4px
  control: 5px
  pill: 999px
  post-sm: 6px
  post-md: 8px
  post-lg: 10px
  post-xl: 12px
  post-avatar: 9999px
  post-feed: 0px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 18px
  titlebar: 38px
  sidebar: 280px
  toolbar: 48px
components:
  titlebar:
    backgroundColor: "{colors.titlebar-top}"
    textColor: "#ffffff"
    height: 38px
    typography: "{typography.app-title}"
  window-control:
    backgroundColor: "{colors.window-from}"
    textColor: "#ffffff"
    width: 28px
    height: 26px
    rounded: "{rounded.control}"
  titlebar-close:
    backgroundColor: "{colors.close-from}"
    textColor: "#ffffff"
    width: 28px
    height: 26px
    rounded: "{rounded.control}"
  tool-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    height: 32px
    rounded: "{rounded.sm}"
  fab-new-messages:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: 16px
  search-input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    height: 34px
    rounded: "{rounded.sm}"
  bubble:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.bubble-text}"
    typography: "{typography.body-text}"
    rounded: "{rounded.md}"
  attitude-chip:
    backgroundColor: "{colors.surface-subtle}"
    textColor: "{colors.chip-text}"
    rounded: "{rounded.pill}"
  attitude-chip-selected:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary-strong}"
    rounded: "{rounded.pill}"
  system-message:
    backgroundColor: "{colors.system-bg}"
    textColor: "{colors.system-text}"
    rounded: 2px
  admin-message:
    backgroundColor: "{colors.admin-bg}"
    textColor: "{colors.bubble-text}"
    rounded: "{rounded.md}"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
  post-card:
    backgroundColor: "transparent"
    textColor: "{colors.post-foreground}"
    typography: "{typography.post-content}"
    rounded: "{rounded.post-feed}"
  retweet-note:
    backgroundColor: "{colors.post-muted}"
    textColor: "{colors.post-foreground}"
    typography: "{typography.retweet-content}"
    rounded: "{rounded.post-lg}"
  post-button:
    backgroundColor: "{colors.post-background}"
    textColor: "{colors.post-foreground}"
    height: 32px
    rounded: "{rounded.post-sm}"
  post-button-primary:
    backgroundColor: "{colors.post-primary}"
    textColor: "{colors.post-primary-foreground}"
    height: 34px
    rounded: "{rounded.post-sm}"
  post-input:
    backgroundColor: "{colors.post-background}"
    textColor: "{colors.post-foreground}"
    height: 36px
    rounded: "{rounded.post-sm}"

---

## 概览

两套皮肤相互独立，令牌不得混用，两份 CSS 均通过 `frontend/scripts/check-boundaries.mjs` 的单文件令牌自包含校验。组件实样见 [style-guide.html](style-guide.html)。

| 皮肤 | 样式文件 | 页面 | 风格要点 |
|------|----------|------|----------|
| 蔚蓝拟物 | `frontend/src/chat/chat.css` | chat | Windows Aero 桌面窗格、蓝色高光渐变、浅色气泡；局部浮层（版本更新、表态选择器）使用 `@ui-sdk/react/popover` |
| 现代极简 shadcn/ui | `frontend/src/post/post.css` | post | `@ui-sdk/react` 无样式组件、`lucide-react` 图标、shadcn/ui 预设 `b1ZjA4vKa`（`base-lyra`、`taupe` 暖灰中性色、皇家蓝主强调色）；全视口三栏阅读工作台 |

- post 默认浅色主题，支持切换深色主题并持久化到 `localStorage`（`frontend/src/post/usePostTheme.ts`）。

## 色彩

### chat

- YAML 中无 `post-` 前缀的颜色令牌均属 chat，在 `chat.css` 的 `:root` 中定义为同名 CSS 变量（如 `titlebar-top` → `--titlebar-top`）。
- 仅三项存在命名映射：`primary`／`primary-strong`／`primary-soft` 在源码中对应 `--accent`／`--accent-strong`／`--accent-soft`。

### post

- 仅使用 `post-` 前缀令牌，在 `post.css` 中映射为自包含的语义 CSS 变量：`:root` 定义浅色值，`:root[data-theme="dark"]` 覆盖深色值。
- 深色令牌名在 `post-` 后加 `dark-`（如 `post-primary` → `post-dark-primary`）。
- 色值源自预设 `b1ZjA4vKa`，以 OKLCH 为主；遮罩与浮层控件使用 `rgb()`。

| CSS 变量 | 浅色令牌 | 用途 |
|----------|----------|------|
| `--surface` | `post-background` | 正文画布、按钮与输入框底色 |
| `--bg` | `post-sidebar` | 左右侧栏与评论区暖灰底色 |
| `--card`／`--popover` | `post-card`／`post-popover` | 弹窗、浮层与状态卡片底色 |
| `--surface-muted`／`--accent` | `post-muted`／`post-accent` | 转发底色、计数徽章与按钮悬停底 |
| `--surface-hover` | `post-surface-hover` | 博主列表、评论操作等行项悬停底 |
| `--text`／`--muted` | `post-foreground`／`post-muted-foreground` | 主正文与次要元信息文字 |
| `--text-secondary` | `post-text-secondary` | 博主列表项、转发正文、点赞与评论按钮文字 |
| `--placeholder` | `post-placeholder` | 输入框占位文字 |
| `--primary`／`--primary-fg`／`--primary-hover` | `post-primary`／`post-primary-foreground`／`post-primary-hover` | 蓝色主提交按钮、选中博主、日历选中日、点赞选中态及其悬停 |
| `--sidebar-primary`／`--primary-soft` | `post-sidebar-primary`／`post-primary-soft` | 进度条、日历内容圆点、转发左侧蓝线与柔和蓝底 |
| `--border`／`--border-strong` | `post-border`／`post-border-strong` | 面板细分隔线／控件描边 |
| `--ring`／`--ring-soft` | `post-ring`／`post-ring-soft` | 键盘焦点环／输入框聚焦外发光 |
| `--link` | `post-link` | 正文链接、转发作者与版本更新提示点 |
| `--destructive`／`--destructive-soft`／`--destructive-border` | `post-destructive` 系列 | 错误提示、告警文字与登录失效卡片 |
| `--verified` | `post-verified` | 认证图标 |
| `--success`／`--success-border` | `post-success`／`post-success-border` | 同步成功指示与下载提示 |
| `--highlight-bg`／`--highlight-fg`／`--highlight-flash` | `post-mark-bg`／`post-mark-fg`／`post-highlight` | 搜索命中高亮与定位闪亮 |
| `--backdrop`／`--viewer-backdrop` | `post-backdrop`／`post-viewer-backdrop` | 弹窗遮罩／原图查看器遮罩 |
| `--overlay-control-bg`／`-fg`／`-border` | `post-overlay-control-*` | 查看器与视频播放上的半透明控件 |

- 经实算验证，正文与次要文字在浅色、深色画布／侧栏／次级面上的对比度均高于 5.1:1，满足 WCAG AA（≥ 4.5:1）。
- 禁用控件降低不透明度：高级搜索按钮为 `0.5`，点赞、评论、加载更多、版本提示等次级按钮为 `0.55`。

## 字型

- **chat**：全部使用 Tahoma 字体栈，字号与字重见 YAML（`app-title`、`panel-title`、`group-title`、`body-text`、`meta-text`）。
- **post**：
  - UI、标题与昵称：`--font-sans`（YAML `post-ui`），页面基准 14px／1.5。
  - 正文与评论正文：`--post-body-font`（YAML `post-content`）。
  - `QuoteFallback` 仅覆盖 `U+2018-2019`、`U+201C-201D` 引号，本机来源为 Georgia、SimSun，不下载字体。

| post 文字角色 | 字号／字重或行高 |
|---------------|------------------|
| 普通正文 | 15px／24px |
| 转发正文 | 14px／24px |
| 评论正文 | 14px／22px |
| 面板标题 | 16px／600 |
| 正文作者、博主昵称 | 15px／600 |
| 博主列表项 | 14px／500 |
| 元信息与计数 | 12px，启用 `tabular-nums` |

## 布局

### post

| 项目 | 取值 |
|------|------|
| 最小窗口 | 900×560，全视口（`100% × 100%`），无外层留白与背景壁纸 |
| 三栏宽度 | 左栏博主管理 312px、中栏博文流自适应、右栏日期面板 280px |
| 窄屏（视口 ≤ 1100px） | 260px／自适应／248px |
| 顶栏 | 三栏统一 64px，同一条 1px `--border` 底线贯穿 |
| 栏间分隔 | 1px `--border` 纵向分隔线 |
| 正文最大宽度 | 760px，宽屏居中，保证中文阅读行宽 |
| 头像 | 博文 40px、博主列表 34px、一级评论 32px、楼中楼回复 24px，均为圆形 |

- 中栏与左右侧栏各自独立滚动，博主列表占满左栏剩余高度，左栏底部放置版本更新入口。
- 右栏顶栏右侧放置浅色／深色主题切换图标按钮；中栏顶栏右侧放置高级搜索与微博群聊按钮。
- 元信息位于正文与媒体之后，与点赞开关、评论按钮及“查看原文”同行。

### chat

- 标题栏 38px、侧栏 280px（底部放置版本更新栏）、工具栏 48px、输入区 154px，最小视口 900px。
- 群聊问答以右下角悬浮角色入口（`.phoenix-companion`）唤起 Aero 浮窗（`.phoenix-qa-dialog`，最大 518×540px），内含可折叠会话抽屉与智能体配置视图。

## 层次与形状

### post 圆角

| 变量 | 取值 | 用途 |
|------|------|------|
| `--radius-sm` | 6px | 按钮、输入框、版本更新触发按钮 |
| `--radius-md` | 8px | 图片缩略图、列表项、下拉菜单、更新摘要块 |
| `--radius-lg` | 10px | 转发面板、评论区、状态卡片、版本更新浮层 |
| `--radius-xl` | 12px | 模态对话框 |
| `--radius-full` | 9999px | 头像、徽章、提示点 |

连续博文流为直角（`post-feed: 0px`），无外层卡片投影。

### post 描边与投影

- 控件描边为 1px `--border-strong`，面板与条目分隔为 1px `--border`。

| 变量 | 浅色 | 深色 | 用途 |
|------|------|------|------|
| `--shadow-sm` | `0 1px 2px rgb(9 9 11 / 5%)` | `0 1px 2px rgb(0 0 0 / 45%)` | 描边按钮与输入控件 |
| `--shadow-md` | `0 6px 16px rgb(9 9 11 / 9%), 0 1px 3px rgb(9 9 11 / 5%)` | `0 8px 20px rgb(0 0 0 / 50%)` | 下拉菜单、版本更新浮层 |
| `--shadow-lg` | `0 20px 44px rgb(9 9 11 / 16%), 0 4px 12px rgb(9 9 11 / 6%)` | `0 24px 48px rgb(0 0 0 / 70%)` | 模态对话框 |

- 弹窗遮罩 `--backdrop` 配合 `backdrop-filter: blur(2px)`；原图查看器遮罩 `--viewer-backdrop` 不模糊，操作控件为半透明深色圆形按钮与药丸计数器。
- 键盘焦点环：`outline: 2px solid var(--ring)`，`outline-offset: 2px`；输入框聚焦时外加 `0 0 0 3px var(--ring-soft)`。

### chat

延续既有 inset 高光暗边、2–5px 复古圆角与三级蓝灰投影，不受 post 影响。

## 组件

### 通用约定

- `post.css` 与 `chat.css` 顶部均声明 `@layer ui-sdk;`，样式全部自包含，不引入 Tailwind CSS。
- `@ui-sdk/react` 无样式原语均通过 `data-slot` 与状态属性（`data-open`、`data-selected`、`data-pressed`、`data-disabled`、`data-starting-style`、`data-ending-style`）着色。
- `post` 页图标统一使用 `lucide-react`（`aria-hidden="true"`），不用系统彩色 emoji 作按钮装饰。

### UI SDK 原语映射（共 10 类）

| 页面与功能 | 组件 |
|------------|------|
| post：博主搜索框 | `@ui-sdk/react/input`（`InputGroup`、`Input`、`InputClear`） |
| post：博主头像与认证标记 | `@ui-sdk/react/avatar`、`BadgeCheckIcon` |
| post：常规／图标／未知态按钮 | `@ui-sdk/react/button` |
| post：高级搜索、添加博主、同步历史、原图查看器 | `@ui-sdk/react/dialog` |
| post：表单项 | `@ui-sdk/react/field`、`@ui-sdk/react/input` |
| post：同步进度条 | `@ui-sdk/react/progress` |
| post：右侧日期面板 | `@ui-sdk/react/calendar` 网格 + `@ui-sdk/react/select` 自定义年月下拉 |
| post：微博点赞、评论与楼中楼点赞 | 状态已确认用 `@ui-sdk/react/toggle`；未知状态用禁用的 `@ui-sdk/react/button`（不输出 `aria-pressed`） |
| post & chat：左下角版本更新浮层 | `@ui-sdk/react/popover`（`post` 为 `--popover` 卡片 + 7px `--link` 提示点；`chat` 为 Aero 蓝框小窗） |
| chat：消息表态选择器 | `@ui-sdk/react/popover`（228px Aero 小窗，30px 渐变标题栏 + 5 列 25 项官方表态网格，选中态使用 `--accent`／`--accent-soft`） |

### 业务复合组件补充

- **post 行内评论区（`.post-comments`）**：展开在微博卡片下方，使用 `--bg` 底色、`1px solid var(--border)` 与 `--radius-lg`；区分一级评论（32px 头像）与二级楼中楼（24px 头像），支持作者标签（`--primary-soft`／`--link`）、“博主赞过”标签（`--surface-muted`／`--muted`）、评论配图预览与原地点赞。
- **chat 群聊问答面板（`.phoenix-companion`／`.phoenix-qa-dialog`）**：沿用 Aero 蓝框与 38px 标题栏，支持流式 Markdown 输出、中途停止、左侧可折叠会话抽屉与本地 ACP 智能体配置。

### 需保持不变的行为

- **post**：日期面板星期一开头、无内容日期不可选、有内容日期显示圆点、导航年月不发请求、重复点击当前日期重新读取本地数据；连续阅读自动追加更早的有微博日期；登录恢复、搜索定位、媒体代理、查看器缩放拖拽。
- **chat**：默认一次性滚底不自动开启跟随（见 [ADR-0008](../adr/0008-scroll-to-bottom-is-one-shot.md)）；双皮肤彻底隔离，互不泄漏。

## 关联文档

- 当前 post 布局与组件体系：[ADR-0012](../adr/0012-post-modern-shadcn-ui-sdk.md)。
- 历史迁移几何基准：`frontend/tests/fixtures/post-geometry.json`（说明见 `frontend/tests/fixtures/README.md`）。
