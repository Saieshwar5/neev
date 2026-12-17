import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("neevDesktop", {
  platform: process.platform,
  isDesktop: true,
});
