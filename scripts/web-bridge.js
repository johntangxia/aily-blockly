#!/usr/bin/env node

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOST = process.env.AILY_WEB_BRIDGE_HOST || '127.0.0.1';
const PORT = Number(process.env.AILY_WEB_BRIDGE_PORT || 4210);
const PLATFORM = process.platform;
const PATH_SEPARATOR = PLATFORM === 'win32' ? '\\' : '/';

const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

function readDefaultConfig() {
  const configPath = path.join(REPO_ROOT, 'electron', 'config', 'config.json');
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    console.warn('[web-bridge] Failed to read default config:', error.message);
    return {};
  }
}

const defaultConfig = readDefaultConfig();

function expandConfiguredPath(value) {
  if (!value) return '';
  let next = String(value);
  next = next.replace(/^~(?=$|[\\/])/, os.homedir());
  next = next.replace(/%HOMEPATH%/gi, os.homedir());
  next = next.replace(/\\/g, path.sep);
  return path.resolve(next);
}

function getAppDataPath() {
  return expandConfiguredPath(
    process.env.AILY_APPDATA_PATH ||
      defaultConfig?.appdata_path?.[PLATFORM] ||
      path.join(os.homedir(), PLATFORM === 'darwin' ? 'Library/aily-project' : '.aily-project')
  );
}

function getProjectRootPath() {
  return expandConfiguredPath(
    process.env.AILY_PROJECT_PATH ||
      defaultConfig?.project_path ||
      path.join(os.homedir(), 'Documents', 'aily-project')
  );
}

function getChildPath() {
  return process.env.AILY_CHILD_PATH || path.join(REPO_ROOT, 'child');
}

function getZa7Path() {
  if (process.env.AILY_7ZA_PATH) return process.env.AILY_7ZA_PATH;
  if (PLATFORM === 'win32') return path.join(getChildPath(), 'windows', '7za.exe');
  if (PLATFORM === 'darwin') return path.join(getChildPath(), 'macos', '7zz');
  return path.join(getChildPath(), '7zz');
}

function allowedRoots() {
  return [
    REPO_ROOT,
    getAppDataPath(),
    getProjectRootPath(),
    os.tmpdir(),
  ].map((item) => path.resolve(item));
}

function isInside(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

function resolveSafePath(inputPath) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new Error('Path is required');
  }
  const resolved = path.resolve(inputPath);
  if (!allowedRoots().some((root) => isInside(resolved, root))) {
    throw new Error(`Path is outside allowed roots: ${resolved}`);
  }
  return resolved;
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function sanitizeProjectName(value) {
  return String(value || 'cloud_project')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'cloud_project';
}

function direntToObject(entry) {
  return {
    name: entry.name,
    _isDirectory: entry.isDirectory(),
    _isFile: entry.isFile(),
  };
}

function statToObject(stat) {
  return {
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    birthtime: stat.birthtime.toISOString(),
    _isDirectory: stat.isDirectory(),
    _isFile: stat.isFile(),
  };
}

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && LOCAL_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readRequestJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 50 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error(`Invalid JSON: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

function encodeFileResult(filePath, encoding) {
  if (encoding === null) {
    return { base64: fs.readFileSync(filePath).toString('base64') };
  }
  return { value: fs.readFileSync(filePath, encoding || 'utf8') };
}

function decodeFileData(data) {
  if (data && typeof data === 'object' && data.__base64) {
    return Buffer.from(data.__base64, 'base64');
  }
  return data ?? '';
}

function handleFsCall(method, args = []) {
  switch (method) {
    case 'readFileSync':
      return encodeFileResult(resolveSafePath(args[0]), args.length > 1 ? args[1] : 'utf8');
    case 'readFileAsBase64':
      return { value: fs.readFileSync(resolveSafePath(args[0])).toString('base64') };
    case 'readDirSync':
      return { value: fs.readdirSync(resolveSafePath(args[0]), { withFileTypes: true }).map(direntToObject) };
    case 'readdirSync':
      return { value: fs.readdirSync(resolveSafePath(args[0])) };
    case 'writeFileSync': {
      const filePath = resolveSafePath(args[0]);
      ensureDir(path.dirname(filePath));
      fs.writeFileSync(filePath, decodeFileData(args[1]), args[2] || undefined);
      return { value: true };
    }
    case 'writeBase64File': {
      const filePath = resolveSafePath(args[0]);
      ensureDir(path.dirname(filePath));
      fs.writeFileSync(filePath, Buffer.from(String(args[1] || ''), 'base64'));
      return { value: true };
    }
    case 'mkdirSync':
      fs.mkdirSync(resolveSafePath(args[0]), { recursive: true, ...(args[1] || {}) });
      return { value: true };
    case 'copySync':
      fs.cpSync(resolveSafePath(args[0]), resolveSafePath(args[1]), { recursive: true, force: true });
      return { value: true };
    case 'existsSync':
      return { value: fs.existsSync(resolveSafePath(args[0])) };
    case 'statSync':
      return { value: statToObject(fs.statSync(resolveSafePath(args[0]))) };
    case 'isDirectory':
      return { value: fs.statSync(resolveSafePath(args[0])).isDirectory() };
    case 'isFile':
      return { value: fs.statSync(resolveSafePath(args[0])).isFile() };
    case 'unlinkSync':
      fs.unlinkSync(resolveSafePath(args[0]));
      return { value: true };
    case 'rmdirSync':
      fs.rmSync(resolveSafePath(args[0]), { recursive: true, force: true });
      return { value: true };
    case 'rmSync':
      fs.rmSync(resolveSafePath(args[0]), args[1] || { recursive: true, force: true });
      return { value: true };
    case 'renameSync':
      fs.renameSync(resolveSafePath(args[0]), resolveSafePath(args[1]));
      return { value: true };
    case 'linkSync':
      fs.linkSync(resolveSafePath(args[0]), resolveSafePath(args[1]));
      return { value: true };
    case 'chmodSync':
      fs.chmodSync(resolveSafePath(args[0]), args[1]);
      return { value: true };
    case 'appendFileSync':
      fs.appendFileSync(resolveSafePath(args[0]), args[1] || '');
      return { value: true };
    default:
      throw new Error(`Unsupported fs method: ${method}`);
  }
}

function handlePathCall(method, args = []) {
  switch (method) {
    case 'getUserHome':
      return { value: os.homedir() };
    case 'getUserDocuments':
      return { value: path.join(os.homedir(), 'Documents') };
    case 'getAppDataPath':
      return { value: getAppDataPath() };
    case 'getAilyChildPath':
      return { value: getChildPath() };
    case 'getAilyBuilderPath':
      return { value: process.env.AILY_BUILDER_PATH || path.join(getChildPath(), 'aily-builder') };
    case 'getAilyBuilderBuildPath':
      return { value: process.env.AILY_BUILDER_BUILD_PATH || path.join(getChildPath(), 'aily-builder', 'build') };
    case 'getElectronPath':
      return { value: path.join(REPO_ROOT, 'electron') };
    case 'isExists':
      return { value: fs.existsSync(resolveSafePath(args[0])) };
    case 'isDir':
      return { value: fs.statSync(resolveSafePath(args[0])).isDirectory() };
    case 'join':
      return { value: path.join(...args.map(String)) };
    case 'dirname':
      return { value: path.dirname(String(args[0] || '')) };
    case 'extname':
      return { value: path.extname(String(args[0] || '')) };
    case 'normalize':
      return { value: path.normalize(String(args[0] || '')) };
    case 'resolve':
      return { value: path.resolve(...args.map(String)) };
    case 'relative':
      return { value: path.relative(String(args[0] || ''), String(args[1] || '')) };
    case 'basename':
      return { value: args[1] == null ? path.basename(String(args[0] || '')) : path.basename(String(args[0] || ''), args[1]) };
    case 'isAbsolute':
      return { value: path.isAbsolute(String(args[0] || '')) };
    default:
      throw new Error(`Unsupported path method: ${method}`);
  }
}

function getEnvValue(key) {
  if (Object.prototype.hasOwnProperty.call(process.env, key)) {
    return process.env[key] || '';
  }
  switch (key) {
    case 'TEMP':
    case 'TMP':
      return os.tmpdir();
    case 'AILY_PROJECT_PATH':
      return getProjectRootPath();
    case 'AILY_APPDATA_PATH':
      return getAppDataPath();
    case 'AILY_CHILD_PATH':
      return getChildPath();
    case 'AILY_7ZA_PATH':
      return getZa7Path();
    case 'AILY_REGION':
      return defaultConfig.region || 'cn';
    case 'AILY_OFFICIAL_REGION':
      return defaultConfig.official_region || '';
    case 'AILY_BUILD_FLAVOR':
      return defaultConfig.build_flavor || 'cn';
    case 'AILY_NPM_REGISTRY':
      return defaultConfig?.regions?.[defaultConfig.region || 'cn']?.npm_registry || '';
    case 'AILY_API_SERVER':
      return defaultConfig?.regions?.[defaultConfig.region || 'cn']?.api_server || '';
    case 'AILY_TOOL_WEB':
      return defaultConfig?.regions?.[defaultConfig.region || 'cn']?.tool_web || '';
    default:
      return '';
  }
}

function runProcess(command, args = [], options = {}) {
  return new Promise((resolve) => {
    const cwd = options.cwd ? resolveSafePath(options.cwd) : REPO_ROOT;
    let shell = true;
    if (PLATFORM === 'darwin') shell = '/bin/zsh';
    else if (PLATFORM === 'linux') shell = '/bin/bash';

    let executable = command;
    let finalArgs = Array.isArray(args) ? args.map(String) : [];

    if (PLATFORM === 'win32' && executable === 'npm') executable = 'npm.cmd';
    if (PLATFORM === 'win32' && executable === 'npx') executable = 'npx.cmd';

    const env = { ...process.env, ...(options.env || {}) };
    if (!env.npm_config_registry && !env.NPM_CONFIG_REGISTRY) {
      const registry = getEnvValue('AILY_NPM_REGISTRY');
      if (registry) {
        env.npm_config_registry = registry;
      }
    }

    const child = spawn(executable, finalArgs, {
      cwd,
      env,
      shell,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const events = [];
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;
      events.push({ type: 'stdout', data: text, streamId: options.streamId });
    });

    child.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;
      events.push({ type: 'stderr', data: text, streamId: options.streamId });
    });

    child.on('error', (error) => {
      events.push({ type: 'error', error: error.message, streamId: options.streamId });
      resolve({ events, stdout, stderr, error: error.message, code: 1, signal: null });
    });

    child.on('close', (code, signal) => {
      events.push({ type: 'close', code, signal, streamId: options.streamId });
      resolve({ events, stdout, stderr, code, signal });
    });
  });
}

async function downloadFile(url, filePath) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http(s) archive URLs are allowed');
  }
  const response = await fetch(parsed);
  if (!response.ok) {
    throw new Error(`Archive download failed: ${response.status} ${response.statusText}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) {
    throw new Error('Downloaded archive is empty');
  }
  fs.writeFileSync(filePath, buffer);
}

function updateBlockInObject(projectData, blockId, newValue, fieldName = 'TEXT') {
  if (!projectData?.blocks?.blocks) return false;

  const traverse = (blocks) => {
    for (const block of blocks) {
      if (block.id === blockId) {
        block.fields = block.fields || {};
        block.fields[fieldName] = newValue;
        return true;
      }
      if (block.inputs) {
        for (const key of Object.keys(block.inputs)) {
          if (block.inputs[key]?.block && traverse([block.inputs[key].block])) return true;
        }
      }
      if (block.next?.block && traverse([block.next.block])) return true;
    }
    return false;
  };

  return traverse(projectData.blocks.blocks);
}

function updateBlocksInFile(filePath, updates) {
  if (!updates || typeof updates !== 'object' || Object.keys(updates).length === 0) return;

  const projectData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  let hasChanges = false;

  for (const blockId of Object.keys(updates)) {
    const updateData = updates[blockId];
    let newValue = updateData;
    let fieldName = 'TEXT';
    if (updateData && typeof updateData === 'object' && Object.prototype.hasOwnProperty.call(updateData, 'value')) {
      newValue = updateData.value;
      fieldName = updateData.field || fieldName;
    }
    if (updateBlockInObject(projectData, blockId, newValue, fieldName)) {
      hasChanges = true;
    }
  }

  if (hasChanges) {
    fs.writeFileSync(filePath, JSON.stringify(projectData, null, 2), 'utf8');
  }
}

async function importExample(payload) {
  const archiveUrl = payload.archiveUrl;
  const item = payload.item || {};
  if (!archiveUrl) throw new Error('archiveUrl is required');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aily_cloud_'));
  const archivePath = path.join(tempDir, 'archive.7z');
  const extractPath = path.join(tempDir, 'extracted');
  ensureDir(extractPath);

  await downloadFile(archiveUrl, archivePath);

  const za7Path = getZa7Path();
  if (!fs.existsSync(za7Path)) {
    throw new Error(`7z executable not found: ${za7Path}`);
  }

  try {
    fs.chmodSync(za7Path, 0o755);
  } catch (_) {
    // Best effort only.
  }

  const extractResult = await runProcess(za7Path, ['x', archivePath, `-o${extractPath}`, '-t7z', '-y'], {
    cwd: REPO_ROOT,
    streamId: `import_${Date.now()}`,
  });
  if (extractResult.code !== 0) {
    throw new Error(`7z extract failed: ${extractResult.stderr || extractResult.stdout || extractResult.error || extractResult.code}`);
  }

  const extractedFiles = fs.readdirSync(extractPath);
  if (extractedFiles.length === 0) {
    throw new Error('No files found after extraction');
  }

  const projectRoot = getProjectRootPath();
  ensureDir(projectRoot);

  const uniqueName = `${sanitizeProjectName(item.name)}_${Math.floor(100000 + Math.random() * 900000)}`;
  const targetPath = path.join(projectRoot, uniqueName);
  if (fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
  fs.cpSync(extractPath, targetPath, { recursive: true, force: true });

  let actualProjectPath = targetPath;
  const targetEntries = fs.readdirSync(targetPath, { withFileTypes: true });
  if (targetEntries.length === 1 && targetEntries[0].isDirectory()) {
    const nested = path.join(targetPath, targetEntries[0].name);
    if (fs.existsSync(path.join(nested, 'package.json'))) {
      actualProjectPath = nested;
    }
  }

  const packageJsonPath = path.join(actualProjectPath, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    const contents = fs.readdirSync(actualProjectPath).join(', ');
    throw new Error(`package.json does not exist in ${actualProjectPath}. Contents: ${contents}`);
  }

  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  packageJson.nickname = item.nickname;
  packageJson.description = item.description || '';
  packageJson.doc_url = item.doc_url || '';
  packageJson.keywords = item.tags ? JSON.parse(item.tags) : '';
  delete packageJson.cloudId;
  fs.writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2), 'utf8');

  const abiFilePath = path.join(actualProjectPath, 'project.abi');
  if (payload.params && Object.keys(payload.params).length > 0 && fs.existsSync(abiFilePath)) {
    updateBlocksInFile(abiFilePath, payload.params);
  }

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch (_) {
    // Best effort only.
  }

  return {
    projectPath: actualProjectPath,
    targetPath,
    packageJson,
  };
}

async function handleRequest(req, res) {
  setCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && req.url === '/health') {
      sendJson(res, 200, {
        ok: true,
        repoRoot: REPO_ROOT,
        appDataPath: getAppDataPath(),
        projectRootPath: getProjectRootPath(),
        childPath: getChildPath(),
        za7Path: getZa7Path(),
        tmpDir: os.tmpdir(),
        platform: PLATFORM,
        pathSeparator: PATH_SEPARATOR,
        lang: process.env.AILY_SYSTEM_LANG || Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN',
      });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
      return;
    }

    const body = await readRequestJson(req);

    if (req.url === '/api/fs/call') {
      sendJson(res, 200, { ok: true, ...handleFsCall(body.method, body.args) });
      return;
    }

    if (req.url === '/api/path/call') {
      sendJson(res, 200, { ok: true, ...handlePathCall(body.method, body.args) });
      return;
    }

    if (req.url === '/api/env/get') {
      sendJson(res, 200, { ok: true, value: getEnvValue(body.key) });
      return;
    }

    if (req.url === '/api/env/set') {
      if (body?.key) process.env[body.key] = body.value || '';
      sendJson(res, 200, { ok: true, value: true });
      return;
    }

    if (req.url === '/api/cmd/run') {
      const result = await runProcess(body.command, body.args || [], body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    if (req.url === '/api/examples/import') {
      sendJson(res, 200, { ok: true, data: await importExample(body) });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    console.error('[web-bridge]', error);
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
}

ensureDir(getAppDataPath());
ensureDir(getProjectRootPath());

const server = http.createServer(handleRequest);
server.listen(PORT, HOST, () => {
  console.log(`[web-bridge] listening on http://${HOST}:${PORT}`);
  console.log(`[web-bridge] project root: ${getProjectRootPath()}`);
});
