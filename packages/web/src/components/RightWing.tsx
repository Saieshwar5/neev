import React from "react";
import type {
  AgentIdentity,
  AsyncJob,
  AutonomySnapshot,
  BrowserAgentAction,
  ConnectorStatus,
  DailySpendSummary,
  DeliverableItem,
  HomePanel,
  LiveConnectorEvent,
  NeedsMeItem,
  NeevConfig,
  NodeDescriptor,
  RightWingContext,
  RunnerHealth,
  TaskItem,
  TimelineEvent,
  VisualPin,
} from "@neev/core";
import type { BrowserStatusPayload, CustomAppManifestPayload } from "../api.ts";
import { AppsPlatformView } from "./apps/AppsPlatformView.tsx";
import { HomeBoard } from "./apps/HomeBoard.tsx";
import { StudioApp } from "./apps/StudioApp.tsx";
import { WebBrowserApp } from "./apps/WebBrowserApp.tsx";
import type { LeftShutterTab } from "./LeftShutter.tsx";
import type { LayoutMode } from "./RightShutter.tsx";

export type RightAppId = "home" | "browser" | "studio" | "apps";

interface Props {
  activeApp: RightAppId;
  identity: AgentIdentity;
  config: NeevConfig;
  runners: RunnerHealth[];
  tasks: TaskItem[];
  deliverables: DeliverableItem[];
  customApps: CustomAppManifestPayload[];
  jobs: AsyncJob[];
  activityEvents: TimelineEvent[];
  liveEvents: LiveConnectorEvent[];
  outboundAudit: { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[];
  homePanels: HomePanel[];
  needsMe: NeedsMeItem[];
  autonomy: AutonomySnapshot;
  lastUpdatedPanelId: string | null;
  toolCount: number;
  memoryCount: number;
  connectors: ConnectorStatus[];
  browser: BrowserStatusPayload;
  lastBrowserAction: BrowserAgentAction | null;
  pendingBrowserUrl: { id: number; url: string } | null;
  pendingStudioFile: { id: number; path: string } | null;
  spend: DailySpendSummary;
  node: NodeDescriptor;
  neevHome: string;
  safeMode: boolean;
  layout: LayoutMode;
  onLayoutChange: (m: LayoutMode) => void;
  onSelectApp: (app: RightAppId) => void;
  onOpenLeftShutter: (tab: LeftShutterTab) => void;
  onOpenNeedsMe: () => void;
  onOpenInBrowser: (url: string) => void;
  onOpenInStudio: (path: string) => void;
  onStudioContextChange: (studio: RightWingContext["studio"], pins?: VisualPin[]) => void;
  onWebPinsChange: (pins: VisualPin[]) => void;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

export function RightWing(props: Props) {
  if (props.activeApp === "browser") {
    return (
      <WebBrowserApp
        browser={props.browser}
        pendingUrl={props.pendingBrowserUrl}
        lastAgentAction={props.lastBrowserAction}
        onSyncPins={props.onWebPinsChange}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "studio") {
    return (
      <StudioApp
        neevHome={props.neevHome}
        deliverableCount={props.deliverables.length}
        initialFilePath={props.pendingStudioFile}
        onStudioContextChange={props.onStudioContextChange}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  if (props.activeApp === "apps") {
    return (
      <AppsPlatformView
        apps={props.customApps}
        theme={props.config.theme}
        neevHome={props.neevHome}
        onDraftToChat={props.onDraftToChat}
        onRefresh={props.onRefresh}
      />
    );
  }

  return (
    <HomeBoard
      identity={props.identity}
      config={props.config}
      runners={props.runners}
      tasks={props.tasks}
      deliverables={props.deliverables}
      customApps={props.customApps}
      jobs={props.jobs}
      activityEvents={props.activityEvents}
      liveEvents={props.liveEvents}
      outboundAudit={props.outboundAudit}
      homePanels={props.homePanels}
      needsMe={props.needsMe}
      autonomy={props.autonomy}
      lastUpdatedPanelId={props.lastUpdatedPanelId}
      toolCount={props.toolCount}
      memoryCount={props.memoryCount}
      connectors={props.connectors}
      spend={props.spend}
      node={props.node}
      neevHome={props.neevHome}
      layout={props.layout}
      onLayoutChange={props.onLayoutChange}
      onSelectApp={props.onSelectApp}
      onOpenLeftShutter={props.onOpenLeftShutter}
      onOpenNeedsMe={props.onOpenNeedsMe}
      onOpenInBrowser={props.onOpenInBrowser}
      onOpenInStudio={props.onOpenInStudio}
      onDraftToChat={props.onDraftToChat}
      onRefresh={props.onRefresh}
    />
  );
}
