import { onTestFinished } from "vitest";
import { createApp, type JuniorApp, type JuniorAppOptions } from "@/app";

export async function createTestApp(
  options?: JuniorAppOptions,
): Promise<JuniorApp> {
  const app = await createApp({
    defaultPluginsEnabled: true,
    ...options,
  });
  onTestFinished(() => app.context.close());
  return app;
}
