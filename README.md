# Recent Folder Switcher

Switch between recently opened folders from the **Recent Folders** icon (folder with a clock) in the VS Code Activity Bar.

- Keeps its own history of up to 100 local folders opened directly in VS Code, displayed alphabetically by folder name. Remote folders, standalone files, and saved workspaces are not recorded.
- Click a folder to switch to it in the current window. The **Recent Folders** sidebar reopens after the switch. An open-folder icon marks the current folder. Its name is green when VS Code’s decoration colors are enabled.
- Only verified local directories can be opened. Unavailable folders stay in the list with a red name and a folder-with-an-X icon, but cannot be opened. Use **Refresh** to check them again.
- Hover over a folder and click **X** to remove it from this list. This does not close or delete the folder. Opening it again adds it back.
- The list refreshes when you show the view or focus the window. Use **Refresh Recent Folders** in the view header to reload the list, or **Remove All Recent Folders** beside it to clear the list after confirming.

## Run or install

Requires VS Code 1.90 or newer (desktop). No build or runtime dependencies are needed.

- **Try it:** Open this repository in VS Code and press **F5**. This runs the extension directly from source; no build or installation is required. In the Extension Development Host, click **Recent Folders** in the Activity Bar.
- **Build it:** Run `npx @vscode/vsce package --allow-missing-repository --skip-license` from this folder to generate a `.vsix` file.
- **Install it:** Use the `.vsix` you built or download a prebuilt `.vsix` from the assets under **Releases** on GitHub. In VS Code, run **Extensions: Install from VSIX…** from the Command Palette and select the file. You don’t need `npx` to install a prebuilt package.
- **Test it:** Run `npm test` (Node.js 18+).

## Why the extension keeps its own history

VS Code does not provide a public extension API for reading **File > Open Recent**. Rather than rely on an internal command (`_workbench.getRecentlyOpened`) that can change without notice, the extension records directly opened folders using the public workspace API and saves them in VS Code’s private extension storage, not in your folders.

The two histories are separate: existing **Open Recent** entries are not imported. To add an older folder, reopen it with the extension enabled.
