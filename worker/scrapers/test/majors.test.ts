import { describe, expect, it } from 'vitest';
import { majorRows, type Program } from '../src/majors.ts';

const program = (p: Partial<Program>): Program => ({
  title: '',
  link: null,
  types: [{ title: 'Major' }],
  colleges: [],
  availability: 'All',
  availabilityKey: 'all',
  ...p,
});

describe('majorRows', () => {
  it('keeps majors only, writing "and" for "&" and dropping college codes', () => {
    expect(
      majorRows([
        program({
          title: 'Criminology & Criminal Justice',
          link: 'https://ccjs.umd.edu/',
          colleges: [{ title: 'College of Behavioral & Social Sciences (BSOS)' }, { title: 'School of Public Policy (SPP)' }],
        }),
        program({ title: 'Actuarial Mathematics', types: [{ title: 'Minor' }] }),
      ]),
    ).toEqual([
      {
        major_id: 'CRIMINOLOGYANDCRIMINALJUSTICE',
        name: 'Criminology and Criminal Justice',
        college: 'College of Behavioral and Social Sciences; School of Public Policy',
        url: 'https://ccjs.umd.edu/',
      },
    ]);
  });

  it('notes majors offered at one location, and gives an empty college when none is listed', () => {
    const [shadyGrove, studio] = majorRows([
      program({
        title: 'Mechatronics Engineering',
        colleges: [{ title: 'A. James Clark School of Engineering (ENGR)' }],
        availability: 'Shady Grove',
        availabilityKey: 'shadyGrove',
      }),
      program({ title: 'Studio Art' }),
    ]);
    expect(shadyGrove.college).toBe('A. James Clark School of Engineering (Shady Grove location only)');
    expect(studio.college).toBe('');
  });
});
