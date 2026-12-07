# NonSteam Home Fix

A [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader) plugin for the Steam Deck. It hides the "phantom" Steam store entries that show up on your Home screen after you play a non-Steam game.

## The problem

Some games launched as non-Steam shortcuts still report a real Steam App ID to the client. Common cases are games started through an outside launcher, such as the Rockstar Games Launcher. Steam then records play activity for a game you don't own, and that game appears among your recent games with a **Purchase** button.

## What it does

- **Auto-hide.** When a game exits, when app data changes and when the plugin loads, it looks for Steam apps that:
  - are not non-Steam shortcuts,
  - are in the *Purchase* state (not owned),
  - have play history, and
  - are not already hidden.

  It adds each match to Steam's built-in **Hidden** collection and shows a toast.
- **Restore and stay restored.** Each hidden entry has a restore button. Once you restore an entry, auto-hide leaves it alone. Entries you unhide directly in Steam are treated the same way.
- **Re-hide.** A restored entry can be handed back to auto-hide with one click.
- **Restore all.** Unhides everything the plugin hid. Use this before uninstalling, because Steam's Hidden collection outlives the plugin.
- **Manual scan.** Runs the same check on demand.

The plugin calls Steam's own client APIs only (`collectionStore`, `appStore`). It has no backend logic and makes no network requests.

> The in-app UI is currently in Simplified Chinese.

## Caveats

- Steam has no way to tell a phantom entry apart from another unowned game you once played. Refunded games, ended free weekends and revoked family-shared games all look the same, so they are hidden too. Restore any of them once and the plugin won't hide it again.
- The plugin's lists are stored in the Steam client's local storage. The hidden state itself lives in Steam's (cloud-synced) Hidden collection.

## Install

1. Download `NonSteam-Home-Fix-vX.Y.Z.zip` from [Releases](https://github.com/Toast1zz/nonsteam-home-fix/releases).
2. In Decky, open **Settings → Developer**, enable Developer Mode if needed, and choose **Install Plugin from ZIP File**.
3. Pick the zip and confirm the install prompt.

## Build

Requires Node.js 18+.

```bash
npm install
npm run typecheck
npm run build
```

The bundle is written to `dist/index.js`. A release zip holds a `NonSteam-Home-Fix/` folder with `plugin.json`, `package.json`, `main.py` and `dist/index.js`.

## License

[MIT](LICENSE)
