import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type WikiMasterDB } from '../src/lib/db';
import { recordSiteListing } from '../src/lib/market/sale';
import {
  cancelledListingId,
  isListingCancelledMessage,
  isListingCreation,
  isSiteListingMessage,
  listingIdFromResponse,
  PAGE_MESSAGE_SOURCE,
  marketRead,
  parseListingPayload,
} from '../src/lib/market/siteListing';

const ORIGIN = 'https://www.wiki-masters.com';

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

  it('retire l’exemplaire comme le bouton de l’extension', async () => {
    expect(await recordSiteListing(db, { copy_id: 'c1' })).toBe(true);
    expect(await db.copies.get('c1')).toBeUndefined();
    expect(await db.copies.get('c2')).toBeDefined();
    // Le même événement reçu deux fois ne change rien.
    expect(await recordSiteListing(db, { copy_id: 'c1' })).toBe(false);
    expect(await db.copies.count()).toBe(1);
  });

  it('ignore un exemplaire inconnu de l’extension', async () => {
    expect(await recordSiteListing(db, { copy_id: 'inconnu' })).toBe(false);
    expect(await db.copies.count()).toBe(2);
  });
});

describe('repérage des ventes annulées sur le site', () => {
  const ID = '7c12539b-e66e-42eb-bbb9-92dfa3123f78';

  it('reconnaît DELETE /api/marketplace/{uuid} sur le site', () => {
    expect(cancelledListingId('DELETE', `/api/marketplace/${ID}`, ORIGIN)).toBe(ID);
    expect(cancelledListingId('delete', `${ORIGIN}/api/marketplace/${ID}/`, ORIGIN)).toBe(ID);
    expect(cancelledListingId('DELETE', `/api/marketplace/${ID.toUpperCase()}`, ORIGIN)).toBe(ID);
  });

  it('ignore la même URL en GET (inspection d’enchère), qui reste une lecture du marché', () => {
    expect(cancelledListingId('GET', `/api/marketplace/${ID}`, ORIGIN)).toBeNull();
    expect(cancelledListingId(undefined, `/api/marketplace/${ID}`, ORIGIN)).toBeNull();
    expect(marketRead('GET', `/api/marketplace/${ID}`, ORIGIN)).toEqual({ inspect: true });
    expect(marketRead('DELETE', `/api/marketplace/${ID}`, ORIGIN)).toBeNull();
  });

  it('ignore les autres chemins et les autres origines', () => {
    expect(cancelledListingId('DELETE', '/api/marketplace', ORIGIN)).toBeNull();
    expect(cancelledListingId('DELETE', '/api/marketplace/mine', ORIGIN)).toBeNull();
    expect(cancelledListingId('DELETE', `/api/marketplace/cards/${ID}/price-history`, ORIGIN)).toBeNull();
    expect(cancelledListingId('DELETE', `/api/marketplace/${ID}/bid`, ORIGIN)).toBeNull();
    expect(cancelledListingId('DELETE', `/api/user-cards/${ID}`, ORIGIN)).toBeNull();
    expect(cancelledListingId('DELETE', `https://ailleurs.test/api/marketplace/${ID}`, ORIGIN)).toBeNull();
    expect(cancelledListingId('POST', `/api/marketplace/${ID}`, ORIGIN)).toBeNull();
  });

  it('valide le message de page', () => {
    expect(isListingCancelledMessage({ source: PAGE_MESSAGE_SOURCE, type: 'listing-cancelled', listing_id: ID })).toBe(true);
    expect(isListingCancelledMessage({ source: PAGE_MESSAGE_SOURCE, type: 'listing-cancelled', listing_id: '' })).toBe(false);
    expect(isListingCancelledMessage({ source: PAGE_MESSAGE_SOURCE, type: 'listing-cancelled' })).toBe(false);
    expect(isListingCancelledMessage({ source: 'autre', type: 'listing-cancelled', listing_id: ID })).toBe(false);
    expect(isListingCancelledMessage({ source: PAGE_MESSAGE_SOURCE, type: 'listing-created', listing_id: ID })).toBe(false);
    expect(isListingCancelledMessage(null)).toBe(false);
  });
});
