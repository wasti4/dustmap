// Build with the host architecture's Apple toolchain. --web-only also runs on Windows.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';

const webOnly = process.argv.includes('--web-only');
const test = process.argv.includes('--test');
if (!webOnly && process.platform !== 'darwin') throw new Error('Build the macOS app on a Mac with Xcode Command Line Tools.');
const cache = resolve('node_modules/.cache/dustmap-mac');
mkdirSync(cache, { recursive: true });
const work = webOnly ? cache : mkdtempSync(join(cache, 'build-'));
const app = join(work, 'Dustmap Lite.app');
const contents = join(app, 'Contents');
const bin = join(contents, 'MacOS');
const resources = join(contents, 'Resources');
const web = join(webOnly ? work : resources, 'web');
mkdirSync(web, { recursive: true });

const options = { bundle: true, platform: 'browser', target: 'safari16', minify: true, legalComments: 'inline' };
const worker = await build({ ...options, entryPoints: ['src/lite/mac/worker.ts'], write: false });
await build({
  ...options,
  stdin: { contents: "import './src/lite/mac/bridge'; import './src/renderer/main';", resolveDir: process.cwd() },
  define: { MAC_WORKER: JSON.stringify(worker.outputFiles[0].text), 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file', '.woff': 'file' }, jsx: 'automatic', outfile: join(web, 'app.js'),
});
const csp = "default-src 'none'; script-src 'self'; worker-src blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; base-uri 'none'; form-action 'none'";
writeFileSync(join(web, 'index.html'), '<!DOCTYPE html><html data-theme="dark"><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="' + csp + '"><title>Dustmap Lite</title>' +
  '<link rel="stylesheet" href="app.css"></head><body><div id="root"></div><script src="app.js"></script></body></html>');
if (webOnly) {
  console.log('Mac Lite web resources built in ' + web);
  process.exit(0);
}

const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit', timeout: 180_000 });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const executable = join(bin, 'DustmapLite');
const helper = join(bin, 'mac-walker');
mkdirSync(bin, { recursive: true });
const swift = (...args) => run('xcrun', 'swiftc', '-swift-version', '5', '-parse-as-library',
  '-target', arch + '-apple-macosx13.0', '-Osize', 'src/lite/mac/FileOperations.swift', ...args);
run('xcrun', 'clang++', '-arch', arch, '-std=c++17', '-O2', '-mmacosx-version-min=13.0', 'src/native/mac-walker.cc', '-o', helper);
swift('src/lite/mac/App.swift', 'src/lite/mac/Scanner.swift', '-framework', 'AppKit', '-framework', 'WebKit', '-o', executable);

const iconset = join(work, 'Dustmap.iconset');
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const pixels = String(size * scale);
    run('sips', '-z', pixels, pixels, 'assets/icon.png', '--out',
      join(iconset, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'));
  }
}
run('iconutil', '-c', 'icns', iconset, '-o', join(resources, 'Dustmap.icns'));
writeFileSync(join(resources, 'Licenses.txt'), ['LICENSE', ...['react', 'react-dom', 'scheduler', 'lucide-react', '@fontsource-variable/inter']
  .map((dep) => 'node_modules/' + dep + '/LICENSE')].map((p) => readFileSync(p, 'utf8')).join('\n\n'));
const info = {
  CFBundleIdentifier: 'io.github.dustmap.lite', CFBundleName: 'Dustmap Lite', CFBundleExecutable: 'DustmapLite',
  CFBundleIconFile: 'Dustmap.icns', CFBundleShortVersionString: version, CFBundleVersion: version,
  CFBundlePackageType: 'APPL', LSMinimumSystemVersion: '13.0', NSHighResolutionCapable: true,
  NSPrincipalClass: 'NSApplication', NSHumanReadableCopyright: 'Dustmap contributors',
};
const plist = join(contents, 'Info.plist');
writeFileSync(plist, JSON.stringify(info));
run('plutil', '-convert', 'xml1', plist);
for (const item of [helper, app]) run('codesign', '--force', '--sign', '-', item);
run('codesign', '--verify', '--strict', '--deep', app);

if (test) {
  const suite = join(work, 'FileOperationsTests');
  swift('src/lite/mac/Scanner.swift', 'tests/mac/FileOperationsTests.swift', '-o', suite);
  run(suite, helper);
  const fixture = join(work, 'fixture');
  mkdirSync(fixture);
  writeFileSync(join(fixture, 'fixture.bin'), 'fixture');
  run(executable, '--smoke', '--scan=' + fixture);
}
mkdirSync('release', { recursive: true });
const zip = resolve('release/Dustmap-Lite-mac-' + process.arch + '.zip');
run('ditto', '-c', '-k', '--keepParent', app, zip);
console.log('Ad-hoc signed preview: ' + zip);
rmSync(work, { recursive: true, force: true });
