import { describe, expect, it } from 'vitest';
import { buildInstagramOauthScopes } from '../initiate.js';

const BASE = 'instagram_business_basic,instagram_business_manage_messages';
const WITH_COMMENTS = `${BASE},instagram_business_manage_comments`;

describe('buildInstagramOauthScopes', () => {
  it('omite comentários quando a flag está ausente', () => {
    expect(buildInstagramOauthScopes(undefined)).toBe(BASE);
  });

  it('omite comentários para valores que não são exatamente true', () => {
    for (const flag of ['false', 'TRUE', '1', 'yes', '']) {
      expect(buildInstagramOauthScopes(flag)).toBe(BASE);
    }
  });

  it('inclui comentários somente quando a flag é true', () => {
    expect(buildInstagramOauthScopes('true')).toBe(WITH_COMMENTS);
  });
});
