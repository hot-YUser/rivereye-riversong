#!/usr/bin/env python3
"""下載 models.json 內列出的模型與瀏覽器端側 WASM 檔案至 bio/models/ 並逐一核對 SHA-256。"""
import hashlib
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models")
os.makedirs(MODELS, exist_ok=True)


def sha256_ok(path: str, expected: str) -> bool:
    if not os.path.exists(path):
        return False
    h = hashlib.sha256()
    with open(path, "rb") as fp:
        for chunk in iter(lambda: fp.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest() == expected


def main() -> None:
    manifest = json.load(open(os.path.join(HERE, "models.json"), encoding="utf-8"))
    for item in manifest["files"]:
        url = item.get("url")
        if not url:
            continue
        dst = os.path.join(MODELS, item["name"])
        if sha256_ok(dst, item["sha256"]):
            print("ok", item["name"])
            continue
        print("downloading", item["name"], flush=True)
        tmp = dst + ".part"
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, dst)
        if not sha256_ok(dst, item["sha256"]):
            os.remove(dst)
            sys.exit(f"SHA-256 驗證失敗：{item['name']}")
        print("verified", item["name"])


if __name__ == "__main__":
    main()
