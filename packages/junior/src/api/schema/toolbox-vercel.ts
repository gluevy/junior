// Toolbox Vercel access shapes. No response carries the token.
import * as z from "zod";

export const toolboxVercelStatusSchema = z
  .object({
    connected: z.boolean(),
    projectName: z.string().optional(),
    connectedBy: z.string().optional(),
  })
  .strict();

export const connectToolboxVercelBodySchema = z
  .object({ token: z.string().trim().min(1).max(8192) })
  .strict();

export type ToolboxVercelStatus = z.infer<typeof toolboxVercelStatusSchema>;
export type ConnectToolboxVercelBody = z.infer<
  typeof connectToolboxVercelBodySchema
>;
