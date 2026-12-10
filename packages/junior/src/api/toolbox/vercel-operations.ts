/** Admin operations that connect the Toolbox to this Vercel project. */
import * as z from "zod";
import { logInfo } from "@/chat/logging";
import {
  connectToolboxVercel,
  disconnectToolboxVercel,
  readToolboxVercelStatus,
} from "@/toolbox/vercel-project";
import {
  defineOperation,
  readAnnotations,
  writeAnnotations,
  type SignedInOperation,
} from "../operation";
import { disconnectToolboxProviderResponseSchema } from "../schema/toolbox";
import {
  connectToolboxVercelBodySchema,
  toolboxVercelStatusSchema,
} from "../schema/toolbox-vercel";
import { assertAdmin } from "../viewer";
import { toolboxStep } from "./setup-step";

/** Read whether the Toolbox can write this deployment's Vercel project. */
export const getToolboxVercelOperation = defineOperation({
  name: "getToolboxVercel",
  description:
    "Show whether the Toolbox can write env vars to this deployment's Vercel project and redeploy it.",
  input: z.object({}),
  output: toolboxVercelStatusSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await readToolboxVercelStatus(app);
  },
  api: { method: "GET", path: "/api/toolbox/vercel" },
});

/** Check and save the Vercel token that the Admin entered. */
export const connectToolboxVercelOperation = defineOperation({
  name: "connectToolboxVercel",
  description:
    "Check a Vercel access token against this deployment's Vercel project, then save it for Toolbox steps that set deployment env vars.",
  input: connectToolboxVercelBodySchema,
  output: toolboxVercelStatusSchema,
  annotations: writeAnnotations,
  run: async (viewer, { token }, { app }) => {
    assertAdmin(viewer);
    const status = await toolboxStep(() =>
      connectToolboxVercel(app, { token, connectedBy: viewer.email }),
    );
    logInfo("dashboard.toolbox.connected", {
      "app.credential.provider": "vercel",
    });
    return status;
  },
  api: { method: "PUT", path: "/api/toolbox/vercel" },
});

/** Forget the Vercel token that the Toolbox stored. */
export const disconnectToolboxVercelOperation = defineOperation({
  name: "disconnectToolboxVercel",
  description:
    "Remove the Vercel access token that the Toolbox stored. Project env vars stay.",
  input: z.object({}),
  output: disconnectToolboxProviderResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    await toolboxStep(() => disconnectToolboxVercel(app));
    logInfo("dashboard.toolbox.disconnected", {
      "app.credential.provider": "vercel",
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/vercel" },
});

/** The Toolbox operations for Vercel access. */
export const toolboxVercelOperations: readonly SignedInOperation[] = [
  getToolboxVercelOperation,
  connectToolboxVercelOperation,
  disconnectToolboxVercelOperation,
];
