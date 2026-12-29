import { describe, it, expect } from 'vitest';
import { calculate } from '../calculator';

describe('calculate', () => {
  it.each([
    ['2+3*4', '14'],
    ['(2 + 3) × 4', '20'],
    ['10/4', '2.5'],
    ['10-2-3', '5'],
    ['0.1+0.2', '0.3'],
    ['.5*2', '1'],
    ['-2^2', '-4'],
    ['2^3^2', '512'],
    ['2^-1', '0.5'],
    ['3*-2', '-6'],
    ['0*-2', '0'],
    ['200*10%', '20'],
    ['200+10%', '220'],
    ['200-10%', '180'],
    ['1/3', '0.333333333333'],
  ])('%s = %s', (input, expected) => expect(calculate(input)).toBe(expected));

  it.each(['', '2024', '-5', '10%', '7-zip', 'c++', '2+', '(2+3', '2 3', '2 3+1', '1.2.3+1', '1,5+1', '1/0', '0/0', '()', '+', '1+'.repeat(60) + '1'])(
    'ignores %j',
    (input) => expect(calculate(input)).toBeNull()
  );
});
