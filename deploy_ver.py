"""部署版本驗證：單一來源 main.go:shellVersion；格式不符即明確退出。"""
import re
import sys
try:
    src = open("main.go", encoding="utf-8").read()
except OSError as e:
    sys.exit("讀不到 main.go：" + str(e))
m = re.search(r'shellVersion = "([^"]*)"', src)
if not m:
    sys.exit("main.go 找不到 shellVersion")
print(m.group(1))
