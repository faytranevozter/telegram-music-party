import { validateConfigNumber } from './validation';

describe('validateConfigNumber', () => {
    it('accepts values inside the range', () => {
        expect(validateConfigNumber('5', 1, 10)).toBe('');
        expect(validateConfigNumber('10', 1, 10)).toBe('');
        expect(validateConfigNumber('1', 1, 10)).toBe('');
    });

    it('rejects values above the maximum', () => {
        expect(validateConfigNumber('11', 1, 10)).toContain(
            'less than or equal to 10',
        );
    });

    it('rejects values below the minimum and non-numbers', () => {
        expect(validateConfigNumber('0', 1, 10)).toContain(
            'greater than or equal to 1',
        );
        expect(validateConfigNumber('abc', 1, 10)).toContain('valid number');
    });

    it('has no upper bound when max is omitted', () => {
        expect(validateConfigNumber('999999', 1)).toBe('');
    });
});
