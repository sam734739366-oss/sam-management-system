'use strict';

/* =====================================================================
   V35 — SamReportTotals: the ONE totals box every report shares.

   The main process answers «what entered, what left and what remains» per
   unit — the item's own base unit (علبة، أمبول، غطاء…) and every packing
   the items use (كراتين، أكياس، the custom unit). This module paints that
   answer the same way in three places:
     · cardsHtml  — the screen, inside the report's .dr-totals grid
     · tableHtml  — the paper / PDF sheet
     · metaRows   — the Excel export's meta block
   Screen, paper and Excel can never disagree: they read one payload.
   ===================================================================== */
(function () {
  const { esc } = SamUI;

  function n(v) { return SamDB.n(v); }
  /* quantities may be fractional (pack balances) — four places at most */
  function qty(v) {
    const x = n(v);
    if (!Number.isFinite(x)) return '0';
    return Number.isInteger(x)
      ? SamDB.fmt(x)
      : x.toLocaleString('en-US', { maximumFractionDigits: 4 });
  }

  /* units first (base units), then the packings — each in its own row */
  function rows(st) {
    if (!st) return [];
    const out = (st.units || []).map((u) => ({
      key: `u:${u.unit}`, label: u.unit, pack: false,
      inQty: u.inQty, outQty: u.outQty, balance: u.balance, current: u.current
    }));
    (st.packs || []).forEach((p) => out.push({
      key: p.key, label: p.label, pack: true,
      inQty: p.inQty, outQty: p.outQty, balance: p.balance, current: p.current
    }));
    return out;
  }

  /* opts:
     · title        — the bold caption («الإجماليات — وارد · صادر · متبقي…»)
     · balanceOnly  — stock snapshot: hide وارد/صادر
     · balanceHead  — the balance column's header («المتبقي»، «رصيد 2026-…»)
     · showCurrent  — adds a «المتبقي الحالي» column (the daily report) */
  function heads(opts) {
    const o = opts || {};
    const h = ['الوحدة'];
    if (!o.balanceOnly && o.showInOut !== false) h.push('وارد', 'صادر');
    h.push(o.balanceHead || 'المتبقي');
    if (o.showCurrent) h.push('المتبقي الحالي');
    return h;
  }

  function cells(r, opts) {
    const o = opts || {};
    const td = [];
    td.push(`<td>${esc(r.label)}</td>`);
    if (!o.balanceOnly && o.showInOut !== false) {
      td.push(`<td class="num">${qty(r.inQty)}</td><td class="num">${qty(r.outQty)}</td>`);
    }
    td.push(`<td class="num"><b>${qty(o.balanceValue ? o.balanceValue(r) : r.balance)}</b></td>`);
    if (o.showCurrent) td.push(`<td class="num">${qty(r.current)}</td>`);
    return td.join('');
  }

  /* ---------------- the screen: one wide card inside .dr-totals ---------------- */
  function cardsHtml(st, opts) {
    const list = rows(st);
    if (!list.length) return '';
    const o = opts || {};
    const balOnly = st.balanceOnly === true || o.balanceOnly === true;
    const headOpts = Object.assign({}, o, { balanceOnly: balOnly });
    const head = heads(headOpts).map((h, i) => `<span class="h"${i === 0 ? ' style="text-align:start"' : ''}>${esc(h)}</span>`).join('');
    const body = list.map((r) => {
      const cls = r.pack ? ' pack' : '';
      return `<span${cls ? ` class="${cls.trim()}"` : ''}>${esc(r.label)}</span>`
        + (balOnly || o.showInOut === false ? ''
          : `<span class="num">${qty(r.inQty)}</span><span class="num">${qty(r.outQty)}</span>`)
        + `<span class="num"><b>${qty(r.balance)}</b></span>`
        + (o.showCurrent ? `<span class="num">${qty(r.current)}</span>` : '');
    }).join('');
    return `<div class="dr-tot unit dr-stot"><span class="lbl">${esc(o.title || 'الإجماليات — وارد · صادر · متبقي لكل وحدة')}</span>`
      + `<div class="dr-stot-grid">${head}${body}</div></div>`;
  }

  /* ---------------- the paper: a titled table under the report ---------------- */
  function tableHtml(st, opts) {
    const list = rows(st);
    if (!list.length) return '';
    const o = opts || {};
    const balOnly = st.balanceOnly === true || o.balanceOnly === true;
    const headOpts = Object.assign({}, o, { balanceOnly: balOnly });
    const thead = `<thead><tr>${heads(headOpts).map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>`;
    const body = list.map((r) => `<tr${r.pack ? ' class="pack"' : ''}>${cells(r, headOpts)}</tr>`).join('');
    return `<div class="dr-unit-summary" style="margin-top:4mm"><b>${esc(o.title || 'الإجماليات — وارد · صادر · متبقي لكل وحدة')}</b>`
      + `<table class="tbl" style="width:100%;table-layout:fixed;font-size:9pt">${thead}<tbody>${body}</tbody></table></div>`;
  }

  /* ---------------- Excel: meta rows, one line per figure ---------------- */
  function metaRows(st, opts) {
    const list = rows(st);
    if (!list.length) return [];
    const o = opts || {};
    const balOnly = st.balanceOnly === true || o.balanceOnly === true;
    const out = [];
    list.forEach((r) => {
      if (!balOnly && o.showInOut !== false) {
        out.push([`إجمالي وارد ${r.label}`, qty(r.inQty)]);
        out.push([`إجمالي صادر ${r.label}`, qty(r.outQty)]);
      }
      out.push([`إجمالي متبقي ${r.label}`, qty(r.balance)]);
      if (o.showCurrent) out.push([`إجمالي المتبقي الحالي ${r.label}`, qty(r.current)]);
    });
    return out;
  }

  window.SamReportTotals = { rows, qty, cardsHtml, tableHtml, metaRows };
})();
