import type { Individual } from '../src/types.js';

export const SIMPLE: Individual[] = [
    { name: 'GF', sex: 'M', top_level: true, status: 1, yob: 1930 },
    { name: 'GM', sex: 'F', top_level: true, conditions: [{ name: 'Breast cancer', age: 50 }] },
    { name: 'Dad', sex: 'M', top_level: true },
    { name: 'Mum', sex: 'F', mother: 'GM', father: 'GF', conditions: [{ name: 'Breast cancer', age: 44 }] },
    { name: 'Kid', sex: 'F', mother: 'Mum', father: 'Dad', proband: true, age: 12 },
    { name: 'Bro', sex: 'M', mother: 'Mum', father: 'Dad', age: 9 },
];

/** Twins, consanguinity, adoption, serial marriage, single parent: the stress case. */
export const COMPLEX: Individual[] = [
    { name: 'Alain', sex: 'M', top_level: true, status: 1, display_name: 'Alain', conditions: [{ name: 'Colon cancer' }] },
    { name: 'Berthe', sex: 'F', top_level: true, status: 1, display_name: 'Berthe' },
    { name: 'C', sex: 'M', mother: 'Berthe', father: 'Alain', conditions: [{ name: 'Colon cancer' }] },
    { name: 'D', sex: 'F', mother: 'Berthe', father: 'Alain' },
    { name: 'E', sex: 'M', mother: 'Berthe', father: 'Alain', status: 1, display_name: 'Eric' },
    { name: 'Cw', sex: 'F', top_level: true },
    { name: 'Dh', sex: 'M', top_level: true },
    { name: 'G', sex: 'M', mother: 'Cw', father: 'C' },
    { name: 'H', sex: 'F', mother: 'Cw', father: 'C', conditions: [{ name: 'Breast cancer', age: 41 }] },
    { name: 'J', sex: 'F', mother: 'D', father: 'Dh' },
    { name: 'K', sex: 'M', mother: 'D', father: 'Dh', conditions: [{ name: 'Colon cancer', age: 38 }] },
    { name: 'L', sex: 'F', mother: 'H', father: 'K', mztwin: 'a', conditions: [{ name: 'Breast cancer', age: 35 }] },
    { name: 'N', sex: 'F', mother: 'H', father: 'K', mztwin: 'a' },
    { name: 'M', sex: 'M', mother: 'H', father: 'K', dztwin: 'b' },
    { name: 'O', sex: 'F', mother: 'H', father: 'K', dztwin: 'b' },
    { name: 'AD', sex: 'M', mother: 'H', father: 'K', noparents: true },
    { name: 'P1', sex: 'F', top_level: true },
    { name: 'R', sex: 'F', top_level: true },
    { name: 'Q', sex: 'F', mother: 'P1', father: 'E' },
    { name: 'S', sex: 'M', mother: 'R', father: 'E', conditions: [{ name: 'Colon cancer' }] },
    { name: 'T', sex: 'F', mother: 'R', father: 'E' },
    { name: 'AA', sex: 'M', mother: 'T' },
    { name: 'W', sex: 'M', top_level: true },
    { name: 'X', sex: 'F', mother: 'L', father: 'W', proband: true, display_name: 'Xaviere', age: 34, conditions: [{ name: 'Breast cancer', age: 33 }] },
    { name: 'Y', sex: 'M', mother: 'L', father: 'W' },
    { name: 'Xp', sex: 'M', top_level: true },
    { name: 'Z', sex: 'F', mother: 'X', father: 'Xp', age: 6 },
];
