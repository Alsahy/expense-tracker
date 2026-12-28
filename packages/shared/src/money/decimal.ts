import Decimal from 'decimal.js';

/**
 * One Decimal class for the whole app: 40 significant digits, half-up rounding.
 * Half-up here == PostgreSQL round(numeric) for positive values, so client-side
 * previews match what the database stores (see convertMinor).
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type DecimalValue = InstanceType<typeof D>;
export type DecimalInput = string | number | DecimalValue;

export const RATE_SCALE = 10; // exchange_rates.rate / transactions.fx_rate_to_base are numeric(20,10)
