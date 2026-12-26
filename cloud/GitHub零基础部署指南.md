# 小星咪 CS2 监控 · GitHub 零基础云端部署指南

电脑关机也能定时抓行情、收 QQ 提醒、在手机上用 App 式看板查持仓，还能把数据直接喂给手机 AI Agent 分析！全程 **0 元免费、不需要安装 Git 或 Python**。

---

## 第 1 步：创建你的第一个 GitHub 仓库（约 1 分钟）

1. 打开 <https://github.com> 登录或注册账号。
2. 点击右上角 **+** → **New repository**。
3. 填写：
   - **Repository name**：比如 `cs2-monitor`
   - **可见性**：选 **Public**（免费版 GitHub Pages 需要 Public 才能用，**放心：你的真实持仓 `holdings.csv` 绝对不会传进仓库！** 所有数据放在 GitHub Secrets 和加密口令路径 `/a/你的口令/` 下）
   - 其它保持默认，点击 **Create repository**。

> 小提示：你的手机看板地址将会是 `https://你的用户名.github.io/cs2-monitor`

---

## 第 2 步：开启 GitHub Pages（选择 GitHub Actions）

1. 进入刚建好的仓库 → 点顶部 **Settings**。
2. 左侧菜单点 **Pages**。
3. 在 **Build and deployment → Source** 下拉框里，选 **GitHub Actions**。

---

## 第 3 步：准备 QQ 推送凭证（二选一，或两个都配）

### 方式 A：QQ 邮箱实时提醒（最稳，零封号风险，强烈推荐）
1. 登录 [QQ 邮箱网页版](https://mail.qq.com) → **设置 → 账户**。
2. 找到 **POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务**，开启 **POP3/SMTP 服务**。
3. 按提示发短信获取 **16 位授权码**（不是 QQ 登录密码！）。
4. 手机 QQ 里打开「QQ邮箱提醒」即可像收 QQ 消息一样弹窗提醒。

### 方式 B：Qmsg 酱（直接发到 QQ 聊天窗）
1. 打开 <https://qmsg.zendee.cn> 登录并按说明绑定接收 QQ 号。
2. 复制你的 **KEY**（可选记录接收的 QQ 号）。

---

## 第 4 步：填写 GitHub Secrets（隐私保险箱）

在仓库里依次进入：**Settings → Secrets and variables → Actions → New repository secret**，逐个添加：

| Secret 名称 | 必填 | 填什么 |
| :--- | :---: | :--- |
| `HOLDINGS_CSV` | ✅ | 用记事本打开本地 `portfolio/holdings.csv`，全选复制整份内容粘进去 |
| `ACCESS_TOKEN` | ✅ | 你自己编一串长口令（只用字母/数字/`-`/`_`，建议 16 位以上，如 `xm2026_abc123xyz`） |
| `SITE_BASE_URL` | ✅ | `https://你的用户名.github.io/cs2-monitor`（末尾不要斜杠） |
| `PUSHPLUS_TOKEN` | 推荐 | 微信推送加 PushPlus（<https://www.pushplus.plus>），扫码关注公众号即可获取，免费 200 条/天、免短信、不拦链接 |
| `QQ_MAIL_USER` | 可选 | 你的 QQ 邮箱，如 `123456@qq.com` |
| `QQ_MAIL_AUTH_CODE` | 推荐 | 刚获取的 16 位 QQ 邮箱授权码 |
| `QQ_MAIL_TO` | 可选 | 不填默认发给你自己；想发给别的邮箱就填它 |
| `QMSG_KEY` | 可选 | Qmsg 酱的 Key |
| `QMSG_QQ` | 可选 | 指定接收 QQ 号（可不填） |
| `NOTIFY_MODE` | 可选 | 默认 `daily_plus_alert`（每次巡检都发简报）；填 `alert_only` 则只在异动时才发 |

---

## 第 5 步：获取 GitHub Token 并一键同步代码

1. 打开 <https://github.com/settings/tokens/new>（Classic Token）：
   - **Note**：随便填，比如 `cs2-sync`
   - **Expiration**：选 90 天或你喜欢的期限
   - **勾选权限**：勾上 **`repo`** 和 **`workflow`**
   - 拉到最下面点 **Generate token**，复制那串 `ghp_...` 开头的新 Token。
2. 回到电脑文件夹 `E:\基米窝\CS饰品监控预警\`，双击 **`同步到GitHub云端.bat`**：
   - 按提示输入用户名、仓库名（`cs2-monitor`）、分支（回车默认 `main`）、刚才的 Token。
   - 程序会自动上传云端引擎、工作流和**脱敏后的**选品数据（自动清空持仓 ID，绝不上传 `holdings.csv`！）。
   - 最后问要不要立即触发一次云端运行，输入 `y` 回车！

---

## 第 6 步：验证运行 + 手机变身 App

1. 打开仓库顶部 **Actions**，看 `CS2 Cloud Monitor & Mobile PWA` 变绿勾（约 1 分钟）。
   - **⚠️ 重要实测提示**：如果 Actions 日志里出现 FirePulse 连接超时或 HTTP 403，说明 FirePulse 拦了 GitHub 海外机房 IP。到时候直接把日志发给小星咪，咱们 5 分钟就能切到国内云函数！
2. 绿勾后，QQ 就会收到第一封带直达链接的简报！
3. 手机浏览器打开 `https://你的用户名.github.io/cs2-monitor/#token=你的ACCESS_TOKEN`：
   - **iPhone (Safari)**：底部「分享」→「添加到主屏幕」
   - **安卓 (Chrome/Edge)**：右上角菜单 →「安装应用 / 添加到主屏幕」
   - 桌面就有独立图标 **CS2看板**，点开即用，记住口令免重复输入！

---

## 第 7 步：手机上怎么让别的 AI Agent 看你的面板？

打开手机看板 → 切到底部 **「🤖 AI接入」** 标签：
- **支持联网读链接的 AI（Gemini / ChatGPT / Kimi / Perplexity / OpenClaw 等）**：点复制 `agent_brief.md` 链接丢给它就行（完整数据可同时给 `snapshot.json` / `scan_runs.json`）。
- **不支持访问链接的手机 App**：直接点「一键复制给手机 AI 分析」四个大按钮之一，粘贴发送就能拿到专业解读！

> 日常更新持仓：你在电脑改完 `portfolio/holdings.csv` 后，只要把最新内容更新到 GitHub Secret `HOLDINGS_CSV` 即可；改了 `config.json` 或重跑了选品工作台，双击 `同步到GitHub云端.bat` 一键同步。
