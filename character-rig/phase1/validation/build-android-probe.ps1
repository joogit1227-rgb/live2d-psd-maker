$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$prior = Join-Path $root '.still2rig-psd/phase1-android'
$probe = Join-Path $root '.still2rig-psd/phase1-final/android-probe'
$wrapper = 'android/gradle/wrapper/gradle-wrapper.properties'
$gradle = 'android/app/build.gradle.kts'
$utf8 = [Text.UTF8Encoding]::new($false)

if (!(Test-Path -LiteralPath (Join-Path $prior $wrapper))) {
    throw 'Prepare the regular Phase 1 test build before creating the audit APK.'
}
node (Join-Path $PSScriptRoot 'create-load.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (!(Test-Path -LiteralPath (Join-Path $probe $wrapper))) {
    flutter create --empty --no-pub --platforms=android --org local.live2d4psd --project-name phase1_technical_probe $probe
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Copy-Item -LiteralPath (Join-Path $prior $wrapper) -Destination (Join-Path $probe $wrapper) -Force
Copy-Item -LiteralPath (Join-Path $prior 'android/gradle.properties') -Destination (Join-Path $probe 'android/gradle.properties') -Force
$ndk = Select-String -LiteralPath (Join-Path $prior $gradle) -Pattern '^ *ndkPath\s*=' | Select-Object -First 1
if ($ndk) {
    $destination = Join-Path $probe $gradle
    $content = [IO.File]::ReadAllText($destination)
    [IO.File]::WriteAllText($destination, ($content -replace '(?m)^ *ndk(?:Version|Path)\s*=[^\r\n]+', $ndk.Line), $utf8)
}
$source = Join-Path $PSScriptRoot '../flutter/lib'
Copy-Item -LiteralPath (Join-Path $source 'scene.dart') -Destination (Join-Path $probe 'lib/scene.dart') -Force
Copy-Item -LiteralPath (Join-Path $source 'main.dart') -Destination (Join-Path $probe 'lib/rig_view.dart') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'flutter-probe.dart') -Destination (Join-Path $probe 'lib/main.dart') -Force
Copy-Item -LiteralPath (Join-Path $root '.still2rig-psd/phase1-final/assets') -Destination $probe -Recurse -Force
$manifest = @'
name: phase1_technical_probe
publish_to: none
version: 1.0.0+1
environment:
  sdk: ^3.12.2
dependencies:
  flutter:
    sdk: flutter
flutter:
  assets:
    - assets/audit/
    - assets/audit/assets/
'@
[IO.File]::WriteAllText((Join-Path $probe 'pubspec.yaml'), $manifest + [char]10, $utf8)
Push-Location -LiteralPath $probe
try {
    flutter pub get --offline
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    flutter build apk --debug --target-platform android-x64 --no-pub
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
