import {
  AnalyticsExtensions,
  SessionReplayExtensions,
  ToolbarExtensions,
} from "posthog-js/dist/extension-bundles";

// Only the storefront loads these. Staff clients don't enroll any extensions.
export const extensions = {
  ...AnalyticsExtensions,
  ...SessionReplayExtensions,
  ...ToolbarExtensions,
};
