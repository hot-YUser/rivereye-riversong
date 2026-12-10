# android/build.ps1：建置聽見河唱 Android 外殼。只用 SDK build-tools、platform 與 JDK，不用 Gradle／AndroidX。
# 用法（PowerShell 7）：
#   pwsh android/build.ps1 -SiteHost your.domain.example [-AppId com.example.rivereye] [-Release]
# 產出：android/build/rivereye.apk
# 安裝到手機：adb install -r android/build/rivereye.apk
param(
    [string]$SiteHost = 'example.org',
    [string]$AppId = 'org.rivereye.app',
    [string]$Sdk = "$env:LOCALAPPDATA\Android\Sdk",
    [string]$BuildTools = '37.0.0',
    [string]$Platform = 'android-36',
    [switch]$Release # 正式建置：關閉除錯、以正式金鑰簽章；不加時為除錯建置（可用 chrome://inspect 偵錯）
)
$ErrorActionPreference = 'Stop'
function Run([string]$exe, [string[]]$arguments) {
    & $exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "$exe 失敗（$LASTEXITCODE）" }
}

$root = $PSScriptRoot
$out = Join-Path $root 'build'
$bt = Join-Path $Sdk "build-tools\$BuildTools"
$jar = Join-Path $Sdk "platforms\$Platform\android.jar"
foreach ($need in @($bt, $jar)) { if (-not (Test-Path $need)) { throw "找不到 $need（先安裝 Android SDK build-tools 與 platform）" } }

# 簽章金鑰放在使用者目錄的 .android（不進 repo）。同一把金鑰簽的新版才能覆蓋安裝：
# 正式金鑰 rivereye-release.keystore 與密碼檔 rivereye-release.pass 請自行備份。
$keys = "$env:USERPROFILE\.android"
if ($Release) {
    $keystore = "$keys\rivereye-release.keystore"
    if (-not (Test-Path $keystore) -or -not (Test-Path "$keys\rivereye-release.pass")) { throw "找不到正式金鑰：$keystore 與 rivereye-release.pass" }
    $env:RIVEREYE_KS_PASS = (Get-Content -Raw "$keys\rivereye-release.pass").Trim()
} else {
    $keystore = "$keys\rivereye-debug.keystore"
    $env:RIVEREYE_KS_PASS = 'android'
}

if (Test-Path $out) { Remove-Item -Recurse -Force $out -Confirm:$false }
New-Item -ItemType Directory -Force "$out\res\mipmap-xxxhdpi", "$out\gen", "$out\classes" | Out-Null
Copy-Item -Recurse "$root\res\*" "$out\res\"
Copy-Item "$root\..\public\icon-192.png" "$out\res\mipmap-xxxhdpi\ic_launcher.png" # 圖示與網站同一份

# 套用目標網域與套件識別碼至建置暫存檔（不更動原始檔）
$stringsPath = "$out\res\values\strings.xml"
$stringsXml = (Get-Content -Raw $stringsPath).Replace('example.org', $SiteHost)
Set-Content -NoNewline -Encoding UTF8 $stringsPath $stringsXml

$manifestPath = "$out\AndroidManifest.xml"
$manifestXml = (Get-Content -Raw "$root\AndroidManifest.xml").Replace('example.org', $SiteHost).Replace('org.rivereye.app.capture', "$AppId.capture")
Set-Content -NoNewline -Encoding UTF8 $manifestPath $manifestXml

# 版本碼取 2026-01-01 起的分鐘數：每次建置都比上一版大，可直接覆蓋安裝。
$code = [int]((Get-Date).ToUniversalTime() - [datetime]'2026-01-01').TotalMinutes
Run "$bt\aapt2.exe" @('compile', '--dir', "$out\res", '-o', "$out\res.zip")
$link = @('link', '-I', $jar, '--manifest', $manifestPath, '--min-sdk-version', '29',
    '--target-sdk-version', '36', '--version-code', "$code", '--version-name', '0.1', '--java', "$out\gen",
    '-o', "$out\base.apk", "$out\res.zip")
if ($AppId -ne 'org.rivereye.app') { $link += @('--rename-manifest-package', $AppId) }
if (-not $Release) { $link += '--debug-mode' }
Run "$bt\aapt2.exe" $link

$sources = @(Get-ChildItem -Recurse "$root\src", "$out\gen" -Filter *.java | ForEach-Object FullName)
Run 'javac' (@('-source', '11', '-target', '11', '-Xlint:-options', '-encoding', 'UTF-8', '-classpath', $jar, '-d', "$out\classes") + $sources)
Run 'jar' @('cf', "$out\classes.jar", '-C', "$out\classes", '.')
Run 'java' @('-cp', "$bt\lib\d8.jar", 'com.android.tools.r8.D8', '--release', '--min-api', '29', '--lib', $jar,
    '--output', $out, "$out\classes.jar")

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$out\base.apk", 'Update')
try { [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$out\classes.dex", 'classes.dex') }
finally { $zip.Dispose() }
Run "$bt\zipalign.exe" @('-f', '-p', '4', "$out\base.apk", "$out\aligned.apk")

if (-not (Test-Path $keystore)) {
    New-Item -ItemType Directory -Force $keys | Out-Null
    Run 'keytool' @('-genkeypair', '-keystore', $keystore, '-storepass:env', 'RIVEREYE_KS_PASS', '-keypass:env', 'RIVEREYE_KS_PASS',
        '-alias', 'rivereye', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=RiverEye Debug')
}
Run 'java' @('-jar', "$bt\lib\apksigner.jar", 'sign', '--ks', $keystore, '--ks-pass', 'env:RIVEREYE_KS_PASS',
    '--out', "$out\rivereye.apk", "$out\aligned.apk")
Write-Output "完成：$out\rivereye.apk（$AppId -> https://$SiteHost，versionCode $code，$(if ($Release) { '正式' } else { '除錯' })）"
