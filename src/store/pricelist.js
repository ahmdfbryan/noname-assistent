const crypto = require('crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  RESTJSONErrorCodes,
  SectionBuilder,
  StringSelectMenuBuilder,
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
 * - Di channel hanya ada 1 pesan (ringkasan + tombol). Pembeli menjelajah produk lewat tombol ◀ ▶ / dropdown;
 *   setiap klik membuka halaman PRIBADI (ephemeral) yang dihitung ulang saat itu juga → selalu harga terbaru, tidak saling menimpa.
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

const NAV = 'store:plnav';
const SEL = 'store:plsel';

const findProduct = (cfg, id) => listedProducts(cfg).find((p) => p.id === id) || null;

/** Ringkasan satu baris per produk untuk pesan di channel. */
function overviewLine(cfg, p) {
  const open = isProductOpen(p) ? '🟢' : '🔴';
  const rate = ['robux', 'gamepass', 'gift'].includes(p.type) ? V.rateOf(cfg, p) : 0;
  return `${open} ${p.emoji || '🛒'} **${p.label}**${rate ? ` — \`${rupiah(rate)} / Robux\`` : ''}`;
}

function productSelect(cfg, currentId) {
  const options = listedProducts(cfg)
    .slice(0, 25)
    .map((p) => {
      const o = { label: String(p.label).slice(0, 100), value: p.id, default: p.id === currentId };
      if (p.emoji && !/^<a?:/.test(p.emoji)) o.emoji = p.emoji;
      return o;
    });
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(SEL).setPlaceholder('Lompat ke produk…').addOptions(options));
}

/** Pesan di channel: ringkasan semua produk + tombol buka. at = 0 → placeholder untuk membandingkan isi. */
function buildMain(guild, cfg, at = Date.now()) {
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
        `Semua **harga produk ${name}** ada di sini! 💎\nHarga **mengikuti rate & stock terbaru** — sama dengan saat order.\n\nKlik **📖 Lihat Price List** lalu geser dengan **◀ ▶** atau pilih produk lewat dropdown. Tampilannya hanya terlihat olehmu.`,
    ),
  );
  box.addSeparatorComponents(line());
  const lines = products.slice(0, 25).map((p) => overviewLine(cfg, p));
  box.addTextDisplayComponents(text(lines.length ? `### 🛍️ Produk Tersedia\n${lines.join('\n')}` : '📭 Belum ada produk.'));
  box.addSeparatorComponents(line());
  box.addTextDisplayComponents(text(`-# 🏪 Sedang buka ${num(open)}/${num(products.length)} • 🔄 Harga ter-update otomatis${at ? ` • <t:${Math.floor(at / 1000)}:R>` : ''}`));
  const components = [box];
  if (products.length) {
    components.push(
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`${NAV}:${products[0].id}~o`).setStyle(ButtonStyle.Primary).setLabel('Lihat Price List').setEmoji('📖')),
      productSelect(cfg),
    );
  }
  return { components, flags: V2F, allowedMentions: { parse: [] } };
}

/** Halaman pribadi 1 produk + navigasi ◀ 2/5 ▶ + dropdown. */
function buildPage(guild, cfg, id) {
  const list = listedProducts(cfg);
  const idx = Math.max(0, list.findIndex((p) => p.id === id));
  const p = list[idx];
  const page = buildCard(guild, cfg, p, Date.now());
  const prev = list[idx - 1];
  const next = list[idx + 1];
  const nav = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${NAV}:${(prev || p).id}~p`).setStyle(ButtonStyle.Secondary).setLabel('Prev').setEmoji('◀️').setDisabled(!prev),
    new ButtonBuilder().setCustomId(`${NAV}:${p.id}~pos`).setStyle(ButtonStyle.Secondary).setLabel(`${idx + 1} / ${list.length}`).setDisabled(true),
    new ButtonBuilder().setCustomId(`${NAV}:${(next || p).id}~n`).setStyle(ButtonStyle.Primary).setLabel('Next').setEmoji('▶️').setDisabled(!next),
  );
  return { ...page, components: [...page.components, nav, productSelect(cfg, p.id)] };
}

/** Klik tombol ◀ ▶ / 📖 (arg = "<idProduk>~x") atau pilih dropdown (arg = idProduk). */
async function onNav(interaction, arg) {
  const cfg = loadConfig();
  if (!cfg || !listedProducts(cfg).length) return interaction.reply({ content: '❌ Price list belum tersedia.', flags: MessageFlags.Ephemeral });
  const id = String(arg || '').split('~')[0];
  const first = listedProducts(cfg)[0].id;
  const payload = buildPage(interaction.guild, cfg, findProduct(cfg, id) ? id : first);
  // Dari pesan publik di channel → balasan pribadi baru; dari halaman pribadi → ganti isinya.
  if (interaction.message?.flags?.has(MessageFlags.Ephemeral)) return interaction.update(payload);
  return interaction.reply({ ...payload, flags: V2F | MessageFlags.Ephemeral });
}

const hashOf = (payload) => crypto.createHash('sha1').update(JSON.stringify(payload.components.map((c) => c.toJSON()))).digest('hex');

// ───────────────────────── Kirim & ter-update otomatis ─────────────────────────
/** Hapus pesan price list lama (format lama: header + 1 pesan/produk; format baru: 1 pesan). */
async function deleteOld(guild, old) {
  if (!old) return;
  const ch = await guild.channels.fetch(old.channelId).catch(() => null);
  for (const id of [old.messageId, old.headerId, ...Object.values(old.cards || {})]) if (id) await ch?.messages.delete(id).catch(() => {});
}

/** Kirim price list baru (1 pesan) lalu hapus yang lama. Return: jumlah produk. */
async function postPriceList(channel, cfg = loadConfig()) {
  const guild = channel.guild;
  const old = state[KEY];
  const now = Date.now();
  const msg = await channel.send(buildMain(guild, cfg, now));
  state[KEY] = { channelId: channel.id, messageId: msg.id, hash: hashOf(buildMain(guild, cfg, 0)), at: now };
  save();
  await deleteOld(guild, old);
  return listedProducts(cfg).length;
}

/** Perbarui pesan hanya kalau isinya berubah. Pesan terhapus / format lama → kirim ulang. */
async function refreshPriceList(client) {
  const loc = state[KEY];
  if (!client || !loc) return;
  const channel = await client.channels.fetch(loc.channelId).catch(() => null);
  const cfg = loadConfig();
  if (!channel || !cfg) return;
  if (!loc.messageId) {
    console.log('[pricelist] format lama terdeteksi → price list dikirim ulang (1 pesan).');
    await postPriceList(channel, cfg);
    return;
  }
  const hash = hashOf(buildMain(channel.guild, cfg, 0));
  if (loc.hash === hash) return; // isi sama → tidak perlu edit
  try {
    const at = Date.now();
    await channel.messages.edit(loc.messageId, buildMain(channel.guild, cfg, at));
    loc.hash = hash;
    loc.at = at;
    save();
  } catch (err) {
    if (err.code === RESTJSONErrorCodes.UnknownMessage) {
      console.log('[pricelist] pesan price list terhapus manual → dikirim ulang.');
      await postPriceList(channel, cfg);
      return;
    }
    console.warn('[pricelist] gagal memperbarui:', err.message);
  }
}

const defaultChannelId = (cfg) => (isId(channelOf(cfg, KEY)) ? channelOf(cfg, KEY) : null);

module.exports = { postPriceList, refreshPriceList, onNav, buildMain, buildPage, buildCard, listedProducts, amountsFor, defaultChannelId, KEY };
