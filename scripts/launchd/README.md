# macOS `launchd` 可选定时采集说明

本目录提供一套**手动安装、默认不启用**的 macOS `launchd` 外部调度模板，用于在每天固定时段（默认 `09:00` 与 `21:00`）运行一次 `npm run daily`。

## 安全与约束说明

- 延续全部硬性安全约束：单次采集上限仍受 `config/default.json` 控制（默认最多 `200` 条唯一推文 / `80` 次滚动 / `10` 分钟 / `8` 轮无新内容停机）。
- **零重试机制**：遇到 `login_required`、`challenge`、`rate_limited` 或网络异常时 `run-daily.sh` 直接退出，`KeepAlive=false` 且 `RunAtLoad=false`，绝不后台死循环探测或重试。
- 请先手动执行 `npm run login` 确认浏览会话有效，再考虑启用定时任务。

## 安装步骤（可选）

1. 将 `__PROJECT_DIR__` 和 `__HOME_DIR__` 替换为实际绝对路径，生成 LaunchAgents 配置文件：

```zsh
PROJECT_DIR="/Users/hsiaojun/Downloads/AI/x-for-you-digest"
sed \
  -e "s|__PROJECT_DIR__|${PROJECT_DIR}|g" \
  -e "s|__HOME_DIR__|${HOME}|g" \
  "${PROJECT_DIR}/scripts/launchd/com.hsiaojun.x-for-you-digest.plist.example" \
  > "${HOME}/Library/LaunchAgents/com.hsiaojun.x-for-you-digest.plist"
```

2. 加载并启用定时任务：

```zsh
launchctl load -w "${HOME}/Library/LaunchAgents/com.hsiaojun.x-for-you-digest.plist"
```

3. 手动验证一次执行与查看日志：

```zsh
launchctl start com.hsiaojun.x-for-you-digest.daily
tail -n 50 "${PROJECT_DIR}/logs/launchd.log"
```

## 卸载 / 停用

```zsh
launchctl unload -w "${HOME}/Library/LaunchAgents/com.hsiaojun.x-for-you-digest.plist"
rm -f "${HOME}/Library/LaunchAgents/com.hsiaojun.x-for-you-digest.plist"
```
