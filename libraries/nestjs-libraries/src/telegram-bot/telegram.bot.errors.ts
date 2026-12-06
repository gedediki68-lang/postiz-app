// Display-time Indonesian translations for errors whose English text is part of
// backend/provider contracts. Anything not matched here is returned unchanged.
type Rule = {
  pattern: RegExp;
  replacement: (...args: any[]) => string;
};

const fieldLabels: Record<string, string> = {
  address: 'alamat',
  alt: 'teks alternatif',
  announcementcolor: 'warna pengumuman',
  article_cover: 'sampul artikel',
  article_status: 'status artikel',
  article_title: 'judul artikel',
  artist: 'artis',
  audio: 'audio',
  audio_volume: 'volume audio',
  autoaddmusic: 'musik otomatis',
  board: 'papan',
  brand_content_toggle: 'penanda konten bermerek',
  brand_organic_toggle: 'penanda konten organik bermerek',
  calltoactiontype: 'jenis ajakan',
  calltoactionurl: 'URL ajakan',
  canonical: 'URL kanonis',
  carousel_name: 'nama carousel',
  categories: 'kategori',
  channel: 'channel',
  collaborators: 'kolaborator',
  comment: 'komentar',
  community: 'komunitas',
  company: 'perusahaan',
  content: 'isi',
  content_posting_method: 'metode posting konten',
  date: 'tanggal',
  delay: 'jeda',
  dominant_color: 'warna dominan',
  duet: 'duet',
  email: 'email',
  eventenddate: 'tanggal selesai acara',
  eventendtime: 'jam selesai acara',
  eventstartdate: 'tanggal mulai acara',
  eventstarttime: 'jam mulai acara',
  eventtitle: 'judul acara',
  experience: 'pengalaman',
  flair: 'flair',
  graduation_strategy: 'strategi reel percobaan',
  group: 'grup',
  id: 'ID',
  image: 'gambar',
  is_flair_required: 'keharusan flair',
  is_trial_reel: 'reel percobaan',
  label: 'label',
  link: 'tautan',
  list: 'daftar',
  location: 'lokasi',
  made_with_ai: 'penanda konten AI',
  main_image: 'gambar utama',
  messagetype: 'jenis pesan',
  music: 'musik',
  name: 'nama',
  offercouponcode: 'kode kupon promo',
  offerredeemurl: 'URL penukaran promo',
  offerterms: 'syarat promo',
  organization: 'organisasi',
  paid_partnership: 'kemitraan berbayar',
  post_as_images_carousel: 'posting sebagai carousel gambar',
  post_type: 'jenis postingan',
  posttype: 'jenis postingan',
  preview: 'pratinjau',
  privacy_level: 'tingkat privasi',
  publication: 'publikasi',
  selfdeclaredmadeforkids: 'penanda konten untuk anak',
  sourceurl: 'URL sumber',
  status: 'status',
  stitch: 'stitch',
  subject: 'subjek',
  submolt: 'submolt',
  subreddit: 'subreddit',
  subtitle: 'subjudul',
  tags: 'tag',
  team: 'tim',
  template: 'template',
  text_format_preset_id: 'ID preset format teks',
  thumbnail: 'thumbnail',
  timezonename: 'zona waktu',
  title: 'judul',
  topictype: 'jenis topik',
  type: 'jenis',
  url: 'URL',
  value: 'nilai',
  video_made_with_ai: 'penanda video buatan AI',
  video_volume: 'volume video',
  who_can_reply_post: 'siapa yang bisa membalas postingan',
};

const humanizeKey = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const capitalize = (text: string) =>
  text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;

const humanizeField = (property: string) => {
  const parts = property
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  const key =
    [...parts]
      .reverse()
      .find((part) => !/^\d+$/.test(part) && part !== 'value') ||
    parts.at(-1) ||
    property;
  const readable =
    fieldLabels[key] || fieldLabels[key.toLowerCase()] || humanizeKey(key);

  return readable === property ? readable : `${readable} (${property})`;
};

const subject = (each: string | undefined, property: string) => {
  const readable = humanizeField(property);
  return capitalize(each ? `setiap nilai di ${readable}` : readable);
};

const validationRules: Rule[] = [
  {
    pattern:
      /(each value in )?([^\s,]+) must be one of the following values: ([^\n]+)/g,
    replacement: (_match, each, property, values) =>
      `${subject(each, property)} harus salah satu dari: ${String(
        values
      ).trim()}. Pilih satu persis seperti tertulis.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must be longer than or equal to (\d+) characters/g,
    replacement: (_match, each, property, length) =>
      `${subject(
        each,
        property
      )} minimal ${length} karakter. Tambahkan teksnya, lalu coba lagi.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must be shorter than or equal to (\d+) characters/g,
    replacement: (_match, each, property, length) =>
      `${subject(
        each,
        property
      )} maksimal ${length} karakter. Singkat teksnya, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a URL address/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus berupa URL yang valid. Contoh: https://contoh.com.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must be a number conforming to the specified constraints/g,
    replacement: (_match, each, property) =>
      `${subject(each, property)} harus berupa angka. Contoh: 10.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be an integer number/g,
    replacement: (_match, each, property) =>
      `${subject(each, property)} harus berupa bilangan bulat. Contoh: 10.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a boolean value/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus bernilai true atau false. Pilih salah satu.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a string/g,
    replacement: (_match, each, property) =>
      `${subject(each, property)} harus berupa teks. Kirim sebagai teks biasa.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must contain at least (\d+) elements/g,
    replacement: (_match, each, property, size) =>
      `${subject(
        each,
        property
      )} wajib diisi minimal ${size} item. Tambahkan itemnya, lalu coba lagi.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must contain no more than (\d+) elements/g,
    replacement: (_match, each, property, size) =>
      `${subject(
        each,
        property
      )} maksimal ${size} item. Hapus item yang berlebih, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must match (.+?) regular expression/g,
    replacement: (_match, each, property, expression) =>
      `${subject(
        each,
        property
      )} formatnya belum valid. Pola yang diminta: ${expression}. Sesuaikan formatnya, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) should not be empty/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} wajib diisi. Isi kolom ini dulu, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) should not be null or undefined/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} wajib diisi. Isi kolom ini dulu, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be an array/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus berupa daftar. Kirim dalam format array JSON.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a non-empty object/g,
    replacement: (_match, each, property) =>
      `${subject(each, property)} harus berupa objek JSON yang tidak kosong.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be an object/g,
    replacement: (_match, each, property) =>
      `${subject(each, property)} harus berupa objek JSON.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must not be less than (-?\d+(?:\.\d+)?)/g,
    replacement: (_match, each, property, minimum) =>
      `${subject(
        each,
        property
      )} tidak boleh kurang dari ${minimum}. Naikkan nilainya, lalu coba lagi.`,
  },
  {
    pattern:
      /(each value in )?([^\s,]+) must not be greater than (-?\d+(?:\.\d+)?)/g,
    replacement: (_match, each, property, maximum) =>
      `${subject(
        each,
        property
      )} tidak boleh lebih dari ${maximum}. Turunkan nilainya, lalu coba lagi.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a valid ISO 8601 date string/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus berupa tanggal ISO 8601 yang valid. Contoh: 2026-12-25T14:30:00Z.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be an email/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus berupa alamat email yang valid. Contoh: nama@contoh.com.`,
  },
  {
    pattern: /(each value in )?([^\s,]+) must be a valid IANA time-zone/g,
    replacement: (_match, each, property) =>
      `${subject(
        each,
        property
      )} harus berupa zona waktu IANA yang valid. Contoh: Asia/Jakarta.`,
  },
];

const requiredLabels: Record<string, string> = {
  'article title': 'Judul artikel',
  board: 'Papan',
  title: 'Judul',
};

const customValidationRules: Rule[] = [
  {
    pattern: /\bMust be at least (\d+) characters\b/g,
    replacement: (_match, length) =>
      `Minimal ${length} karakter. Tambahkan teksnya, lalu coba lagi.`,
  },
  {
    pattern: /\b([^\s,]+) must be any of: ([^\n]+)/g,
    replacement: (_match, property, values) =>
      `${capitalize(humanizeField(property))} harus salah satu dari: ${String(
        values
      ).trim()}. Pilih satu persis seperti tertulis.`,
  },
  {
    pattern: /\b"?(integration|__type)"? must be ([^\n]+)/g,
    replacement: (_match, property, values) =>
      `${property} harus salah satu dari: ${String(
        values
      ).trim()}. Pilih satu persis seperti tertulis.`,
  },
  {
    pattern: /\bPasswords do not match\b/g,
    replacement: () =>
      'Kata sandi tidak sama. Ketik ulang kedua kata sandi dengan isi yang sama.',
  },
  {
    pattern:
      /\b(?:(Webhook|Autopost) )?URL must be a public HTTPS URL and cannot point to internal network addresses\b/g,
    replacement: (_match, kind) =>
      `URL ${
        kind ? `${kind.toLowerCase()} ` : ''
      }harus berupa URL HTTPS publik dan tidak boleh mengarah ke alamat jaringan internal. Gunakan URL publik seperti https://contoh.com/webhook.`,
  },
  {
    pattern: /\bFile must have a valid extension: ([^\n]+)/g,
    replacement: (_match, extensions) =>
      `File harus punya ekstensi yang valid: ${String(extensions)
        .trim()
        .replace(
          /, or /,
          ', atau '
        )}. Pilih file dengan format itu, lalu coba lagi.`,
  },
  {
    pattern:
      /\bURL must contain the domain: (\S+) Make sure you first use the upload API route\.?/g,
    replacement: (_match, domain) =>
      `URL harus memakai domain: ${domain}. Unggah dulu filenya lewat rute upload API, lalu coba lagi.`,
  },
  {
    pattern: /\b([A-Za-z][A-Za-z ]*?) is required\b/g,
    replacement: (_match, label) =>
      `${
        requiredLabels[String(label).trim().toLowerCase()] ||
        capitalize(humanizeKey(String(label)))
      } wajib diisi. Isi kolom ini dulu, lalu coba lagi.`,
  },
  {
    pattern: /\bInvalid X community URL\. It should be in the format: (\S+)/g,
    replacement: (_match, example) =>
      `URL komunitas X tidak valid. Gunakan format seperti: ${example}.`,
  },
  {
    pattern: /\bInvalid URL\b/g,
    replacement: () =>
      'URL tidak valid. Periksa formatnya, contoh: https://contoh.com.',
  },
  {
    pattern:
      /\bBoard must be the numeric board id \(use the boards list of the channel to find it\), not the board name\b/g,
    replacement: () =>
      'Papan harus berupa ID numerik papan, bukan nama papan. Buka daftar papan di akun ini, lalu salin ID-nya.',
  },
  {
    pattern:
      /\bPost type must be one of the post types of the connected site\b/g,
    replacement: () =>
      'Jenis postingan harus salah satu jenis yang tersedia di situs WordPress yang terhubung. Pilih jenis yang tersedia, lalu coba lagi.',
  },
  {
    pattern:
      /\bThe maximum allowed is (\d+) characters in total for all tags\.?/g,
    replacement: (_match, maximum) =>
      `Total semua tag maksimal ${maximum} karakter. Kurangi atau pendekkan tag-nya, lalu coba lagi.`,
  },
  {
    pattern:
      /\bURL must be a public HTTPS URL and must not resolve to localhost, private, loopback, or link-local addresses\b/g,
    replacement: () =>
      'URL harus berupa URL HTTPS publik dan tidak boleh mengarah ke localhost atau alamat private, loopback, maupun link-local. Gunakan URL publik seperti https://contoh.com/webhook.',
  },
  {
    pattern:
      /^\s*If images do not exist, content must be a non-empty string\.\s*$/g,
    replacement: () =>
      'Kalau tidak ada gambar, isi postingan tidak boleh kosong. Tambahkan teks atau gambar, lalu coba lagi.',
  },
];

const providerRules: Rule[] = [
  {
    pattern: /\bFailed to fetch (media|video): ([^\n]+)/g,
    replacement: (_match, kind, detail) =>
      `Gagal mengambil ${kind === 'video' ? 'video' : 'media'}: ${String(
        detail
      ).trim()}. Periksa file ${
        kind === 'video' ? 'videonya' : 'medianya'
      }, lalu coba lagi.`,
  },
  {
    pattern: /\bPhoto upload failed: ([^\n]+)/g,
    replacement: (_match, detail) =>
      `Gagal mengunggah foto: ${String(
        detail
      ).trim()}. Periksa file fotonya, lalu coba lagi.`,
  },
  {
    pattern: /\bYouTube upload status check failed with (\d+)/g,
    replacement: (_match, status) =>
      `Pemeriksaan status unggahan YouTube gagal dengan kode ${status}. Coba lagi beberapa saat lagi.`,
  },
  {
    pattern: /\bYouTube chunk upload failed with (\d+)/g,
    replacement: (_match, status) =>
      `Unggahan bagian video YouTube gagal dengan kode ${status}. Coba lagi beberapa saat lagi.`,
  },
  {
    pattern:
      /\b([A-Za-z][\w-]*) failed to process the uploaded video(?:: ([^\n]+))?/g,
    replacement: (_match, provider, detail) =>
      `${provider} gagal memproses video yang diunggah${
        detail ? `: ${detail}` : ''
      }. Periksa format videonya, lalu coba lagi.`,
  },
  {
    pattern: /\bFailed to upload the video to ([A-Za-z][\w-]*)/g,
    replacement: (_match, provider) =>
      `Gagal mengunggah video ke ${provider}. Coba lagi atau gunakan video lain.`,
  },
  {
    pattern: /\bReddit rejected the post to r\/([^:\s]+): ([^\n]+)/g,
    replacement: (_match, subreddit, detail) =>
      `Reddit menolak postingan untuk r/${subreddit}: ${String(
        detail
      ).trim()}. Periksa aturan subreddit-nya, lalu coba lagi.`,
  },
  {
    pattern: /\bTelegram rejected the post: ([^\n]+)/g,
    replacement: (_match, detail) =>
      `Telegram menolak postingan: ${String(
        detail
      ).trim()}. Periksa isi postingannya, lalu coba lagi.`,
  },
  {
    pattern:
      /\bBluesky rejected the post, nothing was published, please check the content and try again\b/g,
    replacement: () =>
      'Bluesky menolak postingan; tidak ada yang terbit. Periksa isi postingannya, lalu coba lagi.',
  },
  {
    pattern:
      /\bGoogle rejected this post for a content policy violation\. Please review the post content and try again\.?/g,
    replacement: () =>
      'Google menolak postingan karena melanggar kebijakan konten. Periksa isi postingannya, lalu coba lagi.',
  },
  {
    pattern: /\bDribbble rejected the shot with status (\d+)/g,
    replacement: (_match, status) =>
      `Dribbble menolak shot dengan status ${status}. Periksa gambar dan judulnya, lalu coba lagi.`,
  },
  {
    pattern: /\bTikTok refused (?:the post|to publish your post)\b/g,
    replacement: () =>
      'TikTok menolak postingan kamu. Periksa isi dan format postingannya, lalu coba lagi.',
  },
  {
    pattern: /\bHashnode could not publish the post\b/g,
    replacement: () =>
      'Hashnode belum bisa menerbitkan postingan. Periksa pengaturan publikasinya, lalu coba lagi.',
  },
  {
    pattern:
      /\bCould not prepare the post for Bluesky, nothing was published: ([^\n]+)/g,
    replacement: (_match, detail) =>
      `Postingan belum bisa disiapkan untuk Bluesky dan tidak ada yang terbit: ${String(
        detail
      ).trim()}. Perbaiki postingannya, lalu coba lagi.`,
  },
  {
    pattern: /\bX could not create the article draft\b/g,
    replacement: () =>
      'X belum bisa membuat draf artikel. Coba lagi beberapa saat lagi.',
  },
  {
    pattern:
      /\bX created the article draft but could not publish it, check your drafts on X\b/g,
    replacement: () =>
      'X membuat draf artikel, tetapi belum bisa menerbitkannya. Periksa draf kamu di X sebelum posting ulang.',
  },
  {
    pattern: /\bFile upload timed out\b/g,
    replacement: () => 'Unggahan file kehabisan waktu. Coba lagi ya.',
  },
  {
    pattern: /\bFile upload failed\b/g,
    replacement: () => 'Gagal mengunggah file. Coba lagi atau kirim file lain.',
  },
  {
    pattern: /\bCould not upload video, job failed\b/g,
    replacement: () =>
      'Video tidak berhasil diunggah karena prosesnya gagal. Coba lagi dengan video lain.',
  },
  {
    pattern: /\bVideo upload timed out, job did not complete\b/g,
    replacement: () =>
      'Unggahan video kehabisan waktu sebelum selesai. Coba lagi dengan video yang lebih kecil.',
  },
  {
    pattern:
      /\bCould not determine the (video|media) size for(?: ([A-Za-z]+))? upload\b/g,
    replacement: (_match, kind, provider) =>
      `Ukuran ${kind === 'video' ? 'video' : 'media'}${
        provider ? ` untuk unggahan ${provider}` : ''
      } belum bisa ditentukan. Periksa filenya, lalu coba lagi.`,
  },
  {
    pattern:
      /\bThe media storage did not return the requested byte range, please try again\b/g,
    replacement: () =>
      'Penyimpanan media tidak mengirim bagian file yang diminta. Coba lagi ya.',
  },
  {
    pattern: /\b(Media|Video) processing timed out\b/g,
    replacement: (_match, kind) =>
      `${
        kind === 'Video' ? 'Video' : 'Media'
      } terlalu lama diproses dan kehabisan waktu. Coba lagi dengan file yang lebih kecil.`,
  },
  {
    pattern: /\bVideo processing failed\b/g,
    replacement: () =>
      'Pemrosesan video gagal. Periksa format videonya, lalu coba lagi.',
  },
  {
    pattern: /\bThe (media|file) took too long to process, please try again\b/g,
    replacement: (_match, kind) =>
      `${
        kind === 'file' ? 'File' : 'Media'
      } terlalu lama diproses. Coba lagi dengan file yang lebih kecil atau format lain.`,
  },
  {
    pattern:
      /\b([A-Za-z][\w-]*) took too long to process the media, please try again\b/g,
    replacement: (_match, provider) =>
      `${provider} terlalu lama memproses media. Coba lagi dengan file yang lebih kecil atau format lain.`,
  },
  {
    pattern: /\bThe video upload took too long, please try a smaller video\b/g,
    replacement: () =>
      'Unggahan video terlalu lama. Coba gunakan video yang lebih kecil.',
  },
  {
    pattern:
      /\b([A-Za-z][\w-]*) could not process the media(?:, please check the media format and try again)?\b/g,
    replacement: (_match, provider) =>
      `${provider} belum bisa memproses media. Periksa format medianya, lalu coba lagi.`,
  },
  {
    pattern:
      /\bThe uploaded media expired before the post was published, please post again\b/g,
    replacement: () =>
      'Media yang diunggah kedaluwarsa sebelum postingan terbit. Kirim postingannya lagi.',
  },
  {
    pattern:
      /\bThe upload session expired before the video was uploaded, please post again\b/g,
    replacement: () =>
      'Sesi unggahan kedaluwarsa sebelum videonya terunggah. Kirim postingannya lagi.',
  },
  {
    pattern: /\bCould not start the video upload, please try again\b/g,
    replacement: () => 'Unggahan video belum bisa dimulai. Coba lagi ya.',
  },
  {
    pattern: /\bFailed to check the video upload status\b/g,
    replacement: () =>
      'Status unggahan video belum bisa diperiksa. Coba lagi beberapa saat lagi.',
  },
  {
    pattern:
      /\b([A-Za-z][\w-]*) may have already published this post, please check your account before posting again to avoid duplicates\b/g,
    replacement: (_match, provider) =>
      `${provider} mungkin sudah menerbitkan postingan ini. Periksa akun kamu sebelum posting lagi supaya tidak duplikat.`,
  },
  {
    pattern:
      /\bPinterest may have already published this pin, please check your account before posting again to avoid duplicates\b/g,
    replacement: () =>
      'Pinterest mungkin sudah menerbitkan pin ini. Periksa akun kamu sebelum posting lagi supaya tidak duplikat.',
  },
  {
    pattern:
      /\bFacebook may have already published part of the story, please check your page before posting again to avoid duplicates\b/g,
    replacement: () =>
      'Facebook mungkin sudah menerbitkan sebagian story ini. Periksa halaman kamu sebelum posting lagi supaya tidak duplikat.',
  },
  {
    pattern: /\bChannel not found\b/g,
    replacement: () =>
      'Channel tidak ditemukan. Periksa akun yang terhubung, lalu coba lagi.',
  },
  {
    pattern: /\bLocation not found\b/g,
    replacement: () =>
      'Lokasi tidak ditemukan. Pilih lokasi lain atau hubungkan ulang akunnya.',
  },
  {
    pattern: /\bTumblr blog not found\b/g,
    replacement: () =>
      'Blog Tumblr tidak ditemukan. Periksa akun Tumblr yang terhubung, lalu coba lagi.',
  },
  {
    pattern: /\bPage not found in your accounts\b/g,
    replacement: () =>
      'Halaman tidak ditemukan di akun kamu. Pilih halaman lain atau hubungkan ulang akunnya.',
  },
  {
    pattern: /\bInvalid LinkedIn company URL\b/g,
    replacement: () =>
      'URL perusahaan LinkedIn tidak valid. Periksa URL-nya, lalu coba lagi.',
  },
  {
    pattern: /\bInvalid LinkedIn page\b/g,
    replacement: () =>
      'Halaman LinkedIn tidak valid. Pilih halaman lain atau hubungkan ulang akunnya.',
  },
  {
    pattern: /\bCould not load the LinkedIn profile\b/g,
    replacement: () =>
      'Profil LinkedIn belum bisa dimuat. Coba lagi beberapa saat lagi.',
  },
  {
    pattern:
      /\bYour Facebook user has no permission to manage this page\. Ask a page admin for full content access, then reconnect the channel\b/g,
    replacement: () =>
      'Pengguna Facebook kamu tidak punya izin mengelola halaman ini. Minta admin halaman memberi akses konten penuh, lalu hubungkan ulang akunnya.',
  },
  {
    pattern:
      /\bThis Google account has no YouTube channel, please create one or connect the Google account that owns your channel\b/g,
    replacement: () =>
      'Akun Google ini tidak punya channel YouTube. Buat channel dulu atau hubungkan akun Google pemilik channel kamu.',
  },
  {
    pattern:
      /\bThe selected channel does not belong to the connected Discord server\b/g,
    replacement: () =>
      'Channel yang dipilih tidak ada di server Discord yang terhubung. Pilih channel lain, lalu coba lagi.',
  },
  {
    pattern:
      /\bThe selected post type is not available on the connected WordPress site\b/g,
    replacement: () =>
      'Jenis postingan yang dipilih tidak tersedia di situs WordPress yang terhubung. Pilih jenis lain, lalu coba lagi.',
  },
  {
    pattern:
      /\bGoogle did not confirm the post creation\. Please try again\.?/g,
    replacement: () =>
      'Google belum mengonfirmasi postingan dibuat. Periksa akun kamu sebelum posting ulang.',
  },
  {
    pattern: /\bTumblr did not return a valid post response\b/g,
    replacement: () =>
      'Tumblr tidak mengirim respons postingan yang valid. Periksa akun kamu, lalu coba lagi.',
  },
  {
    pattern: /\bReddit media upload did not return a location\b/g,
    replacement: () =>
      'Unggahan media Reddit tidak mengirim lokasi file. Coba lagi dengan media lain.',
  },
  {
    pattern:
      /\bReddit took too long to answer, please check your account before posting again\b/g,
    replacement: () =>
      'Reddit terlalu lama menjawab. Periksa akun kamu sebelum posting lagi.',
  },
  {
    pattern:
      /\bTelegram could not download your media file, please check the file and try again\b/g,
    replacement: () =>
      'Telegram tidak bisa mengunduh file media kamu. Periksa filenya, lalu coba lagi.',
  },
  {
    pattern: /\bLinkedIn answered without a media status\b/g,
    replacement: () =>
      'LinkedIn tidak mengirim status media. Coba lagi beberapa saat lagi.',
  },
  {
    pattern: /\bThe file is corrupted and cannot be uploaded\b/g,
    replacement: () =>
      'File-nya rusak sehingga tidak bisa diunggah. Coba ekspor atau kirim file lain.',
  },
  {
    pattern: /\bFarcaster is not configured: set ([A-Z_]+) and ([A-Z_]+)\b/g,
    replacement: (_match, first, second) =>
      `Farcaster belum dikonfigurasi di server. Hubungi admin untuk mengisi ${first} dan ${second}.`,
  },
  {
    pattern: /\bCould not load the TikTok business account\b/g,
    replacement: () =>
      'Akun TikTok Business belum bisa dimuat. Hubungkan ulang akunnya, lalu coba lagi.',
  },
  {
    pattern: /\bCould not refresh the TikTok access token\b/g,
    replacement: () =>
      'Token akses TikTok belum bisa diperbarui. Hubungkan ulang akunnya, lalu coba lagi.',
  },
  {
    pattern:
      /\bTikTok did not return an authorization code, the authorization was not completed\b/g,
    replacement: () =>
      'TikTok tidak mengirim kode otorisasi, jadi proses otorisasi tidak selesai. Ulangi menghubungkan akunnya.',
  },
  {
    pattern: /\bCould not authenticate the TikTok business account\b/g,
    replacement: () =>
      'Akun TikTok Business belum bisa diautentikasi. Hubungkan ulang akunnya, lalu coba lagi.',
  },
  {
    pattern: /\bRegistration failed\b/g,
    replacement: () =>
      'Pendaftaran gagal. Coba lagi atau hubungkan ulang akunnya.',
  },
  {
    pattern: /\bFailed to get profile\b/g,
    replacement: () =>
      'Profil belum bisa diambil. Coba lagi beberapa saat lagi.',
  },
  {
    pattern: /\bFailed to create MeWe post\b/g,
    replacement: () =>
      'Postingan MeWe gagal dibuat. Periksa isi postingannya, lalu coba lagi.',
  },
  {
    pattern: /\bFailed to create post\b/g,
    replacement: () =>
      'Postingan gagal dibuat. Periksa isi postingannya, lalu coba lagi.',
  },
  {
    pattern: /\bFailed to create comment\b/g,
    replacement: () =>
      'Komentar gagal dibuat. Periksa isi komentarnya, lalu coba lagi.',
  },
  {
    pattern: /\bInstagram token exchange failed\b/g,
    replacement: () =>
      'Penukaran token Instagram gagal. Hubungkan ulang akun Instagram kamu.',
  },
];

const applyRules = (text: string, rules: Rule[]) =>
  rules.reduce(
    (current, rule) => current.replace(rule.pattern, rule.replacement),
    text
  );

const appendSentence = (text: string, sentence: string) => {
  const trimmed = text.trimEnd();
  return `${trimmed}${/[.!?…]$/.test(trimmed) ? ' ' : '. '}${sentence}`;
};

const translateLine = (line: string) => {
  let publishMatched = false;
  let translated = line.replace(
    /An error occurred while posting( comments)? on ([^:\n]+)/g,
    (_match, comments, provider) => {
      publishMatched = true;
      return `Gagal menerbitkan${comments ? ' komentar' : ''} di ${String(
        provider
      ).trim()}`;
    }
  );

  translated = applyRules(translated, customValidationRules);
  translated = applyRules(translated, validationRules);
  translated = applyRules(translated, providerRules);

  if (
    publishMatched &&
    !/coba lagi|posting ulang|posting lagi/i.test(translated)
  ) {
    translated = appendSentence(
      translated,
      'Periksa pengaturan akun atau isi postingannya, lalu coba lagi.'
    );
  }

  return translated;
};

export const translateError = (text: string): string => {
  if (!text) {
    return text;
  }

  return text.split('\n').map(translateLine).join('\n');
};
