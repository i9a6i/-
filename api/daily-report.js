// جرد اليوم الكامل إلى تيليجرام — يشغّله Vercel Cron كل يوم 00:30 بتوقيت الرياض (21:30 UTC)
// ويرسل تقرير اليوم الذي انتهى للتو.
//
// GET /api/daily-report                 من Vercel Cron (ترويسة Authorization: Bearer CRON_SECRET)
// GET /api/daily-report?day=YYYY-MM-DD  يدوياً مع الترويسة x-pos-key (للتجربة أو لإعادة إرسال يوم)

const crypto = require('crypto');
const L = require('./_lib');

const PAY = { cash: 'كاش', card: 'شبكة', split: 'كاش + شبكة' };

function same(a, b) {
  return !!a && !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// اليوم السابق بتوقيت الرياض
function yesterday() {
  const d = new Date(Date.now() - 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function report(day, list, stock) {
  const ok = list.filter((o) => !o.void);
  const voids = list.filter((o) => o.void);
  const s = L.dayStats(list);
  const disc = ok.reduce((t, o) => t + Number(o.disc || 0), 0);
  const lines = [`🧾 جرد يوم ${day}`, ''];
  if (!list.length) return lines.concat(['لا توجد طلبات مسجلة في السحابة لهذا اليوم.']).join('\n');

  lines.push('💰 المبيعات',
    `عدد الطلبات: ${s.n}`,
    `الإجمالي: ${L.fmt(s.total)} ر.س`,
    `💵 كاش: ${L.fmt(s.cash)} ر.س`,
    `💳 شبكة: ${L.fmt(s.card)} ر.س`,
    `متوسط الطلب: ${L.fmt(s.avg)} ر.س`);
  if (disc) lines.push(`الخصومات: ${L.fmt(disc)} ر.س`);
  if (voids.length) lines.push(`❌ ملغاة: ${voids.length} (${L.fmt(voids.reduce((t, o) => t + Number(o.total || 0), 0))} ر.س)`);

  const ts = ok.map((o) => o.ts).filter(Boolean).sort((a, b) => a - b);
  if (ts.length) {
    const hours = {};
    for (const t of ts) { const h = L.clock(t).slice(0, 2); hours[h] = (hours[h] || 0) + 1; }
    const peak = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
    lines.push('', '⏰ الوقت', `أول طلب: ${L.clock(ts[0])} — آخر طلب: ${L.clock(ts[ts.length - 1])}`, `أكثر ساعة: ${peak[0]}:00 (${peak[1]} طلب)`);
  }

  const qty = {}, amt = {};
  for (const o of ok) for (const l of o.items || []) {
    qty[l.name] = (qty[l.name] || 0) + Number(l.qty || 0);
    amt[l.name] = (amt[l.name] || 0) + Number(l.qty || 0) * Number(l.price || 0);
  }
  // ربح الأصناف اللي انحفظ سعر شرائها على سطر الطلب
  let profit = 0, costed = 0;
  for (const o of ok) for (const l of o.items || []) {
    if (l.cost === undefined || l.cost === null) continue;
    profit += Number(l.qty || 0) * (Number(l.price || 0) - Number(l.cost)); costed += Number(l.qty || 0);
  }
  const sold = Object.entries(qty).sort((a, b) => b[1] - a[1]);
  if (sold.length) {
    lines.push('', `📦 الأصناف المباعة (${sold.reduce((t, [, q]) => t + q, 0)} قطعة)`);
    for (const [n, q] of sold) lines.push(`• ${n}: ${q} — ${L.fmt(amt[n])} ر.س`);
  }

  if (costed) lines.push('', `💹 ربح الحلا: ${L.fmt(profit)} ر.س (${costed} قطعة لها سعر شراء)`);

  const st = Object.values(stock || {});
  if (st.length) {
    lines.push('', '🍰 المتبقي من الحلا');
    for (const x of st.sort((a, b) => a.n - b.n)) lines.push(`• ${x.name}: ${x.n <= 0 ? 'نفذ ⚠️' : x.n}`);
  }

  const payCount = {};
  for (const o of ok) payCount[o.pay] = (payCount[o.pay] || 0) + 1;
  lines.push('', '🧮 طرق الدفع: ' + Object.entries(payCount).map(([p, n]) => `${PAY[p] || p} ${n}`).join(' | '));
  return lines.join('\n');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const fromCron = same(bearer, process.env.CRON_SECRET || '');
  if (!fromCron && !L.guard(req, res)) return;               // guard يرد بالخطأ بنفسه
  if (!process.env.KV_REST_API_URL && !process.env.UPSTASH_REDIS_REST_URL) return res.status(503).json({ error: 'storage_not_configured' });
  if (!L.TG_TOKEN) return res.status(503).json({ error: 'telegram_not_configured' });

  const day = fromCron ? yesterday() : String((req.query && req.query.day) || yesterday());
  if (!L.DAY_RE.test(day)) return res.status(400).json({ error: 'bad_day' });
  try {
    const [stockRaw] = await L.redis([['GET', 'stock']]);
    const text = report(day, await L.dayOrders(day), stockRaw ? JSON.parse(stockRaw) : {});
    const sent = await L.tgSend(text);
    return sent ? res.status(200).json({ sent: true, day }) : res.status(409).json({ error: 'not_linked' });
  } catch (err) {
    console.error(err);
    return res.status(502).json({ error: 'report_error' });
  }
};

module.exports.report = report;
