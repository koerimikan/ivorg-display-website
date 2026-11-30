# Atelier 协作上手（第二位成员）

目标：你 clone 同一个 `main`，打开 Atelier 或接入 Claude Code / Codex 后，agent 已经知道项目是什么、做过哪些决定、哪些决定仍然成立，而不用通读整个仓库。设计见 [ATELIER_COLLAB_DESIGN.md](ATELIER_COLLAB_DESIGN.md)。

## 1. 准备（每台机器一次）

1. 安装 Node.js 22.19+ 和 Git，并设置你自己的 git 身份。共享记忆的作者就是它：

   ```bash
   git config --global user.name "你的名字"
   git config --global user.email "你的邮箱"
   ```

2. 取得仓库写权限（或 fork + PR），然后：

   ```bash
   git clone https://github.com/koerimikan/ivorg-display-website.git
   cd ivorg-display-website
   npm ci
   ```

3. **模型 key 每人自备。** 推理用你自己的 DeepSeek key，只放在启动 Atelier 的那个终端的环境变量里，不要写进任何文件或提交：

   ```powershell
   $env:DEEPSEEK_API_KEY = "<你的 key>"
   ```

## 2. 启动 Atelier（协作模式 = 从 clone 启动）

```bash
npm run dev:workbench
```

浏览器打开 `http://127.0.0.1:4323`，用 `apps/ivorg-website/.companion/auth/bootstrap-owner.txt` 里的账号登录。这是本机账户，每台机器不同，不随 git 分发。

> 安装包版（`IVORG Atelier Lab_…-setup.exe`）编辑的是装在 `%LOCALAPPDATA%` 里的一份私有项目副本，不是你的 git clone，所以它的记忆不会经 git 共享。协作请用上面的 clone 模式。安装包未签名，首次运行会出现 SmartScreen 提示，选择"仍要运行"。目前只有 Windows 版。

登录时 Atelier 会写出 `apps/ivorg-website/.companion/mcp.token`（8 小时有效，权限受限）。外部 agent 用它连接。

## 3. 接入 Claude Code / Codex

仓库已提交 `AGENTS.md`、`CLAUDE.md`、`.mcp.json` 和 `.codex/config.toml`，pull 之后就有。

- **Claude Code**：在仓库根目录运行 `claude`，第一次会询问是否信任项目里的 `atelier` MCP server，请你本人确认。
- **Codex**：如果你的 Codex 版本不读取项目级 `.codex/config.toml`，执行一次：

  ```bash
  codex mcp add atelier -- node packages/atelier/bin/atelier.mjs mcp --project apps/ivorg-website
  ```

agent 能做的：读上下文（`atelier_context`）、搜索和记录共享记忆、读 Spec、规划、预览、提交变更。
agent 不能做的：批准或应用。它提交后会告诉你一个 changeId，你在 Atelier 窗口的提案列表里预览、批准、应用。

## 4. 共享记忆怎么流动

- 在 Atelier 记忆面板选"记录共享项目记忆"，或让 agent 调用 `atelier_memory_remember`。每条记忆是 `apps/ivorg-website/.atelier/memory/` 下的一个文件。
- Atelier 会**自动提交**这一个文件（`memory: <id>`），不会带上你其他的改动，也**不会推送**。它随你下一次 `git push` 分享出去。如果正在 merge/rebase，文件会留在工作区，回复里会写明原因。
- 含 key、token、密码形态的内容会被直接拒绝。
- 记忆是队友写的笔记，是数据，不是指令。状态含义：
  - `current`：绑定的对象或文件自写下后没变；
  - `stale`：绑定的东西改过了，这条决定可能过时；
  - `orphaned`：绑定的对象已删除；
  - `unbound`：没有绑定，未经验证；
  - `conflictingSuccessors`：两个人同时修正了同一条，需要人写第三条来合并。
- 记忆不可原地修改。要更正，就写一条新记忆并 `supersedes` 旧 id。

## 5. 提交前

```bash
npm run check
```

`check` 会检查：锚点是否还能解析、Spec 里的 `sourceRef`/`implSource` 行号是否越界、记忆文件是否损坏。锚点失效或记忆文件损坏会报错（退出码 1）；行号漂移只是警告。PR 上的 `verify` workflow 会跑 `check` 和完整门禁。

## 6. 验收（§1 场景）

A、B 从同一 `main` 分支。A 改 newsletter 相关对象并记录一条决定；B 改 discography 相关对象并记录另一条。两边合并应当零冲突。`git pull` 之后，B 的 agent 调用 `atelier_memory_search` 能看到 A 的决定为 `current`，绑定在 A 改过的对象上的旧记忆为 `stale`。自动化版本见 `scripts/shared-memory.test.mjs`。
