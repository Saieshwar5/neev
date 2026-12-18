import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { StageBounds, StageCaptureResult, StageStatePayload, StageTabInfo } from "./browser-stage.ts";

export interface NeevBrowserStageBridge {
  openTab(url?: string): Promise<StageTabInfo>;
  selectTab(id: string): Promise<StageTabInfo | null>;
  closeTab(id: string): Promise<StageTabInfo[]>;
  navigate(id: string, url: string): Promise<StageTabInfo | null>;
  back(id?: string): Promise<boolean>;
  forward(id?: string): Promise<boolean>;
  reload(id?: string): Promise<boolean>;
  listTabs(): Promise<StageTabInfo[]>;
  show(bounds: StageBounds): Promise<{ ok: boolean }>;
  hide(): Promise<{ ok: boolean }>;
  setBounds(bounds: StageBounds): Promise<{ ok: boolean }>;
  setSuspended(suspended: boolean): Promise<{ ok: boolean }>;
  capturePage(rect?: StageBounds, tabId?: string): Promise<StageCaptureResult | null>;
  evalCoDesign<T = unknown>(action: string, payload?: Record<string, unknown>): Promise<T>;
  onTabsChanged(listener: (state: StageStatePayload) => void): () => void;
  onChip(listener: (chip: Record<string, unknown>) => void): () => void;
}

const browserStage: NeevBrowserStageBridge = {
  openTab: (url?: string) => ipcRenderer.invoke("stage:open-tab", url),
  selectTab: (id: string) => ipcRenderer.invoke("stage:select-tab", id),
  closeTab: (id: string) => ipcRenderer.invoke("stage:close-tab", id),
  navigate: (id: string, url: string) => ipcRenderer.invoke("stage:navigate", id, url),
  back: (id?: string) => ipcRenderer.invoke("stage:back", id),
  forward: (id?: string) => ipcRenderer.invoke("stage:forward", id),
  reload: (id?: string) => ipcRenderer.invoke("stage:reload", id),
  listTabs: () => ipcRenderer.invoke("stage:list-tabs"),
  show: (bounds: StageBounds) => ipcRenderer.invoke("stage:show", bounds),
  hide: () => ipcRenderer.invoke("stage:hide"),
  setBounds: (bounds: StageBounds) => ipcRenderer.invoke("stage:set-bounds", bounds),
  setSuspended: (suspended: boolean) => ipcRenderer.invoke("stage:set-suspended", suspended),
  capturePage: (rect?: StageBounds, tabId?: string) => ipcRenderer.invoke("stage:capture-page", rect, tabId),
  evalCoDesign: <T = unknown>(action: string, payload?: Record<string, unknown>) =>
    ipcRenderer.invoke("stage:eval-codesign", action, payload) as Promise<T>,
  onTabsChanged: (listener: (state: StageStatePayload) => void) => {
    const wrapped = (_event: IpcRendererEvent, state: StageStatePayload) => listener(state);
    ipcRenderer.on("stage:tabs", wrapped);
    return () => {
      ipcRenderer.removeListener("stage:tabs", wrapped);
    };
  },
  onChip: (listener: (chip: Record<string, unknown>) => void) => {
    const wrapped = (_event: IpcRendererEvent, chip: Record<string, unknown>) => listener(chip);
    ipcRenderer.on("stage:chip", wrapped);
    return () => {
      ipcRenderer.removeListener("stage:chip", wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("neevDesktop", {
  platform: process.platform,
  isDesktop: true,
  browserStage,
});
