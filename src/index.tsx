import { FC, useEffect, useState } from "react";
import { definePlugin, routerHook, toaster } from "@decky/api";
import {
  ButtonItem,
  DropdownItem,
  PanelSection,
  PanelSectionRow,
  ToggleField,
} from "@decky/ui";
import { FaEyeSlash } from "react-icons/fa";

const DISPLAY_STATUS_PURCHASE = 31;
const APP_TYPE_SHORTCUT = 1073741824;
const STORAGE_KEY = "nonsteam_home_fix_state_v1";
const APP_ROUTE = "/library/app/:appid";
const OVERVIEW_HOOK_KEY = "__nonsteamHomeFixOverviewHook";

// Auto-link window: the phantom's play time must fall within this long after
// the shortcut was launched (a launcher hands off to the game).
const LINK_WINDOW_SEC = 12 * 60 * 60;
// Without a name match, only trust a shortcut launched this shortly before.
const LINK_WINDOW_NO_NAME_SEC = 10 * 60;
// Tolerate small clock differences between the two timestamps.
const CLOCK_SLOP_SEC = 60;

interface HiddenAppRecord {
  appid: number;
  name: string;
  hiddenAt: number;
}

// A phantom store app and the non-Steam shortcut that actually runs it.
interface LinkRecord {
  phantom: number;
  phantomName: string;
  shortcut: number;
  shortcutName: string;
  manual: boolean;
  // Latest time the phantom was seen played (unix seconds). Kept because
  // Steam may not load the unowned phantom's data after a restart.
  lastPlayed?: number;
}

interface PluginState {
  // Link phantoms to their shortcut so Home opens the shortcut instead.
  autoLink: boolean;
  // Hide phantoms that have no link.
  autoHide: boolean;
  links: LinkRecord[];
  // Phantoms the user set to "no link": auto-link must leave these alone.
  declined: number[];
  hiddenApps: HiddenAppRecord[];
  // Apps the user restored by hand: auto-hide must leave these alone.
  keptApps: HiddenAppRecord[];
  // Phantoms hidden because they are linked (their shortcut takes their
  // place on Home). Unhidden again if the link goes away.
  linkHidden: number[];
}

interface SteamAppOverview {
  appid: number;
  display_name?: string;
  app_type?: number;
  rt_last_time_played?: number;
  rt_last_time_locally_played?: number;
  rt_recent_activity_time?: number;
  local_per_client_data?: {
    display_status?: number;
  };
  BIsShortcut?: () => boolean;
}

interface Unregisterable {
  unregister?: () => void;
}

function getSteamWindow(): any {
  return window as any;
}

function isRecord(item: any): item is HiddenAppRecord {
  return item && typeof item.appid === "number";
}

function isLink(item: any): item is LinkRecord {
  return (
    item &&
    typeof item.phantom === "number" &&
    typeof item.shortcut === "number"
  );
}

function loadState(): PluginState {
  const fallback: PluginState = {
    autoLink: true,
    autoHide: true,
    links: [],
    declined: [],
    hiddenApps: [],
    keptApps: [],
    linkHidden: [],
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const list = (value: any) => (Array.isArray(value) ? value : []);
    return {
      autoLink: typeof parsed?.autoLink === "boolean" ? parsed.autoLink : true,
      autoHide: typeof parsed?.autoHide === "boolean" ? parsed.autoHide : true,
      links: list(parsed?.links).filter(isLink),
      declined: list(parsed?.declined).filter(
        (id: any) => typeof id === "number",
      ),
      hiddenApps: list(parsed?.hiddenApps).filter(isRecord),
      keptApps: list(parsed?.keptApps).filter(isRecord),
      linkHidden: list(parsed?.linkHidden).filter(
        (id: any) => typeof id === "number",
      ),
    };
  } catch {
    return fallback;
  }
}

function saveState(state: PluginState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / serialization errors
  }
}

let currentState: PluginState = loadState();
const listeners = new Set<(state: PluginState) => void>();

function snapshotState(): PluginState {
  return {
    ...currentState,
    links: [...currentState.links],
    declined: [...currentState.declined],
    hiddenApps: [...currentState.hiddenApps],
    keptApps: [...currentState.keptApps],
    linkHidden: [...currentState.linkHidden],
  };
}

function commitState(next: PluginState): void {
  currentState = next;
  saveState(currentState);
  const snapshot = snapshotState();
  listeners.forEach((cb) => cb(snapshot));
}

function toast(body: string): void {
  toaster.toast({ title: "NonSteam Home Fix", body });
}

// ---------------------------------------------------------------------------
// Steam data helpers

function allApps(): SteamAppOverview[] {
  const apps = getSteamWindow().appStore?.allApps;
  return Array.isArray(apps) ? apps : [];
}

function getOverview(appid: number): SteamAppOverview | undefined {
  try {
    return getSteamWindow().appStore?.GetAppOverviewByAppID?.(appid) ?? undefined;
  } catch {
    return undefined;
  }
}

function isShortcut(app: SteamAppOverview): boolean {
  return (
    app.app_type === APP_TYPE_SHORTCUT ||
    (typeof app.BIsShortcut === "function" && app.BIsShortcut())
  );
}

function lastPlayed(app: SteamAppOverview): number {
  return Math.max(
    app.rt_last_time_played ?? 0,
    app.rt_last_time_locally_played ?? 0,
  );
}

function isHidden(appid: number): boolean {
  try {
    return Boolean(getSteamWindow().collectionStore?.BIsHidden?.(appid));
  } catch {
    return false;
  }
}

function setHidden(appids: number[], hidden: boolean): void {
  if (appids.length === 0) return;
  try {
    getSteamWindow().collectionStore?.SetAppsAsHidden?.(appids, hidden);
  } catch {
    // Steam API unavailable; callers re-check with isHidden
  }
}

function nameOf(app: SteamAppOverview | undefined, appid: number): string {
  return app?.display_name || `App ${appid}`;
}

// Unowned store apps with play history, hidden or not.
function findPhantoms(): SteamAppOverview[] {
  return allApps().filter((app) => {
    if (!app || typeof app.appid !== "number") return false;
    if (isShortcut(app)) return false;
    if (app.local_per_client_data?.display_status !== DISPLAY_STATUS_PURCHASE) {
      return false;
    }
    return (
      (app.rt_last_time_played ?? 0) > 0 ||
      (app.rt_last_time_locally_played ?? 0) > 0 ||
      (app.rt_recent_activity_time ?? 0) > 0
    );
  });
}

// Non-Steam shortcuts, most recently played first.
function listShortcuts(): SteamAppOverview[] {
  return allApps()
    .filter((app) => app && typeof app.appid === "number" && isShortcut(app))
    .sort((a, b) => lastPlayed(b) - lastPlayed(a));
}

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

function normalizeName(name: string | undefined): string {
  return (name ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function hasEnoughNameLength(normalized: string): boolean {
  if (normalized.length >= 4) return true;
  const cjkCount = normalized.match(CJK_CHAR_RE)?.length ?? 0;
  return cjkCount >= 2;
}

function namesMatch(a: string | undefined, b: string | undefined): boolean {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (!hasEnoughNameLength(x) || !hasEnoughNameLength(y)) return false;
  return x.includes(y) || y.includes(x);
}

// The shortcut most likely to have started this phantom: launched shortly
// before the phantom was played, preferring one with a matching name.
let recentLaunchedShortcut: { appid: number; time: number } | null = null;

function guessShortcut(
  phantom: SteamAppOverview,
  shortcuts: SteamAppOverview[],
): SteamAppOverview | undefined {
  const played = lastPlayed(phantom);
  if (played <= 0) return undefined;
  const candidates = shortcuts.filter((sc) => {
    const launched = lastPlayed(sc);
    return (
      launched > 0 &&
      launched <= played + CLOCK_SLOP_SEC &&
      played - launched <= LINK_WINDOW_SEC
    );
  });
  const byName = candidates.find((sc) =>
    namesMatch(sc.display_name, phantom.display_name),
  );
  if (byName) return byName;

  if (
    recentLaunchedShortcut &&
    recentLaunchedShortcut.time <= played + CLOCK_SLOP_SEC &&
    played - recentLaunchedShortcut.time <= LINK_WINDOW_NO_NAME_SEC
  ) {
    const tracked = candidates.find(
      (sc) => sc.appid === recentLaunchedShortcut?.appid,
    );
    if (tracked) return tracked;
  }

  const latest = candidates[0];
  if (latest && played - lastPlayed(latest) <= LINK_WINDOW_NO_NAME_SEC) {
    return latest;
  }
  return undefined;
}

// A link whose shortcut still exists, while linking is switched on.
function activeLink(phantom: number): LinkRecord | undefined {
  if (!currentState.autoLink) return undefined;
  const link = currentState.links.find((item) => item.phantom === phantom);
  if (!link) return undefined;
  return getOverview(link.shortcut) ? link : undefined;
}

// ---------------------------------------------------------------------------
// Scan

// Records whose app the user unhid directly in Steam: treat them like a
// restore from this panel, so auto-hide does not hide them again.
function syncWithSteam(): void {
  if (currentState.hiddenApps.length === 0) return;
  const collectionStore = getSteamWindow().collectionStore;
  if (!collectionStore?.BIsHidden) return;
  // Before Steam has finished loading collections every BIsHidden is false;
  // check collectionStore readiness rather than hidden list length so unhiding
  // the very last hidden app in Steam still syncs into keptApps.
  const allLoaded = (collectionStore.allAppsCollection?.allApps?.length ?? 0) > 0;
  const storageLoaded =
    collectionStore.m_cloudStorageMap instanceof Map
      ? collectionStore.m_cloudStorageMap.size > 0
      : Boolean(collectionStore.GetCollection?.("hidden"));
  if (!allLoaded || !storageLoaded) return;

  const stale = currentState.hiddenApps.filter((item) => !isHidden(item.appid));
  if (stale.length === 0) return;
  const staleIds = new Set(stale.map((item) => item.appid));
  const now = Date.now();
  commitState({
    ...currentState,
    hiddenApps: currentState.hiddenApps.filter(
      (item) => !staleIds.has(item.appid),
    ),
    keptApps: [
      ...stale.map((item) => ({ ...item, hiddenAt: now })),
      ...currentState.keptApps.filter((item) => !staleIds.has(item.appid)),
    ],
  });
}

// Home puts the game with the newest rt_last_time_locally_played first. Steam
// credits launcher-started sessions to the phantom, so a linked shortcut never
// gets that field and sinks down the row. Give it the newer of the phantom's
// last play and its own last launch. Steam resets the field whenever it
// refreshes the shortcut's data, so this runs again on every app change.
function boostLinkedShortcuts(): void {
  if (!currentState.autoLink || currentState.links.length === 0) return;
  let changed = false;
  const links = currentState.links.map((link) => {
    const phantom = getOverview(link.phantom);
    const played = phantom ? lastPlayed(phantom) : 0;
    if (played > (link.lastPlayed ?? 0)) {
      changed = true;
      return { ...link, lastPlayed: played };
    }
    return link;
  });
  if (changed) commitState({ ...currentState, links });

  for (const link of currentState.links) {
    const shortcut = getOverview(link.shortcut);
    if (!shortcut) continue;
    const target = Math.max(
      link.lastPlayed ?? 0,
      shortcut.rt_last_time_played ?? 0,
    );
    if (target > (shortcut.rt_last_time_locally_played ?? 0)) {
      try {
        shortcut.rt_last_time_locally_played = target;
      } catch {
        // Read-only in this Steam build; Home order stays Steam's own
      }
    }
  }
}

// A linked phantom is hidden so its shortcut is the one game tile on Home.
// Phantoms hidden for a link that no longer exists are shown again.
function applyLinkVisibility(): void {
  const linkedIds = currentState.links
    .filter((link) => activeLink(link.phantom))
    .map((link) => link.phantom);
  const linked = new Set(linkedIds);

  const toHide = linkedIds.filter((id) => !isHidden(id));
  setHidden(toHide, true);
  const toShow = currentState.linkHidden.filter((id) => !linked.has(id));
  setHidden(toShow, false);

  const linkHidden = linkedIds.filter((id) => isHidden(id));
  const sameHidden =
    linkHidden.length === currentState.linkHidden.length &&
    linkHidden.every((id) => currentState.linkHidden.includes(id));
  const isLinked = (item: HiddenAppRecord) => linked.has(item.appid);
  if (
    !sameHidden ||
    currentState.hiddenApps.some(isLinked) ||
    currentState.keptApps.some(isLinked)
  ) {
    commitState({
      ...currentState,
      linkHidden,
      // The link supersedes the phantom's hidden/restored record.
      hiddenApps: currentState.hiddenApps.filter((item) => !isLinked(item)),
      keptApps: currentState.keptApps.filter((item) => !isLinked(item)),
    });
  }
}

// Create missing links, swap linked phantoms for their shortcut, hide the rest.
// Returns how many entries were linked or hidden.
function processPhantoms(showToast = false): number {
  try {
    syncWithSteam();
    const phantoms = findPhantoms();
    if (phantoms.length === 0) {
      // After a restart Steam may not load the phantom at all; the shortcut
      // still needs its boost and stale link-hides still need undoing.
      applyLinkVisibility();
      boostLinkedShortcuts();
      return 0;
    }

    // 1. Auto-link
    const newLinks: LinkRecord[] = [];
    if (currentState.autoLink) {
      const linked = new Set(currentState.links.map((item) => item.phantom));
      const declined = new Set(currentState.declined);
      const shortcuts = listShortcuts();
      for (const phantom of phantoms) {
        if (linked.has(phantom.appid) || declined.has(phantom.appid)) continue;
        const shortcut = guessShortcut(phantom, shortcuts);
        if (!shortcut) continue;
        newLinks.push({
          phantom: phantom.appid,
          phantomName: nameOf(phantom, phantom.appid),
          shortcut: shortcut.appid,
          shortcutName: nameOf(shortcut, shortcut.appid),
          manual: false,
        });
      }
      if (newLinks.length > 0) {
        commitState({
          ...currentState,
          links: [...newLinks, ...currentState.links],
        });
        toast(
          newLinks
            .map((link) => `已关联：${link.phantomName} → ${link.shortcutName}`)
            .join("\n"),
        );
      }
    }

    // 2. Linked phantoms make way for their shortcut on Home.
    applyLinkVisibility();
    boostLinkedShortcuts();

    // 3. Hide phantoms that have no link.
    let hiddenCount = 0;
    if (currentState.autoHide) {
      const kept = new Set(currentState.keptApps.map((item) => item.appid));
      const toHide = phantoms.filter(
        (app) =>
          !activeLink(app.appid) && !kept.has(app.appid) && !isHidden(app.appid),
      );
      setHidden(
        toHide.map((app) => app.appid),
        true,
      );
      const now = Date.now();
      const records = toHide
        .filter((app) => isHidden(app.appid))
        .map((app) => ({
          appid: app.appid,
          name: nameOf(app, app.appid),
          hiddenAt: now,
        }));
      if (records.length > 0) {
        const ids = new Set(records.map((item) => item.appid));
        commitState({
          ...currentState,
          hiddenApps: [
            ...records,
            ...currentState.hiddenApps.filter((item) => !ids.has(item.appid)),
          ],
        });
        if (showToast) {
          toast(`已自动隐藏购买幽灵条目：${records.map((r) => r.name).join(", ")}`);
        }
      }
      hiddenCount = records.length;
    }

    return newLinks.length + hiddenCount;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// User actions

function setAutoLink(enabled: boolean): void {
  commitState({ ...currentState, autoLink: enabled });
  processPhantoms(enabled);
}

function setAutoHide(enabled: boolean): void {
  commitState({ ...currentState, autoHide: enabled });
  if (enabled) processPhantoms(true);
}

// Link a phantom to a shortcut by hand, or pass 0 for "no link".
function setLink(phantomId: number, shortcutId: number): void {
  const others = currentState.links.filter((item) => item.phantom !== phantomId);
  if (shortcutId === 0) {
    commitState({
      ...currentState,
      links: others,
      declined: [
        phantomId,
        ...currentState.declined.filter((id) => id !== phantomId),
      ],
    });
  } else {
    commitState({
      ...currentState,
      links: [
        {
          phantom: phantomId,
          phantomName: nameOf(getOverview(phantomId), phantomId),
          shortcut: shortcutId,
          shortcutName: nameOf(getOverview(shortcutId), shortcutId),
          manual: true,
        },
        ...others,
      ],
      declined: currentState.declined.filter((id) => id !== phantomId),
    });
  }
  processPhantoms(false);
}

// Restore an app and remember the choice, so the next scan does not hide it again.
function unhideApp(record: HiddenAppRecord): void {
  setHidden([record.appid], false);
  commitState({
    ...currentState,
    hiddenApps: currentState.hiddenApps.filter(
      (item) => item.appid !== record.appid,
    ),
    keptApps: [
      { ...record, hiddenAt: Date.now() },
      ...currentState.keptApps.filter((item) => item.appid !== record.appid),
    ],
  });
}

// Restore everything this plugin hid (e.g. before uninstalling it).
function unhideAll(): void {
  const records = currentState.hiddenApps;
  if (records.length === 0) return;
  setHidden(
    records.map((item) => item.appid),
    false,
  );
  const now = Date.now();
  const restored = new Set(records.map((item) => item.appid));
  commitState({
    ...currentState,
    hiddenApps: [],
    keptApps: [
      ...records.map((item) => ({ ...item, hiddenAt: now })),
      ...currentState.keptApps.filter((item) => !restored.has(item.appid)),
    ],
  });
}

// Undo a restore: let auto-hide manage this app again and hide it right away.
function forgetKeptApp(appid: number): void {
  commitState({
    ...currentState,
    keptApps: currentState.keptApps.filter((item) => item.appid !== appid),
  });
  processPhantoms(false);
}

// ---------------------------------------------------------------------------
// Redirect: opening a linked phantom's page opens its shortcut's page instead.

const APP_PATH_RE = /^\/library\/app\/(\d+)$/;

let pluginMounted = false;
let redirectTimer: number | null = null;
let listenedHistory: any = null;
let unlistenHistory: (() => void) | null = null;

function getGamepadHistory(): any {
  return getSteamWindow().SteamUIStore?.WindowStore
    ?.GamepadUIMainWindowInstance?.m_history;
}

function parseAppIdFromPath(pathname: unknown): number | undefined {
  if (typeof pathname !== "string") return undefined;
  const match = APP_PATH_RE.exec(pathname);
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isFinite(id) ? id : undefined;
}

function redirectIfLinked(appid: unknown): void {
  if (!pluginMounted || typeof appid !== "number") return;
  const link = activeLink(appid);
  if (!link || link.shortcut === appid) return;
  if (redirectTimer !== null) {
    window.clearTimeout(redirectTimer);
    redirectTimer = null;
  }
  redirectTimer = window.setTimeout(() => {
    redirectTimer = null;
    if (!pluginMounted) return;
    const active = activeLink(appid);
    if (!active || active.shortcut === appid) return;
    const history = getGamepadHistory();
    // replace (not push) so Back returns to where the user came from.
    if (parseAppIdFromPath(history?.location?.pathname) === appid) {
      history.replace(`/library/app/${active.shortcut}`);
    }
  }, 0);
}

function ensureHistoryListener(): void {
  if (!pluginMounted) return;
  const history = getGamepadHistory();
  if (!history || typeof history.listen !== "function") return;
  if (history === listenedHistory && unlistenHistory) return;

  if (unlistenHistory) {
    try {
      unlistenHistory();
    } catch {
      // Ignore cleanup errors from stale history instance
    }
    unlistenHistory = null;
  }

  listenedHistory = history;
  unlistenHistory = history.listen((arg: any) => {
    const pathname =
      typeof arg?.pathname === "string"
        ? arg.pathname
        : arg?.location?.pathname ?? getGamepadHistory()?.location?.pathname;
    const appid = parseAppIdFromPath(pathname);
    if (appid !== undefined) {
      redirectIfLinked(appid);
    }
  });
}

function observeAppRoute(props: any): any {
  try {
    ensureHistoryListener();
    const appid = parseAppIdFromPath(getGamepadHistory()?.location?.pathname);
    if (appid !== undefined) {
      redirectIfLinked(appid);
    }
  } catch {
    // Never break the app page
  }
  return props;
}

// ---------------------------------------------------------------------------
// UI

const NO_LINK = 0;

const QuickAccessView: FC = () => {
  const [state, setState] = useState<PluginState>(snapshotState);
  const [phantoms, setPhantoms] = useState<SteamAppOverview[]>(findPhantoms);

  useEffect(() => {
    const onChange = (next: PluginState) => {
      setState(next);
      setPhantoms(findPhantoms());
    };
    listeners.add(onChange);
    syncWithSteam();
    setState(snapshotState());
    setPhantoms(findPhantoms());
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const handleManualScan = () => {
    const changed = processPhantoms(true);
    setPhantoms(findPhantoms());
    if (changed === 0) toast("没有需要处理的购买幽灵条目");
  };

  const topShortcuts = listShortcuts().slice(0, 50);
  const topIds = new Set(topShortcuts.map((sc) => sc.appid));
  const extraLinkedShortcuts: SteamAppOverview[] = [];
  for (const link of state.links) {
    if (topIds.has(link.shortcut)) continue;
    const ov = getOverview(link.shortcut);
    if (ov) {
      topIds.add(ov.appid);
      extraLinkedShortcuts.push(ov);
    }
  }
  const shortcutOptions = [
    { data: NO_LINK, label: "不关联" },
    ...[...topShortcuts, ...extraLinkedShortcuts].map((sc) => ({
      data: sc.appid,
      label: nameOf(sc, sc.appid),
    })),
  ];

  // Phantoms Steam reports now, plus linked ones it no longer lists.
  const rows = [
    ...phantoms.map((app) => ({ appid: app.appid, name: nameOf(app, app.appid) })),
    ...state.links
      .filter((link) => !phantoms.some((app) => app.appid === link.phantom))
      .map((link) => ({ appid: link.phantom, name: link.phantomName })),
  ];

  return (
    <>
      <PanelSection title="常规设置">
        <PanelSectionRow>
          <ToggleField
            label="主页幽灵条目改为启动快捷方式"
            description="自动关联对应的非 Steam 快捷方式"
            checked={state.autoLink}
            onChange={setAutoLink}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ToggleField
            label="隐藏无法关联的幽灵条目"
            description="退出非 Steam 游戏后自动执行"
            checked={state.autoHide}
            onChange={setAutoHide}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={handleManualScan}>
            立即扫描
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

      {rows.length > 0 && (
        <PanelSection title="幽灵条目 → 快捷方式">
          {rows.map((row) => {
            const link = state.links.find((item) => item.phantom === row.appid);
            const selected =
              link && shortcutOptions.some((o) => o.data === link.shortcut)
                ? link.shortcut
                : NO_LINK;
            return (
              <PanelSectionRow key={row.appid}>
                <DropdownItem
                  label={row.name}
                  description={
                    selected === NO_LINK
                      ? "未关联"
                      : state.autoLink
                        ? "主页点开即「开始游戏」"
                        : "已关联（自动跳转已关闭）"
                  }
                  menuLabel={row.name}
                  rgOptions={shortcutOptions}
                  selectedOption={selected}
                  onChange={(option) => setLink(row.appid, option.data)}
                />
              </PanelSectionRow>
            );
          })}
        </PanelSection>
      )}

      <PanelSection title="已隐藏条目">
        {state.hiddenApps.length === 0 ? (
          <PanelSectionRow>
            <div style={{ fontSize: "12px", opacity: 0.7, padding: "4px 0" }}>
              暂无已自动隐藏的条目
            </div>
          </PanelSectionRow>
        ) : (
          state.hiddenApps.map((item) => (
            <PanelSectionRow key={item.appid}>
              <ButtonItem
                layout="below"
                description={`AppID ${item.appid}`}
                onClick={() => unhideApp(item)}
              >
                恢复显示：{item.name}
              </ButtonItem>
            </PanelSectionRow>
          ))
        )}
        {state.hiddenApps.length > 1 && (
          <PanelSectionRow>
            <ButtonItem layout="below" onClick={unhideAll}>
              全部恢复显示
            </ButtonItem>
          </PanelSectionRow>
        )}
      </PanelSection>

      {state.keptApps.length > 0 && (
        <PanelSection title="已恢复（不再自动隐藏）">
          {state.keptApps.map((item) => (
            <PanelSectionRow key={item.appid}>
              <ButtonItem
                layout="below"
                description={`AppID ${item.appid}`}
                onClick={() => forgetKeptApp(item.appid)}
              >
                重新隐藏：{item.name}
              </ButtonItem>
            </PanelSectionRow>
          ))}
        </PanelSection>
      )}
    </>
  );
};

export default definePlugin(() => {
  pluginMounted = true;
  ensureHistoryListener();
  const timers = new Set<number>();
  const registrations: Unregisterable[] = [];
  let overviewDebounceTimer: number | null = null;

  const scheduleTimer = (fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      fn();
    }, delayMs);
    timers.add(id);
  };

  const enabled = () => currentState.autoLink || currentState.autoHide;

  const routePatch = routerHook.addPatch(APP_ROUTE, observeAppRoute);

  if (enabled()) {
    boostLinkedShortcuts();
    scheduleTimer(() => processPhantoms(false), 1500);
  }

  const win = getSteamWindow();

  try {
    const regLifetime =
      win.SteamClient?.GameSessions?.RegisterForAppLifetimeNotifications?.(
        (data: { unAppID?: number; bRunning?: boolean } | undefined) => {
          if (typeof data?.unAppID === "number") {
            const ov = getOverview(data.unAppID);
            if (ov && isShortcut(ov)) {
              recentLaunchedShortcut = {
                appid: ov.appid,
                time: Math.floor(Date.now() / 1000),
              };
            }
          }
          if (!enabled()) return;
          if (data && data.bRunning === false) {
            scheduleTimer(() => processPhantoms(true), 800);
            scheduleTimer(() => processPhantoms(true), 3000);
          }
        },
      );
    if (regLifetime) registrations.push(regLifetime);
  } catch {
    // Ignore if SteamClient API is unavailable
  }

  // RegisterForAppOverviewChanges returns nothing to unregister with, so a
  // listener registered per load would outlive every reload/update. Register
  // one listener per JS context and point it at the current instance.
  const onOverviewChange = () => {
    if (!enabled()) return;
    // Steam may have just reset a boosted shortcut; restore it right after
    // Steam's own handlers run instead of waiting for the debounced scan.
    scheduleTimer(() => boostLinkedShortcuts(), 0);
    if (overviewDebounceTimer !== null) {
      window.clearTimeout(overviewDebounceTimer);
      timers.delete(overviewDebounceTimer);
    }
    overviewDebounceTimer = window.setTimeout(() => {
      if (overviewDebounceTimer !== null) {
        timers.delete(overviewDebounceTimer);
        overviewDebounceTimer = null;
      }
      processPhantoms(false);
    }, 1500);
    timers.add(overviewDebounceTimer);
  };
  const overviewHook: { handler: (() => void) | null } =
    win[OVERVIEW_HOOK_KEY] ?? { handler: null };
  if (!win[OVERVIEW_HOOK_KEY]) {
    try {
      win.SteamClient?.Apps?.RegisterForAppOverviewChanges?.(() =>
        overviewHook.handler?.(),
      );
      win[OVERVIEW_HOOK_KEY] = overviewHook;
    } catch {
      // Ignore if SteamClient API is unavailable
    }
  }
  overviewHook.handler = onOverviewChange;

  return {
    name: "NonSteam Home Fix",
    titleView: <div style={{ fontWeight: 700 }}>NonSteam Home Fix</div>,
    content: <QuickAccessView />,
    icon: <FaEyeSlash />,
    onDismount() {
      pluginMounted = false;
      if (redirectTimer !== null) {
        window.clearTimeout(redirectTimer);
        redirectTimer = null;
      }
      if (unlistenHistory) {
        try {
          unlistenHistory();
        } catch {
          // Ignore unlisten errors
        }
        unlistenHistory = null;
      }
      listenedHistory = null;
      if (overviewHook.handler === onOverviewChange) overviewHook.handler = null;
      routerHook.removePatch(APP_ROUTE, routePatch);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      if (overviewDebounceTimer !== null) {
        window.clearTimeout(overviewDebounceTimer);
        overviewDebounceTimer = null;
      }
      registrations.forEach((reg) => {
        try {
          reg?.unregister?.();
        } catch {
          // Ignore unregister errors
        }
      });
    },
  };
});
