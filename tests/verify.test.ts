import { describe, expect, it } from 'vitest';
import { InvalidSignatureError, verifyStripeEvent } from '../src/stripe/verify.js';
import { TEST_SECRET, signHeader, subscriptionEvent } from './helpers/stripe.js';

const body = JSON.stringify(subscriptionEvent('customer.subscription.created'));

describe('verifyStripeEvent', () => {
  it('accepts a correctly signed body', () => {
    const event = verifyStripeEvent(Buffer.from(body), signHeader(body), TEST_SECRET);
    expect(event.type).toBe('customer.subscription.created');
  });

  it('rejects a tampered body', () => {
    const header = signHeader(body);
    const tampered = body.replace('active', 'canceled');
    expect(() => verifyStripeEvent(Buffer.from(tampered), header, TEST_SECRET)).toThrow(InvalidSignatureError);
  });

  it('rejects a timestamp 301 s old', () => {
    const old = Math.floor(Date.now() / 1000) - 301;
    expect(() => verifyStripeEvent(Buffer.from(body), signHeader(body, TEST_SECRET, old), TEST_SECRET)).toThrow(
      InvalidSignatureError,
    );
  });

  it('rejects a missing header', () => {
    expect(() => verifyStripeEvent(Buffer.from(body), undefined, TEST_SECRET)).toThrow(InvalidSignatureError);
  });
});
