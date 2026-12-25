import base from "./playwright.config";
export default { ...base, use: { ...base.use, launchOptions: { executablePath: "/opt/pw-browsers/chromium_headless_shell" } } };
