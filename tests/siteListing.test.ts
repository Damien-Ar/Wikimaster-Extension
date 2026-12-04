import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { recordSiteListing } from '../src/lib/market/sale';
import {
  isListingCreation,
  isSiteListingMessage,
  listingIdFromResponse,
  PAGE_MESSAGE_SOURCE,
  parseListingPayload,
} from '../src/lib/market/siteListing';

const ORIGIN = 'https://www.wiki-masters.com';
const NOW = Date.parse('2026-12-04T20:00:00Z');

describe('repérage des mises en vente du site', () => {
  it('ne retient que POST /api/marketplace sur le site', () => {
    expect(isListingCreation('POST', '/api/marketplace', ORIGIN)).toBe(true);
    expect(isListingCreation('post', `${ORIGIN}/api/marketplace/`, ORIGIN)).toBe(true);
    expect(isListingCreation('GET', '/api/marketplace', ORIGIN)).toBe(false);
    expect(isListingCreation('POST', '/api/marketplace/mine', ORIGIN)).toBe(false);
    expect(isListingCreation('POST', '/api/marketplace/0b8f3a52-6c1d-4f4e-9a57-2f0c1e7d9b10/bid', ORIGIN)).toBe(false);
    expect(isListingCreation('POST', 'https://ailleurs.test/api/marketplace', ORIGIN)).toBe(false);
  });

  it('lit le payload : card_id est l’id de l’exemplaire', () => {
    expect(parseListingPayload('{"card_id":"copy-1","base_amount":150,"duration_minutes":60}')).toEqual({
      copy_id: 'copy-1', amount: 150, duration_minutes: 60,
    });
    expect(parseListingPayload({ card_id: 'copy-1', base_amount: '20' })).toEqual({ copy_id: 'copy-1', amount: 20, duration_minutes: null });
    expect(parseListingPayload('pas du json')).toBeNull();
    expect(parseListingPayload({ base_amount: 10 })).toBeNull();
    expect(parseListingPayload({ card_id: 'x', base_amount: 0 })).toBeNull();
  });

  it('extrait l’id de vente quand la réponse en contient un', () => {
    expect(listingIdFromResponse({ auction: { id: 'A1' } })).toBe('A1');
    expect(listingIdFromResponse({ id: 'A2' })).toBe('A2');
    expect(listingIdFromResponse({ ok: true })).toBeNull();
  });

  it('valide les messages venant de la page', () => {
    const msg = { source: PAGE_MESSAGE_SOURCE, type: 'listing-created', copy_id: 'c', amount: 5, duration_minutes: 60, listing_id: null };
    expect(isSiteListingMessage(msg)).toBe(true);
    expect(isSiteListingMessage({ ...msg, source: 'autre' })).toBe(false);
    expect(isSiteListingMessage({ ...msg, copy_id: '' })).toBe(false);
  });
});

describe('vente faite sur le site', () => {
  let db: WikiMasterDB;

  beforeEach(async () => {
    db = createDb(`test-${crypto.randomUUID()}`);
    await db.open();
    await db.copies.bulkPut([
      { copy_id: 'c1', card_id: 'card-a', rarity: 'SR', shiny: true, starred: false, added_at: 0, tags: ['t1'] },
      { copy_id: 'c2', card_id: 'card-a', rarity: 'SR', shiny: false, starred: false, added_at: 0, tags: [] },
    ]);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('retire l’exemplaire et enregistre la vente comme le bouton de l’extension', async () => {
    expect(await recordSiteListing(db, { copy_id: 'c1', amount: 300, listing_id: 'A1' }, NOW)).toBe(true);
    expect(await db.copies.get('c1')).toBeUndefined();
    expect(await db.copies.get('c2')).toBeDefined();
    expect(await db.listings.get('A1')).toEqual({
      listing_id: 'A1', card_id: 'card-a', copy_id: 'c1', rarity: 'SR', shiny: true, starred: false, tags: ['t1'],
      price: 300, status: 'active', listed_at: NOW, closed_at: null,
    });
    // Le même événement reçu deux fois ne change rien.
    expect(await recordSiteListing(db, { copy_id: 'c1', amount: 300, listing_id: 'A1' }, NOW)).toBe(false);
    expect(await db.listings.count()).toBe(1);
  });

  it('ignore un exemplaire inconnu de l’extension', async () => {
    expect(await recordSiteListing(db, { copy_id: 'inconnu', amount: 10, listing_id: null }, NOW)).toBe(false);
    expect(await db.listings.count()).toBe(0);
  });
});
