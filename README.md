# Workspace

Aplikasi desktop Windows untuk pemrograman multi-agen: satu tujuan dikirim ke **Coordinator**, dipecah menjadi tugas di papan, lalu dikerjakan paralel oleh agen Codex, harness ACP (OpenCode, Gemini CLI, Qwen Code, Claude Code ACP), dan kartu terminal CLI asli. Setiap agen bekerja di git worktree sendiri, berbagi catatan di `MEMORY.md`, dan hasilnya digabung hanya saat kamu memilih **Merge**.

Versi: **1.0.0** · Lisensi: **Apache-2.0** · Riwayat perubahan: [CHANGELOG.md](CHANGELOG.md)

Dokumentasi lain:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — arsitektur modul dan alur data
- [docs/ORCHESTRATOR.md](docs/ORCHESTRATOR.md) — koordinator aktif, delegasi, skema, pengawasan, adapter memori
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — pengembangan, pengujian, build peluncur, rilis
- [NOTICE](NOTICE) — atribusi komponen pihak ketiga

## Tangkapan layar

Papan tugas dengan 3/3 tugas selesai, ringkasan koordinator, dan laporan tiap tugas. Nama proyek disamarkan:

![Board Workspace](docs/screenshots/board.png?v=2)

Kanvas agen dengan delapan agen — Coordinator, QA, planner dan OpenCode, Frontend Claude Code, backend dan Codex, serta Command Prompt. Nama proyek disamarkan:

![Agents Workspace](docs/screenshots/agents.png?v=2)

## Workspace Desktop · Windows

Antarmuka memakai bahasa Inggris. Teks yang kamu ketik tidak diterjemahkan, dan agen menjawab dalam bahasa yang kamu pakai.

Ekstrak seluruh ZIP, buka folder aplikasi, lalu klik dua kali **Workspace.exe** (atau **Mulai Workspace.cmd**). Workspace.exe dapat disematkan ke taskbar atau Start, dan folder proyek bisa diseret ke ikonnya. Biarkan exe tetap di folder aplikasi karena ia menjalankan desktop.mjs dengan Node.js yang terpasang. Bila gagal dimulai, pesan kesalahan tampil dan log kesalahan Node.js tersimpan terpisah di %LOCALAPPDATA%\Astra\workspace-*.log. Untuk membuat ulang exe jalankan `powershell -File launcher\build.ps1`. Workspace membutuhkan Node.js 24, Git, Microsoft Edge dan Codex CLI. Untuk langsung membuka proyek, seret folder Git ke peluncur. Jika Edge tidak terdeteksi, peluncur mencoba browser bawaan. Astra.cmd tetap tersedia untuk pengguna CLI.

## Satu tim lintas penyedia

Pilih **Team** untuk mengirim satu tujuan ke Coordinator. Pilihan di bawah prompt Team mengatur Coordinator. Atur model, akun, dan peran pekerja melalui pengaturan masing-masing kartu. Menu Codex mengikuti katalog profil yang aktif. Jika ada perubahan akun, buka **Board** dan klik **Refresh**.

Board menampilkan status tiap kartu. Terminal biasa hanya untuk penggunaan manual. Claude Code membutuhkan login. Status OpenCode terpasang belum menjamin akses ke setiap model. Layanan yang dipilih pada kartu dapat menggunakan kuota atau menimbulkan biaya sesuai akun penyedia.

Pekerja menerima hasil prasyarat dan catatan bersama. Jika penyedia gagal saat cabang masih bersih, sistem mencoba pekerja lain yang tersedia, maksimal tiga pekerja berbeda per tugas. Pekerjaan parsial, konflik Git, dan terminal yang masih aktif perlu ditinjau manual. Untuk mencoba lagi, buka **Board** lalu **Resume unfinished tasks**. Periksa hasil sebelum memilih **Merge into project**.

## Koordinator aktif

Coordinator tidak hanya memecah tujuan menjadi tugas, tetapi juga mengawasi tim selama papan berjalan. Setiap tugas dikirim ke agen yang cocok sebagai instruksi lengkap berisi tujuan, ringkasan rencana, hasil tugas prasyarat, catatan serah terima, penunjuk shared memory, dan protokol `ASK:`.

- **Komisi dan prompt**: Coordinator menulis prompt khusus per tugas (`prompt` pada rencana) dan bisa memilih agen tujuan (`assign` atau field `agent` berisi nama agen saat merencanakan). Tanpa prompt khusus, rincian tugas dipakai sebagai prompt. Roster agen tim selalu ada di konteks Coordinator.
- **Delegasi dari chat Coordinator**: saat kamu mengobrol langsung dengan Coordinator (kartu Coordinator atau kotak bawah dengan target Coordinator) dan memintanya memakai agen lain, Coordinator menulis blok `<delegate agent="nama-agen">prompt</delegate>` di jawabannya. Workspace mengirim prompt itu ke kartu agen tersebut (misalnya kartu terminal OpenCode yang sudah terbuka, atau agen terstruktur), mencatatnya di aktivitas tim dan log orchestrator, lalu menghapus blok dari jawaban yang tampil. Format `DELEGATE nama: ...` dan blok kode `delegate` juga dikenali.
- **Pertanyaan agen (`ASK:`)**: agen menulis baris `ASK: ...` saat menemui kebuntuan. Pertanyaan masuk ke kotak masuk Coordinator, ditampilkan di Board, dan Coordinator menjawab lewat kotak masuk agen.
- **Pesan langsung**: Coordinator dapat mengirim `message` ke agen (langsung bila agen senggang, diantrekan ke kotak masuk agen bila sedang sibuk), menambah tugas (`add`), mengulang tugas (`retry`), menghentikan atau membatalkan tugas (`stop`/`cancel`), menulis `note`, dan mengumumkan `report` yang tampil sebagai pemberitahuan di Board.
- **Ritme pengawasan**: Coordinator diminta meninjau papan setelah rencana dibuat, saat ada pertanyaan agen atau tugas gagal, saat pengguna mengirim arahan, saat papan macet (sekali per kemacetan), dan berkala setiap `superviseEvery` milidetik (bawaan 45000; `0` mematikan pengawasan berkala). Putaran dibatasi `maxSuperviseRounds` (bawaan 24) dan pengawasan saat macet dibatasi `maxStalledRounds` (bawaan 1).
- **Mengarahkan saat berjalan**: ketik di kotak bawah dengan target **Team** saat papan berjalan untuk mengirim arahan ke Coordinator. Tombol **Ask coordinator for status** meminta laporan status. Tombol **Cancel** menghentikan satu tugas.
- **Tampilan Board**: bilah kemajuan dan jumlah tugas (selesai / berjalan / antre / terblokir), lama waktu dan aktivitas terakhir tiap tugas, daftar pertanyaan agen, catatan aktivitas Coordinator, serta pemberitahuan Coordinator.

### Penyesuaian shared memory

Penyimpanan shared memory dapat diganti tanpa mengubah format `MEMORY.md` maupun protokol `DONE <kunci>` dari kartu CLI. Berikan objek `memoryStore` ke `Team` (atau opsi `memory` ke `buildDesktop`) dengan method opsional:

- `read()` → teks memori saat ini
- `write(teks)` → mengganti seluruh isi memori
- `append(teks)` → menambah teks di akhir memori

Tanpa `memoryStore`, tim memakai berkas `MEMORY.md` di folder shared memory seperti biasa. Opsi `superviseEvery`, `superviseQuiet`, `maxSuperviseRounds`, dan `maxStalledRounds` dapat diberikan ke `Team` atau `buildDesktop`.

## Penggunaan pertama

1. Pilih **Open Git project** dan masukkan repo tepercaya yang sudah punya commit.
2. Buka **Accounts** (ikon gerigi). Akun `default` memakai login Codex biasa. Tambahkan ID seperti `satu` untuk login ChatGPT lain.
3. Tab **Agents** menampilkan Coordinator dan kartu pekerja. Kartu terstruktur menggunakan Codex atau ACP. Kartu terminal menjalankan CLI sesuai program yang dipilih.
4. **Chat langsung**: ketik di kotak panel agen lalu tekan Enter. Pesan yang dikirim saat agen bekerja masuk antrean. Tombol kotak merah menghentikan giliran.
   Untuk mengedit langsung, ketik di kartu **Coordinator** atau pilih **Coordinator** di kotak bawah. Koordinator bekerja di worktree sendiri dan menyimpan perubahan pada cabangnya. Klik **View changes**, lalu **Merge into project** untuk menggabungkan hasil. **Merge all** juga menyertakan cabang Koordinator. Sesi lama yang memakai folder proyek akan dimulai ulang saat pertama digunakan.

5. **Tugas tim**: tulis tujuan di kotak bawah dengan target **Team**. Coordinator memecahnya menjadi tugas di tab **Board**. Tugas tanpa ketergantungan dikerjakan **paralel** oleh agen yang perannya cocok, dan tiap agen bisa memakai akun berbeda. Tugas yang bergantung pada tugas lain menunggu, lalu menerima hasil branch tugas tersebut. Setelah semua selesai, koordinator menulis laporan.
6. **Worktree per agen**: setiap agen bekerja di git worktree dan branch sendiri (`workspace/<nama>-xxxx`) di %LOCALAPPDATA%\Astra\worktrees. Proyek asli tidak berubah sampai kamu memilih **View changes**, lalu **Merge** (per agen), atau **Merge all into project** di tab Board. Gabungan membuat merge commit di branch aktif proyek. Proyek harus bebas perubahan terlacak yang belum di-commit, dan bila ada konflik, merge dibatalkan.
7. **Shared memory**: semua agen membaca `MEMORY.md` bersama di setiap giliran, apa pun akun yang dipakai, dan menulis temuan, keputusan dan antarmuka di sana. Tab **Memory** menampilkan dan mengedit file ini beserta aktivitas tim. Lokasinya %LOCALAPPDATA%\Astra\memory\<hash proyek>\MEMORY.md.
8. **Sandbox**: agen berjalan otomatis tanpa dialog persetujuan, tetapi di dalam sandbox Windows Codex (workspace-write). Agen hanya bisa menulis ke worktree-nya sendiri dan ke folder shared memory, tanpa akses jaringan. Atur nama, peran, akun, model, effort, skill dan instruksi khusus lewat tombol tiga titik di panel.
9. Saat kuota habis, agen Codex terstruktur dapat beralih ke profil kompatibel yang sudah login. Model yang dipilih tetap dipertahankan. Terminal menggunakan profil saat proses dimulai.

## Kartu CLI asli

Kartu bawaan adalah CLI aslinya, masing-masing dengan logonya: **Codex**, **Claude Code** (memakai CLI yang ikut terpasang dengan aplikasi Claude desktop, atau `claude` di PATH), dan **OpenCode**. Setiap kartu berjalan di terminal dan git worktree sendiri, dan langsung menyala saat Workspace dibuka. Ketik langsung di kartu seperti di terminal biasa.

- Codex berjalan dengan `-s workspace-write -a on-request`, dan worktree kartunya dipercaya otomatis (tanpa dialog Trust, tanpa mengubah `config.toml`).
- Claude Code berjalan dengan `--permission-mode acceptEdits` dan bisa mengakses folder shared memory.
- OpenCode berjalan dengan `--auto` dan model pilihanmu.
- Tujuan tim dipecah oleh Coordinator, lalu setiap tugas ditempel ke kartu CLI yang cocok. CLI menandai tugas selesai dengan menulis `DONE t1-<kode>: ...` ke shared memory. Bisa juga lewat tombol **Mark done** di tab Board.
- Kalau CLI sedang menampilkan dialog (Trust, tema, login), tugas menunggu sampai kamu menjawabnya di kartu.
- Agen terstruktur (tampilan chat lama) tetap tersedia lewat **Add → Structured agent**.

## Harness, terminal dan tata letak

- **Harness agen tim**: setiap agen bisa memakai **Codex** (akun ChatGPT, lewat `codex app-server`) atau harness **ACP** (Agent Client Protocol). Harness yang terdeteksi otomatis: OpenCode (`opencode acp`, ratusan model dari semua provider yang sudah kamu login di OpenCode), Gemini CLI, Qwen Code, dan Claude Code ACP bila terpasang. Pilih harness, model (ketik untuk mencari) dan effort lewat tombol tiga titik di kartu. Agen dengan harness berbeda bekerja paralel di papan tugas yang sama, berbagi shared memory yang sama, dan hasilnya digabung dengan cara yang sama.
- Harness ACP tidak punya sandbox Codex. Workspace menyetujui izin alat secara otomatis, tetapi menolak alat yang menyentuh path di luar worktree agen dan folder shared memory. Mode `plan` digunakan saat merencanakan dan merangkum tugas tim.
- **Kartu terminal**: tombol terminal di kanan atas menambah terminal sungguhan (PTY) untuk PowerShell, CMD, WSL, Codex CLI, OpenCode, CLI agen lain yang terpasang, atau perintah kustom. Ketik langsung di kartu, atau kirim dari kotak bawah dengan memilih terminal sebagai target. Terminal berjalan di worktree-nya sendiri, jadi perubahannya bisa dilihat dan digabung seperti agen lain. Lokasi shared memory diberikan lewat variabel `WORKSPACE_MEMORY`, dan instruksi tim diberikan ke Codex CLI, OpenCode dan Claude Code.
- **Kanvas bebas**: seret judul kartu untuk memindahkannya ke mana saja (kartu boleh bertumpuk; yang diklik naik ke depan). Tarik sisi atau sudut mana pun untuk mengubah ukuran. Kartu menempel otomatis ke tepi kartu lain dan tepi kanvas; tahan Alt untuk menaruhnya tanpa magnet. Klik dua kali judul untuk memaksimalkan. Kanvas bisa digulir bila kartu melewati layar. Posisi tersimpan per proyek. Tombol kisi menyusun ulang kartu dengan 1–4 kolom, dan tombol putar mengembalikan susunan bawaan.
- Kartu terminal butuh paket npm `@lydell/node-pty` dan `@xterm/xterm` (sudah ada di `node_modules`). Bila folder aplikasi disalin tanpa node_modules, jalankan `npm install` di folder aplikasi.

## Akun, token dan limit

Sidebar **Accounts** menampilkan limit setiap akun seperti yang dilaporkan Codex, biasanya jendela 5 jam dan mingguan, atau 30 hari untuk paket free. Limit dilengkapi waktu reset dan jumlah token hari ini. Klik akun atau tombol pengaturan untuk melihat email, paket, token 7 hari dan total, mengganti nama tampilan akun (ikon pensil), atau memperbarui limit. Nama tampilan tersimpan di %LOCALAPPDATA%\Astra\profile-names.json dan catatan token di usage.json. ID akun asli tidak berubah.

**Akun Claude.** Di dialog **Accounts**, pilih Provider **Claude (Claude Code)**, isi ID akun, lalu klik **Add account**. Jendela konsol `claude auth login` akan terbuka; selesaikan login di sana dan di browser. Setiap akun Claude punya folder config sendiri (`%LOCALAPPDATA%\Astra\claude-profiles\<id>`, lewat `CLAUDE_CONFIG_DIR`), sedangkan akun `default` memakai `~/.claude`. Pilih akun untuk tiap kartu Claude Code di pengaturan kartu (ikon titik tiga). Limit Claude tidak ditampilkan karena Claude Code tidak melaporkannya.

Di kotak bawah, pilih target (tim atau satu agen), akun, model, effort dan skill. Pilihan ini menimpa pengaturan agen. Tekan Enter untuk mengirim, Shift+Enter untuk baris baru.

## Operasi lokal

Antarmuka Edge menggunakan server Node di 127.0.0.1 dengan port acak dan akses khusus sesi. Jangan membagikan URL sesi. Tombol daya di bawah sidebar menghentikan server saat tidak ada pekerjaan. Jika jendela ditutup, server berhenti setelah tidak ada aktivitas, koneksi, atau pekerjaan berjalan. Tunggu sekitar 30 detik sebelum membuka ulang proyek yang sama. Jangan menjalankan CLI dan desktop pada repo yang sama bersamaan.

Data sesi tidak dienkripsi. Proyek dan prompt yang dikirim ke model dapat mengandung materi privat. Gunakan proyek yang tepercaya dan hindari menaruh rahasia dalam file terlacak. Kuota model berlaku untuk diskusi maupun pekerjaan. Penggunaan token dapat tinggi jika banyak konteks perlu diproses. Pengaturan dan catatan lokal berada di %LOCALAPPDATA%\Astra.

## Pengujian tanpa model

Dari folder aplikasi jalankan `node --test tests/*.test.mjs`. Tes memakai repositori sementara, Codex tiruan dan remote Git lokal. Uji ini tidak memublikasikan kode ke GitHub.

---


# Panduan CLI Workspace

CLI Workspace menjalankan beberapa agen Codex dari satu terminal Windows. Satu instruksi menghasilkan satu kandidat perubahan dan, jika GitHub diaktifkan untuk proyek tersebut, satu pull request. Pengguna memutuskan merge.

## Mulai dalam satu menit

Ekstrak seluruh ZIP. Buka Astra.cmd atau seret folder repositori Git ke Astra.cmd. Gunakan Node.js 24, Git dan Codex CLI yang mendukung exec --json --no-subagents. GitHub CLI untuk Windows x64 disertakan di github/bin bersama lisensinya. Program memakai Node bawaan tanpa npm install.

Ketik /demo untuk menjalankan rangkaian tes dengan agen tiruan dan remote Git lokal. Tidak ada pemakaian model atau publikasi ke GitHub. Tunggu hingga hasil tes muncul.

Untuk memakai proyek sendiri, ketik satu baris per perintah. Ganti jalur dan skrip tes dengan milik proyekmu.

    /cd D:\Proyek\toko
    /accounts
    /agents 2
    /check node tests/check.mjs
    Tambahkan ekspor CSV sesuai filter pesanan. Sertakan tes untuk filter kosong.

Gunakan /login default bila profil utama belum masuk. Buka proyek yang memiliki commit awal. Skrip tes harus sudah ada pada revisi Git yang dipilih atau kandidat akhir. /check menambahkan pemeriksaan wajib ke konfigurasi proyek. /checks menampilkan daftar dan /check clear mengosongkannya untuk tugas berikutnya. Tes awal yang gagal dilaporkan terpisah. Semua tes akhir harus lulus.

## Apa yang terjadi pada kode

1. CLI Workspace membaca HEAD, perubahan staging, perubahan lokal dan berkas baru. Satu folder shared dibuat dari berkas terlacak di HEAD. Seluruh agen satu tugas menggunakan folder ini. Folder asli dan index pengguna tidak dipakai untuk menyunting kode.
2. Manajer memilih peran dan mengatur dependensi. Peran yang tersedia mencakup Frontend, Backend, Data, QA, Architecture, Docs dan Engineering. Slot membatasi jumlah pekerjaan paralel. Tugas yang menyentuh berkas sama diurutkan. Satu agen juga dapat menjalankan beberapa tugas bergiliran.
3. Codex diminta bekerja read-only dan menyerahkan usulan perubahan terstruktur. Write Manager memeriksa penugasan, izin, versi, kepemilikan dan status pembekuan. File lama yang dihapus atau diubah oleh pengguna dilindungi, termasuk berkas yang sudah di-stage. Untuk konflik, selesaikan sendiri di repo asal dan mulai tugas baru dari revisi yang sesuai.
4. QA menjalankan pemeriksaan terdaftar di salinan bersih terpisah. Reviewer memakai proses baru. Jika gagal, agen pemilik mendapat dua upaya, senior dua dan kepala divisi satu. Masalah identik tanpa perubahan dapat naik tingkat lebih awal. /resolve ID arahan membuka kembali tugas setelah keputusan pengguna.
5. Saat status ready, gunakan /diff untuk daftar perubahan, /diff nama/file untuk isi hasil, dan /notes untuk laporan. /status menampilkan jalur folder kerja. Untuk memeriksa hasil lokal buka folder tersebut tanpa mengeditnya. CLI Workspace tidak menyalin perubahan ke direktori asli secara otomatis. Hasil dapat dipublikasikan lewat /publish.
6. Untuk pekerjaan berikutnya, mulai dari HEAD yang sudah diperbarui. Setiap prompt baru adalah permintaan mandiri. Jika tugas sebelumnya tertunda, /resume melanjutkannya atau gunakan !new diikuti spasi dan permintaan baru.

## Tim dan biaya

    /login studio
    /team default,default,studio
    /tasks
    /log

Nama profil tambahan dimulai huruf kecil dan boleh berisi huruf kecil, angka, tanda hubung atau garis bawah. Gunakan hanya profil yang diizinkan mengakses seluruh materi proyek. Daftar di atas memberi dua slot kepada default dan satu kepada studio. /agents 3 memberi tiga slot pada profil pertama. Satu sampai delapan slot didukung. Jumlah tugas nyata ditentukan oleh manajer. Agen dalam satu akun berbagi kuota. Token cache termasuk dalam token masuk.

Jika proses gagal, CLI Workspace bisa menugaskan ulang ke profil berwenang dalam tim. Jika tak ada profil yang siap, tugas disimpan. /pause menghentikan permintaan model aktif, /resume memeriksa checkpoint lalu melanjutkan. Tahap Git dan operasi berkas sinkron diselesaikan terlebih dahulu. /list menampilkan sesi, /open ID membukanya. Jangan mengubah isi direktori kerja CLI Workspace selama proses.

Untuk cadangan berbayar, set ASTRA_MODEL dan ASTRA_KEY dalam lingkungan proses sebelum membuka aplikasi. ASTRA_URL opsional, bawaan https://api.openai.com/v1. Saat semua profil gagal, /api menampilkan informasi permintaan. /api setuju memberi izin sekali untuk tugas terkait jika ChatGPT masih gagal. Konteks dapat mencakup kode dan hasil tes. API hanya mendapat konteks teks terbatas. Izin tidak disimpan ke sesi.

## Pemeriksaan proyek

/check node tests/check.mjs menjalankan satu skrip mandiri dengan izin baca Node untuk direktori bersih. Tidak ada instalasi dependensi otomatis. Gunakan hanya pada repositori dan skrip yang dipercaya. Model izin Node bukan isolasi untuk kode berbahaya. Jangan menyimpan rahasia dalam file Git. Hindari proyek yang membutuhkan kredensial dalam tes.

Untuk perintah lain, gunakan image Docker tepercaya yang memiliki sh, cp, runtime dan dependensi yang diperlukan. Contoh di bawah membutuhkan image yang telah disiapkan. Tiap perintah memakai salinan sementara sendiri dengan jaringan container dimatikan dan waktu maksimal tiga menit. Jika build dan tes saling bergantung, gabungkan dalam satu skrip proyek.

    /check docker image-proyek:1 sh ci/verify.sh

CLI Workspace tidak menebak perintah build, lint atau tes. Daftarkan semua pemeriksaan yang diwajibkan proyek. Perintah dipisahkan berdasarkan spasi tanpa ekspansi shell oleh CLI Workspace.

## GitHub

    /github login
    /github on main

Pilih branch tujuan yang sesuai atau gunakan /github on untuk branch default. Pastikan akun GitHub punya akses membuat branch dan PR serta Git dapat melakukan push ke origin. CLI Workspace mendukung satu origin github.com melalui HTTPS atau SSH. HEAD awal harus sama dengan ujung branch tujuan. Perintah /github on mengaktifkan publikasi otomatis untuk tugas berikutnya pada proyek ini. /github off menonaktifkannya. Konfigurasi disimpan per repositori.

CLI Workspace memakai indeks Git sementara dan commit-tree. Hook commit lokal tidak dijalankan. Proyek yang mensyaratkan hook tambahan perlu menjalankan pemeriksaan setara dalam proses QA. Pastikan aturan repository, identitas Git dan izin publikasi sesuai sebelum mengaktifkannya. Push menargetkan branch fitur baru dan tidak memakai force. CLI Workspace tidak melakukan merge otomatis.

Jika push terputus, /resume memeriksa commit remote dan PR yang sudah ada. Jika pembuatan PR belum terkonfirmasi, teliti status di GitHub sebelum /retry-pr. Gunakan /ci untuk melihat hasil pemeriksaan GitHub, status review dan URL. Hasil pemeriksaan lokal dan CI GitHub terpisah.

## Data lokal dan batasan

Folder %LOCALAPPDATA%\Astra\factory berisi SQLite, log, prompt, salinan kode dan keluaran tes yang tidak dienkripsi. Folder dapat membesar selama pemakaian. Profil tambahan ada di %LOCALAPPDATA%\Astra\profiles dan login dikelola Codex. Jangan membagikan kedua direktori. Satu terminal CLI Workspace boleh mengendalikan satu proyek pada satu waktu.

Versi ini menargetkan proyek teks kecil hingga menengah. Batas pembacaan objek Git satu revisi 128 MiB. Tautan simbolik, submodule, file biner untuk diedit, dan jalur ambigu tidak didukung. Maksimal 30 tugas dan 32 usulan berkas per respons. Isi usulan per berkas dibatasi kurang dari 512.000 byte. Konteks yang besar dapat melebihi kemampuan model. Instruksi AGENTS.md, .github, konfigurasi sensitif tertentu dan file kunci dilindungi dari penulisan. Hindari menyimpan rahasia dalam berkas terlacak. Periksa diff dan hasil CI sebelum merge.

GitHub CLI 2.108.0 dari https://github.com/cli/cli/releases/tag/v2.108.0 disertakan dengan lisensi di github/LICENSE. ZIP distribusi upstream untuk Windows amd64 memiliki SHA-256 fbf16c540c4c167fd0b55da15e52cd62ee47a36bdb54e3092583699eff301ef7.

## Lisensi

Copyright 2026 Haikal Satrio.

Kode ini dilisensikan di bawah **Apache License, Version 2.0**. Kamu boleh menggunakan, memodifikasi, dan mendistribusikan kode ini sesuai ketentuan lisensi tersebut. Salinan lengkap ada di [LICENSE](LICENSE); atribusi komponen pihak ketiga ada di [NOTICE](NOTICE).

