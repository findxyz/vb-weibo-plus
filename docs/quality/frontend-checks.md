# 前端质量门禁

以下命令均在 `frontend/` 目录运行，要求 Node.js ≥ 22.12.0、npm ≥ 10。

```sh
npm run lint
npm run typecheck
npm run build
npm test
```

## 门禁一览

| 命令 | 执行内容 | 说明 |
|------|----------|------|
| `npm run format` | `biome format --write .` | 按 Biome 规范自动格式化源码 |
| `npm run lint` | `biome check . && node scripts/check-boundaries.mjs` | Biome 静态检查 + 项目自定义边界校验 |
| `npm run typecheck` | `tsc --noEmit` | TypeScript 严格类型检查 |
| `npm run build` | `npm run lint && npm run typecheck && vite build` | 依次执行 Lint、类型检查并构建 `dist/`（含 `post` 与 `chat` 双入口） |
| `npm test` | `playwright test` | 浏览器端到端与回归测试 |

## Biome

配置位于 `frontend/biome.json`（Biome 2.6.9）：

- 格式化：2 空格缩进，行宽 100 字符，JS／TS 使用单引号。
- 检查：启用 `recommended` 规则集；`useExhaustiveDependencies` 为警告，关闭部分不适用于当前桌面布局的 `a11y` 规则与 `noInvalidDirectionInLinearGradient`，关闭 `assist`。
- 忽略目录／文件：`node_modules`、`dist`、`test-results`、`public`、`tests/fixtures`、`src/chat/emoji-map.ts`、`scripts`。

## 边界检查脚本

`frontend/scripts/check-boundaries.mjs` 随 `npm run lint`（及 `npm run build`）执行，发现任意违规即阻断构建：

| 检查 | 规则 |
|------|------|
| 纯 TypeScript | `src/` 下禁止 `.js` 和 `.jsx` 文件，只允许 `.ts` 与 `.tsx` |
| 源码零注释 | 与 Java、Rust 后端一致，生产 TS／TSX 与 CSS 禁止保留注释（TS／TSX 仅允许 `// biome-ignore ...` 指令） |
| 模块单向隔离 | `shared` 不得导入 `chat` 或 `post`；`chat` 与 `post` 之间不得互相导入 |
| 单文件 CSS 令牌自包含 | `src/chat/chat.css` 与 `src/post/post.css` 中引用的每一个 `var(--*)` 必须在同一文件内定义，防止双皮肤令牌混用 |

## 浏览器测试

- 运行前需安装 Chromium：`npx playwright install chromium`；若本机已安装 Chrome，可设置 `PREVIEW_BROWSER_CHANNEL=chrome` 复用。
- `tests/fixtures/post-geometry.json` 为历史迁移几何基准，详见 `frontend/tests/fixtures/README.md`。
