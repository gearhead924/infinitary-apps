import { join } from "node:path";
import { NOTICE_ACCEPTED } from "../../src/shared/integrations.ts";
import {
  googleIntegration,
  googleSetup,
  IntegrationsService,
  IntegrationSettingsStore,
} from "../../src/core/integrations/index.ts";
import {
  startGoogleStandIn,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
} from "../../tests/helpers/googleStandIn.ts";
import { integrationKeys } from "../../tests/helpers/integrationKeys.ts";
import type { TaskService } from "../../src/core/tasks/taskService.ts";

function isolatedUrl(value: string | URL, message: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new Error(message);
  }
}

export function isolatedGoogleFetch(base: string, transport: typeof fetch = fetch): typeof fetch {
  const origin = isolatedUrl(base, "The Google stand-in must use a loopback origin");
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || !origin.port)
    throw new Error("The Google stand-in must use a loopback origin");
  return (input, init) => {
    let address: URL;
    try {
      address = isolatedUrl(
        input instanceof Request ? input.url : input,
        "Non-stand-in Google request",
      );
    } catch {
      return Promise.reject(new Error("Non-stand-in Google request"));
    }
    if (address.origin !== origin.origin)
      return Promise.reject(new Error("Non-stand-in Google request"));
    return transport(input, { ...init, redirect: "error" });
  };
}

export function isolatedGoogleCallback(location: string, expected: string): URL {
  const callback = isolatedUrl(location, "Non-loopback authorization callback");
  const redirect = isolatedUrl(expected, "Non-loopback authorization callback");
  if (
    redirect.protocol !== "http:" ||
    redirect.hostname !== "127.0.0.1" ||
    !redirect.port ||
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    callback.username ||
    callback.password ||
    callback.hash ||
    callback.origin !== redirect.origin ||
    callback.pathname !== redirect.pathname
  )
    throw new Error("Non-loopback authorization callback");
  return callback;
}

export async function householdGoogle(
  dir: string,
  account?: string,
  { withoutSend = false, nativeTasks }: { withoutSend?: boolean; nativeTasks?: () => TaskService | undefined } = {},
) {
  if (account && !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(account))
    throw new Error("A disposable example.invalid address is required");
  const google = await startGoogleStandIn();
  google.knobs.timeZone = "America/New_York";
  google.knobs.withoutSend = withoutSend;
  if (account) google.knobs.account = account;
  let service: IntegrationsService | undefined;
  try {
    const safeFetch = isolatedGoogleFetch(google.base);
    const setup = googleSetup({
      packaged: false,
      env: {
        INFINITARY_GOOGLE_CLIENT_ID: STAND_IN_CLIENT_ID,
        INFINITARY_GOOGLE_CLIENT_SECRET: STAND_IN_CLIENT_SECRET,
        INFINITARY_GOOGLE_URL: google.base,
      },
    });
    const keys = integrationKeys();
    service = new IntegrationsService({
      bindings: [
        googleIntegration({
          root: join(dir, "integrations"),
          ...(nativeTasks ? { tasks: { gmailThreadTask: (...args) => {
            const tasks = nativeTasks();
            if (!tasks) throw new Error("The disposable task store is not ready");
            return tasks.gmailThreadTask(...args);
          } } } : {}),
          keys: keys.keys,
          now: Date.now,
          fetch: safeFetch,
          ...setup,
          open: async (url) => {
            const address = isolatedUrl(url, "Non-stand-in authorization URL");
            if (address.origin !== google.base) throw new Error("Non-stand-in authorization URL");
            const response = await fetch(address, { redirect: "manual" });
            const location = response.headers.get("location");
            const expected = address.searchParams.get("redirect_uri");
            if (response.status !== 302 || !location || !expected)
              throw new Error("Invalid stand-in authorization");
            const callback = isolatedGoogleCallback(location, expected);
            await (await fetch(callback, { redirect: "error" })).text();
          },
          changed: () => service?.changed(),
        }),
      ],
      store: new IntegrationSettingsStore(join(dir, "integrations")),
      ...(nativeTasks ? { projectOf: (taskId: string) => nativeTasks()?.get(taskId)?.projectId ?? null } : {}),
    });
    await service.signIn("google", NOTICE_ACCEPTED);
    const connected = service;
    return {
      google,
      service: connected,
      close: async () => {
        await connected.dispose();
        await google.close();
      },
    };
  } catch (error) {
    await service?.dispose();
    await google.close();
    throw error;
  }
}
