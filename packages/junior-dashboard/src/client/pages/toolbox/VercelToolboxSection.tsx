import { useState } from "react";

import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { dashboardInlineLinkClass } from "../../styles";
import { DetailLine } from "./toolboxParts";
import { toolboxErrorMessage } from "./toolboxQueries";
import {
  useConnectToolboxVercel,
  useDisconnectToolboxVercel,
  useToolboxVercel,
} from "./vercelToolboxQueries";

const TOKEN_URL = "https://vercel.com/account/settings/tokens";

/** Show whether a Vercel access token is connected. */
export function VercelStatusChips() {
  const status = useToolboxVercel();
  if (!status.data) return null;
  return status.data.connected ? (
    <StatusChip tone="success">Connected</StatusChip>
  ) : (
    <StatusChip tone="neutral">Not connected</StatusChip>
  );
}

/**
 * Connect a Vercel access token, so Toolbox steps can set deployment env vars
 * that Junior reads at startup and redeploy production.
 */
export function VercelToolboxSection() {
  const status = useToolboxVercel();
  const connect = useConnectToolboxVercel();
  const disconnect = useDisconnectToolboxVercel();
  const [token, setToken] = useState("");
  const connected = status.data?.connected === true;
  const error = status.error ?? connect.error ?? disconnect.error;
  return (
    <Card padding="md">
      {connected ? (
        <div className="grid gap-4">
          <dl className="m-0 grid gap-1">
            <DetailLine label="Project">{status.data?.projectName}</DetailLine>
            <DetailLine label="Connected by">
              {status.data?.connectedBy}
            </DetailLine>
          </dl>
          <div>
            <Button
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
              type="button"
              variant="destructive"
            >
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            connect.mutate(token.trim(), { onSuccess: () => setToken("") });
          }}
        >
          <Field>
            <FieldLabel htmlFor="toolbox-vercel-token">Access token</FieldLabel>
            <Input
              autoComplete="off"
              className="font-mono"
              id="toolbox-vercel-token"
              onValueChange={setToken}
              type="password"
              value={token}
            />
            <FieldDescription>
              <OutboundLink
                className={dashboardInlineLinkClass}
                href={TOKEN_URL}
              >
                Create a token
              </OutboundLink>{" "}
              scoped to the team that owns this project.
            </FieldDescription>
          </Field>
          <div>
            <Button disabled={connect.isPending || !token.trim()} type="submit">
              {connect.isPending ? "Verifying…" : "Save and verify"}
            </Button>
          </div>
        </form>
      )}
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not connect Vercel.")}
        </InlineError>
      ) : null}
    </Card>
  );
}
