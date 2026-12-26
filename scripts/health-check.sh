#!/bin/bash
# 每日巡检（不调用模型）：发布回读 7 项 + 数据库完整性 + 磁盘余量 + 每日数据库备份（写后回读，只保留 7 份）+ 内部原声拉取完整性（开着才查）+ 昨天有没有巡检记录。
# 不碰数据，只写 <NiumaHome>/backups/ 的每日备份和 evidence/health/ 的日志。
# 结果每次追加一行到 <NiumaHome>/evidence/health/<年-月>.log；只有未通过时才弹本机通知。
# 用法：
#   bash scripts/health-check.sh               跑一次
#   bash scripts/health-check.sh --install     装成 launchd 任务，每天 08:30 跑（在主工作区执行，任务指向本脚本所在目录）
#   bash scripts/health-check.sh --uninstall   卸载
# 可用 NIUMA_BASE、NIUMA_LABEL（被巡检的服务）、NIUMA_HEALTH_LABEL（巡检任务本身）覆盖，验证时用。
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
BASE=${NIUMA_BASE:-"$HOME/Library/Application Support/NiumaHome"}
LABEL=${NIUMA_LABEL:-cn.niuma-home.server}
HEALTH_LABEL=${NIUMA_HEALTH_LABEL:-cn.niuma-home.health}
HEALTH_PLIST="$HOME/Library/LaunchAgents/$HEALTH_LABEL.plist"
LOG_DIR="$BASE/evidence/health"
MIN_FREE_KB=$((5 * 1024 * 1024))
KEEP_DAILY=7

if [ "${1:-}" = "--install" ]; then
  # launchd 直接用 /bin/bash 读不了「文稿」里的脚本（macOS 隐私保护，退出码 126）；
  # 借服务外壳 NiumaHomeServer.app 里的 node 来启动，沿用它的文件访问权限。
  # 外壳由系统自带的 env 起，launchd 不直接起它（全局 G-56）：launchd 给它起的程序记一条启动规则，自签的只能按哈希记，
  # 升级 Node 后发布一次就对不上，第一次启动会被系统结束。文稿权限认的是 env 换成的 node，不受影响（真 launchd 试过，#140）
  LAUNCHER="$BASE/NiumaHomeServer.app/Contents/MacOS/node"
  [ -x "$LAUNCHER" ] || { echo "找不到服务外壳 ${LAUNCHER}，先发布一次再安装" >&2; exit 1; }
  mkdir -p "$LOG_DIR" "$(dirname "$HEALTH_PLIST")"
  cat > "$HEALTH_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$HEALTH_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string>
    <string>$LAUNCHER</string>
    <string>-e</string>
    <string>process.exit(require("node:child_process").spawnSync("/bin/bash", [process.argv[1]], { stdio: "inherit" }).status ?? 1)</string>
    <string>$ROOT/scripts/health-check.sh</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NIUMA_BASE</key><string>$BASE</string>
    <key>NIUMA_LABEL</key><string>$LABEL</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>8</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$LOG_DIR/launchd.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/launchd.log</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/$HEALTH_LABEL" 2>/dev/null || true
  # 卸完才装回去：bootout 返回时可能还没卸完（全局 G-18）
  for _ in $(seq 10); do launchctl print "gui/$(id -u)/$HEALTH_LABEL" >/dev/null 2>&1 || break; sleep 0.5; done
  launchctl bootstrap "gui/$(id -u)" "$HEALTH_PLIST" && echo "已安装 ${HEALTH_LABEL}：每天 08:30 跑 $ROOT/scripts/health-check.sh"
  exit
fi
if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$HEALTH_LABEL" 2>/dev/null || true
  rm -f "$HEALTH_PLIST"
  echo "已卸载 $HEALTH_LABEL"
  exit
fi

OUT=$(mktemp)
trap 'rm -f "$OUT"' EXIT
# launchd 把每次输出追加到 launchd.log；超过 500 行就只留最近 300 行（原地截断，不换文件，正在追加的句柄不受影响）
LAUNCHD_LOG="$LOG_DIR/launchd.log"
if [ -f "$LAUNCHD_LOG" ] && [ "$(wc -l < "$LAUNCHD_LOG")" -gt 500 ]; then tail -n 300 "$LAUNCHD_LOG" > "$OUT" && cat "$OUT" > "$LAUNCHD_LOG"; : > "$OUT"; fi
ok() { echo "✓ $*" >> "$OUT"; }
bad() { echo "✗ $*" >> "$OUT"; }

# 1. 发布回读 7 项（端口、数据目录从服务的 launchd 配置读）
NIUMA_LABEL="$LABEL" bash "$ROOT/scripts/verify-release.sh" >> "$OUT" 2>&1
SERVICE_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DATA_DIR=$([ -f "$SERVICE_PLIST" ] && /usr/libexec/PlistBuddy -c "Print :EnvironmentVariables:WORKDESK_DATA_DIR" "$SERVICE_PLIST" 2>/dev/null)
DB="$DATA_DIR/work-desk.db"

# 2. 数据库完整性（只读打开）
if [ -z "$DATA_DIR" ]; then bad "读不到服务的数据目录（${SERVICE_PLIST}）"
elif [ ! -f "$DB" ]; then bad "找不到数据库：$DB"
else
  CHECK=$(sqlite3 -readonly "$DB" "PRAGMA quick_check;" 2>&1 | head -3 | tr '\n' ' ')
  [ "$CHECK" = "ok " ] && ok "数据库完整性 ok" || bad "数据库完整性检查不过：$CHECK"
fi

# 3. 数据所在磁盘的剩余空间
FREE_KB=$(df -Pk "${DATA_DIR:-$HOME}" 2>/dev/null | awk 'NR == 2 { print $4 }')
if [ -z "$FREE_KB" ]; then bad "读不到磁盘剩余空间"
elif [ "$FREE_KB" -lt "$MIN_FREE_KB" ]; then bad "磁盘只剩 $((FREE_KB / 1024 / 1024)) GB，低于 5 GB"
else ok "磁盘剩余 $((FREE_KB / 1024 / 1024)) GB"; fi

# 4. 每日备份：发布前的备份只在发布时做，一周不发布就没有新备份，所以巡检自己做一份。
#    写后回读（quick_check），只保留最近 KEEP_DAILY 份；发布保留策略不认这个文件名，得自己清。
if [ -f "$DB" ]; then
  DAILY="$BASE/backups/work-desk-$(date +%Y%m%d)-daily.db"
  mkdir -p -m 700 "$BASE/backups"; chmod 700 "$BASE/backups"
  if [ -f "$DAILY" ] || sqlite3 "$DB" ".backup '$DAILY'" >> "$OUT" 2>&1; then
    if ! chmod 600 "$DAILY" 2>/dev/null; then bad "每日备份权限收紧失败：$DAILY"
    else
      CHECK=$(sqlite3 -readonly "$DAILY" "PRAGMA quick_check;" 2>&1 | head -1)
      [ "$CHECK" = "ok" ] && ok "每日备份 $(basename "$DAILY") 回读 ok" || bad "每日备份回读不过：$CHECK"
    fi
    ls "$BASE/backups"/work-desk-*-daily.db 2>/dev/null | sort -r | tail -n +"$((KEEP_DAILY + 1))" | while IFS= read -r old; do rm -f "$old"; done
  else bad "每日备份失败：$DAILY"; fi
fi

# 5. 内部原声自动拉取（设置里开着才查）：核对上一周、月度、历史失败窗口和卡住的运行（#55）。历史口径只查跑过、没成功、也不在补拉中的周 / 月，没跑过的窗口不在此列。
VOICE_AUTO=''
if [ -f "$DB" ]; then
  VOICE_AUTO=$(sqlite3 -readonly "$DB" "SELECT value FROM settings WHERE key='internal_voice_auto';" 2>/dev/null); VOICE_AUTO_STATUS=$?
  if [ "$VOICE_AUTO_STATUS" -ne 0 ]; then bad "内部原声巡检查询失败：自动拉取设置"; VOICE_AUTO=''
  fi
fi
if [ -f "$DB" ] && [ "$VOICE_AUTO" = "1" ]; then
  VOICE_DB="$DATA_DIR/internal-voice.db"; [ -f "$VOICE_DB" ] || VOICE_DB="$DB" # 会话表已拆到单独的库（#82）；还没迁移时仍在主库
  voice_query() { local label="$1"; shift; local value; value=$(sqlite3 -readonly "$VOICE_DB" "/*HC_LABEL_${label}*/ $*" 2>/dev/null); local status=$?; if [ "$status" -ne 0 ]; then bad "内部原声巡检查询失败：$label"; return 1; fi; printf '%s' "$value"; }
  # 日期按 UTC+8 明确计算，与服务端窗口一致；不用 localtime，避免主机时区变化造成窗口不一致。
  # 本周一 = date('now','+8 hours','-6 days','weekday 1')（'weekday 1' 是往后找最近的周一，今天是周一则不动；先退 6 天才落在本周一）。
  # 上一周 = 本周一往前 7 天 至 本周一前一天。直接写 date('now','weekday 1','-7 days') 在周二到周日会得到本周一，是错的。
  WEEKLY=$(voice_query '上一周成功记录' "SELECT range_from || ' 至 ' || range_to || '（' || state || '）' FROM chat_pull_runs WHERE trigger='weekly' AND state='done' AND range_from=date('now','+8 hours','-6 days','weekday 1','-7 days') AND range_to=date('now','+8 hours','-6 days','weekday 1','-1 day') ORDER BY id DESC LIMIT 1;") && WEEKLY_OK=1 || WEEKLY_OK=0
  WEEK_ELIGIBLE=$(voice_query '上一周检查日期' "SELECT strftime('%w','now','+8 hours') NOT IN ('1','2');") && WEEK_ELIGIBLE_OK=1 || WEEK_ELIGIBLE_OK=0
  case "$WEEK_ELIGIBLE" in 0|1) ;; *) [ "$WEEK_ELIGIBLE_OK" -eq 0 ] || bad "内部原声巡检查询失败：上一周检查日期"; WEEK_ELIGIBLE_OK=0;; esac
  if [ "$WEEKLY_OK" -eq 1 ] && [ "$WEEK_ELIGIBLE_OK" -eq 1 ] && [ "$WEEK_ELIGIBLE" = "1" ]; then
    if [ -n "$WEEKLY" ]; then ok "内部原声每周拉取：$WEEKLY"; else bad "内部原声上一周没有完整成功的每周拉取"; fi
  elif [ "$WEEKLY_OK" -eq 1 ] && [ "$WEEK_ELIGIBLE" = 0 ]; then ok "内部原声每周拉取尚未到检查日期"; fi
  MONTHLY=$(voice_query '上月成功记录' "SELECT range_from || ' 至 ' || range_to FROM chat_pull_runs WHERE trigger='monthly' AND state='done' AND range_from=date('now','+8 hours','start of month','-1 month') AND range_to=date('now','+8 hours','start of month','-1 day') AND date('now','+8 hours') >= date('now','+8 hours','start of month','+2 days') LIMIT 1;") && MONTHLY_OK=1 || MONTHLY_OK=0
  MONTH_ELIGIBLE=$(voice_query '上月检查日期' "SELECT date('now','+8 hours') >= date('now','+8 hours','start of month','+2 days');") && MONTH_ELIGIBLE_OK=1 || MONTH_ELIGIBLE_OK=0
  case "$MONTH_ELIGIBLE" in 0|1) ;; *) [ "$MONTH_ELIGIBLE_OK" -eq 0 ] || bad "内部原声巡检查询失败：上月检查日期"; MONTH_ELIGIBLE_OK=0;; esac
  if [ "$MONTHLY_OK" -eq 1 ] && [ "$MONTH_ELIGIBLE_OK" -eq 1 ] && [ "$MONTH_ELIGIBLE" = "1" ]; then
    if [ -n "$MONTHLY" ]; then ok "内部原声上个月月度拉取：$MONTHLY"; else bad "内部原声上个月月度拉取还没完整成功"; fi
  elif [ "$MONTHLY_OK" -eq 1 ] && [ "$MONTH_ELIGIBLE" = 0 ]; then ok "内部原声月度拉取尚未到检查日期"; fi
  GAP_COUNT=$(voice_query '历史窗口数量' "SELECT COUNT(*) FROM (SELECT 1 FROM chat_pull_runs WHERE trigger IN ('weekly','monthly') AND range_to < date('now','+8 hours','-8 days') GROUP BY trigger,range_from,range_to HAVING SUM(state IN ('done','running'))=0);") && GAP_COUNT_OK=1 || GAP_COUNT_OK=0
  GAP_LIST=$(voice_query '历史窗口列表' "SELECT range_from || ' 至 ' || range_to || '（' || trigger || '）' FROM chat_pull_runs WHERE trigger IN ('weekly','monthly') AND range_to < date('now','+8 hours','-8 days') GROUP BY trigger,range_from,range_to HAVING SUM(state IN ('done','running'))=0 ORDER BY range_to LIMIT 3;") && GAP_LIST_OK=1 || GAP_LIST_OK=0
  if [ "$GAP_COUNT_OK" -eq 1 ] && [ "$GAP_LIST_OK" -eq 1 ]; then
    case "$GAP_COUNT" in ''|*[!0-9]*) bad "内部原声巡检查询失败：历史窗口数量";; 0) ok "内部原声没有已记录的失败窗口（只查跑过、没成功、也不在补拉中的周 / 月，没跑过的窗口不在此列）";; *) bad "内部原声有 $GAP_COUNT 个已记录的周 / 月窗口跑过但没成功、也不在补拉中：$GAP_LIST";; esac
  fi
  STUCK=$(voice_query '卡住运行数量' "SELECT COUNT(*) FROM chat_pull_runs WHERE state='running' AND started_at < strftime('%Y-%m-%dT%H:%M:%S',datetime('now','-6 hours'));") && STUCK_OK=1 || STUCK_OK=0
  if [ "$STUCK_OK" -eq 1 ]; then case "$STUCK" in ''|*[!0-9]*) bad "内部原声巡检查询失败：卡住运行数量";; 0) ok "内部原声没有卡住的运行";; *) bad "内部原声有 $STUCK 次运行超过 6 小时仍未结束，可能收尾写库失败或进程被杀；看 /api/v3/internal-voice/status";; esac; fi
fi

# 6. 昨天有没有巡检记录：巡检自己没跑（launchd 停了、路径变了）也得有人知道。首次运行之前没有记录，不查。
YDAY=$(date -v-1d +%F)
if grep -qs "^$YDAY " "$LOG_DIR/${YDAY%-??}.log"; then ok "昨天（${YDAY}）有巡检记录"
elif [ -z "$(cat "$LOG_DIR"/20[0-9][0-9]-[0-9][0-9].log 2>/dev/null | awk -v y="$YDAY" '$1 < y' | head -1)" ]; then ok "首次运行，不查昨天的记录"
else bad "昨天（${YDAY}）没有巡检记录，launchd 可能没跑；看 $LAUNCHD_LOG"; fi

FAILS=$(grep '^✗' "$OUT")
COUNT=$(grep -c '^✗' "$OUT")
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/$(date +%Y-%m).log"
if [ "$COUNT" -eq 0 ]; then
  echo "$(date '+%F %H:%M')  通过" >> "$LOG"
  cat "$OUT"
  exit 0
fi
{ echo "$(date '+%F %H:%M')  未通过 $COUNT 项"; echo "$FAILS" | sed 's/^/    /'; } >> "$LOG"
cat "$OUT"
osascript - "未通过 $COUNT 项：$(echo "$FAILS" | head -1 | sed 's/^✗ //')" "明细见 $LOG" <<'EOF' >/dev/null
on run argv
  display notification (item 2 of argv) with title "牛马之家巡检" subtitle (item 1 of argv)
end run
EOF
exit 1
