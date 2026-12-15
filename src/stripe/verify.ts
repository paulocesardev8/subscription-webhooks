import Stripe from 'stripe';

/** Stripe's default: reject signatures older than 5 minutes (limits replay of captured requests). */
export const SIGNATURE_TOLERANCE_SEC = 300;

export class InvalidSignatureError extends Error {
  constructor(reason: string) {
    super(`Invalid Stripe signature: ${reason}`);
    this.name = 'InvalidSignatureError';
  }
}

/**
 * Verifies the HMAC signature over the *raw* body and returns the parsed event.
 * The raw bytes matter: re-serialised JSON would not match the signature.
 */
export function verifyStripeEvent(rawBody: Buffer, signatureHeader: string | undefined, secret: string): Stripe.Event {
  if (!signatureHeader) throw new InvalidSignatureError('missing Stripe-Signature header');
  try {
    return Stripe.webhooks.constructEvent(rawBody, signatureHeader, secret, SIGNATURE_TOLERANCE_SEC);
  } catch (err) {
    throw new InvalidSignatureError(err instanceof Error ? err.message : String(err));
  }
}
