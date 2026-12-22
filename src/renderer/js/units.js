/* =====================================================================
   SamUnits — وحدات الصنف: الكرتون والكيس والوحدة الخاصة
   =====================================================================
   The customer counts in PIECES — the piece is the only truth. The
   carton, the bag and the unit of its own are a way to READ the same
   quantity, never another quantity:

     · the quantity is the truth, the packs are its shape;
     · typing the quantity fills the packs (12 bags of 24 + 12 pieces);
     · typing the packs fills the quantity;
     · a pack that is not whole is written in PIECES («12 حبة من كيس»),
       never as a fraction that cannot be counted.

   So every screen works with the same two helpers:

     SamUnits.unitsOf(item)      → the units this item really uses
     SamUnits.split(item, key, pieces) → { count, part }
     SamUnits.join(item, key, count, part) → pieces
   ===================================================================== */

(function (global) {
  'use strict';
  if (global.SamUnits) return;

  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  /** the units of an item — only the ones the item really uses */
  function unitsOf(item) {
    const it = item || {};
    const out = [];
    if (num(it.pieces_per_carton) > 0) {
      out.push({ key: 'cartons', label: 'كرتون', short: 'كرتون', pieces: num(it.pieces_per_carton) });
    }
    if (num(it.pieces_per_bag) > 0) {
      out.push({ key: 'bags', label: 'كيس', short: 'كيس', pieces: num(it.pieces_per_bag) });
    }
    const label = (it.unit_label || '').trim();
    if (label && num(it.unit_pieces) > 0) {
      out.push({ key: 'unit', label, short: label, pieces: num(it.unit_pieces) });
    }
    return out;
  }

  /** how many pieces one unit of this kind holds */
  function piecesOf(item, key) {
    const it = item || {};
    if (key === 'cartons') return num(it.pieces_per_carton);
    if (key === 'bags') return num(it.pieces_per_bag);
    if (key === 'unit') return num(it.unit_pieces);
    return 0;
  }

  /**
   * The quantity split into the units of one kind:
   * 300 pieces of a bag of 24 → 12 bags and 12 pieces of an incomplete bag.
   */
  function split(item, key, pieces) {
    const per = piecesOf(item, key);
    const q = Math.max(0, Math.round(num(pieces)));
    if (!per) return { count: 0, part: 0 };
    const count = Math.floor(q / per);
    const part = q - count * per;
    return { count, part };
  }

  /** the units back into the quantity: 12 bags of 24 and 12 pieces → 300 */
  function join(item, key, count, part) {
    const per = piecesOf(item, key);
    return Math.max(0, num(count) * per + num(part));
  }

  /** the text of one unit of a line: «12 كيس + 12 حبة» (nothing if it is whole) */
  function describe(item, key, count, part) {
    const u = unitsOf(item).find((x) => x.key === key);
    if (!u) return '';
    const c = num(count);
    const p = num(part);
    if (!c && !p) return '';
    if (!p) return `${c} ${u.short}`;
    const base = String((item && item.base_unit) || 'حبة').trim();
    return `${c ? c + ' ' + u.short + ' + ' : ''}${p} ${base}`;
  }

  /** One quantity in every unit configured for the item, with its remainder. */
  function describeQuantity(item, pieces) {
    const raw = Math.round(num(pieces));
    if (!raw) return '';
    const sign = raw < 0 ? -1 : 1;
    const amount = Math.abs(raw);
    const base = String((item && item.base_unit) || 'حبة').trim();
    const format = (v) => Math.round(v).toLocaleString('en-US');
    const units = unitsOf(item);
    if (!units.length) return `${raw < 0 ? '-' : ''}${format(amount)} ${base}`;
    return units.map((u) => {
      const count = Math.floor(amount / u.pieces);
      const part = amount - count * u.pieces;
      const countText = count ? `${sign < 0 ? '-' : ''}${format(count)} ${u.short}` : '';
      const partText = part ? `${sign < 0 ? '-' : ''}${format(part)} ${base}` : '';
      return [countText, partText].filter(Boolean).join(' + ');
    }).filter(Boolean).join(' · ');
  }

  /** One quantity as a single mixed-unit chain, largest pack first:
   *  «3 كرتون + 5 كيس + 16 علبة» — the exact count and its base remainder. */
  function describeMixed(item, pieces) {
    const raw = Math.round(num(pieces));
    if (!raw) return '';
    const sign = raw < 0 ? -1 : 1;
    let amount = Math.abs(raw);
    const base = String((item && item.base_unit) || 'حبة').trim();
    const format = (v) => Math.round(v).toLocaleString('en-US');
    const units = unitsOf(item).slice().sort((a, b) => b.pieces - a.pieces);
    const parts = [];
    units.forEach((u) => {
      if (amount < u.pieces) return;
      const count = Math.floor(amount / u.pieces);
      amount -= count * u.pieces;
      parts.push(`${sign < 0 ? '-' : ''}${format(count)} ${u.short}`);
    });
    if (amount > 0 || !parts.length) parts.push(`${sign < 0 ? '-' : ''}${format(amount)} ${base}`);
    return parts.join(' + ');
  }

  /** One quantity read in ONE unit kind, with its base remainder and sign:
   *  describeOne(item, 'bags', 1066) → «44 كيس + 10 أمبول». */
  function describeOne(item, key, pieces) {
    const raw = Math.round(num(pieces));
    if (!raw) return '';
    const sign = raw < 0 ? '-' : '';
    const amount = Math.abs(raw);
    const base = String((item && item.base_unit) || 'حبة').trim() || 'حبة';
    const format = (v) => Math.round(v).toLocaleString('en-US');
    const u = unitsOf(item).find((x) => x.key === key);
    if (!u) return `${sign}${format(amount)} ${base}`;
    const count = Math.floor(amount / u.pieces);
    const part = amount - count * u.pieces;
    const parts = [
      count ? `${format(count)} ${u.short}` : '',
      part ? `${format(part)} ${base}` : ''
    ].filter(Boolean);
    return sign + parts.join(sign ? ' - ' : ' + ');
  }

  /** the whole line in one line of text: «12 كيس + 12 حبة» for every unit */
  function describeAll(item, line) {
    const l = line || {};
    const parts = unitsOf(item).map((u) => describe(item, u.key, l[u.key], l[u.key + '_part'])).filter(Boolean);
    return parts.join(' · ');
  }

  /** V17 — the packing of an item in words, for beside the item name:
   *  «كيس 150 علبة · كرتون 5500 غطاء». Empty when no packing is set. */
  function packLabel(item) {
    const it = item || {};
    const base = String(it.base_unit || 'حبة').trim() || 'حبة';
    const format = (v) => Math.round(num(v)).toLocaleString('en-US');
    const parts = [];
    if (num(it.pieces_per_bag) > 0) parts.push(`كيس ${format(it.pieces_per_bag)} ${base}`);
    if (num(it.pieces_per_carton) > 0) parts.push(`كرتون ${format(it.pieces_per_carton)} ${base}`);
    const label = String(it.unit_label || '').trim();
    if (label && num(it.unit_pieces) > 0) parts.push(`${label} ${format(it.unit_pieces)} ${base}`);
    return parts.join(' · ');
  }

  /** The same packing as a coloured badge (amber, different from the dark
   *  item name) — safe HTML, used beside the item name everywhere. */
  function packBadge(item, print) {
    const text = packLabel(item);
    if (!text) return '';
    const safe = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    return `<span class="sam-item-pack" style="display:inline-block;margin-inline-start:5px;color:${print ? '#b45309' : 'var(--c-pack, #b45309)'};font-weight:700;font-size:${print ? '8pt' : '.8em'};line-height:1.3;white-space:normal;direction:rtl;unicode-bidi:isolate">${safe}</span>`;
  }

  /** the fields of a line, ready for a form */
  function fieldsFor(item) {
    return unitsOf(item).map((u) => ({
      key: u.key,
      label: u.label,
      short: u.short,
      pieces: u.pieces,
      countKey: u.key,
      partKey: u.key + '_part'
    }));
  }

  global.SamUnits = { unitsOf, piecesOf, split, join, describe, describeAll, describeQuantity, describeMixed, describeOne, packLabel, packBadge, fieldsFor };
})(window);
