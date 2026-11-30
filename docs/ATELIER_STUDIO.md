# Atelier Studio：在你电脑上托管、发链接给成员直接用

成员打开 `https://studio.ivorg.net`，用邮箱验证码过 Cloudflare Access，再用你建的 Atelier 账号登录，就能在浏览器里改网站。他们什么都不用装。

每次应用的修改都会由 Studio 以该成员为作者提交，推到 `studio` 分支，并维护一个 PR。`verify` 在**那个确切的提交**上通过后自动合并到 `main`，GitHub Pages 随即部署到 ivorg.net（owner 决定：全部绿灯即自动发布）。

```
成员浏览器 ──https──▶ Cloudflare Access（邮箱白名单）──tunnel──▶ 你的电脑
   studio.ivorg.net          → 127.0.0.1:4323  Atelier 控制台（登录、规划、预览、批准、应用）
   studio-preview.ivorg.net  → 127.0.0.1:4321  实时预览（只读，无凭据）
                                       │ Journal 事务
                                       ▼
                         Studio clone（studio 分支）── 同步 ──▶ GitHub PR ─verify 绿─▶ main ─▶ ivorg.net
```

## 一次性准备（owner）

### 1. 建 Studio 专用 clone

不要用你平时的工作目录。Studio 是这个 clone 的唯一写入方。

```powershell
cd "E:\Citrus Cafe\小白\ivorg-display-website"
node scripts/studio.mjs setup "E:\Citrus Cafe\小白\ivorg-studio"
```

### 2. GitHub token（只能你本人创建）

GitHub → Settings → Developer settings → Fine-grained tokens → Generate：

- Repository access：只选 `koerimikan/ivorg-display-website`
- Permissions：**Contents: Read and write**，**Pull requests: Read and write**（Metadata 会自动加上）
- 有效期按你的习惯设置，到期后换新

把 token 存到 `%USERPROFILE%\.atelier-studio\github-token`（单独一行），不要放进任何仓库。

### 3. Studio 配置

`%USERPROFILE%\.atelier-studio\config.json`：

```json
{ "repo": "koerimikan/ivorg-display-website",
  "controlOrigin": "https://studio.ivorg.net",
  "previewOrigin": "https://studio-preview.ivorg.net",
  "agentPerHour": 40 }
```

`agentPerHour` 是每个成员每小时能调用 agent 的次数，用来控制 DeepSeek 费用。

### 4. Cloudflare Tunnel + Access

`cloudflared` 已经装好，ivorg.net 的 DNS 也已经在 Cloudflare。

**这台电脑上已经有别的隧道**（`~/.cloudflared/config.yml` 和 `cert.pem` 属于 CodeRail）。Studio 用自己单独的证书和配置，不要改动它们：

```powershell
$studio = "$env:USERPROFILE\.atelier-studio"
# 1) 登录 ivorg.net 所在的 Cloudflare 账号；证书单独存放，不覆盖已有的 cert.pem
Copy-Item "$env:USERPROFILE\.cloudflared\cert.pem" "$env:USERPROFILE\.cloudflared\cert.pem.coderail" -ErrorAction SilentlyContinue
cloudflared tunnel login
Move-Item -Force "$env:USERPROFILE\.cloudflared\cert.pem" "$studio\cert.pem"
Move-Item -Force "$env:USERPROFILE\.cloudflared\cert.pem.coderail" "$env:USERPROFILE\.cloudflared\cert.pem" -ErrorAction SilentlyContinue
# 2) 建隧道和两个 DNS 记录
cloudflared tunnel --origincert "$studio\cert.pem" create --credentials-file "$studio\tunnel.json" ivorg-studio
cloudflared tunnel --origincert "$studio\cert.pem" route dns ivorg-studio studio.ivorg.net
cloudflared tunnel --origincert "$studio\cert.pem" route dns ivorg-studio studio-preview.ivorg.net
```

`%USERPROFILE%\.atelier-studio\cloudflared.yml`（**不是** `~/.cloudflared/config.yml`）：

```yaml
tunnel: ivorg-studio
credentials-file: C:\Users\<你>\.atelier-studio\tunnel.json
ingress:
  - hostname: studio.ivorg.net
    service: http://127.0.0.1:4323
  - hostname: studio-preview.ivorg.net
    service: http://127.0.0.1:4321
  - service: http_status:404
```

不要设置 `httpHostHeader`。Studio 靠原始 Host 识别公开来源。

Cloudflare Zero Trust → Access → Applications → Add → Self-hosted：

- 应用域名：`studio.ivorg.net` 和 `studio-preview.ivorg.net`（同一个应用或两个应用都可以）
- Policy：Allow，Include → Emails，填成员邮箱
- 认证方式：One-time PIN（邮箱验证码），成员不需要任何账号

**不要跳过 Access。** 它是第一道锁，Atelier 登录是第二道。

## 每次开 Studio

开两个终端：

```powershell
cloudflared tunnel --config "$env:USERPROFILE\.atelier-studio\cloudflared.yml" run ivorg-studio
```

```powershell
cd "E:\Citrus Cafe\小白\ivorg-studio"
$env:DEEPSEEK_API_KEY = "<你的 key>"
node scripts/studio.mjs
```

看到 `STUDIO READY` 就可以用了。你的电脑关机、断网，或这两个进程没在跑时，Studio 不可用；成员会看到 Cloudflare 的错误页。

## 加成员、发给别人

1. 你打开 `https://studio.ivorg.net`，用 `ivorg-studio\apps\ivorg-website\.companion\auth\bootstrap-owner.txt` 里的 owner 账号登录。
2. 登录面板 → 创建成员：角色选 **editor**（能规划、预览、批准、应用自己的修改），密码至少 12 位。这一步需要你在 5 分钟内重新登录过。
3. 把成员邮箱加进 Access policy。
4. 通过私聊发给成员以下内容（不要发在群里）：

   > 打开 https://studio.ivorg.net ，用你的邮箱收验证码，然后用账号 `<userId>` / 密码 `<password>` 登录。改完点"预览 → 批准 → 应用"。通过检查后，大约几分钟会出现在 ivorg.net。

## 成员能做什么

- **能做：**改文字、改属性（链接地址、class、alt 等）、插入兄弟元素、加 CSS 规则和 import、改 Spec 里的描述和结构对象、用 agent 解释或提出修改、记录共享记忆。每一步都有预览、签名批准和 Undo。
- **还不能做：**新建页面、新增导航跳转、写新功能脚本。这些需要自由编写代码，而当前的类型化操作刻意不允许（表达式和循环被禁止）。这一部分是 Phase 2：agent 生成代码 diff，只能走 PR 加预览，`verify` 通过后按同样规则合并。

## 同步状态与出错

- 登录后访问 `https://studio.ivorg.net/api/studio/status` 可以看到：`idle` / `waiting-for-check` / `blocked`，当前 PR 和最近合并的提交。
- `MAIN_CONFLICT`：有人直接改了 `main`，和 Studio 的修改冲突。在 `ivorg-studio` 目录里 `git merge origin/main`，解决冲突后提交即可，Studio 下一轮会继续。
- `VERIFY_FAILED`：某次修改让检查变红，**不会合并**。在 Atelier 里 Undo 那次修改（会产生新提交并重新检查），或者在 clone 里 `git revert`。
- 正在应用事务时 Studio 不会同步（它和 Journal 用同一把写锁）；冲突时会中止合并，不会丢掉成员的修改。

## 安全边界

- Studio 仍只接受来自本机的连接（来自 cloudflared）。公开 Host 只多加了一组 Host/Origin 白名单。
- 公开模式下：cookie 带 `Secure`；CodeAct 关闭；每个成员的 agent 调用有限额；预览服务器拿不到任何凭据。
- GitHub token 只在每条 git 命令里临时传入，不写进 `.git/config`，也不出现在状态和日志里。
- DeepSeek 费用都由你承担；`agentPerHour` 是上限。
