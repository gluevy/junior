import { describe, expect, it } from "vitest";
import { MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON } from "@/chat/pi/subscription-policy";
import {
  hasFailureNoticeReference,
  policyRefusalNotice,
} from "@/turn-steps/failure-notice";
import { useAppContext } from "../../fixtures/app-context";
import { toolboxAppInput } from "../../fixtures/toolbox-api";

// The dashboard is on, so the notice links to its model settings.
const testApp = useAppContext(() => {
  const input = toolboxAppInput();
  return { ...input, options: { ...input.options, dashboard: {} } };
});

describe("a core Turn's workspace policy refusal notice", () => {
  it("goes out without a Sentry event", () => {
    const refused = {
      failureEventId: null,
      failureReason: MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON,
    };

    expect(hasFailureNoticeReference(refused)).toBe(true);
    expect(policyRefusalNotice(testApp(), refused)).toContain(
      "/settings#models",
    );
  });

  it("leaves any other failure waiting for its Sentry event", () => {
    const failed = { failureEventId: null, failureReason: "empty_output" };

    expect(hasFailureNoticeReference(failed)).toBe(false);
    expect(policyRefusalNotice(testApp(), failed)).toBeUndefined();
  });
});
