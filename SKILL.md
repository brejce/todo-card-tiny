---
name: todo-card
description: Use when controlling the Todo Card desktop widget via HTTP API — add/toggle/delete todos, replace all, or update card config (title/theme/port). Provides 127.0.0.1:PORT API.
---

# Todo Card 技能

桌面待办卡片：**常驻的是无头后端**（`tjs run src/main.js`，systemd user 服务，~19MB），**窗口按需拉起**（纯窗口客户端，关掉即退出）；DMS 桌面小部件与顶栏按钮都直连 HTTP。**卡片本身不显示 Agent/模型信息**，所有控制走 HTTP。

- 项目：`~/Project/todo-card-tiny/`（后端 `src/main.js`，前端 `src/frontend/index.html`，产物 `dist/todo-card` ~8.6MB）
- 常驻：`todo-card-headless.service`（`~/.config/systemd/user/`，WantedBy=graphical-session.target，Restart=on-failure）
- 开关窗（同一个按钮切换）：`~/.local/bin/todo-card-open` 没窗口时拉起 `dist/todo-card`；它发现 8765 已被常驻后端占用 → `viewer` 模式：只当窗口客户端、不占端口、不建托盘。已有窗口时同一个脚本反过来**关窗**：`POST http://127.0.0.1:8765/api/viewer/quit` 由常驻后端置 5 秒有效的时间戳，viewer 每 700ms 轮询 `GET /api/viewer/quit` 拿到 true 就 `app.quit()`（实测 0.68s）；拿不到就 1.6s 后 `pkill` 兜底。点 ✕ 关窗同样 700ms 内自动退出
- 入口：DMS 顶栏按钮 `todoCardBar`（`~/Project/todo-card-dms-bar`，显示剩余条数）。**左键 = 就地弹 QML 浮层**（`popoutContent`，在 quickshell 进程里画，点开即出、几乎没有延迟，可勾选/删除/添加/清已完成；悬停无反应），浮层里「完整卡片」按钮才拉起 `dist/todo-card` GUI（设置抽屉、日志编辑在那边）。另有 DMS 桌面小部件 `todoCard`（`~/Project/todo-card-dms-plugin`）。
- config.mode=widget 时**直接启动**的 GUI 实例不显示窗口，改回 window 即刻叫出（viewer 模式始终显示）
- 改代码后重建：`cd ~/Project/todo-card-tiny && tinyjs build`；**产物不能 strip/objcopy（剥调试信息会静默退出）**
- 开发：`tinyjs dev`；无头后端：`~/.tinyjs/bin/tjs run src/main.js`

## 端口

- 默认 `8765`，可在卡片设置里改 `控制端口`，或 `GET /api/config` 查 `serverPort`
- 前端轮询 `refreshSec` 秒，改端口后需重启卡片生效

## 快速调用

```bash
PORT=$(curl -s 127.0.0.1:8765/api/config | jq .serverPort)
BASE="http://127.0.0.1:$PORT"

# 新增
curl -s -X POST $BASE/api/agent/control -H "Content-Type: application/json" \
  -d '{"action":"add_todo","payload":{"text":"新任务","priority":"high"}}' | jq .

# 批量替换（推荐：LLM 拆解后一次性下发）
curl -s -X POST $BASE/api/agent/control -H "Content-Type: application/json" \
  -d '{"action":"replace_todos","payload":{"todos":[{"text":"任务A","priority":"high"},{"text":"任务B"}]}}' | jq .

# 配置（标题/主题/颜色/宽度/透明度/置顶/端口）
curl -s -X POST $BASE/api/agent/control -H "Content-Type: application/json" \
  -d '{"action":"update_config","payload":{"title":"今日冲刺","theme":"dark","accent":"#7c5cff"}}' | jq .

# 切换完成/删除/清空已完成
curl -s -X POST $BASE/api/agent/control -d '{"action":"toggle_todo","payload":{"id":"<id>"}}' -H "Content-Type: application/json" | jq .
curl -s -X POST $BASE/api/agent/control -d '{"action":"delete_todo","payload":{"id":"<id>"}}' -H "Content-Type: application/json" | jq .
curl -s -X POST $BASE/api/agent/control -d '{"action":"clear_done"}' -H "Content-Type: application/json" | jq .
```

## 完整 REST（亦可直接调，无需经 agent/control）

```
GET    /api/todos
POST   /api/todos                 {text, priority:high|medium|low, due, done}
PATCH  /api/todos/:id             {text, done, priority, due}
DELETE /api/todos/:id
DELETE /api/todos?done_only=true
POST   /api/todos/:id/logs        {content, time?: "YYYY-MM-DD HH:mm"}  # 进度流水
DELETE /api/todos/:id/logs/:logId
GET    /api/config
PUT    /api/config                {title, theme:dark|light|auto, accent, opacity, width, alwaysOnTop, serverPort, refreshSec, mode:window|widget}
POST   /api/agent/control         {action, payload, message}
GET    /api/agent/status
GET    /api/health
GET    /skill /SKILL.md
```

`action` 枚举：`add_todo | toggle_todo | delete_todo | replace_todos | clear_done | update_config | notify`
进度流水亦可经 `POST /api/agent/control` 扩展（预留），推荐直接用 `POST /api/todos/:id/logs`

## 显示模式（小部件 / 独立窗口）

`config.mode`，改完立即生效并落盘 `~/.config/todo-card/config.json`，重启后仍按该模式：

| mode | 行为 |
|---|---|
| `window`（默认） | 启动 2 秒后显示独立卡片窗口 |
| `widget` | 无窗口 tjs 后端常驻（`tjs run src/main.js`，即 `todo-card-headless.service`），界面由 DMS 桌面部件 `todoCard` / 顶栏按钮 `todoCardBar` 提供 |

- 切换入口：卡片设置抽屉「显示模式」/ HTTP（mode 只落盘；窗口显示与否由启动方式决定：tinyjs=窗口，tjs run=无窗口）
- 小部件模式后端照常跑，桌面部件与 Agent 的 curl 控制不受影响
- 命令行切换（无需开界面）：
  ```bash
  curl -s -X PUT 127.0.0.1:8765/api/config -H "Content-Type: application/json" -d '{"mode":"widget"}' | jq .config.mode
  ```


## 历史记录（前端行为）

卡片主页只显示**未完成**（`done=false`）的待办；勾选完成（`done=true`）即从主页消失、进入「历史记录」视图。

- 切历史：标题栏「◷」按钮；返回：历史视图内「←」
- 历史视图内可「恢复」（↩，取消 done 回到主页）或「删除」（✕）
- 历史视图下隐藏进度条与输入框，标题变「历史记录」
- **API 语义不变**：`toggle_todo` 或 `PATCH done=true` 即把待办顶进历史；`clear_done` 或 `DELETE /api/todos?done_only=true` 清空历史

### 进度流水示例

```bash
# 给 id=abc123 的待办加一条进度
curl -s -X POST $BASE/api/todos/abc123/logs -H "Content-Type: application/json" \
  -d '{"content":"已联系厂家，待回复","time":"2026-09-04 15:30"}' | jq .

# 删除某条进度
curl -s -X DELETE $BASE/api/todos/abc123/logs/<logId> | jq .
```

## 数据持久化

- `~/.config/todo-card/config.json` + `todos.json`（JSON 字段与格式与 Tauri 版完全一致，直接复用）

> **自启/开窗**：
> - 常驻：`systemctl --user status todo-card-headless.service`（无头后端，无窗口无托盘，~19MB）
> - 开窗：`~/.local/bin/todo-card-open`（已开着就直接返回），或点 DMS 顶栏的 ☑ 按钮
> - 内存对照：只跑后端 ~19MB；窗口打开约 +530MB（GTK/WebKit，关窗即释放）
> 端口被占时不退出：若 8765 上已有健康后端则本实例转为 viewer（只开窗口），关窗自动退出。
> 注意：DBus 合成点击（StatusNotifierItem.Activate / dbusmenu.Event）在 libayatana 下不会回调 JS，
> 验证托盘别用这个方法；验证开窗请直接跑 `todo-card-open` 再看 `niri msg --json windows`。

## 复制到其他 Agent

1. 复制本文件到 `~/.hermes/skills/todo-card/SKILL.md` 或 Agent 的 `skills/` 目录
2. Agent 启动时读取本技能，按上例 `curl` 调用即可
3. 若端口非 8765，先 `GET /api/config` 取 `serverPort`

## 示例 Python

```python
import requests
BASE="http://127.0.0.1:8765"
def add(text, prio="medium"):
    r=requests.post(f"{BASE}/api/agent/control", json={"action":"add_todo","payload":{"text":text,"priority":prio}})
    print(r.json())
```
