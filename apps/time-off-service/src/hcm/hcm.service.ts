import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import {
  HcmBalance,
  HcmDeductRequest,
  HcmDeductResponse,
  HcmReverseRequest,
  HcmBatchPayload,
} from './hcm.types';

/**
 * HcmService wraps all communication with the external HCM system.
 *
 * Design decisions:
 * - Idempotency: every deduct/reverse call includes a transactionId so HCM can
 *   safely handle retries without double-counting.
 * - Retry: up to HCM_MAX_RETRIES attempts on 5xx / network errors with
 *   exponential backoff.
 * - Timeout: rejects after HCM_TIMEOUT_MS to enable graceful degradation.
 */
@Injectable()
export class HcmService {
  private readonly logger = new Logger(HcmService.name);
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {
    this.baseUrl = this.config.get<string>('HCM_BASE_URL', 'http://localhost:3001');
    this.maxRetries = this.config.get<number>('HCM_MAX_RETRIES', 3);
    this.timeoutMs = this.config.get<number>('HCM_TIMEOUT_MS', 5000);
  }

  /**
   * Fetch real-time balance for a single employee/location/leaveType combination.
   * Returns null if HCM is unavailable (caller decides fallback strategy).
   */
  async getBalance(
    employeeId: string,
    locationId: string,
    leaveType: string,
  ): Promise<HcmBalance | null> {
    try {
      const response = await this.withRetry(() =>
        firstValueFrom(
          this.http.get<HcmBalance>(`${this.baseUrl}/hcm/balances`, {
            params: { employeeId, locationId, leaveType },
            timeout: this.timeoutMs,
          }),
        ),
      );
      return response.data;
    } catch (err) {
      this.logger.warn(
        `HCM getBalance unavailable for ${employeeId}/${locationId}/${leaveType}: ${err.message}`,
      );
      return null;
    }
  }

  /**
   * Deduct days from HCM balance.
   * Returns a typed response including success flag and remaining balance.
   * Throws HttpException if HCM returns a business error (4xx).
   */
  async deductBalance(req: HcmDeductRequest): Promise<HcmDeductResponse> {
    const response = await this.withRetry(() =>
      firstValueFrom(
        this.http.post<HcmDeductResponse>(`${this.baseUrl}/hcm/balances/deduct`, req, {
          timeout: this.timeoutMs,
        }),
      ),
    );
    return response.data;
  }

  /**
   * Reverse a previous deduction (on cancel or reject of APPROVED request).
   */
  async reverseDeduction(req: HcmReverseRequest): Promise<void> {
    await this.withRetry(() =>
      firstValueFrom(
        this.http.post(`${this.baseUrl}/hcm/balances/reverse`, req, {
          timeout: this.timeoutMs,
        }),
      ),
    );
  }

  /**
   * Ingest a full batch payload from HCM into our local service for processing.
   * Used by the batch-sync endpoint.
   */
  async triggerBatchFetch(): Promise<HcmBatchPayload | null> {
    try {
      const response = await firstValueFrom(
        this.http.get<HcmBatchPayload>(`${this.baseUrl}/hcm/batch`, {
          timeout: this.timeoutMs,
        }),
      );
      return response.data;
    } catch (err) {
      this.logger.error(`HCM batch fetch failed: ${err.message}`);
      return null;
    }
  }

  /**
   * Retry wrapper with exponential backoff.
   * Retries only on transient (5xx / ECONNREFUSED / timeout) errors.
   */
  private async withRetry<T>(fn: () => Promise<T>, attempt = 1): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const status = err?.response?.status;
      const isTransient =
        !status || status >= 500 || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT';

      if (isTransient && attempt <= this.maxRetries) {
        const delay = Math.pow(2, attempt - 1) * 200; // 200ms, 400ms, 800ms
        this.logger.warn(`HCM transient error, retry ${attempt}/${this.maxRetries} in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
        return this.withRetry(fn, attempt + 1);
      }

      // Business errors (4xx) bubble up immediately
      if (status >= 400 && status < 500) {
        const body = err.response?.data;
        throw new HttpException(
          {
            message: body?.message || 'HCM rejected the request',
            hcmCode: body?.code,
          },
          status,
        );
      }

      throw err;
    }
  }
}
