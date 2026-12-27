// Both packages resolve files relative to their module locations at runtime.
// Include the compressed browser and the Playwright driver in the Node function.
export default {
  traceDeps: ["@sparticuz/chromium*", "playwright-core*"],
};
