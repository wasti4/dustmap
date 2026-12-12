# Windows x64. Build against a pinned SDK. The browser runtime is shared with Windows.
param([switch]$Test, [string]$SdkPackage = $env:DUSTMAP_WEBVIEW2_PACKAGE)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules;" + $env:PSModulePath
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$work = Join-Path (Get-Location) 'node_modules\.cache\dustmap-lite'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$common = @('/nologo', '/platform:x64', '/optimize+', '/warnaserror+', 'src\native\sc-walker.cs', 'src\lite\Scan.cs', 'src\lite\Cleanup.cs')

if ($Test) {
    & $compiler /target:exe /main:LiteTests "/out:$work\LiteTests.exe" @common 'tests\lite\*.cs'
    if ($LASTEXITCODE) { throw 'Test compilation failed' }
    & "$work\LiteTests.exe"
    if ($LASTEXITCODE) { throw 'Native tests failed' }
    exit 0
}

$version = '1.0.3537.50'
$sha = '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA'
if (!$SdkPackage) {
    $SdkPackage = "$work\webview2-$version.nupkg"
    if (!(Test-Path -LiteralPath $SdkPackage)) {
        Invoke-WebRequest -UseBasicParsing -OutFile $SdkPackage -Uri "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
    }
}
if ((Get-FileHash -LiteralPath $SdkPackage -Algorithm SHA256).Hash -ne $sha) { throw 'WebView2 SDK digest mismatch' }
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
$sdk = "$work\$version"
if (!(Test-Path -LiteralPath "$sdk\lib\net462\Microsoft.Web.WebView2.Core.dll")) {
    [IO.Compression.ZipFile]::ExtractToDirectory($SdkPackage, $sdk)
}
$web = "$work\web"
& '.\node_modules\.bin\vite.cmd' build --outDir $web --emptyOutDir --logLevel warn
if ($LASTEXITCODE) { throw 'UI build failed' }
& '.\node_modules\.bin\esbuild.cmd' src/lite/bridge.ts src/lite/worker.ts --bundle --platform=browser --target=es2023 --minify "--outdir=$web"
if ($LASTEXITCODE) { throw 'Worker build failed' }
$html = [IO.File]::ReadAllText("$web\index.html")
$html = $html.Replace('</head>', '<script src="./bridge.js"></script></head>')
[IO.File]::WriteAllText("$web\index.html", $html)

$icon = "$work\dustmap.ico"
$png = [Drawing.Image]::FromFile((Resolve-Path 'assets\icon.png').Path)
$bmp = New-Object Drawing.Bitmap($png, 64, 64)
$stream = [IO.File]::Create($icon)
try { [Drawing.Icon]::FromHandle($bmp.GetHicon()).Save($stream) }
finally { $stream.Dispose(); $bmp.Dispose(); $png.Dispose() }

$exe = 'Dustmap-Lite.exe'
$dist = Join-Path (Get-Location) 'release\lite'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$buildVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version
'[assembly: System.Reflection.AssemblyVersion("' + $buildVersion + '.0")]' | Set-Content -LiteralPath "$work\Version.cs" -Encoding Ascii
$flags = @('/target:winexe', '/main:LiteHost', "/out:$dist\$exe", "/win32icon:$icon", '/win32manifest:src\lite\app.manifest',
    '/r:System.Web.Extensions.dll', 'src\lite\Host.cs', 'src\lite\WindowFrame.cs', 'src\lite\ScanStream.cs', "$work\Version.cs")
$ship = @($exe, 'WebView2Loader.dll', 'Licenses.txt')
foreach ($assembly in @('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll')) {
    $flags += "/r:$sdk\lib\net462\$assembly"
    Copy-Item -LiteralPath "$sdk\lib\net462\$assembly" -Destination $dist
    $ship += $assembly
}
Copy-Item -LiteralPath "$sdk\runtimes\win-x64\native\WebView2Loader.dll" -Destination $dist
foreach ($file in Get-ChildItem -LiteralPath $web -File -Recurse) {
    $key = $file.FullName.Substring($web.Length).Replace('\', '/')
    $flags += "/resource:$($file.FullName),web$key"
}
& $compiler @flags @common
if ($LASTEXITCODE) { throw 'Lite compilation failed' }

$licenses = @('LICENSE', "$sdk\LICENSE.txt", "$sdk\NOTICE.txt")
foreach ($package in @('react','react-dom','scheduler','lucide-react','@fontsource-variable\inter')) {
    $licenses += "node_modules\$package\LICENSE"
}
Get-Content -LiteralPath $licenses -Encoding UTF8 | Set-Content -LiteralPath "$dist\Licenses.txt" -Encoding UTF8
$zip = Join-Path (Get-Location) 'release\Dustmap-Lite-x64.zip'
$stream = [IO.File]::Create($zip)
try {
    $archive = New-Object IO.Compression.ZipArchive($stream, [IO.Compression.ZipArchiveMode]::Create)
    foreach ($item in $ship) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, "$dist\$item", "Dustmap-Lite/$item") | Out-Null
    }
    $archive.Dispose()
} finally { $stream.Dispose() }
Get-Item -LiteralPath $zip | Select-Object FullName, Length
