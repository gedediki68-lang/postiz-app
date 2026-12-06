# Panduan Penerjemahan Bot Telegram ke Bahasa Indonesia (wajib diikuti semua agen)

## Tujuan
Semua teks yang terlihat pengguna di bot Telegram menjadi Bahasa Indonesia yang **ramah untuk pemula** (newbie-friendly). Logika, alur, dan perilaku TIDAK berubah sama sekali.

## Aturan keras
1. **JANGAN pernah menerjemahkan/mengubah:**
   - `callback_data` (mis. `post:toggle:`, `settings:open:`) — ini token mesin
   - nama perintah slash (`/post`, `/help`, dst.) — tetap bahasa Inggris pendek
   - key Redis, nama provider, enum value yang dikirim ke backend (`everyone`, `draft`, dst.)
   - format tanggal yang diminta `YYYY-MM-DD HH:mm` (tapi penjelasannya diterjemahkan)
   - struktur template literal dan escape HTML
2. **YANG diterjemahkan:** semua string yang dikirim ke pengguna — pesan, label tombol, toast `answerCallbackQuery`, deskripsi perintah di menu.
3. Logika kondisional, urutan array, join, slice — tidak berubah. Hati-hati dengan `.length` pada string yang diterjemahkan: pesan bahasa Indonesia cenderung lebih panjang, pastikan tidak melebihi batas yang ada (4000/64 byte). Label tombol harus pendek.
4. TypeScript harus tetap valid: hati-hati apostrof/kutip dalam string.

## Gaya bahasa
- Gunakan **"kamu"** (bukan "Anda") — ramah dan tidak kaku.
- Kalimat pendek, aktif, sehari-hari. Hindari jargon: "channel" boleh dipakai (atau "akun/kanal sosial media"), "post" = "postingan", "schedule" = "jadwal", "draft" tetap "draf".
- **Setiap prompt input WAJIB menyertakan contoh.** Contoh: `Kapan mau diterbitkan? Ketik tanggal dan jam seperti ini: 2026-12-25 14:30 (zona waktu kamu: Asia/Jakarta). Ketik /cancel untuk batal.`
- **Setiap pesan error WAJIB memberi tahu apa yang harus dilakukan selanjutnya.**
- Pesan sukses menyebutkan apa yang terjadi + langkah berikutnya yang masuk akal.

## Emoji (secukupnya, untuk pemindaian cepat di tombol)
- ✈️ terbitkan sekarang, 📅 pilih jadwal, ⏰ slot berikutnya, 📝 draf, ✏️ edit, 🗑 hapus, ➕ tambah, ⚙️ pengaturan, 📊 analitik, 🔗 hubungkan, ✅ aktif/centang, ❌ batal/tolak, 🔍 cari, 🖼 media/gambar, 🎬 video, 🔔 notifikasi, 🔄 ulangi/refresh, 👥 tim, 🏢 organisasi, 🏷 tag, ✍️ tanda tangan, 📦 set, 🔙 kembali
- Maksimal satu emoji per tombol, di depan teks. Jangan emoji di dalam teks pesan kecuali 1-2 untuk judul.
- Checkbox tombol channel tetap memakai `[x]`/`[ ]` agar tidak merusak logika yang membaca prefix? TIDAK — prefix itu dirender bukan diparse, tapi untuk konsistensi visual pertahankan format yang sudah ada kecuali jelas aman.

## Contoh terjemahan
- `Your post is being published on:` → `Postingan kamu sedang diterbitkan di:`
- `Select at least one channel.` → `Pilih minimal satu akun dulu ya — ketuk nama akunnya di daftar.`
- `This post cannot be published on:` → `Postingan ini belum bisa diterbitkan di:` lalu lanjutan `Perbaiki pengaturannya atau ubah postingannya, lalu coba lagi.`
- `Save as draft` → `📝 Simpan sebagai draf`
- `The webhook was added.` → `Webhook berhasil ditambahkan. Sekarang Postiz akan mengirim kabar ke URL kamu setiap ada postingan terbit.`

## Pemeriksaan mandiri sebelum selesai
- Tidak ada string Inggris yang tersisa di file kamu (kecuali yang dilarang terjemah). Cari dengan mata: kata "Your", "The ", "Send ", "Select ", "This ", "Choose", "was added/deleted/saved".
- `npx prettier --check` file yang kamu edit bersih.
