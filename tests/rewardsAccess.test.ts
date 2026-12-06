import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/admin/api/engine.ts';
import { explainRewardsError, REWARDS_RULES_MESSAGE } from '../src/admin/api/loyalty.ts';

/* The /admin/rewards "You don't have permission to do that" error: the owner was verified,
   but Firestore's published rules had no rewards section. The message must say so. */
describe('Rewards permission errors are explained, not generic', () => {
  it('a Firestore rules refusal (after the owner check passed) names the real cause', () => {
    const e = explainRewardsError(new ApiError(403, 'You don’t have permission to do that. Sign in again with the owner account.', undefined, 'rules-denied')) as ApiError;
    expect(e.status).toBe(403);
    expect(e.message).toBe(REWARDS_RULES_MESSAGE);
    expect(e.message).toContain('firestore.rules');
    expect(e.message).not.toContain('Sign in again');
  });
  it('a non-owner account keeps the "not authorised" answer (no access is granted)', () => {
    const notOwner = new ApiError(403, 'This account is not authorised to use the Eden Glow admin.', undefined, 'not-owner');
    expect(explainRewardsError(notOwner)).toBe(notOwner);
  });
  it('other errors pass through unchanged', () => {
    const expired = new ApiError(401, 'Your session has expired. Please sign in again.');
    expect(explainRewardsError(expired)).toBe(expired);
    const plain = new Error('x');
    expect(explainRewardsError(plain)).toBe(plain);
  });
});
