import path from "node:path";
import type { App } from "electron";

export const APP_NAME = "uwork-client";

export function configureAppIdentity(app: App): void {
  app.setName(APP_NAME);
  app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
}
