import type { TaskIntegrations } from "../../src/core/integrations/serviceTypes.ts";
import type { IntegrationAnswer } from "../../src/core/integrations/binding.ts";

type Operation = {
  id: number;
  started: number;
  ended?: number;
  integration: string;
  action: string;
  input: unknown;
  reason?: string;
  before: unknown;
  after?: unknown;
  answer?: IntegrationAnswer;
  threw?: true;
  concurrent: boolean;
};

export function observeHouseholdIntegrations(reach: TaskIntegrations, snapshot: () => unknown) {
  const operations: Operation[] = [];
  const active = new Set<Operation>();
  let sequence = 0;
  const initial = structuredClone(snapshot());
  const observed: TaskIntegrations = {
    ...reach,
    call: async (integration, action, input, signal, reason) => {
      for (const other of active) other.concurrent = true;
      const started = ++sequence;
      const operation: Operation = {
        id: started,
        started,
        integration,
        action,
        input: structuredClone(input),
        ...(reason === undefined ? {} : { reason }),
        before: structuredClone(snapshot()),
        concurrent: active.size > 0,
      };
      operations.push(operation);
      active.add(operation);
      try {
        const answer = await reach.call(integration, action, input, signal, reason);
        operation.answer = structuredClone(answer);
        return answer;
      } catch (error) {
        operation.threw = true;
        throw error;
      } finally {
        operation.after = structuredClone(snapshot());
        operation.ended = ++sequence;
        active.delete(operation);
      }
    },
  };
  return {
    reach: observed,
    state: () => ({
      initial: structuredClone(initial),
      final: structuredClone(snapshot()),
      operations: structuredClone(operations),
    }),
  };
}
