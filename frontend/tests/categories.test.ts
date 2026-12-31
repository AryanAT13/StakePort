import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { CATEGORIES, categoryLabel } from '@/lib/categories';

test('the AI engine and the app know the same categories', () => {
  const python = readFileSync(new URL('../../ai-engine/oracle.py', import.meta.url), 'utf8');
  const members = python.split('class Category(')[1]!.split('\n\n\n')[0]!.match(/(?<== ")\w+(?=")/g);
  expect(members!.sort()).toEqual(Object.keys(CATEGORIES).sort());
});

test('unknown categories have no label', () => {
  expect(categoryLabel('ART')).toBe('Art');
  for (const bad of ['', null, undefined, 'toString', 'NEW']) expect(categoryLabel(bad)).toBe('');
});
