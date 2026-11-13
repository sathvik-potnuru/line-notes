// Takes the screenshots used in the README by driving a real VS Code.
//
//   npm run build && node scripts/capture-screenshots.mjs
//
// It starts the VS Code build that the integration tests downloaded into
// temp/vscode-test, opens a throw-away copy of the sample repo with some notes in
// it, and saves pictures of the VS Code window (only that window — not your
// screen) to docs/images/. Everything else it creates stays under temp/.
import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = path.join(repoRoot, 'temp', 'vscode-test');
const workspace = path.join(repoRoot, 'temp', 'workspaces', 'screenshots');
const userDataDir = path.join(cacheDir, 'user-data-screenshots');
const outDir = path.join(repoRoot, 'docs', 'images');
const PORT = 9339;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 1. A sample workspace with notes already in it
// ---------------------------------------------------------------------------

async function prepareWorkspace() {
  await rm(workspace, { recursive: true, force: true });
  await mkdir(path.dirname(workspace), { recursive: true });
  await cp(path.join(repoRoot, 'test', 'fixtures', 'sample-repo'), workspace, { recursive: true });

  const rel = 'src/cart.ts';
  const lines = (await readFile(path.join(workspace, rel), 'utf8')).split(/\r?\n/);
  const norm = (line) => (lines[line - 1] ?? '').trim().replace(/\s+/g, ' ');
  const anchor = (startLine, endLine = startLine) => ({ startLine, endLine, anchorText: [norm(startLine), norm(endLine)] });
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

  const notes = {
    version: 1,
    file: rel,
    read: { line: 20, lineText: norm(20), updatedAt: ago(5) },
    highlights: [
      { id: 'h1', ...anchor(11, 13), color: 'yellow', createdAt: ago(40) },
      { id: 'h2', ...anchor(22), color: 'green', createdAt: ago(30) },
      { id: 'h3', ...anchor(25, 27), color: 'pink', createdAt: ago(20) },
    ],
    comments: [
      {
        id: 'c1',
        ...anchor(9),
        resolved: true,
        messages: [{ id: 'm1', author: 'Sam', body: 'Could this just be a reduce()?', createdAt: ago(300) }],
      },
      {
        id: 'c2',
        ...anchor(18, 19),
        resolved: false,
        messages: [
          { id: 'm2', author: 'Sam', body: 'Why is taxRate a plain number? Should it come from the region config?', createdAt: ago(90) },
          { id: 'm3', author: 'Priya', body: 'Agreed. Rounding also needs a second look for 3-decimal currencies.', createdAt: ago(12) },
        ],
      },
      {
        id: 'c3',
        ...anchor(33),
        resolved: false,
        messages: [{ id: 'm4', author: 'Sam', body: 'Shipping is added after tax here. Is that intended?', createdAt: ago(8) }],
      },
    ],
  };
  const notesFile = path.join(workspace, '.linenotes', 'notes', 'src', 'cart.ts.json');
  await mkdir(path.dirname(notesFile), { recursive: true });
  await writeFile(path.join(workspace, '.linenotes', 'config.json'), '{\n  "version": 1\n}\n');
  await writeFile(notesFile, JSON.stringify(notes, null, 2) + '\n');

  // A second file, so the "All Files" view has more than one entry.
  const formatLines = (await readFile(path.join(workspace, 'src/utils/format.ts'), 'utf8')).split(/\r?\n/);
  const formatNotes = {
    version: 1,
    file: 'src/utils/format.ts',
    read: { line: 4, lineText: formatLines[3].trim(), updatedAt: ago(60) },
    highlights: [{ id: 'h9', startLine: 3, endLine: 3, anchorText: [formatLines[2].trim(), formatLines[2].trim()], color: 'blue', createdAt: ago(60) }],
    comments: [],
  };
  const formatNotesFile = path.join(workspace, '.linenotes', 'notes', 'src', 'utils', 'format.ts.json');
  await mkdir(path.dirname(formatNotesFile), { recursive: true });
  await writeFile(formatNotesFile, JSON.stringify(formatNotes, null, 2) + '\n');
}

async function prepareUserData(theme) {
  await rm(userDataDir, { recursive: true, force: true });
  await mkdir(path.join(userDataDir, 'User'), { recursive: true });
  const settings = {
    'workbench.colorTheme': theme,
    'workbench.startupEditor': 'none',
    'workbench.tips.enabled': false,
    'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.activityBar.location': 'default',
    'window.commandCenter': false,
    'chat.commandCenter.enabled': false,
    'window.zoomLevel': 0.5,
    'editor.minimap.enabled': false,
    'editor.fontSize': 14,
    'editor.stickyScroll.enabled': false,
    'breadcrumbs.enabled': false,
    'comments.openView': 'never',
    'security.workspace.trust.enabled': false,
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.ignoreRecommendations': true,
    'git.enabled': false,
    'git.openRepositoryInParentFolders': 'never',
  };
  await writeFile(path.join(userDataDir, 'User', 'settings.json'), JSON.stringify(settings, null, 2));
}

// ---------------------------------------------------------------------------
// 2. Talking to the VS Code window over the Chrome DevTools Protocol
// ---------------------------------------------------------------------------

async function findCodeExe() {
  for (const entry of await readdir(cacheDir)) {
    if (entry.startsWith('vscode-')) {
      return path.join(cacheDir, entry, process.platform === 'win32' ? 'Code.exe' : 'code');
    }
  }
  throw new Error(`No VS Code build in ${cacheDir}. Run "npm run test:integration" once to download it.`);
}

class Session {
  static async connect() {
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        const page = targets.find((t) => t.type === 'page' && /workbench/.test(t.url));
        if (page) {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            socket.addEventListener('open', resolve, { once: true });
            socket.addEventListener('error', reject, { once: true });
          });
          return new Session(socket);
        }
      } catch {
        // not up yet
      }
      await sleep(500);
    }
    throw new Error('VS Code did not start in time');
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const waiter = this.pending.get(message.id);
      if (waiter) {
        this.pending.delete(message.id);
        if (message.error) {
          waiter.reject(new Error(message.error.message));
        } else {
          waiter.resolve(message.result);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return result.result.value;
  }

  async key(key, code, keyCode, modifiers = 0) {
    const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Runs a command through the Command Palette, exactly as a user would. */
  async runCommand(title) {
    await this.key('F1', 'F1', 112);
    await sleep(500);
    await this.send('Input.insertText', { text: title });
    await sleep(700);
    await this.key('Enter', 'Enter', 13);
    await sleep(900);
  }

  async mouseMove(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  async click(x, y) {
    await this.mouseMove(x, y);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  /** Centre of the editor line whose text contains `text`. */
  async lineBox(text) {
    const box = await this.evaluate(`(() => {
      const line = [...document.querySelectorAll('.monaco-editor .view-line')].find((l) => l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)}));
      if (!line) return null;
      const span = line.querySelector('span span') ?? line;
      const r = span.getBoundingClientRect();
      const l = line.getBoundingClientRect();
      return { x: r.left + Math.min(60, r.width / 2), y: l.top + l.height / 2, top: l.top, left: l.left };
    })()`);
    if (!box) {
      throw new Error(`Line not found on screen: ${text}`);
    }
    return box;
  }

  async screenshot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(outDir, name);
    await writeFile(file, Buffer.from(data, 'base64'));
    console.log(`saved ${path.relative(repoRoot, file)}`);
  }
}

// ---------------------------------------------------------------------------
// 3. The shots
// ---------------------------------------------------------------------------

async function capture(theme, suffix) {
  await prepareWorkspace();
  await prepareUserData(theme);
  const code = spawn(
    await findCodeExe(),
    [
      workspace,
      path.join(workspace, 'src', 'cart.ts'),
      `--extensionDevelopmentPath=${repoRoot}`,
      `--user-data-dir=${userDataDir}`,
      `--extensions-dir=${path.join(cacheDir, 'extensions')}`,
      `--remote-debugging-port=${PORT}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
      '--new-window',
      '--force-device-scale-factor=1',
      '--window-size=1280,860',
    ],
    { stdio: 'ignore', detached: false },
  );

  try {
    const session = await Session.connect();
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
    await sleep(9000); // let the workbench and the extension settle

    await session.runCommand('View: Show Line Notes');
    await sleep(1500);
    // Hide the bottom panel if it is showing, so the editor gets the room.
    const panelVisible = await session.evaluate(
      `(() => { const p = document.querySelector('.part.panel'); return !!p && p.getBoundingClientRect().height > 40; })()`,
    );
    if (panelVisible) {
      await session.runCommand('View: Toggle Panel Visibility');
    }
    // put keyboard focus back into the editor, on a line without notes
    const first = await session.lineBox('return sum;');
    await session.click(first.x + 300, first.y);
    await sleep(800);
    await session.mouseMove(900, 700);
    await sleep(600);
    await session.screenshot(`overview${suffix}.png`);

    // Hover over a commented line to show the whole thread
    const commented = await session.lineBox('return Math.round');
    await session.mouseMove(commented.x, commented.y - 1);
    await sleep(200);
    await session.mouseMove(commented.x + 4, commented.y);
    await sleep(2500);
    await session.screenshot(`hover${suffix}.png`);

    // Open the thread itself
    await session.mouseMove(900, 760);
    await sleep(800);
    await session.click(commented.x + 300, commented.y);
    await session.runCommand('Line Notes: Add Comment');
    await sleep(1500);
    await session.screenshot(`thread${suffix}.png`);
  } finally {
    code.kill();
    await sleep(1500);
  }
}

await mkdir(outDir, { recursive: true });
// The README uses the dark set. Pass "light" (or "all") for a light-theme set as well.
const which = process.argv[2] ?? 'dark';
if (which === 'dark' || which === 'all') {
  await capture('Default Dark Modern', '-dark');
}
if (which === 'light' || which === 'all') {
  await capture('Default Light Modern', '-light');
}
