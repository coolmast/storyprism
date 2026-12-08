import { chromium } from "playwright-core";

// Headless browser for PDF rendering and the Strava widget capture.
// Locally this drives the installed Google Chrome (channel "chrome"); in a
// container there is no Chrome channel, so CHROME_EXECUTABLE_PATH points at
// the image's Chromium instead. Chromium's sandbox needs kernel features
// containers usually don't grant, hence CHROME_NO_SANDBOX=1 there.
export function launchBrowser() {
  const options = { headless: true };
  if (process.env.CHROME_EXECUTABLE_PATH) options.executablePath = process.env.CHROME_EXECUTABLE_PATH;
  else options.channel = "chrome";
  if (process.env.CHROME_NO_SANDBOX === "1") options.args = ["--no-sandbox", "--disable-dev-shm-usage"];
  return chromium.launch(options);
}
