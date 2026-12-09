import {
  TIERS,
  TIER_ORDER,
  WEDDING_PLANNER,
  tierIncludesWeddingPlanner,
  weddingPlannerIncludedLine,
  tierHasLiveSlideshow,
  liveSlideshowLine,
} from './pricingTiers';

describe('Wedding Planner price', () => {
  it('is R199 one-time in ZAR cents', () => {
    expect(WEDDING_PLANNER.amountCents).toBe(19900);
    expect(WEDDING_PLANNER.currency).toBe('ZAR');
  });
});

describe('Wedding Planner included with a tier', () => {
  it('is included only with the unlimited tier', () => {
    expect(TIER_ORDER.filter(tierIncludesWeddingPlanner)).toEqual(['unlimited']);
    expect(tierIncludesWeddingPlanner('nope')).toBe(false);
  });

  it('produces a feature line with the value from the constant, only for unlimited', () => {
    expect(weddingPlannerIncludedLine('unlimited')).toBe('Wedding Planner included (worth R199)');
    ['free', 'starter', 'growth'].forEach((k) => expect(weddingPlannerIncludedLine(k)).toBeNull());
  });

  it('does not change tier prices or caps', () => {
    expect(TIERS.unlimited.amountCents).toBe(99900);
    expect(TIERS.unlimited.guestCap).toBe(500);
    expect(TIERS.unlimited.photosPerGuest).toBe(50);
  });
});

describe('Live slideshow', () => {
  it('is included only with the unlimited tier', () => {
    expect(TIER_ORDER.filter(tierHasLiveSlideshow)).toEqual(['unlimited']);
    expect(tierHasLiveSlideshow('nope')).toBe(false);
    expect(tierHasLiveSlideshow(undefined)).toBe(false);
  });

  it('has a plain feature line for unlimited only, without overclaiming', () => {
    expect(liveSlideshowLine('unlimited')).toMatch(/live slideshow/i);
    expect(liveSlideshowLine('unlimited')).not.toMatch(/instant/i);
    ['free', 'starter', 'growth'].forEach((k) => expect(liveSlideshowLine(k)).toBeNull());
  });

  it('does not change prices or caps', () => {
    expect(TIER_ORDER.map((k) => [TIERS[k].amountCents, TIERS[k].guestCap, TIERS[k].photosPerGuest])).toEqual([
      [0, 5, 5],
      [17900, 25, 15],
      [39900, 50, 25],
      [99900, 500, 50],
    ]);
  });
});
