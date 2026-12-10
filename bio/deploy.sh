#!/usr/bin/env bash
# bio/deploy.sh — 選用的 rivereye-bio 遠端部署腳本範本（Podman Quadlet）。
# 用法：DEPLOY_HOST=your.server.example DEPLOY_USER=deploy SSH_KEY=~/.ssh/id_ed25519 bash bio/deploy.sh
# 本機測試可直接改用專案根目錄的 compose.yaml（docker compose --profile bio up -d）。
set -euo pipefail
cd "$(dirname "$0")"

: "${DEPLOY_HOST:?請設定 DEPLOY_HOST（遠端伺服器位址）}"
: "${DEPLOY_USER:?請設定 DEPLOY_USER（SSH 登入帳號）}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
RDIR="${BIO_DEPLOY_DIR:-rivereye-bio}"
SSH=(ssh -i "$SSH_KEY" -o BatchMode=yes "$DEPLOY_USER@$DEPLOY_HOST")
SCP=(scp -i "$SSH_KEY" -o BatchMode=yes)

echo "==> [1/5] 推送服務檔與模型清單"
"${SSH[@]}" "mkdir -p ~/$RDIR/models ~/.config/containers/systemd"
"${SCP[@]}" Containerfile server.py infer.py twlist.py models.json "$DEPLOY_USER@$DEPLOY_HOST:$RDIR/"
"${SCP[@]}" rivereye-bio.container "$DEPLOY_USER@$DEPLOY_HOST:.config/containers/systemd/rivereye-bio.container"
for f in bioclip2_visual_int8.onnx bioclip2_tw_text.npy bioclip2_tw_names.tsv; do
  if [ -f "models/$f" ]; then "${SCP[@]}" "models/$f" "$DEPLOY_USER@$DEPLOY_HOST:$RDIR/models/$f"; fi
done

echo "==> [2/5] 下載並核對模型 SHA-256"
"${SSH[@]}" "cd ~/$RDIR && python3 - <<'PY'
import hashlib, json, os, urllib.request
for f in json.load(open('models.json'))['files']:
    if not f.get('url'):
        continue
    path = os.path.join('models', f['name'])
    def ok():
        if not os.path.exists(path):
            return False
        h = hashlib.sha256()
        with open(path, 'rb') as x:
            for b in iter(lambda: x.read(1 << 20), b''):
                h.update(b)
        return h.hexdigest() == f['sha256']
    if ok():
        print('ok', f['name'])
        continue
    urllib.request.urlretrieve(f['url'], path + '.part')
    os.replace(path + '.part', path)
    if not ok():
        os.remove(path)
        raise SystemExit('checksum mismatch: ' + f['name'])
    print('downloaded', f['name'])
PY"

echo "==> [3/5] 建置映像與臺灣物種名錄"
"${SSH[@]}" "cd ~/$RDIR && podman build -q -t localhost/rivereye-bio:latest . >/dev/null && \
  if [ ! -s models/tw_species.tsv ] || [ \$(( \$(date +%s) - \$(stat -c %Y models/tw_species.tsv) )) -gt 2592000 ] || \
     [ \$(head -n1 models/tw_species.tsv | awk -F'\t' '{print NF}') -lt 8 ]; then \
    podman run --rm --user 0 -v \$HOME/$RDIR/models:/out:Z localhost/rivereye-bio:latest python -I /app/twlist.py /out/tw_species.next && mv models/tw_species.next models/tw_species.tsv; \
  fi; wc -l models/tw_species.tsv"

echo "==> [4/5] 首次建立內部 BIO_TOKEN"
"${SSH[@]}" "umask 077; if [ ! -f ~/$RDIR/bio.env ]; then t=\$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'); \
  printf 'BIO_TOKEN=%s\n' \"\$t\" > ~/$RDIR/bio.env; echo 'created bio.env (請將同一組 BIO_TOKEN 與 BIO_URL=http://rivereye-bio:8490 寫入主程式環境變數)'; else echo kept; fi"

echo "==> [5/5] 啟動服務並等待 /healthz"
"${SSH[@]}" "systemctl --user daemon-reload && systemctl --user restart rivereye-bio.service && for i in \$(seq 1 30); do \
  podman exec rivereye-bio python -c \"import urllib.request,sys;sys.stdout.write(urllib.request.urlopen('http://127.0.0.1:8490/healthz').read().decode())\" 2>/dev/null && echo && exit 0; sleep 2; done; \
  journalctl --user -u rivereye-bio --no-pager | tail -20; exit 1"
