'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { activate } = require('../extension');

const folder = (path, scheme = 'file', authority = '') => ({
  scheme, path, fsPath: path,
  toString: () => `${scheme}://${authority}${path}`
});

function setup({
  state = emptyState(),
  workspace: { current, workspaceFile, remoteName, stat } = {},
  responses: { openError, confirmRemoval = false } = {}
} = {}) {
  const globalState = {
    get: (key, fallback) => state.get(key) ?? fallback,
    async update(key, value) {
      if (value === undefined) state.delete(key);
      else state.set(key, value);
    }
  };
  const registered = new Map();
  const calls = [];
  const events = {};
  const errors = [];
  let provider;
  const treeChanges = [];
  let decorationProvider;
  const listen = name => listener => { events[name] = listener; };
  const view = { visible: true, onDidChangeVisibility: listen('visibility') };
  const vscode = {
    env: { remoteName },
    FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
    EventEmitter: class {
      constructor() {
        this.listeners = new Set();
        this.event = listener => {
          this.listeners.add(listener);
          return { dispose: () => this.listeners.delete(listener) };
        };
      }
      fire(value) {
        for (const listener of this.listeners) listener(value);
      }
      dispose() { this.listeners.clear(); }
    },
    TreeItem: class { constructor(label) { this.label = label; } },
    TreeItemCollapsibleState: { None: 0 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    Uri: {
      parse: value => {
        const { protocol, pathname, host } = new URL(value);
        return {
          ...folder(decodeURIComponent(pathname), protocol.slice(0, -1), host),
          toString: () => value
        };
      },
      joinPath: (base, ...parts) => ({ toString: () => [base, ...parts].join('/') })
    },
    workspace: {
      fs: { stat: stat ?? (async () => ({ type: 2 })) },
      workspaceFolders: current && [{ uri: current }], workspaceFile,
      onDidChangeWorkspaceFolders: listen('folders')
    },
    window: {
      createTreeView(id, options) {
        provider = options.treeDataProvider;
        // Observe changes through the same subscription VS Code uses to update its tree.
        provider.onDidChangeTreeData?.(item => treeChanges.push(item));
        return view;
      },
      onDidChangeWindowState: listen('window'),
      registerFileDecorationProvider(provider) { decorationProvider = provider; },
      showErrorMessage: message => errors.push(message),
      async showWarningMessage(_message, _options, action) {
        return confirmRemoval ? action : undefined;
      }
    },
    commands: {
      registerCommand: (id, handler) => registered.set(id, handler),
      async executeCommand(id, ...args) {
        calls.push([id, ...args]);
        if (id === 'vscode.openFolder' && openError) throw openError;
      }
    }
  };
  const ready = activate({ subscriptions: [], extensionUri: folder('/extension'), globalState }, vscode);
  return {
    view, getItems: provider.getChildren, calls, events, errors, ready,
    decorate: decorationProvider.provideFileDecoration,
    treeChanges,
    open: registered.get('recentFolderSwitcher.open'),
    remove: registered.get('recentFolderSwitcher.remove'),
    removeAll: registered.get('recentFolderSwitcher.removeAll'),
    refresh: registered.get('recentFolderSwitcher.refresh')
  };
}

function emptyState() {
  return new Map();
}

function storedFolders(...uris) {
  return emptyState().set('recentFolders', uris.map(uri => uri.toString()));
}

function assertClickableItem(item, uri) {
  assert.equal(item.id, uri.toString());
  assert.equal(item.description, uri.fsPath);
  assert.equal(item.tooltip, uri.fsPath);
  assert.match(item.iconPath.toString(), /\/media\/folder\.svg$/);
  assert.equal(item.resourceUri, undefined);
  assert.equal(item.command?.command, 'recentFolderSwitcher.open');
  assert.equal(item.command.arguments[0].toString(), uri.toString());
}

function assertDecoratedItem(item, uri, decorate, color) {
  assert.equal(item.id, uri.toString());
  assert.equal(item.description, uri.fsPath);
  assert.notEqual(item.resourceUri?.toString(), uri.toString());
  assert.ok(item.resourceUri);
  assert.equal(decorate(item.resourceUri)?.color.id, color);
  assert.equal(decorate(uri), undefined);
  assert.equal(item.command, undefined);
}

function assertUnavailableItem(item, uri, decorate) {
  assert.match(item.iconPath.toString(), /\/media\/folder-missing\.svg$/);
  assert.equal(item.tooltip, `Folder unavailable: ${uri.fsPath}`);
  assertDecoratedItem(item, uri, decorate, 'gitDecoration.deletedResourceForeground');
}

function assertCurrentItem(item, uri, decorate) {
  assert.match(item.iconPath.toString(), /\/media\/folder-current\.svg$/);
  assert.equal(item.tooltip, `Current folder: ${uri.fsPath}`);
  assertDecoratedItem(item, uri, decorate, 'gitDecoration.addedResourceForeground');
}

test('sorts rows by folder name, then by URI for matching names', async () => {
  const app = folder('/work/app');
  const otherApp = folder('/other/app');
  const beta = folder('/archive/Beta');
  const { getItems } = setup({ state: storedFolders(beta, app, otherApp) });
  assert.deepEqual((await getItems()).map(item => item.id), [otherApp, app, beta].map(uri => uri.toString()));
});

test('shows a regular folder with its path and an open action', async () => {
  const uri = folder('/work/app');
  const { getItems, calls } = setup({ state: storedFolders(uri) });
  const [item] = await getItems();
  assert.equal(item.label, 'app');
  assertClickableItem(item, uri);
  assert.deepEqual(calls, []);
});

test('highlights the directly opened folder without an open action', async () => {
  const current = folder('/work/beta');
  const window = setup({ workspace: { current } });
  await window.ready;
  const [item] = await window.getItems();
  assertCurrentItem(item, current, window.decorate);
});

test('does not highlight a folder opened as part of a saved workspace', async () => {
  const current = folder('/work/beta');
  const state = storedFolders(current);
  const window = setup({
    state,
    workspace: { current, workspaceFile: folder('/saved.code-workspace') }
  });
  await window.ready;
  const [item] = await window.getItems();
  assertClickableItem(item, current);
});

const unavailableCases = [
  ['missing path', folder('/work/missing'), async () => { throw new Error('FileNotFound'); }],
  ['inaccessible path', folder('/work/restricted'), async () => { throw new Error('NoPermissions'); }],
  ['regular file', folder('/work/file'), async () => ({ type: 1 })],
  ['remote folder', folder('/work/remote', 'vscode-remote', 'ssh-remote+host'), async () => ({ type: 2 })]
];

for (const [scenario, uri, stat] of unavailableCases) {
  test(`marks a saved ${scenario} unavailable and non-clickable`, async () => {
    const window = setup({ state: storedFolders(uri), workspace: { stat } });
    const [item] = await window.getItems();
    assertUnavailableItem(item, uri, window.decorate);
  });
}

test('allows opening a symbolic link to a local directory', async () => {
  const uri = folder('/work/link');
  const window = setup({
    state: storedFolders(uri),
    workspace: { stat: async () => ({ type: 2 | 64 }) }
  });
  const [item] = await window.getItems();
  assertClickableItem(item, uri);
});

test('a fresh tree read makes a restored directory available', async () => {
  const uri = folder('/work/restored');
  let restored = false;
  const window = setup({
    state: storedFolders(uri),
    workspace: { stat: async () => {
      if (!restored) throw new Error('FileNotFound');
      return { type: 2 };
    } }
  });
  const [before] = await window.getItems();
  assertUnavailableItem(before, uri, window.decorate);
  restored = true;
  const [after] = await window.getItems();
  assertClickableItem(after, uri);
});

test('saves the destination and opens it in the current window', async () => {
  const state = emptyState();
  const { open, calls } = setup({ state });
  const destination = folder('/work/destination');
  await open(destination);
  assert.equal(state.get('pendingFolderReveal').folder, destination.toString());
  assert.deepEqual(calls, [
    ['vscode.openFolder', destination, { forceReuseWindow: true, forceLocalWindow: true }]
  ]);
});

function pendingSwitch(destination, expiresAt = Date.now() + 60_000) {
  return emptyState().set('pendingFolderReveal', { folder: destination.toString(), expiresAt });
}

test('reopens the sidebar once after startup in the pending destination', async () => {
  const current = folder('/work/destination');
  const state = pendingSwitch(current);
  const target = setup({ state, workspace: { current } });
  await target.ready;
  assert.deepEqual(target.calls, [['recentFolderSwitcher.folders.focus']]);
  assert.equal(state.has('pendingFolderReveal'), false);

  const nextStartup = setup({ state, workspace: { current } });
  await nextStartup.ready;
  assert.deepEqual(nextStartup.calls, []);
});

test('consumes a pending switch without reopening in a different folder', async () => {
  const state = pendingSwitch(folder('/work/destination'));
  const window = setup({ state, workspace: { current: folder('/work/unrelated') } });
  await window.ready;
  assert.deepEqual(window.calls, []);
  assert.equal(state.has('pendingFolderReveal'), false);
});

test('consumes an expired switch without reopening the sidebar', async () => {
  const current = folder('/work/current');
  const state = pendingSwitch(current, Date.now() - 1);
  const window = setup({ state, workspace: { current } });
  await window.ready;
  assert.deepEqual(window.calls, []);
  assert.equal(state.has('pendingFolderReveal'), false);
});

test('reports a failed folder open and clears its pending switch', async () => {
  const state = emptyState();
  const window = setup({ state, responses: { openError: new Error('Unable to open') } });
  await window.open(folder('/work/destination'));
  assert.equal(state.has('pendingFolderReveal'), false);
  assert.match(window.errors[0], /Unable to open/);
});

for (const [scenario, visible, trigger, expected] of [
  ['showing the view', true, window => window.events.visibility({ visible: true }), [undefined]],
  ['hiding the view', false, window => window.events.visibility({ visible: false }), []],
  ['gaining focus with the view visible', true, window => window.events.window({ focused: true }), [undefined]],
  ['gaining focus with the view hidden', false, window => window.events.window({ focused: true }), []],
  ['losing focus', true, window => window.events.window({ focused: false }), []],
  ['changing workspace folders with the view visible', true, window => window.events.folders(), [undefined]],
  ['changing workspace folders with the view hidden', false, window => window.events.folders(), []],
  ['requesting a manual refresh', true, window => window.refresh(), [undefined]]
]) {
  test(`sends ${expected.length ? 'a full refresh' : 'no refresh'} when ${scenario}`, () => {
    const window = setup();
    window.view.visible = visible;
    trigger(window);
    assert.deepEqual(window.treeChanges, expected);
  });
}

test('shows an empty list in a standalone file window with no history', async () => {
  const state = emptyState();
  const window = setup({ state });
  await window.ready;
  assert.deepEqual(await window.getItems(), []);
  assert.match(window.view.message, /No recent folders/);
  assert.equal(state.has('recentFolders'), false);
});

test('does not record folders opened through a saved workspace', async () => {
  const state = emptyState();
  const window = setup({
    state,
    workspace: { current: folder('/work/app'), workspaceFile: folder('/saved.code-workspace') }
  });
  await window.ready;
  assert.deepEqual(await window.getItems(), []);
  assert.equal(state.has('recentFolders'), false);
});

test('removes just the selected folder from history and refreshes the view', async () => {
  const selected = folder('/work/app');
  const other = folder('/other/app');
  const state = storedFolders(selected, other);
  const window = setup({ state });
  const item = (await window.getItems()).find(row => row.id === selected.toString());
  await window.remove(item);
  assert.deepEqual(state.get('recentFolders'), [other.toString()]);
  assert.deepEqual((await window.getItems()).map(row => row.id), [other.toString()]);
  assert.deepEqual(window.treeChanges, [undefined]);
  assert.deepEqual(window.calls, []);
});

test('can remove an unavailable folder from history', async () => {
  const state = storedFolders(folder('/work/missing'));
  const window = setup({ state, workspace: { stat: async () => { throw new Error('FileNotFound'); } } });
  const [item] = await window.getItems();
  await window.remove(item);
  assert.deepEqual(state.get('recentFolders'), []);
});

test('records a directly opened folder absent from history', async () => {
  const current = folder('/work/app');
  const other = folder('/other/app');
  const state = storedFolders(other);
  await setup({ state, workspace: { current } }).ready;
  assert.deepEqual(state.get('recentFolders'), [current.toString(), other.toString()]);
});

test('keeps history when Remove All is canceled', async () => {
  const uri = folder('/work/keep');
  const state = storedFolders(uri);
  const window = setup({ state });
  await window.removeAll();
  assert.deepEqual(state.get('recentFolders'), [uri.toString()]);
  assert.deepEqual(window.treeChanges, []);
});

test('clears history and refreshes when Remove All is confirmed', async () => {
  const state = storedFolders(folder('/work/one'), folder('/work/two'));
  const window = setup({ state, responses: { confirmRemoval: true } });
  await window.removeAll();
  assert.equal(state.has('recentFolders'), false);
  assert.deepEqual(await window.getItems(), []);
  assert.deepEqual(window.treeChanges, [undefined]);
  assert.deepEqual(window.calls, []);
});

for (const [scenario, current, remoteName] of [
  ['an SSH folder', folder('/work/ssh', 'vscode-remote', 'ssh-remote+host'), 'ssh-remote'],
  ['a virtual folder', folder('/work/virtual', 'virtual'), undefined],
  ['a container folder with a file URI', folder('/work/container'), 'dev-container']
]) {
  test(`does not record ${scenario}`, async () => {
    const local = folder('/work/local');
    const state = storedFolders(local);
    const window = setup({ state, workspace: { current, remoteName } });
    await window.ready;
    assert.deepEqual(state.get('recentFolders'), [local.toString()]);
    assert.deepEqual((await window.getItems()).map(item => item.id), [local.toString()]);
  });
}

test('moves a reopened folder to the front without duplicating it', async () => {
  const first = folder('/work/first');
  const current = folder('/work/reopened');
  const state = storedFolders(first, current);
  await setup({ state, workspace: { current } }).ready;
  assert.deepEqual(state.get('recentFolders'), [current.toString(), first.toString()]);
});

test('drops the oldest folder when recording a 101st folder', async () => {
  const initial = Array.from({ length: 100 }, (_, i) => folder(`/work/folder-${i}`));
  const state = storedFolders(...initial);
  const current = folder('/work/new');
  await setup({ state, workspace: { current } }).ready;
  assert.deepEqual(state.get('recentFolders'), [current, ...initial.slice(0, 99)].map(uri => uri.toString()));
});
