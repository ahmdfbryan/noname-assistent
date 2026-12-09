const crypto = require('crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  RESTJSONErrorCodes,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { loadConfig, isId, rupiah, num, color, fill, groupOf, channelOf } = require('./config');
const { state, save, isProductOpen, stockOf, stockUnit } = require('./state');
const UI = require('../ui');
const V = require('./views');
const I = require('./instant');
const W = require('./waroengkuy');

/**
 * 💰 PRICE LIST — daftar harga semua produk di satu channel (Components V2, ter-update otomatis).
 * - Harga TIDAK ditulis manual: semuanya dihitung dari data toko yang sama dengan panel & ticket
 *   (rate Robux dari /store harga atau Control Center, harga paket Canva / Boost, fee Rekber, harga Premium App).
 * - 1 pesan header + 1 pesan per produk (batas teks Components V2 aman, edit cepat).
 * - Jumlah Robux yang ditampilkan: store.json → products[].priceList.amounts, kalau kosong → products[].presets,
 *   kalau kosong → daftar standar (100 … 10.000) yang dipotong sesuai batas minimal / maksimal produk.
 */
const KEY = 'priceList';
const DEFAULT_AMOUNTS = [100, 200, 300, 400, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000];
const MAX_ROWS = 18;
const V2F = MessageFlags.IsComponentsV2;

const text = (c) => new TextDisplayBuilder().setContent(String(c || '​').slice(0, 4000));
const line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const code = (rows) => '```\n' + rows.join('\n') + '\n```';
const SUPPORTED = new Set(['robux', 'gamepass', 'gift', 'canva', 'boost', 'rekber', 'instant']);

/** Produk yang tampil di price list (urutan sama dengan store.json). */
const listedProducts = (cfg) => (cfg?.products || []).filter((p) => SUPPORTED.has(p.type));

const badge = (open) => (open ? '`🟢 BUKA`' : '`🔴 TUTUP`');
const storeLabel = (cfg, guild) => cfg?.storeName || guild?.name || 'Store';

/** Jumlah Robux yang ditampilkan di tabel harga. */
function amountsFor(p, min, max, step) {
  const own = (p.priceList?.amounts || p.presets || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const base = own.length ? own : DEFAULT_AMOUNTS;
  const set = new Set(base);
  set.add(min); // batas bawah selalu ikut
  if (!own.length && max <= 10000) set.add(max); // batas atas ikut kalau masuk akal (Robux Visend: 5.000)
  const list = [...set].filter((n) => n >= min && n <= max && n % step === 0).sort((a, b) => a - b);
  if (list.length <= MAX_ROWS) return list;
  // Kebanyakan baris → ambil merata, batas bawah & atas tetap ikut.
  const picked = new Set([list[0], list.at(-1)]);
  for (let i = 1; i < MAX_ROWS - 1; i += 1) picked.add(list[Math.round((i * (list.length - 1)) / (MAX_ROWS - 1))]);
  return [...picked].sort((a, b) => a - b);
}

/** Tabel rata kiri-kanan di dalam code block. */
function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return code(rows.map((r) => r.map((c, i) => String(c).padStart(widths[i])).join('  ➜  ')));
}

const infoLines = (arr) => arr.filter(Boolean).join('\n');

// ───────────────────────── Isi per jenis produk ─────────────────────────
function robuxBlocks(cfg, p) {
  const rate = V.rateOf(cfg, p);
  const step = V.stepOf(p);
  const min = V.minAmountOf(p);
  const max = Number(p.maxAmount) || 5000;
  const rows = amountsFor(p, min, max, step).map((a) => [`${num(a)} Robux`, rupiah(a * rate)]);
  return [
    infoLines([
      `💱 **Rate:** \`${rupiah(rate)} / Robux\``,
      `📦 **Stock:** \`${num(stockOf(p))} ${stockUnit(p)}\``,
      `🧾 **Order:** \`${num(min)} – ${num(max)} Robux\`${step > 1 ? ` • kelipatan \`${num(step)}\`` : ''}`,
      `🏪 **Status:** ${badge(isProductOpen(p))}`,
    ]),
    rate ? `### 💰 Daftar Harga\n${table(rows)}\n-# Jumlah lain di antara ${num(min)} – ${num(max)} Robux juga bisa — harga = jumlah × ${rupiah(rate)}` : '⚠️ Rate belum diatur.',
  ];
}

function gamepassBlocks(cfg, p) {
  const rate = V.rateOf(cfg, p);
  const min = Number(p.minAmount) || 1;
  const max = Number(p.maxAmount) || 10000;
  const tax = Math.min(Math.max(Number(p.taxPercent ?? 30), 0), 99);
  const rows = amountsFor(p, min, max, 1).map((a) => {
    const before = V.gpBeforeTax(p, a);
    return [`${num(a)} Robux`, `GP ${num(before)}`, rupiah(before * rate)];
  });
  return [
    infoLines([
      `💱 **Rate:** \`${rupiah(rate)} / Robux\``,
      `🏛️ **Pajak Roblox:** \`${tax}%\``,
      `⏳ **Estimasi:** \`± ${num(p.pendingDays || 5)} hari\``,
      `🏪 **Status:** ${badge(isProductOpen(p))}`,
    ]),
    rate ? `### 💰 Daftar Harga\n${table(rows)}\n-# Kolom pertama = Robux yang kamu terima • GP = harga gamepass (Before Tax) • terakhir = total bayar` : '⚠️ Rate belum diatur.',
  ];
}

function giftBlocks(cfg, p) {
  const rate = V.rateOf(cfg, p);
  const min = Math.max(1, Number(p.minAmount) || 1);
  const max = Number(p.maxAmount) || 100000;
  const rows = amountsFor(p, min, max, 1).map((a) => [`${num(a)} Robux`, rupiah(a * rate)]);
  return [
    infoLines([`💱 **Rate:** \`${rupiah(rate)} / Robux\``, '🎁 **Pengiriman:** `Gift in-game`', `🏪 **Status:** ${badge(isProductOpen(p))}`]),
    rate ? `### 💰 Daftar Harga\n${table(rows)}\n-# Total harga = total Robux item × ${rupiah(rate)}` : '⚠️ Rate belum diatur.',
  ];
}

function canvaBlocks(cfg, p) {
  const t = V.planTable(p);
  return [
    infoLines([`🎟️ **Sisa Slot:** \`${num(stockOf(p))} ${stockUnit(p)}\``, '📧 **Aktivasi:** `Undangan via email`', `🏪 **Status:** ${badge(isProductOpen(p))}`]),
    t ? `### 🗓️ Pilihan Paket\n${t}` : '⚠️ Harga paket belum diatur.',
  ];
}

function boostBlocks(cfg, p) {
  const t = V.boostTable(p);
  const stock = V.boostStockLines(p);
  return [
    infoLines([`🏪 **Status:** ${badge(isProductOpen(p))}`]),
    t ? `### 🗓️ Pilihan Paket\n${t}\n-# 💡 ${p.priceNote || 'Harga per 1 boost'} • tanpa minimum order` : '⚠️ Harga paket belum diatur.',
    stock ? `### 📦 Stock\n${stock}` : null,
  ];
}

function rekberBlocks(cfg, p) {
  const tiers = (p.feeTiers || [])
    .map((x) => {
      const range = x.upTo == null ? 'Di atas itu' : `≤ ${rupiah(x.upTo)}`;
      const fee = x.percent != null ? `${x.percent}% dari nominal` : rupiah(x.fee);
      return `▸ ${range} — **${fee}**`;
    })
    .join('\n');
  return [
    infoLines([
      `💵 **Nominal Minimal:** \`${rupiah(p.minNominal || 0)}\``,
      `💸 **Fee Ditanggung:** \`${(p.feePaidBy || 'pembeli') === 'penjual' ? 'Penjual' : 'Pembeli'}\``,
      `🏪 **Status:** ${badge(isProductOpen(p))}`,
    ]),
    tiers ? `### 🤝 Biaya Rekber\n${tiers}` : '⚠️ Tabel fee belum diatur.',
  ];
}

function instantBlocks(cfg, p) {
  const ready = W.catalogUpdatedAt() > 0;
  const head = infoLines([
    `💱 **Harga:** \`mulai ${rupiah(I.summaryOf(p).min)}\``,
    '⚡ **Pengiriman:** `Otomatis`',
    `🏪 **Status:** ${badge(isProductOpen(p))}`,
  ]);
  if (!ready) return [head, '⏳ Katalog Premium App sedang dimuat — price list akan terisi otomatis sebentar lagi.'];
  const cats = [...I.groupCatalog(p, W.cachedProducts()).entries()]
    .map(([name, prods]) => {
      const list = [...prods.values()].map((x) => I.productSummary(p, x));
      const avail = list.filter((x) => x.available);
      return { name, total: list.length, ready: avail.length, min: avail.length ? Math.min(...avail.map((x) => x.min)) : null };
    })
    .sort((a, b) => b.ready - a.ready || a.name.localeCompare(b.name));
  const lines = [];
  let used = 0;
  for (const c of cats) {
    const l = c.ready
      ? `📂 **${c.name.slice(0, 40)}** — mulai \`${rupiah(c.min)}\` • \`${num(c.ready)}/${num(c.total)} ready\``
      : `📂 **${c.name.slice(0, 40)}** — \`habis\``;
    if (used + l.length > 2600) {
      lines.push(`-# … dan ${num(cats.length - lines.length)} kategori lain di panel Premium App`);
      break;
    }
    lines.push(l);
    used += l.length + 1;
  }
  return [head, lines.length ? `### 👑 Harga per Kategori\n${lines.join('\n')}\n-# Harga akhir per varian tampil saat memilih produk di panel` : '📭 Belum ada produk yang bisa dijual saat ini.'];
}

const BLOCKS = { robux: robuxBlocks, gamepass: gamepassBlocks, gift: giftBlocks, canva: canvaBlocks, boost: boostBlocks, rekber: rekberBlocks, instant: instantBlocks };

// ───────────────────────── Pesan ─────────────────────────
/** at = waktu "diperbarui" yang ditampilkan di footer (0 = placeholder untuk membandingkan isi). */
function buildCard(guild, cfg, p, at = Date.now()) {
  const box = UI.accent(new ContainerBuilder(), color(cfg, 'brand', 0x3498db));
  const tagline = fill(p.catalog?.tagline || '', { name: storeLabel(cfg, guild) }).split('\n')[0];
  const header = `## ${p.emoji || '🛒'} ${p.label}${tagline ? `\n${tagline}` : ''}`;
  const thumb = /^https?:\/\//i.test(String(p.catalog?.thumbnail || p.thumbnail || '')) ? String(p.catalog?.thumbnail || p.thumbnail) : null;
  if (thumb) box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(header)).setThumbnailAccessory(new ThumbnailBuilder().setURL(thumb)));
  else box.addTextDisplayComponents(text(header));
  for (const b of BLOCKS[p.type](cfg, p).filter(Boolean)) {
    box.addSeparatorComponents(line());
    box.addTextDisplayComponents(text(b));
  }
  box.addSeparatorComponents(line());
  box.addTextDisplayComponents(text(`-# 🔄 Harga ter-update otomatis${at ? ` • diperbarui <t:${Math.floor(at / 1000)}:R>` : ''}`));
  const url = V.panelUrlFor(guild, groupOf(p));
  if (url) box.addActionRowComponents(new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel('Order Sekarang').setEmoji('🛒')));
  return { components: [box], flags: V2F, allowedMentions: { parse: [] } };
}

function buildHeader(guild, cfg, at = Date.now()) {
  const products = listedProducts(cfg);
  const open = products.filter((p) => isProductOpen(p)).length;
  const name = storeLabel(cfg, guild);
  const box = UI.accent(new ContainerBuilder(), color(cfg, 'brand', 0x3498db));
  const icon = guild.iconURL({ extension: 'png', size: 256 });
  const head = `# 💰 Price List\n-# ${name} • Daftar Harga Resmi`;
  if (icon) box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text(head)).setThumbnailAccessory(new ThumbnailBuilder().setURL(icon)));
  else box.addTextDisplayComponents(text(head));
  box.addSeparatorComponents(line());
  box.addTextDisplayComponents(
    text(
      cfg?.priceList?.description ||
        `Semua **harga produk ${name}** ada di sini! 💎\nHarga **mengikuti rate & stock terbaru** — kamu selalu melihat harga yang sama dengan saat order.\n\nSiap order? Klik **🛒 Order Sekarang** di bawah produk yang kamu mau.`,
    ),
  );
  box.addSeparatorComponents(line());
  box.addTextDisplayComponents(text(infoLines([`🛍️ **Produk:** \`${num(products.length)} produk\``, `🏪 **Sedang Buka:** \`${num(open)} / ${num(products.length)}\``, at ? `🔄 **Diperbarui:** <t:${Math.floor(at / 1000)}:R>` : null])));
  return { components: [box], flags: V2F, allowedMentions: { parse: [] } };
}

const hashOf = (payload) => crypto.createHash('sha1').update(JSON.stringify(payload.components.map((c) => c.toJSON()))).digest('hex');

// ───────────────────────── Kirim & ter-update otomatis ─────────────────────────
/** Kirim price list baru (header + 1 pesan per produk) lalu hapus yang lama. */
async function postPriceList(channel, cfg = loadConfig()) {
  const guild = channel.guild;
  const old = state[KEY];
  const now = Date.now();
  const items = {};
  const hp = buildHeader(guild, cfg, 0);
  const header = await channel.send(buildHeader(guild, cfg, now));
  items.header = { hash: hashOf(hp), at: now };
  const cards = {};
  for (const p of listedProducts(cfg)) {
    const sent = await channel.send(buildCard(guild, cfg, p, now));
    cards[p.id] = sent.id;
    items[p.id] = { hash: hashOf(buildCard(guild, cfg, p, 0)), at: now };
  }
  state[KEY] = { channelId: channel.id, headerId: header.id, cards, items };
  save();
  if (old) {
    const oldCh = await guild.channels.fetch(old.channelId).catch(() => null);
    for (const id of [old.headerId, ...Object.values(old.cards || {})]) if (id) await oldCh?.messages.delete(id).catch(() => {});
  }
  return cards;
}

/** Perbarui pesan yang isinya berubah saja. Daftar produk berubah / pesan terhapus → kirim ulang semuanya. */
async function refreshPriceList(client) {
  const loc = state[KEY];
  if (!client || !loc) return;
  const channel = await client.channels.fetch(loc.channelId).catch(() => null);
  const cfg = loadConfig();
  if (!channel || !cfg) return;
  const guild = channel.guild;
  const products = listedProducts(cfg);
  if (products.map((p) => p.id).join(',') !== Object.keys(loc.cards || {}).join(',')) {
    console.log('[pricelist] daftar produk berubah → price list dikirim ulang.');
    await postPriceList(channel, cfg);
    return;
  }
  const items = loc.items || (loc.items = {});
  const jobs = [['header', loc.headerId, (at) => buildHeader(guild, cfg, at)], ...products.map((p) => [p.id, loc.cards[p.id], (at) => buildCard(guild, cfg, p, at)])];
  let changed = false;
  for (const [key, messageId, build] of jobs) {
    if (!messageId) continue;
    const hash = hashOf(build(0));
    if (items[key]?.hash === hash) continue; // isi sama → tidak perlu edit
    const at = Date.now();
    try {
      await channel.messages.edit(messageId, build(at));
      items[key] = { hash, at };
      changed = true;
    } catch (err) {
      if (err.code === RESTJSONErrorCodes.UnknownMessage) {
        console.log('[pricelist] pesan price list terhapus manual → dikirim ulang.');
        await postPriceList(channel, cfg);
        return;
      }
      console.warn(`[pricelist] gagal memperbarui ${key}:`, err.message);
    }
  }
  if (changed) save();
}

const defaultChannelId = (cfg) => (isId(channelOf(cfg, KEY)) ? channelOf(cfg, KEY) : null);

module.exports = { postPriceList, refreshPriceList, buildHeader, buildCard, listedProducts, amountsFor, defaultChannelId, KEY };
