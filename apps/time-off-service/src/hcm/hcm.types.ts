export interface HcmBalance {
  employeeId: string;
  locationId: string;
  leaveType: string;
  totalDays: number;
  usedDays: number;
}

export interface HcmDeductRequest {
  employeeId: string;
  locationId: string;
  leaveType: string;
  days: number;
  transactionId: string; // idempotency key
}

export interface HcmReverseRequest {
  employeeId: string;
  locationId: string;
  leaveType: string;
  days: number;
  transactionId: string;
}

export interface HcmApiError {
  code: string;
  message: string;
}

export interface HcmDeductResponse {
  success: boolean;
  remainingBalance: number;
  error?: HcmApiError;
}

export interface HcmBatchPayload {
  balances: HcmBalance[];
}
