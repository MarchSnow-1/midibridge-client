// 本地检查入口：依次执行 Go 格式检查、单元测试、编译与 govulncheck，供 npm test 在提交前复现 CI 的检查项
//
// Local check entry: runs Go format check, unit tests, build, and govulncheck in order so npm test reproduces the CI checks before commit
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '..', 'src');
const goBin = process.env.GO || 'go';
const govulncheckVersion = 'v1.9.0';

function fail(message) {
  throw new Error(message);
}

function run(label, command, args) {
  console.log(`\n[${label}] ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd: srcDir, stdio: 'inherit', env: process.env });
  if (result.error) {
    fail(`${label}: unable to start ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${label} failed (exit code ${result.status})`);
  }
}

function collectGoFiles(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'vendor' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectGoFiles(full, files);
    } else if (entry.isFile() && entry.name.endsWith('.go')) {
      files.push(full);
    }
  }
  return files;
}

// Windows 工作区可能因 core.autocrlf 使用 CRLF，而 gofmt 输出 LF；比较前统一换行，避免把换行差异误判为未格式化
//
// Windows checkouts may use CRLF because of core.autocrlf while gofmt emits LF; normalize line endings before comparing so line-ending differences are not reported as formatting failures
function formatCheck() {
  console.log('\n[formatcheck] gofmt');
  const unformatted = [];
  for (const file of collectGoFiles(srcDir)) {
    const source = fs.readFileSync(file, 'utf8');
    const result = spawnSync('gofmt', [], {
      input: source,
      encoding: 'utf8',
      env: process.env,
    });
    if (result.error) {
      fail(`formatcheck: unable to start gofmt: ${result.error.message}`);
    }
    if (result.status !== 0) {
      process.stderr.write(result.stderr || '');
      fail(`formatcheck failed: gofmt could not parse ${path.relative(srcDir, file)}`);
    }
    const normalize = (text) => text.replace(/\r\n/g, '\n');
    if (normalize(result.stdout) !== normalize(source)) {
      unformatted.push(path.relative(srcDir, file));
    }
  }
  if (unformatted.length > 0) {
    console.error('\n[formatcheck] Unformatted Go files:');
    for (const file of unformatted) {
      console.error(`  ${file}`);
    }
    fail('formatcheck failed: run gofmt -w on the files above');
  }
  console.log('[formatcheck] OK');
}

// 构建产物写入系统临时目录并在结束后清理，避免在仓库里留下未跟踪的可执行文件
//
// Build output goes to a system temp directory and is removed afterward so no untracked executable is left in the repository
function buildCheck() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midibridge-build-'));
  try {
    const binary = path.join(outDir, process.platform === 'win32' ? 'binary.exe' : 'binary');
    run('build', goBin, ['build', '-o', binary, '.']);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

try {
  formatCheck();
  run('test', goBin, ['test', './...']);
  buildCheck();
  run('vulncheck', goBin, [
    'run',
    `golang.org/x/vuln/cmd/govulncheck@${govulncheckVersion}`,
    './...',
  ]);
  console.log('\n[test] all checks passed');
} catch (error) {
  console.error(`\n[test] ${error.message}`);
  process.exit(1);
}
