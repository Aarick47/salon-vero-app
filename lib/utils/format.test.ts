import { money } from './format';

describe('money', () => {
  it('formats XAF amounts with FCFA visible', () => {
    expect(money(1500)).toMatch(/^1[\s\u00a0\u202f]?500[\s\u00a0\u202f]FCFA$/);
    expect(money(25000)).toMatch(/^25[\s\u00a0\u202f]?000[\s\u00a0\u202f]FCFA$/);
  });

  it('keeps invalid amounts safe', () => {
    expect(money(Number.NaN)).toContain('FCFA');
    expect(money(Number.POSITIVE_INFINITY)).toContain('0');
  });
});
