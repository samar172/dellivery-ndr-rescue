export type ReasonCode =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'ADDRESS_ISSUE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED'
  | 'COD_NOT_READY';

export const SLOTS = ['morning', 'afternoon', 'evening'] as const;
export type Slot = (typeof SLOTS)[number];

export interface Address {
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
}

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: ReasonCode;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: Address;
  items: { sku: string; name: string; qty: number }[];
  status?: 'open' | 'closed';
}

export interface NdrPage {
  data: NdrEvent[];
  page: number;
  total: number;
  next_page: number | null;
}

export interface TmsShipment {
  awb: string;
  status: string;
  payment_mode: string;
  payment_link?: string | null;
  next_attempt: { date: string; slot: Slot } | null;
  address: Address;
  opted_out: boolean;
  timeline?: { at: string; event: string; detail: string }[];
}

export interface PincodeInfo {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

/** Every change we can make in the TMS. The payload is exactly the request body. */
export type WriteAction = 'reattempt' | 'address' | 'payment-mode' | 'rto' | 'opt-out';
