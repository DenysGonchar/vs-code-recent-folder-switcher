'use strict';

const VIEW_ID = 'recentFolderSwitcher.folders';
const OPEN = 'recentFolderSwitcher.open';
const REFRESH = 'recentFolderSwitcher.refresh';
const REMOVE = 'recentFolderSwitcher.remove';
const REMOVE_ALL = 'recentFolderSwitcher.removeAll';
const CURRENT_RESOURCE = 'recent-folder-switcher:/current';
const MISSING_RESOURCE = 'recent-folder-switcher:/missing';
const RECENT_FOLDERS = 'recentFolders';
const MAX_RECENT_FOLDERS = 100;
const PENDING_REVEAL = 'pendingFolderReveal';
const REVEAL_TIMEOUT_MS = 5 * 60 * 1000;

function activate(context, vscode = require('vscode')) {
  const changes = new vscode.EventEmitter();
  const icons = {
    folder: vscode.Uri.joinPath(context.extensionUri, 'media', 'folder.svg'),
    current: vscode.Uri.joinPath(context.extensionUri, 'media', 'folder-current.svg'),
    missing: vscode.Uri.joinPath(context.extensionUri, 'media', 'folder-missing.svg')
  };
  const view = vscode.window.createTreeView(VIEW_ID, {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: async () => {
        const folders = await folderItems(vscode, recentFolderIds(context.globalState), icons);
        view.message = folders.length ? undefined : 'No recent folders yet. Open a folder to get started.';
        return folders;
      },
      getTreeItem: item => item
    }
  });

  const refresh = () => changes.fire();
  context.subscriptions.push(
    changes,
    view,
    vscode.window.registerFileDecorationProvider({
      provideFileDecoration(uri) {
        switch (uri.toString()) {
          case CURRENT_RESOURCE:
            return { color: new vscode.ThemeColor('gitDecoration.addedResourceForeground') };
          case MISSING_RESOURCE:
            return { color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground') };
          default:
            return undefined;
        }
      }
    }),
    vscode.commands.registerCommand(REFRESH, refresh),
    vscode.commands.registerCommand(REMOVE, async item => {
      const folders = recentFolderIds(context.globalState);
      if (!folders.includes(item?.id)) return;
      try {
        await context.globalState.update(RECENT_FOLDERS, folders.filter(id => id !== item.id));
        refresh();
      } catch (error) {
        console.warn('Could not remove folder from Recent Folders history', error);
        vscode.window.showErrorMessage('Could not remove the folder from Recent Folders.');
      }
    }),
    vscode.commands.registerCommand(REMOVE_ALL, async () => {
      if (recentFolderIds(context.globalState).length === 0) return;
      const choice = await vscode.window.showWarningMessage(
        'Remove all folders from Recent Folders? This won’t close or delete any folders.',
        { modal: true },
        'Remove All'
      );
      if (choice !== 'Remove All') return;
      try {
        await context.globalState.update(RECENT_FOLDERS, undefined);
        refresh();
      } catch (error) {
        console.warn('Could not clear Recent Folders history', error);
        vscode.window.showErrorMessage('Could not clear Recent Folders.');
      }
    }),
    vscode.commands.registerCommand(OPEN, async uri => {
      try {
        // A same-window switch restarts the extension host, so save the destination first.
        await context.globalState.update(PENDING_REVEAL, {
          folder: uri.toString(),
          expiresAt: Date.now() + REVEAL_TIMEOUT_MS
        });
        await vscode.commands.executeCommand('vscode.openFolder', uri, {
          forceReuseWindow: true,
          forceLocalWindow: true
        });
      } catch (error) {
        try {
          await context.globalState.update(PENDING_REVEAL, undefined);
        } catch (cleanupError) {
          console.warn('Could not clear the pending Recent Folders switch', cleanupError);
        }
        const detail = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage('Could not open the recent folder: ' + detail);
      }
    }),
    view.onDidChangeVisibility(({ visible }) => { if (visible) refresh(); }),
    vscode.window.onDidChangeWindowState(({ focused }) => { if (focused && view.visible) refresh(); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { if (view.visible) refresh(); })
  );

  return initializeHistory();

  async function initializeHistory() {
    const current = currentFolderId(vscode);
    if (current && !vscode.env.remoteName && vscode.workspace.workspaceFolders[0].uri.scheme === 'file') {
      try {
        // This read-modify-write is not atomic: concurrent VS Code windows can overwrite each other's history updates.
        const folders = recentFolderIds(context.globalState).filter(id => id !== current);
        await context.globalState.update(RECENT_FOLDERS, [current, ...folders].slice(0, MAX_RECENT_FOLDERS));
      } catch (error) {
        console.warn('Could not save Recent Folders history', error);
      }
      if (view.visible) refresh();
    }
    try {
      await restoreView(context.globalState, vscode);
    } catch (error) {
      console.warn('Could not restore the Recent Folders view', error);
    }
  }
}

function recentFolderIds(state) {
  return state.get(RECENT_FOLDERS, []);
}

async function restoreView(state, vscode) {
  const pending = state.get(PENDING_REVEAL);
  if (!pending) return;
  await state.update(PENDING_REVEAL, undefined);
  if (pending.expiresAt > Date.now() && pending.folder === currentFolderId(vscode)) {
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }
}

function currentFolderId(vscode) {
  const { workspaceFile, workspaceFolders } = vscode.workspace;
  return !workspaceFile && workspaceFolders?.length === 1
    ? workspaceFolders[0].uri.toString()
    : undefined;
}

async function isExistingLocalDirectory(vscode, uri) {
  if (uri.scheme !== 'file') return false;
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return (stat.type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
}

async function folderItems(vscode, ids, icons) {
  const currentFolder = currentFolderId(vscode);
  const items = await Promise.all(ids.map(async id => {
    const uri = vscode.Uri.parse(id);
    const available = await isExistingLocalDirectory(vscode, uri);
    const location = uri.fsPath;
    const label = uri.path.split('/').filter(Boolean).pop() || location || id;
    const isCurrent = id === currentFolder;
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
    item.id = id;
    item.iconPath = available ? (isCurrent ? icons.current : icons.folder) : icons.missing;
    item.description = location;
    // Use synthetic URIs for our colors, never the real folder URI that Git decorates.
    if (!available) {
      item.resourceUri = vscode.Uri.parse(MISSING_RESOURCE);
      item.tooltip = `Folder unavailable: ${location}`;
      item.accessibilityInformation = { label: `Unavailable folder: ${label}, ${location}` };
    } else if (isCurrent) {
      item.resourceUri = vscode.Uri.parse(CURRENT_RESOURCE);
      item.tooltip = `Current folder: ${location}`;
      item.accessibilityInformation = { label: `Current folder: ${label}, ${location}` };
    } else {
      item.tooltip = location;
      item.command = { command: OPEN, title: 'Switch to Folder', arguments: [uri] };
    }
    return item;
  }));

  return items.sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }) ||
    a.id.localeCompare(b.id)
  );
}

module.exports = { activate };
