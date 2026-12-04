# todo-card-tiny

macOS 风格桌面待办卡片，跑在 [tinyjs](https://github.com/) 上（无 Tauri / 无 WebView 依赖）。

- 常驻无头后端：`tjs run src/main.js`，HTTP API 在 `127.0.0.1:8765`
- 窗口按需拉起，关掉即退出；支持 DMS 桌面小部件 / 顶栏浮层
- 数据：`~/.config/todo-card/{config.json,todos.json}`

## 目录

| 路径 | 说明 |
|---|---|
| `src/main.js` | 后端 + 窗口入口（双模式） |
| `src/frontend/index.html` | 前端界面 |
| `tinyjs.json` | 窗口尺寸/激活方式等清单 |
| `icon.png` | 图标 |
| `SKILL.md` | HTTP API 说明（给 agent 用） |
| `todo-card.service` / `todo-card-tiny.desktop` | systemd user 服务与自启项示例 |

## 构建运行

```bash
tinyjs dev                 # 开发（热重载）
tinyjs build               # 产物写入 dist/
~/.tinyjs/bin/tjs run src/main.js   # 无窗口常驻后端
```

注意：产物**不能** strip / objcopy，剥调试信息会静默退出。

服务文件里的路径是本机绝对路径，换机器需要改。
