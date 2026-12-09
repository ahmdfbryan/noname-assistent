const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags, EmbedBuilder } = require('discord.js');
const { loadConfig, isId, rupiah, num, color, channelOf, GROUPS } = require('./config');
const REP = require('./reputation');
const { plain, CANVA, BOOST } = require('../emojis');
const { state, save, productStatsOf, kindOf, productState, isProductOpen, hasStock, stockOf, setStock, setStockBase, stockUnit, planStockOf, setPlanStock } = require('./state');
const V = require('./views');
const SP = require('./spender');
const H = require('./howto');
const C = require('./catalog');
const I = require('./instant');
const F = require('./forum');
const PL = require('./pricelist');
const ET = require('./external-testimony');
const { setProductsOpen, closeIfSoldOut, announce, refreshPanel, refreshLeaderboard, onDanaMasukCommand, migrateToV2, postCatalog } = require('./flow');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/** Pilihan produk untuk /store buka & tutup (dibaca dari store.json saat npm run deploy). */
function productChoices() {
  const products = (loadConfig()?.products || []).filter((p) => p.type !== 'soon').slice(0, 24);
  return [{ name: '🏪 Semua Produk', value: 'all' }, ...products.map((p) => ({ name: `${plain(p.emoji) || '•'} ${p.label}`.slice(0, 100), value: p.id }))];
}
/** Pilihan produk yang punya harga per Robux (Robux Visend, Robux Gamepass, ...). */
function rateChoices() {
  return (loadConfig()?.products || [])
    .filter((p) => p.type === 'robux' || p.type === 'gamepass' || p.type === 'gift')
    .slice(0, 25)
    .map((p) => ({ name: `${plain(p.emoji) || '•'} ${p.label}`.slice(0, 100), value: p.id }));
}
/** Pilihan produk yang memakai stock (Robux Visend, Canva Pro, ...). */
function stockChoices() {
  const out = [];
  for (const p of (loadConfig()?.products || []).filter(hasStock)) {
    // Server Boost: stock diatur per paket (1 Bulan / 3 Bulan).
    if (p.type === 'boost') for (const x of p.plans || []) out.push({ name: `${plain(p.emoji) || '•'} ${p.label} • ${x.label}`.slice(0, 100), value: `${p.id}:${x.id}` });
    else out.push({ name: `${plain(p.emoji) || '•'} ${p.label}`.slice(0, 100), value: p.id });
  }
  return out.slice(0, 25);
}
/** Hapus order dari data bot + semua jejaknya, dan koreksi statistik kalau order sudah sempat Completed. */
async function deleteOrder(guild, cfg, t) {
  const r = { id: t.id, status: t.status, price: Number(t.price) || 0, log: false, testi: false, archive: false, reversed: false, rating: false };
  t.deleted = true; // supaya listener hapus channel/thread tidak memproses ulang
  if (t.status === 'completed') {
    const kind = kindOf(t);
    if (kind === 'rekber') {
      state.stats.rekber = Math.max(0, state.stats.rekber - 1);
      state.stats.rekberVolume = Math.max(0, state.stats.rekberVolume - (Number(t.nominal) || 0));
    } else {
      const amount = kind === 'instant' ? 0 : Number(t.amount) || 0;
      state.stats.transactions = Math.max(0, state.stats.transactions - 1);
      state.stats.revenue = Math.max(0, state.stats.revenue - r.price);
      state.stats.robux = Math.max(0, state.stats.robux - amount);
      const sp = state.spenders[t.userId];
      if (sp) {
        sp.robux = Math.max(0, sp.robux - amount);
        sp.revenue = Math.max(0, sp.revenue - r.price);
        sp.orders = Math.max(0, sp.orders - 1);
        if (!sp.orders && !sp.revenue) delete state.spenders[t.userId];
      }
      const ps = productStatsOf(t.productId);
      ps.orders = Math.max(0, ps.orders - 1);
      ps.robux = Math.max(0, ps.robux - amount);
      ps.revenue = Math.max(0, ps.revenue - r.price);
    }
    r.reversed = true;
  }
  if (t.testimony) {
    state.stats.ratingSum = Math.max(0, state.stats.ratingSum - (Number(t.testimony.rating) || 0));
    state.stats.ratingCount = Math.max(0, state.stats.ratingCount - 1);
    r.rating = true;
  }
  const delMsg = async (channelId, messageId) => {
    if (!isId(channelId) || !messageId) return false;
    const ch = await guild.channels.fetch(channelId).catch(() => null);
    if (!ch?.messages) return false;
    return ch.messages.delete(messageId).then(() => true).catch(() => false);
  };
  r.log = await delMsg(cfg.channels?.log, t.logMessageId);
  r.testi = await delMsg(cfg.channels?.testimoni, t.testimonyMessageId);
  if (t.archived?.channelId) r.archive = await delMsg(t.archived.channelId, t.archived.messageId);
  for (const f of [t.logImageFile, t.adminProofFile, t.payProofFile, t.payProofBlurFile, t.testiImageFile, t.proofFile]) if (f) require('fs').rm(f, { force: true }, () => {});
  if (t.channelId) {
    const ch = await guild.channels.fetch(t.channelId).catch(() => null);
    if (ch) await ch.delete('Order dihapus admin').catch(() => {});
  }
  for (const k of Object.keys(state.tickets)) if (state.tickets[k] === t) delete state.tickets[k];
  save();
  if (r.reversed) await SP.applySpenderRoles(guild, t.userId, cfg).catch(() => {});
  refreshPanel();
  refreshLeaderboard();
  return r;
}

const stockProductOption = (o) => {
  o.setName('produk').setDescription('Produk yang diatur stock-nya (default: Robux Visend)');
  const choices = stockChoices();
  return choices.length ? o.addChoices(...choices) : o;
};
const productOption = (o) =>
  o.setName('produk').setDescription('Produk yang dibuka / ditutup').setRequired(true).addChoices(...productChoices());

/** Kirim pesan baru ke channel & ganti pesan lama (panel / leaderboard). */
async function placeTracked(interaction, key, channel, build) {
  const cfg = loadConfig();
  const old = state[key];
  const msg = await channel.send(build(interaction.guild, cfg));
  state[key] = { channelId: channel.id, messageId: msg.id };
  save();
  if (old && old.messageId !== msg.id) {
    const oldCh = await interaction.guild.channels.fetch(old.channelId).catch(() => null);
    await oldCh?.messages.delete(old.messageId).catch(() => {});
  }
  return msg;
}

async function resolveChannel(interaction, configKey) {
  const picked = interaction.options.getChannel('channel');
  if (picked) return picked;
  const id = channelOf(loadConfig(), configKey);
  return isId(id) ? interaction.guild.channels.fetch(id).catch(() => null) : interaction.channel;
}

const storeCommand = {
  data: new SlashCommandBuilder()
    .setName('store')
    .setDescription('Kelola toko (khusus Administrator)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addSubcommand((s) =>
      s
        .setName('panel')
        .setDescription('Kirim / pindahkan panel store / produk digital (otomatis ter-update)')
        .addStringOption((o) =>
          o
            .setName('jenis')
            .setDescription('Store utama (default), Produk Digital, atau Premium App')
            .addChoices({ name: 'Store Utama', value: 'main' }, { name: 'Produk Digital', value: 'digital' }, { name: 'Premium App', value: 'instant' }),
        )
        .addChannelOption((o) => o.setName('channel').setDescription('Default: channel panel di store.json').addChannelTypes(...TEXT)),
    )
    .addSubcommand((s) =>
      s
        .setName('leaderboard')
        .setDescription('Kirim / pindahkan Top 10 Spender Leaderboard (otomatis ter-update)')
        .addChannelOption((o) => o.setName('channel').setDescription('Default: channel leaderboard di store.json').addChannelTypes(...TEXT)),
    )
    .addSubcommand((s) =>
      s
        .setName('reputation')
        .setDescription('Kirim / pindahkan panel Reputasi Toko (rating, statistik, feedback terbaru)')
        .addChannelOption((o) => o.setName('channel').setDescription('Default: channels.reputation di store.json').addChannelTypes(...TEXT)),
    )
    .addSubcommand((s) =>
      s
        .setName('catalog')
        .setDescription('Kirim / pindahkan katalog store / produk digital (ter-update otomatis)')
        .addStringOption((o) =>
          o
            .setName('jenis')
            .setDescription('Store utama (default) atau Produk Digital')
            .addChoices({ name: 'Store Utama', value: 'main' }, { name: 'Produk Digital', value: 'digital' }),
        )
        .addChannelOption((o) => o.setName('channel').setDescription('Default: channel catalog di store.json').addChannelTypes(...TEXT)),
    )
    .addSubcommand((s) =>
      s
        .setName('how-to-order')
        .setDescription('Kirim / pindahkan panel How to Order (panduan cara order + dropdown produk)')
        .addChannelOption((o) => o.setName('channel').setDescription('Opsional: kirim panel How to Order lama (dropdown) ke channel ini').addChannelTypes(...TEXT)),
    )
    .addSubcommand((s) => s.setName('buka').setDescription('Buka produk (pembeli bisa order)').addStringOption(productOption))
    .addSubcommand((s) =>
      s
        .setName('tutup')
        .setDescription('Tutup produk (tombol produk dinonaktifkan)')
        .addStringOption(productOption)
        .addStringOption((o) => o.setName('alasan').setDescription('Alasan tutup (opsional, ditampilkan di pengumuman)').setMaxLength(200)),
    )
    .addSubcommand((s) =>
      s
        .setName('stok-set')
        .setDescription('Atur stock produk (Robux: jumlah Robux • Canva: slot • Server Boost: boost per paket)')
        .addIntegerOption((o) => o.setName('jumlah').setDescription('Jumlah stock (Robux / slot)').setRequired(true).setMinValue(0).setMaxValue(10_000_000))
        .addStringOption(stockProductOption),
    )
    .addSubcommand((s) =>
      s
        .setName('stok-tambah')
        .setDescription('Tambah / kurangi stock produk (pakai angka minus untuk mengurangi)')
        .addIntegerOption((o) => o.setName('jumlah').setDescription('Contoh: 1000 atau -500 (Canva: 5 atau -1)').setRequired(true))
        .addStringOption(stockProductOption),
    )
    .addSubcommand((s) =>
      s
        .setName('harga')
        .setDescription('Atur harga (rate) per 1 Robux')
        .addIntegerOption((o) => o.setName('rate').setDescription('Contoh: 145 (= Rp 145 / Robux)').setRequired(true).setMinValue(1).setMaxValue(100000))
        .addStringOption((o) => {
          o.setName('produk').setDescription('Produk yang diubah harganya (default: Robux Visend)');
          const choices = rateChoices();
          return choices.length ? o.addChoices(...choices) : o;
        }),
    )
    .addSubcommand((s) => s.setName('status').setDescription('Lihat ringkasan toko'))
    .addSubcommand((s) => s.setName('premium-forum').setDescription('Buat / sinkronkan katalog Premium App di forum channel (1 post per produk)'))
    .addSubcommand((s) => s.setName('premium-app').setDescription('Status Premium App: koneksi API Waroeng, saldo, pesanan bermasalah'))
    .addSubcommand((s) =>
      s
        .setName('pricelist')
        .setDescription('Kirim / sinkronkan Price List semua produk (harga otomatis mengikuti rate)')
        .addChannelOption((o) => o.setName('channel').setDescription('Channel tujuan (default: channel Price List)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),
    )
    .addSubcommand((s) =>
      s
        .setName('testimoni-luar')
        .setDescription('Tambah testimoni pembeli dari luar Discord (TikTok, WhatsApp, dll)')
        .addStringOption((o) => o.setName('platform').setDescription('Asal testimoni').setRequired(true).addChoices(...ET.platformChoices()))
        .addIntegerOption((o) => o.setName('rating').setDescription('Rating bintang 1-5').setRequired(true).setMinValue(1).setMaxValue(5)),
    )
    .addSubcommand((s) => s.setName('sinkron-role').setDescription('Pasang ulang role Buyer & tier spender ke semua pembeli'))
    .addSubcommand((s) => s.setName('perbarui-tampilan').setDescription('Ubah history order & testimoni lama ke tampilan baru (Components V2)'))
    .addSubcommand((s) =>
      s
        .setName('hapus-order')
        .setDescription('Hapus order (mis. order tes) dari data bot: history, testimoni, arsip & statistiknya')
        .addStringOption((o) => o.setName('id').setDescription('ID order, contoh: RB-0001').setRequired(true))
        .addBooleanOption((o) => o.setName('yakin').setDescription('True = benar-benar hapus (tidak bisa dibatalkan)').setRequired(true)),
    ),

  async execute(interaction) {
    if (interaction.options.getSubcommand() === 'testimoni-luar') return ET.showModal(interaction); // modal harus dibuka sebelum deferReply
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const cfg = loadConfig();
    if (!cfg) return interaction.editReply('❌ store.json tidak bisa dibaca (cek format JSON-nya).');
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const product = (cfg.products || []).find((p) => p.type === 'robux');

    if (sub === 'panel') {
      const group = interaction.options.getString('jenis') || 'main';
      const key = GROUPS[group].panelKey;
      const channel = await resolveChannel(interaction, key);
      if (!channel?.isTextBased()) return interaction.editReply('❌ Channel tidak ditemukan.');
      if (group === 'instant' && !I.instantProduct(cfg)) return interaction.editReply('❌ Belum ada produk `"type": "instant"` di store.json.');
      await placeTracked(interaction, key, channel, group === 'instant' ? I.buildPanel : (g, c) => V.buildPanel(g, c, group));
      const names = { main: '**Store Utama**', digital: '**Produk Digital**', instant: '**👑 Premium App**' };
      return interaction.editReply(`✅ Panel ${names[group]} dikirim ke ${channel} dan akan ter-update otomatis.`);
    }
    if (sub === 'pricelist') {
      const channel = await resolveChannel(interaction, 'priceList');
      if (!channel?.isTextBased()) return interaction.editReply('❌ Channel Price List tidak ditemukan.');
      const r = await PL.postPriceList(channel, cfg);
      return interaction.editReply(`✅ Price List (${r} produk) dikirim ke ${channel} sebagai 1 pesan dengan tombol navigasi dan akan ter-update otomatis saat rate / harga berubah.`);
    }

    if (sub === 'leaderboard') {
      const channel = await resolveChannel(interaction, sub);
      if (!channel?.isTextBased()) return interaction.editReply('❌ Channel tidak ditemukan.');
      await placeTracked(interaction, sub, channel, V.buildLeaderboard);
      return interaction.editReply(`✅ Leaderboard dikirim ke ${channel} dan akan ter-update otomatis.`);
    }

    if (sub === 'reputation') {
      const channel = await resolveChannel(interaction, 'reputation');
      if (!channel?.isTextBased()) return interaction.editReply('❌ Channel tidak ditemukan.');
      await placeTracked(interaction, 'reputation', channel, REP.buildReputation);
      return interaction.editReply(`✅ Panel **Reputasi Toko** dikirim ke ${channel} dan akan ter-update otomatis setiap ada testimoni / order selesai.`);
    }

    if (sub === 'catalog') {
      const group = interaction.options.getString('jenis') || 'main';
      const channel = await resolveChannel(interaction, GROUPS[group].catalogKey);
      if (!channel?.isTextBased()) return interaction.editReply('❌ Channel tidak ditemukan.');
      const cards = await postCatalog(channel, cfg, group);
      return interaction.editReply(`✅ Katalog ${group === 'digital' ? '**Produk Digital**' : '**Store Utama**'} (${Object.keys(cards).length} produk) dikirim ke ${channel} dan akan ter-update otomatis.`);
    }

    if (sub === 'how-to-order') {
      // Panel How to Order utama (dropdown) sudah tidak dikirim lagi — hanya kalau admin memilih `channel` secara manual.
      const lines = [];
      const picked = interaction.options.getChannel('channel');
      if (picked) {
        if (!picked.isTextBased()) return interaction.editReply('❌ Channel tidak ditemukan.');
        await placeTracked(interaction, 'howto', picked, H.buildHowToPanel);
        lines.push(`✅ Panel **How to Order** dikirim ke ${picked} dan akan ter-update otomatis.`);
      }
      // Panel "Cara Order" tiap produk → channel masing-masing (config.js DEFAULT_CHANNELS / store.json channels.howto_<id>)
      if (!picked) {
        // Robux Visend 1 & 2 berbagi SATU panel Cara Order (produk Robux pertama); panel Visend lain dihapus kalau ada.
        const firstRobux = (cfg.products || []).find((x) => x.type === 'robux');
        for (const p of (cfg.products || []).filter((x) => x.type !== 'soon' && x.howTo)) {
          if (p.type === 'robux' && p.id !== firstRobux?.id) {
            const old = state[`howto_${p.id}`];
            if (old) {
              const oc = await interaction.guild.channels.fetch(old.channelId).catch(() => null);
              await oc?.messages.delete(old.messageId).catch(() => {});
              delete state[`howto_${p.id}`];
              save();
              lines.push(`🧹 Panel lama **${p.label}** dihapus (digabung ke panel ${firstRobux.label}).`);
            }
            continue;
          }
          const id = channelOf(cfg, `howto_${p.id}`);
          if (!isId(id)) continue;
          const ch = await interaction.guild.channels.fetch(id).catch(() => null);
          if (!ch?.isTextBased()) {
            lines.push(`⚠️ Channel <#${id}> untuk **${p.label}** tidak ditemukan / bot tidak punya akses.`);
            continue;
          }
          try {
            await placeTracked(interaction, `howto_${p.id}`, ch, (g, c) => H.buildHowToGuide(g, c, p.id));
            lines.push(`✅ Cara Order **${p.label}** → ${ch}`);
          } catch (e) {
            lines.push(`⚠️ Gagal kirim **${p.label}** ke ${ch}: ${String(e.message).slice(0, 100)}`);
          }
        }
      }
      return interaction.editReply(lines.join('\n'));
    }

    if (sub === 'buka' || sub === 'tutup') {
      const pick = interaction.options.getString('produk');
      const all = (cfg.products || []).filter((p) => p.type !== 'soon');
      const targets = pick === 'all' ? all : all.filter((p) => p.id === pick);
      if (!targets.length) return interaction.editReply('❌ Produk tidak ditemukan di store.json.');
      const open = sub === 'buka';
      const notes = [];
      const changed = targets.filter((p) => {
        if (open && hasStock(p) && stockOf(p) <= 0) {
          notes.push(`⚠️ **${p.label}** tidak bisa dibuka — stock masih **0**. Atur dulu dengan \`/store stok-set produk:${p.label}\`.`);
          return false;
        }
        if (productState(p.id).open === open) {
          notes.push(`ℹ️ **${p.label}** sudah **${open ? 'BUKA' : 'TUTUP'}**.`);
          return false;
        }
        return true;
      });
      const alasan = interaction.options.getString('alasan');
      await setProductsOpen(guild, changed, open, { reason: alasan ? `📌 ${alasan}` : undefined });
      const done = changed.map((p) => `${open ? '🟢' : '🔴'} **${p.label}** ${open ? 'DIBUKA' : 'DITUTUP'}`);
      return interaction.editReply([...done, ...notes].join('\n') || 'Tidak ada perubahan.');
    }

    if (sub === 'stok-set' || sub === 'stok-tambah') {
      const n = interaction.options.getInteger('jumlah');
      const pick = interaction.options.getString('produk');
      const [pickId, planId] = String(pick || '').split(':');
      const target = pick ? (cfg.products || []).find((p) => p.id === pickId && hasStock(p)) : product;
      if (!target) return interaction.editReply('❌ Produk ber-stock tidak ditemukan di store.json.');
      const plan = target.type === 'boost' ? (target.plans || []).find((x) => x.id === planId) || (target.plans || [])[0] : null;
      if (target.type === 'boost' && !plan) return interaction.editReply('❌ Paket Server Boost tidak ditemukan di store.json.');
      const unit = stockUnit(target);
      const label = plan ? `${target.label} (${plan.label})` : target.label;
      const before = plan ? planStockOf(target, plan.id) : stockOf(target);
      const after = plan ? setPlanStock(target, plan.id, sub === 'stok-set' ? n : before + n) : setStock(target, sub === 'stok-set' ? n : before + n);
      if (target.type === 'robux') setStockBase(target, after); // patokan bar "Ketersediaan Stock" di pengumuman terjual
      save();
      refreshPanel();
      await announce(guild, 'stock', {
        product: target,
        text: `Stock **${label}** diperbarui: **${num(before)} → ${num(after)} ${unit}**.`,
      }, cfg.pingEveryone?.stock !== false);
      await closeIfSoldOut(guild, `📦 **Stock ${target.label} sudah HABIS!** ${target.label} otomatis ditutup.`, target);
      // Update stock mengikuti kondisi produk — TIDAK membuka produk yang sedang tutup. Buka/tutup hanya lewat panel / `/store buka`.
      return interaction.editReply(
        `📦 Stock **${label}**: **${num(before)} → ${num(after)} ${unit}**.` +
          (plan ? `\n${BOOST} Total stock ${target.label}: **${num(stockOf(target))} ${unit}**` : '') +
          (!isProductOpen(target) && stockOf(target) > 0 ? `\nℹ️ **${target.label}** masih **TUTUP** — buka lewat panel / \`/store buka\` kalau mau dijual.` : ''),
      );
    }

    if (sub === 'harga') {
      const pick = interaction.options.getString('produk');
      const target = pick ? (cfg.products || []).find((p) => p.id === pick) : product;
      if (!target) return interaction.editReply('❌ Produk tidak ada di store.json.');
      const rate = interaction.options.getInteger('rate');
      const before = V.rateOf(cfg, target);
      state.rates[target.id] = rate;
      save();
      refreshPanel();
      if (before !== rate && isId(cfg.channels?.stock)) {
        await announce(guild, 'price', { product: target, changes: [{ label: 'Rate', before, after: rate, suffix: ' / Robux' }] }, cfg.pingEveryone?.price !== false);
      }
      const example =
        target.type === 'gamepass'
          ? `1.000 Robux diterima = gamepass ${num(V.gpBeforeTax(target, 1000))} Robux = ${rupiah(V.gpBeforeTax(target, 1000) * rate)}`
          : `100 Robux = ${rupiah(rate * 100)}`;
      return interaction.editReply(
        `💱 Harga **${target.label}** sekarang **${rupiah(rate)} / Robux** (${example}).\nTicket yang sudah berjalan tetap memakai harga lama.`,
      );
    }

    if (sub === 'hapus-order') {
      const id = interaction.options.getString('id').trim();
      const t = Object.values(state.tickets).find((x) => String(x.id).toLowerCase() === id.toLowerCase());
      if (!t) return interaction.editReply(`❌ Order \`${id}\` tidak ditemukan.`);
      if (t.status === 'open') return interaction.editReply(`❌ Order \`${t.id}\` masih **berjalan**. Batalkan / selesaikan dulu, baru dihapus.`);
      if (!interaction.options.getBoolean('yakin')) return interaction.editReply('ℹ️ Dibatalkan — pilih **yakin: True** kalau memang mau menghapus.');
      const r = await deleteOrder(guild, cfg, t);
      return interaction.editReply(
        `🗑️ Order \`${r.id}\` (status **${r.status}**) sudah dihapus dari data bot.\n` +
          `• Pesan history: ${r.log ? '✅' : '—'} • Testimoni: ${r.testi ? '✅' : '—'} • Arsip ticket: ${r.archive ? '✅' : '—'}\n` +
          (r.reversed ? `• Statistik dikoreksi: transaksi −1, omzet −${rupiah(r.price)}${r.rating ? ', rating −1' : ''}\n` : '') +
          `-# Tingkat Keberhasilan & angka toko ikut diperbarui.`,
      );
    }

    if (sub === 'perbarui-tampilan') {
      await interaction.editReply('⏳ Sedang memperbarui history order & testimoni lama... (bisa beberapa menit)');
      const r = await migrateToV2(guild);
      return interaction.editReply(
        `✅ **Selesai!**\n🧾 History order diperbarui: **${r.logs}**\n⭐ Testimoni diperbarui: **${r.testi}**` +
          (r.testiSkipped || r.logSkipped
            ? `\n\nℹ️ Dilewati karena datanya sudah tidak ada di bot (misal pesanan percobaan yang sudah di-reset): ` +
              `**${r.logSkipped}** history & **${r.testiSkipped}** testimoni — bisa dihapus manual.`
            : ''),
      );
    }

    if (sub === 'sinkron-role') {
      const ids = Object.keys(state.spenders);
      let changed = 0;
      for (const id of ids) {
        const res = await SP.applySpenderRoles(guild, id, cfg).catch(() => null);
        if (res && (res.added.length || res.removed.length)) changed += 1;
      }
      return interaction.editReply(
        `✅ Sinkron role spender selesai: **${ids.length}** pembeli dicek, **${changed}** diperbarui.\n` +
          'Kalau ada yang gagal: pastikan bot punya izin **Manage Roles** & role bot berada **di atas** semua role spender.',
      );
    }

    if (sub === 'premium-forum') {
      await interaction.editReply('⏳ Menyinkronkan katalog forum Premium App... (produk banyak bisa butuh beberapa menit)');
      const r = await F.sync({ force: true });
      if (r.error) return interaction.editReply(`❌ ${r.error}`);
      return interaction.editReply(
        `✅ Katalog forum selesai disinkronkan: **${r.total}** produk • **${r.created}** post baru • **${r.updated}** diperbarui • **${r.removed}** dihapus.\nSelanjutnya ter-update otomatis tiap 10 menit.`,
      );
    }
    if (sub === 'premium-app') return interaction.editReply(await I.adminStatus(guild));

    if (sub === 'status') {
      const active = Object.values(state.tickets).filter((t) => t.status === 'open');
      const reserved = active.filter((t) => !t.kind || t.kind === 'robux').reduce((a, t) => a + t.amount, 0);
      const s = state.stats;
      const productLines = (cfg.products || [])
        .filter((p) => p.type !== 'soon')
        .map((p) => `${isProductOpen(p) ? '🟢' : '🔴'} ${p.label}${p.type === 'robux' || p.type === 'gamepass' || p.type === 'gift' ? ` • ${rupiah(V.rateOf(cfg, p))}` : ''}`)
        .join('\n');
      const embed = new EmbedBuilder()
        .setColor(color(cfg, 'brand', 0x3498db))
        .setTitle('📊 Ringkasan Toko')
        .addFields(
          { name: '🏪 Status Produk', value: productLines || '-', inline: true },
          {
            name: '📦 Stock',
            value: (cfg.products || []).filter(hasStock).map((p) => `${p.label}: ${num(stockOf(p))} ${stockUnit(p)}`).join('\n') || '-',
            inline: true,
          },
          { name: '💱 Rate', value: product ? `${rupiah(V.rateOf(cfg, product))} / Robux` : '-', inline: true },
          { name: '🎫 Ticket Berjalan', value: `${active.length} ticket (${num(reserved)} Robux tertahan)`, inline: true },
          { name: '🧾 Transaksi Selesai', value: `${num(s.transactions)}`, inline: true },
          { name: '💰 Omzet', value: rupiah(s.revenue), inline: true },
          { name: '🤝 Rekber Sukses', value: `${num(s.rekber)} (${rupiah(s.rekberVolume)})`, inline: true },
          {
            name: '📍 Panel / Panel Digital / Leaderboard',
            value: `${state.panel ? `<#${state.panel.channelId}>` : '❌ belum dikirim'} / ${state.digitalPanel ? `<#${state.digitalPanel.channelId}>` : '❌ belum dikirim'} / ${state.leaderboard ? `<#${state.leaderboard.channelId}>` : '❌ belum dikirim'}`,
          },
        );
      if (active.length) {
        embed.addFields({
          name: 'Daftar Ticket Berjalan',
          value: active
            .slice(0, 15)
            .map((t) =>
              t.kind === 'instant'
                ? `\`${t.id}\` <#${t.channelId}> • ⚡ ${t.productLabel} ×${num(t.qty)} • <@${t.userId}>`
                : t.kind === 'canva'
                ? `\`${t.id}\` <#${t.channelId}> • ${CANVA} ${t.plan.label} • <@${t.userId}>`
                : t.kind === 'boost'
                ? `\`${t.id}\` <#${t.channelId}> • ${BOOST} ${num(t.qty)} boost ${t.plan.label} • <@${t.userId}>`
                : t.kind === 'gift'
                ? `\`${t.id}\` <#${t.channelId}> • 🎁 ${t.item} ×${num(t.qty)} (${num(t.amount)} Robux) • <@${t.userId}>`
                : t.kind === 'gamepass'
                ? `\`${t.id}\` <#${t.channelId}> • 🎟️ ${num(t.amount)} Robux (gamepass ${num(t.before)}) • <@${t.userId}>`
                : t.kind === 'rekber'
                ? `\`${t.id}\` <#${t.channelId}> • 🤝 ${rupiah(t.nominal)} • <@${t.buyerId}> ↔ <@${t.sellerId}>`
                : `\`${t.id}\` <#${t.channelId}> • ${num(t.amount)} Robux • <@${t.userId}>`,
            )
            .join('\n'),
        });
      }
      return interaction.editReply({ embeds: [embed] });
    }
  },
};

/** /danamasuk → umumkan dana pembeli sudah masuk (dijalankan di channel ticket). */
const danaMasukCommand = {
  data: new SlashCommandBuilder()
    .setName('danamasuk')
    .setDescription('Umumkan dana pembeli sudah masuk (jalankan di channel ticket)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false)
    .addIntegerOption((o) => o.setName('nominal').setDescription('Nominal yang diterima (default = total tagihan ticket)').setMinValue(1).setMaxValue(1_000_000_000))
    .addStringOption((o) => o.setName('catatan').setDescription('Catatan untuk pembeli (opsional)').setMaxLength(300)),
  execute: (interaction) => onDanaMasukCommand(interaction),
};

/** /spender [member] → kartu total belanja, tier, & progres ke tier berikutnya (semua member). */
const spenderCommand = {
  data: new SlashCommandBuilder()
    .setName('spender')
    .setDescription('Lihat total belanja & tier spender kamu / member lain')
    .setDMPermission(false)
    .addUserOption((o) => o.setName('member').setDescription('Default: kamu sendiri')),
  async execute(interaction) {
    const cfg = loadConfig();
    const user = interaction.options.getUser('member') || interaction.user;
    return interaction.reply({ ...SP.buildSpenderCard(interaction.guild, cfg, user), flags: MessageFlags.Ephemeral });
  },
};

module.exports = { storeCommand, danaMasukCommand, spenderCommand };
