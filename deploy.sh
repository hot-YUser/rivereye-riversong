#!/usr/bin/env bash
# deploy.sh — 選用的 SSH＋Podman 遠端部署腳本範本。
# 請透過環境變數指定主機資訊（切勿將真實 IP 或金鑰路徑寫入版控）：
#   DEPLOY_HOST=your.server.example DEPLOY_USER=deploy SSH_KEY=~/.ssh/id_ed25519 bash deploy.sh
set -euo pipefail
cd "$(dirname "$0")"

: "${DEPLOY_HOST:?請設定 DEPLOY_HOST（遠端伺服器位址）}"
: "${DEPLOY_USER:?請設定 DEPLOY_USER（SSH 登入帳號）}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
RDIR="${DEPLOY_DIR:-rivereye-app}"
NAME="${CONTAINER_NAME:-rivereye}"
VOLUME="${DATA_VOLUME:-rivereye-data}"
PORT="${PORT:-8472}"
GOARCH="${DEPLOY_ARCH:-arm64}"
NETWORK="${PODMAN_NET:-agents}"

SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes "$DEPLOY_USER@$DEPLOY_HOST")
SCP=(scp -i "$SSH_KEY" -o BatchMode=yes)

REV="$(python3 deploy_rev.py)" || { echo "取 git 版本失敗"; exit 1; }
LOCAL_VER="$(python3 deploy_ver.py)" || { echo "取殼層版本失敗"; exit 1; }
grep -q "__SHELL_VERSION__" public/sw.js || { echo "public/sw.js 缺版本佔位符，停止部署"; exit 1; }
test -z "$(git status --porcelain --untracked-files=normal)" || { echo "工作樹有未提交檔案，請先提交再部署"; exit 1; }

echo "==> [1/5] 語法檢查、go vet 與交叉編譯（$REV，$LOCAL_VER，linux/$GOARCH）"
for file in public/*.js; do node --check "$file"; done
go vet ./...
CGO_ENABLED=0 GOOS=linux GOARCH="$GOARCH" go build -trimpath -ldflags="-s -w" -o "rivereye-linux-$GOARCH" .

echo "==> [2/5] 推送編譯產物與靜態資源"
"${SSH[@]}" "mkdir -p ~/$RDIR/backup"
"${SCP[@]}" "rivereye-linux-$GOARCH" "$DEPLOY_USER@$DEPLOY_HOST:$RDIR/rivereye-bin"
"${SSH[@]}" "rm -rf ~/$RDIR/public"
"${SCP[@]}" -r public "$DEPLOY_USER@$DEPLOY_HOST:$RDIR/public"

echo "==> [3/5] 遠端建立極簡 scratch 容器映像（$REV＋latest，舊版留 :prev）"
"${SSH[@]}" "cat > ~/$RDIR/Containerfile.bin <<'EOF'
FROM docker.io/library/alpine:3.21 AS certs
FROM scratch
COPY --from=certs /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY rivereye-bin /rivereye
COPY public /public
VOLUME [\"/data\"]
ENV BIND=0.0.0.0 PORT=$PORT DATA_DIR=/data
EXPOSE $PORT
ENTRYPOINT [\"/rivereye\"]
EOF
cd ~/$RDIR && chmod +x rivereye-bin && podman tag localhost/$NAME:latest localhost/$NAME:prev 2>/dev/null || true
podman build -f Containerfile.bin -t localhost/$NAME:$REV -t localhost/$NAME:latest ."

echo "==> [4/5] 停舊容器 → 備份資料卷（留最近三份）→ 重建容器"
"${SSH[@]}" "if podman container exists $NAME; then
  podman stop -t 15 $NAME >/dev/null
  if ! podman volume export $VOLUME -o ~/$RDIR/backup/data-$REV-\$(date +%Y%m%d-%H%M%S).tar; then
    podman start $NAME >/dev/null
    echo '資料卷備份失敗，已恢復舊容器並中止部署'; exit 1
  fi
  ls -1t ~/$RDIR/backup/data-*.tar | tail -n +4 | xargs -r rm -f
fi
podman network exists $NETWORK || podman network create $NETWORK
podman rm -f $NAME >/dev/null 2>&1 || true
podman run -d --name $NAME --restart unless-stopped --network $NETWORK \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:$PORT:$PORT -e BIND=0.0.0.0 -e PORT=$PORT -e DATA_DIR=/data \
  \$(test -f ~/$RDIR/.env && echo --env-file ~/$RDIR/.env) \
  \$(test -d ~/rivereye-bio/models && echo -v \$HOME/rivereye-bio/models:/models:ro,z -e MODELS_DIR=/models) \
  -v $VOLUME:/data localhost/$NAME:latest"

echo "==> [5/5] 健康與版本驗證"
REMOTE_HEALTH=""
for _ in $(seq 1 12); do
  REMOTE_HEALTH="$("${SSH[@]}" "curl -s -m 10 http://127.0.0.1:$PORT/api/health" || true)"
  echo "$REMOTE_HEALTH" | grep -q '"ok":true' && break
  sleep 5
done
echo "$REMOTE_HEALTH" | grep -q '"ok":true' || { echo "健康檢查失敗，請以 localhost/$NAME:prev 回滾"; exit 1; }
REMOTE_VER="$(echo "$REMOTE_HEALTH" | python3 -c "import json,sys; print(json.load(sys.stdin)['shell'])")"
if [ "$REMOTE_VER" = "$LOCAL_VER" ]; then
  echo "部署成功：$REV（$REMOTE_VER）"
else
  echo "版本不符：本機 $LOCAL_VER，遠端 $REMOTE_VER"; exit 1
fi
