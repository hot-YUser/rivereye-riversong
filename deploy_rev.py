"""部署映像標籤：git 短雜湊。worktree/.git 檔案、detached HEAD、淺複製皆可；失敗即明確退出。"""
import subprocess
try:
    rev = subprocess.check_output(["git", "rev-parse", "--short=7", "HEAD"],
                                  stderr=subprocess.STDOUT, text=True).strip()
except Exception as e:
    raise SystemExit("無法取得 git 版本：" + str(e))
print(rev)
