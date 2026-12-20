/**
 * @neev/browser — Read, Snapshot, Vision & Network layer.
 */
export type {
  AttachedFrame,
  Box,
  CdpClient,
  CdpEventListener,
  CdpSubscribable,
  ChallengeSignal,
  ChallengeWall,
  FormButton,
  FormChoice,
  FormField,
  FormSummary,
  FrameInfo,
  Mark,
  NetLogEntry,
  Point,
  RefTarget,
  ShotMeta,
  SnapshotMemory,
  SnapshotOptions,
  SnapshotOutput,
} from "./types.ts";

export { createSnapshotMemory, nodeKey, resetSnapshotMemory } from "./types.ts";
export { collectFrames, toPageCoords, toViewportCoords } from "./frames.ts";
export {
  adoptRef,
  capturePageSnapshot,
  detectUnnamedClickables,
  diffSnapshotLines,
  resolveRefBox,
} from "./snapshot.ts";
export {
  formatFormSummary,
  isFieldUnanswered,
  MAX_FORM_FIELDS,
  readFormFields,
} from "./form.ts";
export type { ExtractedLink, ExtractedTable, ExtractMode, ExtractResult } from "./extract.ts";
export { extractPageContent } from "./extract.ts";
export type { FindResult, RefMatch, TextSnippetMatch } from "./find.ts";
export { clearPageHighlights, findInMemoryOrPage, highlightPageText } from "./find.ts";
export {
  buildMarksOverlayScript,
  injectMarksOverlay,
  MARKS_OVERLAY_ID,
  marksFromMemory,
  pagePoint,
  parseCoords,
  removeMarksOverlay,
  screenPoint,
  shotSize,
  zoomClip,
} from "./sight.ts";
export {
  DEFAULT_NETLOG_CAPACITY,
  isDataRequest,
  isInterestingRequest,
  NetLog,
  renderNetLog,
  sanitizeHeaders,
} from "./netlog.ts";
export {
  buildHandoffPrompt,
  classifyChallenge,
  detectChallenge,
  isSensitivePaymentUrl,
  isStrictOAuthUrl,
  parseOAuthContext,
  type OAuthContext,
} from "./challenge.ts";
