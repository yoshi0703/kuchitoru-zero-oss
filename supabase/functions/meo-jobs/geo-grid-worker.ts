import type { CredentialCipher } from "../_shared/ai-credentials.ts";
import {
  GRID_ZOOM,
  type GridTariff,
} from "../_shared/local-evidence/geo-grid.ts";
import {
  type DataForSeoClient,
  type DataForSeoCredential,
  decryptExternalCredential,
  type StoredExternalCredential,
} from "../_shared/meo-provider.ts";
import type { JsonObject } from "../_shared/types.ts";
import { type JobOutcome, nextRetryAt, respectRetryAfter } from "./app.ts";

type GridJob = {
  job_id: string;
  store_id: string;
  claim_token: string;
  stage: "submit" | "poll";
  recurring?: boolean;
  attempt_count: number;
  max_attempts: number;
  provider_task_id: string | null;
  payload: {
    keyword: string;
    latitude: number;
    longitude: number;
    target_place_id: string;
  };
};

type Settle = {
  p_state:
    | "provider_submitted"
    | "completed"
    | "failed"
    | "dead_letter"
    | "attention_required"
    | "retry_scheduled";
  p_error?: string;
  p_retry_at?: string;
  p_task_id?: string;
  p_position?: number | null;
  p_competitor_position?: number | null;
  p_organic_results?: number;
};

export function createGeoGridWorker(deps: {
  repository: {
    rpc<T = unknown>(name: string, params: JsonObject): Promise<T>;
  };
  credentialCipher: CredentialCipher;
  client: (
    credential: DataForSeoCredential,
  ) => Pick<DataForSeoClient, "submitMapsTask" | "mapsTask">;
  tariff: GridTariff | null | (() => GridTariff | null);
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const tariffParams = () => {
    const tariff = typeof deps.tariff === "function"
      ? deps.tariff()
      : deps.tariff;
    return {
      p_task_usd_micros: tariff?.usdMicros ?? null,
      p_tariff_reference: tariff?.reference ?? null,
    };
  };

  return {
    scheduleDue(limit: number) {
      return deps.repository.rpc<number>("internal_meo_geo_grid_schedule_due", {
        p_limit: limit,
        ...tariffParams(),
      });
    },

    claim(
      limit: number,
      workerId: string,
      leaseSeconds: number,
      includeSchedule = false,
    ) {
      return deps.repository.rpc<GridJob[]>(
        includeSchedule
          ? "internal_meo_geo_grid_claim_with_schedule"
          : "internal_meo_geo_grid_claim",
        {
          p_limit: limit,
          p_worker_id: workerId,
          p_lease_seconds: leaseSeconds,
        },
      );
    },

    async process(
      job: GridJob,
      canDispatch: () => boolean = () => true,
    ): Promise<JobOutcome> {
      const claim = { p_job_id: job.job_id, p_claim_token: job.claim_token };
      const recurringSubmit = job.stage === "submit" && job.recurring === true;
      const settle = (data: Settle) =>
        deps.repository.rpc<string>("internal_meo_geo_grid_settle", {
          ...claim,
          ...data,
        });
      const retry = async (code: string, retryAt: string | null) => {
        if (!retryAt) {
          await settle({ p_state: "dead_letter", p_error: code });
          return "deadLettered" as const;
        }
        const state = await settle({
          p_state: "retry_scheduled",
          p_error: code,
          p_retry_at: retryAt,
        });
        return state === "dead_letter"
          ? "deadLettered" as const
          : "retried" as const;
      };
      const prepared = await deps.repository.rpc<{
        connection?: StoredExternalCredential;
        competitorPlaceId?: string | null;
        reason?: string;
        retryAt?: string;
        recurring?: boolean;
      }>(
        recurringSubmit
          ? "internal_meo_geo_grid_recurring_prepare"
          : "internal_meo_geo_grid_prepare",
        { ...claim, ...tariffParams() },
      );
      if (!prepared.connection) {
        if (prepared.retryAt) {
          return await retry("GRID_COOLDOWN_ACTIVE", prepared.retryAt);
        }
        const ambiguous = prepared.reason === "GRID_SUBMISSION_UNKNOWN";
        await settle({
          p_state: ambiguous ? "attention_required" : "failed",
          p_error: prepared.reason ?? "GRID_EXECUTION_DISABLED",
        });
        return ambiguous ? "attentionRequired" : "failed";
      }

      let client: ReturnType<typeof deps.client>;
      try {
        client = deps.client(
          await decryptExternalCredential<DataForSeoCredential>(
            deps.credentialCipher,
            job.store_id,
            prepared.connection,
          ),
        );
      } catch {
        await settle({ p_state: "failed", p_error: "GRID_CONNECTION_INVALID" });
        return "failed";
      }
      if (recurringSubmit) {
        if (prepared.recurring !== true) {
          await settle({
            p_state: "failed",
            p_error: "GRID_DISPATCH_NOT_AUTHORIZED",
          });
          return "failed";
        }
        if (!canDispatch()) throw new Error("WORKER_DEADLINE");
        const authorization = await deps.repository.rpc<{
          allowed?: boolean;
          reason?: string;
          validUntil?: string;
        }>("internal_meo_geo_grid_recurring_authorize_dispatch", {
          ...claim,
          ...tariffParams(),
        });
        if (authorization?.allowed !== true) {
          const ambiguous = authorization?.reason === "GRID_SUBMISSION_UNKNOWN";
          await settle({
            p_state: ambiguous ? "attention_required" : "failed",
            p_error: authorization?.reason ?? "GRID_DISPATCH_NOT_AUTHORIZED",
          });
          return ambiguous ? "attentionRequired" : "failed";
        }
        const validUntil = Date.parse(authorization.validUntil ?? "");
        if (!(validUntil > now())) {
          await settle({
            p_state: "failed",
            p_error: "GRID_DISPATCH_AUTHORIZATION_EXPIRED",
          });
          return "failed";
        }
      }

      // A permit may already have been recorded while the RPC was in flight.
      // Keep it and the claim intact if the deadline elapsed before dispatch.
      if (!canDispatch()) throw new Error("WORKER_DEADLINE");
      let evidence: Settle | null;
      try {
        if (job.stage === "submit") {
          const { keyword, latitude, longitude } = job.payload;
          const { taskId } = await client.submitMapsTask({
            keyword,
            latitude,
            longitude,
            zoom: GRID_ZOOM,
            tag: job.job_id,
          });
          if (!/^[A-Za-z0-9_-]{1,200}$/.test(taskId)) {
            throw new Error("GRID_SUBMISSION_UNKNOWN");
          }
          evidence = { p_state: "provider_submitted", p_task_id: taskId };
        } else {
          if (!job.provider_task_id) throw new Error("GRID_TASK_MISSING");
          const polled = await client.mapsTask(job.provider_task_id, {
            organicOnly: true,
          });
          const organic = polled.results;
          const position = organic.find((item) =>
            item.placeId === job.payload.target_place_id
          )?.position ?? null;
          const competitorPosition = prepared.competitorPlaceId
            ? organic.find((item) =>
              item.placeId === prepared.competitorPlaceId
            )?.position ?? null
            : null;
          evidence = polled.ready
            ? {
              p_state: "completed",
              p_position: position,
              p_competitor_position: competitorPosition,
              p_organic_results: organic.length,
            }
            : null;
        }
      } catch (error) {
        const failure = error as {
          httpStatus?: number;
          retryAfter?: string;
          message?: string;
        } | null;
        const status = failure?.httpStatus;
        const time = now();
        const backoff = nextRetryAt(job.attempt_count, job.max_attempts, time);
        if (status === 429) {
          const retryAfter = respectRetryAfter(
            backoff ?? new Date(time + 30_000).toISOString(),
            typeof failure?.retryAfter === "string" ? failure.retryAfter : null,
            time,
          );
          if (job.stage === "submit") {
            // Throttling alone does not establish whether the paid POST was accepted.
            await settle({
              p_state: "attention_required",
              p_error: "GRID_SUBMISSION_THROTTLED_UNKNOWN",
              p_retry_at: retryAfter,
            });
            return "attentionRequired";
          }
          return await retry("GRID_PROVIDER_THROTTLED", retryAfter);
        }
        if (job.stage === "submit") {
          await settle({
            p_state: "attention_required",
            p_error: "GRID_SUBMISSION_UNKNOWN",
          });
          return "attentionRequired";
        }
        if (!status || status === 408 || status >= 500) {
          return await retry("GRID_POLL_FAILED", backoff);
        }
        await settle({ p_state: "failed", p_error: "GRID_POLL_FAILED" });
        return "failed";
      }

      if (!evidence) {
        return await retry(
          "GRID_RESULT_PENDING",
          nextRetryAt(job.attempt_count, job.max_attempts, now(), true),
        );
      }
      // If persisting a paid task fails, the lease expires with a submit marker.
      // No automatic resubmission may follow an unknown outcome.
      if (evidence.p_state === "completed") {
        await deps.repository.rpc("internal_meo_geo_grid_complete", {
          ...claim,
          p_position: evidence.p_position,
          p_competitor_position: evidence.p_competitor_position,
          p_organic_results: evidence.p_organic_results,
        });
        return "completed";
      }
      await settle(evidence);
      return "submitted";
    },
  };
}
