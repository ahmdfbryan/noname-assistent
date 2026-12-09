const fs = require('fs');
const path = require('path');
const {
  ContainerBuilder,
  FileUploadBuilder,
  LabelBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThumbnailBuilder,
} = require('discord.js');
const { loadConfig, isId, rupiah, color } = require('./config');
const { state, save } = require('./state');
const UI = require('../ui');

let Canvas = null;
try {
  Canvas = require('@napi-rs/canvas');
  Canvas.GlobalFonts.registerFromPath(path.join(__dirname, '..', '..', 'assets', 'fonts', 'Inter_700Bold.ttf'), 'NInter700');
} catch {
  Canvas = null;
}

/**
 * 🌐 TESTIMONI DARI LUAR DISCORD (TikTok, WhatsApp, Instagram, Shopee, ...).
 * Admin menjalankan `/store testimoni-luar platform:<...> rating:<1-5>` → isi form (nama pembeli, produk, komentar, screenshot)
 * → bot memposting kartu testimoni (Components V2) ke channel testimoni dengan nomor urut yang SAMA dengan testimoni ticket.
 * Rating ikut dihitung ke Rating Toko & jumlah testimoni. Datanya disimpan di state.externalTestimonies (tidak menyentuh ticket / omzet).
 */
const PROOF_DIR = path.join(__dirname, '..', '..', 'data', 'proofs');
const PLATFORMS = {
  tiktok: { label: 'TikTok', emoji: '🎵' },
  whatsapp: { label: 'WhatsApp', emoji: '💬' },
  instagram: { label: 'Instagram', emoji: '📸' },
  shopee: { label: 'Shopee', emoji: '🛒' },
  lainnya: { label: 'Lainnya', emoji: '🌐' },
};
const platformChoices = () => Object.entries(PLATFORMS).map(([value, p]) => ({ name: `${p.emoji} ${p.label}`, value }));

const MODAL_PREFIX = 'exttesti';
const EPH = MessageFlags.Ephemeral;
const isAdmin = (member) => member?.permissions?.has(PermissionFlagsBits.Administrator);
const v2Text = (c) => new TextDisplayBuilder().setContent(String(c || '​').slice(0, 4000));
const v2Line = () => new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const row = (label, value) => `» **${label} :** ${value}`;
const boxed = (s) => '```\n' + String(s || '-').replace(/`/g, 'ˋ').slice(0, 900) + '\n```';
const clean = (s, max) => String(s || '').replace(/[`@​]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const stars = (n) => '⭐'.repeat(n) + '☆'.repeat(5 - n);

/** Form dibuka dari slash command (platform & rating sudah dipilih di opsi command). */
function showModal(interaction) {
  if (!isAdmin(interaction.member)) return interaction.reply({ content: '⛔ Hanya **Administrator**.', flags: EPH });
  const platform = interaction.options.getString('platform');
  const rating = interaction.options.getInteger('rating');
  const p = PLATFORMS[platform];
  if (!p || !Number.isInteger(rating) || rating < 1 || rating > 5) return interaction.reply({ content: '❌ Platform / rating tidak valid.', flags: EPH });
  const modal = new ModalBuilder()
    .setCustomId(`store:${MODAL_PREFIX}:${platform}-${rating}`)
    .setTitle(`Testimoni ${p.label} • ${rating}/5`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Nama Pembeli')
        .setDescription('Nama / username di platform. Boleh disamarkan, contoh: Bu***an')
        .setTextInputComponent(new TextInputBuilder().setCustomId('buyer').setStyle(TextInputStyle.Short).setMinLength(2).setMaxLength(60).setRequired(true)),
      new LabelBuilder()
        .setLabel('Produk yang Dibeli')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('product').setStyle(TextInputStyle.Short).setPlaceholder('contoh: Robux 1.000 / Canva Pro 1 Bulan').setMinLength(2).setMaxLength(80).setRequired(true),
        ),
      new LabelBuilder()
        .setLabel('Komentar Pembeli')
        .setDescription('Salin isi testimoni pembeli apa adanya.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('comment').setStyle(TextInputStyle.Paragraph).setMinLength(3).setMaxLength(500).setRequired(true)),
      new LabelBuilder()
        .setLabel('Screenshot Testimoni (opsional)')
        .setDescription('Screenshot chat / komentar dari platform asal (PNG / JPG / WEBP).')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId('proof').setMinValues(0).setMaxValues(1).setRequired(false)),
    );
  return interaction.showModal(modal);
}

const WATERMARK_TEXT = 'Noname Store';
const MAX_WIDTH = 1600; // screenshot lebih lebar dari ini diperkecil (hemat ukuran file)

/**
 * Pasang watermark teks diagonal berulang (putih + garis tepi gelap, transparan) di seluruh gambar.
 * Return { buffer, ext } — PNG kalau sumbernya PNG, selain itu JPEG. Throw kalau gambar tidak bisa diproses.
 */
async function applyWatermark(input, text, isPng) {
  if (!Canvas) throw new Error('@napi-rs/canvas tidak tersedia');
  const img = await Canvas.loadImage(input);
  const scale = img.width > MAX_WIDTH ? MAX_WIDTH / img.width : 1;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const c = Canvas.createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  const size = Math.max(18, Math.round(Math.min(w, h * 1.4) / 14));
  ctx.font = `${size}px NInter700, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, size / 9);
  ctx.strokeStyle = 'rgba(0,0,0,0.22)';
  ctx.fillStyle = 'rgba(255,255,255,0.34)';
  const stepX = ctx.measureText(text).width + size * 2.2;
  const stepY = size * 3.4;
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 7);
  const reach = Math.hypot(w, h) / 2 + stepX;
  let rowN = 0;
  for (let y = -reach; y <= reach; y += stepY, rowN += 1) {
    const shift = rowN % 2 ? stepX / 2 : 0;
    for (let x = -reach + shift; x <= reach; x += stepX) {
      ctx.strokeText(text, x, y);
      ctx.fillText(text, x, y);
    }
  }
  ctx.restore();
  return isPng ? { buffer: c.toBuffer('image/png'), ext: '.png' } : { buffer: c.toBuffer('image/jpeg', 90), ext: '.jpg' };
}

/** Unduh screenshot & simpan lokal (link Discord bisa kedaluwarsa). null kalau bukan gambar / gagal. */
async function saveImage(attachment, id) {
  if (!attachment) return null;
  if (attachment.contentType && !attachment.contentType.startsWith('image/')) return null;
  const isPng = /png/i.test(attachment.contentType || '') || /\.png$/i.test(String(attachment.name || '').split('?')[0]);
  let lastErr;
  for (let i = 0; i < 3; i += 1) {
    try {
      const res = await fetch(attachment.url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const marked = await applyWatermark(Buffer.from(await res.arrayBuffer()), WATERMARK_TEXT, isPng);
      fs.mkdirSync(PROOF_DIR, { recursive: true });
      const file = path.join(PROOF_DIR, `ext-${id}${marked.ext}`);
      fs.writeFileSync(file, marked.buffer);
      return file;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
    }
  }
  throw new Error(`proses screenshot gagal: ${lastErr?.cause?.code || lastErr?.message}`);
}

/** Kartu testimoni luar (Components V2) — tampilannya sejajar dengan testimoni ticket. */
function buildCard(guild, cfg, r, number, imageUrl) {
  const p = PLATFORMS[r.platform] || PLATFORMS.lainnya;
  const box = UI.accent(new ContainerBuilder(), color(cfg, 'brand', 0x3498db));
  box.addTextDisplayComponents(v2Text(`## 🧾 Testimonial #${String(number).padStart(4, '0')}`));
  box.addSeparatorComponents(v2Line());
  const body = [
    row('Buyer', `\`${r.buyer}\``),
    row('Platform', `${p.emoji} \`${p.label}\``),
    row('Product', `\`${r.product}\``),
    row('Order ID', `\`${r.id}\``),
  ].join('\n');
  const icon = guild.iconURL({ extension: 'png', size: 256 });
  if (icon) box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(v2Text(body)).setThumbnailAccessory(new ThumbnailBuilder().setURL(icon)));
  else box.addTextDisplayComponents(v2Text(body));
  // Sama seperti testimoni ticket: Rating & Comment masing-masing satu blok, dipisah garis.
  for (const block of [row('Rating', `${stars(r.rating)}  **${r.rating}/5**`), `**💬 Comment**\n${boxed(r.comment)}`]) {
    box.addSeparatorComponents(v2Line());
    box.addTextDisplayComponents(v2Text(block));
  }
  if (imageUrl) box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(imageUrl)));
  box.addSeparatorComponents(v2Line());
  box.addTextDisplayComponents(v2Text(`-# 🛒 ${cfg?.storeName || guild.name} • Verified via ${p.label} • <t:${Math.floor((r.at || Date.now()) / 1000)}:f>`));
  return { components: [box], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}

/** Form dikirim → simpan & posting ke channel testimoni. ctx.refresh = perbarui panel reputasi & leaderboard. */
async function onModal(interaction, arg, ctx = {}) {
  if (!isAdmin(interaction.member)) return interaction.reply({ content: '⛔ Hanya **Administrator**.', flags: EPH });
  await interaction.deferReply({ flags: EPH });
  const [platform, ratingRaw] = String(arg || '').split('-');
  const rating = Math.min(5, Math.max(1, Number(ratingRaw) || 0));
  if (!PLATFORMS[platform] || !rating) return interaction.editReply('❌ Data form tidak valid. Jalankan `/store testimoni-luar` lagi.');

  const cfg = loadConfig();
  if (!isId(cfg?.channels?.testimoni)) return interaction.editReply('❌ `channels.testimoni` di store.json belum diisi.');
  const channel = await interaction.guild.channels.fetch(cfg.channels.testimoni).catch(() => null);
  if (!channel?.isTextBased()) return interaction.editReply('❌ Channel testimoni tidak ditemukan / bot tidak punya akses.');

  const buyer = clean(interaction.fields.getTextInputValue('buyer'), 60);
  const product = clean(interaction.fields.getTextInputValue('product'), 80);
  const comment = String(interaction.fields.getTextInputValue('comment') || '').trim().slice(0, 500);
  if (!buyer || !product || comment.length < 3) return interaction.editReply('❌ Nama pembeli, produk, dan komentar wajib diisi.');
  const upload = interaction.fields.getUploadedFiles('proof')?.first?.() || null;
  if (upload?.contentType && !upload.contentType.startsWith('image/')) return interaction.editReply('❌ Screenshot harus berupa **gambar** (PNG / JPG / WEBP).');

  // Nomor & ID dipakai dulu; statistik baru disimpan setelah pesan benar-benar terkirim.
  const seq = (state.externalSeq || 0) + 1;
  const id = `EXT-${String(seq).padStart(4, '0')}`;
  const number = (state.stats.testimonies || 0) + 1;
  const rec = { id, platform, buyer, product, rating, comment, at: Date.now(), by: interaction.user.id, no: number, imageFile: null, remoteUrl: null, messageId: null };

  let note = '';
  try {
    rec.imageFile = await saveImage(upload, id);
  } catch (err) {
    console.warn(`[ext-testimoni] ${err.message} → pakai link gambar asli.`);
    rec.remoteUrl = upload?.url || null;
    note = '\n⚠️ Screenshot gagal diproses — memakai link aslinya TANPA watermark (bisa kedaluwarsa).';
  }

  let imageUrl = rec.remoteUrl;
  const files = [];
  if (rec.imageFile) {
    const name = `testimoni-${id}${path.extname(rec.imageFile)}`;
    files.push({ attachment: rec.imageFile, name });
    imageUrl = `attachment://${name}`;
  }
  const msg = await channel.send({ ...buildCard(interaction.guild, cfg, rec, number, imageUrl), files }).catch((err) => {
    console.error('[ext-testimoni] gagal kirim:', err.message);
    return null;
  });
  if (!msg) return interaction.editReply('❌ Gagal mengirim ke channel testimoni. Cek izin bot (Send Messages, Attach Files) di channel itu.');

  rec.messageId = msg.id;
  state.externalSeq = seq;
  state.externalTestimonies = state.externalTestimonies || {};
  state.externalTestimonies[id] = rec;
  state.stats.testimonies = number;
  state.stats.ratingSum += rating;
  state.stats.ratingCount += 1;
  save();
  ctx.refresh?.();
  return interaction.editReply(`✅ Testimoni **#${String(number).padStart(4, '0')}** (${PLATFORMS[platform].label} • ${rating}/5) dikirim ke ${channel}.${note}\n-# ID: \`${id}\` • Rating Toko & jumlah testimoni ikut diperbarui.`);
}

module.exports = { applyWatermark, showModal, onModal, buildCard, platformChoices, PLATFORMS, MODAL_PREFIX };
