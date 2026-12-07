# NonSteam Home Fix

A [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader) plugin for the Steam Deck. It fixes the "phantom" Steam store entry that takes over your Home screen after you play a non-Steam game. Your shortcut takes its place at the front of Home, with **Play** instead of **Purchase**.

## The problem

Some games launched as non-Steam shortcuts still report a real Steam App ID to the client. Common cases are games started through an outside launcher, such as the Rockstar Games Launcher. Steam then credits the play session to the store app instead of your shortcut:

- The store app, which you don't own, becomes the first tile on Home, and its page only offers **Purchase**.
- Your shortcut gets no local play time, so it drops to the end of the recent row.

## What it does

- **Link to shortcut** (on by default). The plugin finds the shortcut that started each phantom: one launched shortly before the phantom was played, preferring a matching name. Then it:
  - gives the shortcut the phantom's last play time, so the shortcut sorts to the front of Home like a game you just played. This survives restarts, even when Steam doesn't load the phantom at all;
  - hides the phantom, so Home doesn't show the same game twice;
  - redirects any other way into the phantom's page (search, links) to the shortcut's page.

  You can change or remove any link from the panel. Removing a link shows the phantom again.
- **Hide unlinked phantoms** (on by default). Any phantom with no shortcut to link to is added to Steam's built-in **Hidden** collection.
- **Restore and stay restored.** Each hidden entry has a restore button. Once you restore an entry, auto-hide leaves it alone. Entries you unhide directly in Steam are treated the same way.
- **Re-hide** a restored entry, **Restore all** (use it before uninstalling, because Steam's Hidden collection outlives the plugin), and **Scan now**.

The plugin checks for phantoms when a game exits, when app data changes and when it loads. It uses Steam's own client APIs and a Decky route patch only. It has no backend logic and makes no network requests.

> The in-app UI is currently in Simplified Chinese.

## Caveats

- Steam has no way to tell a phantom entry apart from another unowned game you once played. Refunded games, ended free weekends and revoked family-shared games all look the same, so they may be linked or hidden too. Set the link to "不关联" (no link), or restore the entry, and the plugin leaves it alone.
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
