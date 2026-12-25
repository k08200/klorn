import { APP_VERSION, MOCK_API } from "../config";
import { isNative, platformName } from "./native";

/**
 * How the app names itself to the API: "ios/1.0.0". The version is the
 * installed package's (the store's number), not the bundle's constant. Null in
 * a browser, where the header would need the API's CORS rules to know it.
 */
export async function appName(): Promise<string | null> {
  if (MOCK_API) return `ios/${APP_VERSION}`;
  if (!isNative()) return null;
  try {
    const { App } = await import("@capacitor/app");
    return `${platformName()}/${(await App.getInfo()).version}`;
  } catch {
    return null;
  }
}
