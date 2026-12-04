import { describe, expect, it } from 'vitest';
import { collectionResultText } from '../src/lib/collection/format';

describe('résultat du chargement de la collection', () => {
  it('accorde et ajoute le total et les entrées ignorées', () => {
    expect(collectionResultText({ saved: 1, cards: 1, rejected: 0, total: null })).toBe('1 exemplaire enregistré (page 1).');
    expect(collectionResultText({ saved: 50, cards: 48, rejected: 2, total: 812 })).toBe(
      '50 exemplaires enregistrés (page 1) sur 812 au total, 2 ignorés.',
    );
  });
});
