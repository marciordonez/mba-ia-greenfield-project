import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 URL-safe characters', () => {
    expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('should not repeat', () => {
    const ids = new Set(Array.from({ length: 1000 }, generatePublicId));

    expect(ids.size).toBe(1000);
  });
});
