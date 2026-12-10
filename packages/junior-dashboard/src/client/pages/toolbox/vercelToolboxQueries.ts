import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  disconnectToolboxProviderResponseSchema,
  toolboxVercelStatusSchema,
  type ToolboxVercelStatus,
} from "@sentry/junior/api/schema";

import { del, fetchDashboardJson, put } from "../../http";
import { overviewQueryKey } from "./toolboxQueries";

const PATH = "/api/toolbox/vercel";
const vercelQueryKey = ["dashboard", "toolbox", "vercel"] as const;

/** Read whether the Toolbox can write this deployment's Vercel project. */
export function useToolboxVercel() {
  return useQuery({
    queryKey: vercelQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(toolboxVercelStatusSchema, PATH, signal),
    retry: false,
  });
}

/** Check a Vercel access token against this project and save it. */
export function useConnectToolboxVercel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      put(toolboxVercelStatusSchema, PATH, { token }),
    onSuccess: (status: ToolboxVercelStatus) => {
      queryClient.setQueryData(vercelQueryKey, status);
      void queryClient.invalidateQueries({
        queryKey: overviewQueryKey,
        exact: true,
      });
    },
  });
}

/** Forget the stored Vercel access token. */
export function useDisconnectToolboxVercel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => del(disconnectToolboxProviderResponseSchema, PATH),
    onSuccess: () => {
      queryClient.setQueryData(vercelQueryKey, { connected: false });
      void queryClient.invalidateQueries({
        queryKey: overviewQueryKey,
        exact: true,
      });
    },
  });
}
