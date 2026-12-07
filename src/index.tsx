import { FC, useEffect, useState } from "react";
import { definePlugin, toaster } from "@decky/api";
import {
  ButtonItem,
  PanelSection,
  PanelSectionRow,
  ToggleField,
} from "@decky/ui";
import { FaEyeSlash } from "react-icons/fa";

const DISPLAY_STATUS_PURCHASE = 31;
const APP_TYPE_SHORTCUT = 1073741824;
const STORAGE_KEY = "nonsteam_home_fix_state_v1";

interface HiddenAppRecord {
  appid: number;
  name: string;
  hiddenAt: number;
}

interface PluginState {
  autoHide: boolean;
  hiddenApps: HiddenAppRecord[];
  // Apps the user restored by hand: auto-hide must leave these alone.
  keptApps: HiddenAppRecord[];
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

function loadState(): PluginState {
  const fallback: PluginState = { autoHide: true, hiddenApps: [], keptApps: [] };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      autoHide: typeof parsed?.autoHide === "boolean" ? parsed.autoHide : true,
      hiddenApps: Array.isArray(parsed?.hiddenApps)
        ? parsed.hiddenApps.filter(isRecord)
        : [],
      keptApps: Array.isArray(parsed?.keptApps)
        ? parsed.keptApps.filter(isRecord)
        : [],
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
    autoHide: currentState.autoHide,
    hiddenApps: [...currentState.hiddenApps],
    keptApps: [...currentState.keptApps],
  };
}

function commitState(next: PluginState): void {
  currentState = next;
  saveState(currentState);
  const snapshot = snapshotState();
  listeners.forEach((cb) => cb(snapshot));
}

function setAutoHide(enabled: boolean): void {
  commitState({ ...currentState, autoHide: enabled });
}

function findPhantomPurchaseApps(): SteamAppOverview[] {
  const win = getSteamWindow();
  const apps: SteamAppOverview[] = win.appStore?.allApps ?? [];
  const collectionStore = win.collectionStore;
  if (!Array.isArray(apps) || !collectionStore) {
    return [];
  }

  const kept = new Set(currentState.keptApps.map((item) => item.appid));
  return apps.filter((app) => {
    if (!app || typeof app.appid !== "number") return false;
    if (kept.has(app.appid)) return false;
    const isShortcut =
      app.app_type === APP_TYPE_SHORTCUT ||
      (typeof app.BIsShortcut === "function" && app.BIsShortcut());
    if (isShortcut) return false;
    if (app.local_per_client_data?.display_status !== DISPLAY_STATUS_PURCHASE) {
      return false;
    }
    const hasRecent =
      (app.rt_last_time_played ?? 0) > 0 ||
      (app.rt_last_time_locally_played ?? 0) > 0 ||
      (app.rt_recent_activity_time ?? 0) > 0;
    if (!hasRecent) return false;
    if (collectionStore.BIsHidden?.(app.appid)) return false;
    return true;
  });
}

function scanAndHide(showToast = false): HiddenAppRecord[] {
  syncWithSteam();
  try {
    const win = getSteamWindow();
    const collectionStore = win.collectionStore;
    if (!collectionStore?.SetAppsAsHidden) return [];

    const phantoms = findPhantomPurchaseApps();
    if (phantoms.length === 0) return [];

    const appids = phantoms.map((a) => a.appid);
    collectionStore.SetAppsAsHidden(appids, true);

    const now = Date.now();
    const newlyHidden: HiddenAppRecord[] = [];
    const existingMap = new Map<number, HiddenAppRecord>(
      currentState.hiddenApps.map((item) => [item.appid, item]),
    );

    for (const app of phantoms) {
      const hiddenOk = collectionStore.BIsHidden
        ? Boolean(collectionStore.BIsHidden(app.appid))
        : true;
      if (!hiddenOk) continue;

      const record: HiddenAppRecord = {
        appid: app.appid,
        name: app.display_name || `App ${app.appid}`,
        hiddenAt: now,
      };
      existingMap.set(app.appid, record);
      newlyHidden.push(record);
    }

    if (newlyHidden.length > 0) {
      commitState({
        ...currentState,
        hiddenApps: Array.from(existingMap.values()).sort(
          (a, b) => b.hiddenAt - a.hiddenAt,
        ),
      });

      if (showToast) {
        const names = newlyHidden.map((a) => a.name).join(", ");
        toaster.toast({
          title: "NonSteam Home Fix",
          body: `已自动隐藏购买幽灵条目: ${names}`,
        });
      }
    }

    return newlyHidden;
  } catch {
    return [];
  }
}

// Restore an app and remember the choice, so the next scan does not hide it again.
function unhideApp(record: HiddenAppRecord): void {
  const win = getSteamWindow();
  try {
    win.collectionStore?.SetAppsAsHidden?.([record.appid], false);
  } catch {
    // Still record the choice; the user can unhide in Steam if this failed
  }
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
  const win = getSteamWindow();
  try {
    win.collectionStore?.SetAppsAsHidden?.(
      records.map((item) => item.appid),
      false,
    );
  } catch {
    // Still record the choice; the user can unhide in Steam if this failed
  }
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

// Records whose app the user unhid directly in Steam: treat them like a
// restore from this panel, so auto-hide does not hide them again.
function syncWithSteam(): void {
  if (currentState.hiddenApps.length === 0) return;
  const collectionStore = getSteamWindow().collectionStore;
  if (!collectionStore?.BIsHidden) return;
  // Before Steam has loaded the hidden collection every BIsHidden is false;
  // an empty collection is ambiguous, so do nothing rather than guess.
  const hiddenCount = collectionStore.GetCollection?.("hidden")?.allApps?.length;
  if (!hiddenCount) return;

  const stale = currentState.hiddenApps.filter(
    (item) => !collectionStore.BIsHidden(item.appid),
  );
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

// Undo a restore: let auto-hide manage this app again and hide it right away.
function forgetKeptApp(appid: number): void {
  commitState({
    ...currentState,
    keptApps: currentState.keptApps.filter((item) => item.appid !== appid),
  });
  scanAndHide(false);
}

const QuickAccessView: FC = () => {
  const [state, setState] = useState<PluginState>(snapshotState);
  const [pendingCount, setPendingCount] = useState<number>(() =>
    findPhantomPurchaseApps().length,
  );

  useEffect(() => {
    const onChange = (next: PluginState) => {
      setState(next);
      setPendingCount(findPhantomPurchaseApps().length);
    };
    listeners.add(onChange);
    syncWithSteam();
    setState(snapshotState());
    setPendingCount(findPhantomPurchaseApps().length);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const handleManualScan = () => {
    const hidden = scanAndHide(false);
    setPendingCount(findPhantomPurchaseApps().length);
    if (hidden.length > 0) {
      toaster.toast({
        title: "NonSteam Home Fix",
        body: `已隐藏 ${hidden.length} 个购买幽灵条目`,
      });
    } else {
      toaster.toast({
        title: "NonSteam Home Fix",
        body: "未发现需要隐藏的购买幽灵条目",
      });
    }
  };

  return (
    <>
      <PanelSection title="常规设置">
        <PanelSectionRow>
          <ToggleField
            label="自动隐藏「购买」幽灵条目"
            description="退出非 Steam 游戏后自动执行"
            checked={state.autoHide}
            onChange={(checked) => {
              setAutoHide(checked);
              if (checked) {
                scanAndHide(true);
              }
            }}
          />
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={handleManualScan}>
            {pendingCount > 0
              ? `立即扫描并隐藏 (${pendingCount})`
              : "立即扫描并隐藏"}
          </ButtonItem>
        </PanelSectionRow>
      </PanelSection>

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

  if (currentState.autoHide) {
    scheduleTimer(() => scanAndHide(false), 1500);
  }

  const win = getSteamWindow();

  try {
    const regLifetime =
      win.SteamClient?.GameSessions?.RegisterForAppLifetimeNotifications?.(
        (data: { bRunning?: boolean } | undefined) => {
          if (!currentState.autoHide) return;
          if (data && data.bRunning === false) {
            scheduleTimer(() => scanAndHide(true), 800);
            scheduleTimer(() => scanAndHide(true), 3000);
          }
        },
      );
    if (regLifetime) registrations.push(regLifetime);
  } catch {
    // Ignore if SteamClient API is unavailable
  }

  try {
    const regOverview = win.SteamClient?.Apps?.RegisterForAppOverviewChanges?.(
      () => {
        if (!currentState.autoHide) return;
        if (overviewDebounceTimer !== null) {
          window.clearTimeout(overviewDebounceTimer);
          timers.delete(overviewDebounceTimer);
        }
        overviewDebounceTimer = window.setTimeout(() => {
          if (overviewDebounceTimer !== null) {
            timers.delete(overviewDebounceTimer);
            overviewDebounceTimer = null;
          }
          scanAndHide(false);
        }, 1500);
        timers.add(overviewDebounceTimer);
      },
    );
    if (regOverview) registrations.push(regOverview);
  } catch {
    // Ignore if SteamClient API is unavailable
  }

  return {
    name: "NonSteam Home Fix",
    titleView: <div style={{ fontWeight: 700 }}>NonSteam Home Fix</div>,
    content: <QuickAccessView />,
    icon: <FaEyeSlash />,
    onDismount() {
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
