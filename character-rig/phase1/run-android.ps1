param(
    [string]$Device = 'emulator-5554',
    [string]$GradleZip,
    [string]$NdkPath,
    [string]$RuntimeFile,
    [switch]$BuildOnly,
    [switch]$FkBenchmark
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$app = Join-Path $root '.still2rig-psd/phase1-android'
$fixture = Join-Path $root 'character-rig/fixtures/phase1'
$previewName = 'phase1_rig_preview'
$placementFlags = @()
if ($FkBenchmark -and !$RuntimeFile) { throw 'FK benchmark requires a runtime file.' }
if ($RuntimeFile) {
    $runtimePath = (Resolve-Path -LiteralPath $RuntimeFile).Path
    node (Join-Path $root 'character-rig/phase2a/stage-runtime.mjs') $runtimePath
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $app = Join-Path $root '.still2rig-psd/phase2a-android'
    $previewName = 'phase2a_rig_preview'
    $placementFlags = @('--dart-define=RIG_STATIC_PLACEMENT=true')
    if ($FkBenchmark) { $placementFlags += '--dart-define=RIG_FK_BENCHMARK=true' }
}
$source = Join-Path $PSScriptRoot 'flutter'
$wrapper = Join-Path $app 'android/gradle/wrapper/gradle-wrapper.properties'
$ndkBuild = Join-Path $app 'android/app/build.gradle.kts'
$utf8 = [Text.UTF8Encoding]::new($false)

if (!(Test-Path -LiteralPath $wrapper)) {
    flutter create --empty --no-pub --platforms=android --org local.live2d4psd --project-name $previewName $app
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($GradleZip) {
    $zip = (Resolve-Path -LiteralPath $GradleZip).Path
    $expected = 'a17ddd85a26b6a7f5ddb71ff8b05fc5104c0202c6e64782429790c933686c806'
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $expected) {
        throw 'Gradle 9.1.0-bin ZIP does not match the official checksum.'
    }
    $config = [IO.File]::ReadAllText($wrapper)
    $config = $config -replace '(?m)^distributionUrl=[^\r\n]+', ('distributionUrl=' + [Uri]::new($zip).AbsoluteUri)
    $config = $config -replace '(?m)^distributionSha256Sum=[^\r\n]+\r?\n?', ''
    [IO.File]::WriteAllText($wrapper, $config.TrimEnd() + [char]10 + 'distributionSha256Sum=' + $expected + [char]10, $utf8)
}

if ($NdkPath) {
    $ndk = (Resolve-Path -LiteralPath $NdkPath).Path
    if (!(Select-String -LiteralPath (Join-Path $ndk 'source.properties') -Pattern '^Pkg\.Revision\s*=\s*28\.2\.13676358\s*$' -Quiet)) {
        throw 'This Flutter trial requires NDK 28.2.13676358.'
    }
    $config = [IO.File]::ReadAllText($ndkBuild)
    $config = $config -replace '(?m)^(\s*)ndk(?:Version|Path)\s*=[^\r\n]+', ('$1ndkPath = "' + $ndk.Replace('\', '/') + '"')
    [IO.File]::WriteAllText($ndkBuild, $config, $utf8)
}

$gradleProperties = Join-Path $app 'android/gradle.properties'
$config = [IO.File]::ReadAllText($gradleProperties)
if ($config -notmatch '(?m)^android\.builder\.sdkDownload=') {
    [IO.File]::WriteAllText($gradleProperties, $config.TrimEnd() + [char]10 + 'android.builder.sdkDownload=false' + [char]10, $utf8)
}

Copy-Item -LiteralPath (Join-Path $source 'pubspec.yaml') -Destination $app -Force
Get-ChildItem -LiteralPath (Join-Path $source 'lib') -File -Filter '*.dart' |
    Copy-Item -Destination (Join-Path $app 'lib') -Force
$destination = Join-Path $app 'assets/fixture'
New-Item -Path (Join-Path $destination 'assets') -ItemType Directory -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $fixture 'character.json'), (Join-Path $fixture 'vectors.json') -Destination $destination -Force
Get-ChildItem -LiteralPath (Join-Path $fixture 'assets') -File -Filter '*.png' |
    Copy-Item -Destination (Join-Path $destination 'assets') -Force

if ($RuntimeFile) {
    $runtimeDir = Join-Path $root '.still2rig-psd/phase2a-runtime'
    Copy-Item -LiteralPath (Join-Path $runtimeDir 'character.json') -Destination $destination -Force
    $manifest = Get-Content -LiteralPath (Join-Path $runtimeDir 'character.json') -Raw | ConvertFrom-Json
    foreach ($asset in $manifest.assets) {
        $target = Join-Path $destination $asset.path
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $runtimeDir $asset.path) -Destination $target -Force
    }
}

Push-Location -LiteralPath $app
try {
    flutter pub get --offline
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($BuildOnly) {
        flutter build apk --debug --target-platform android-x64 --no-pub @placementFlags
    } else {
        flutter run --no-pub -d $Device @placementFlags
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
