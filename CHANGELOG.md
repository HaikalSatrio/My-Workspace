# Changelog

Semua perubahan penting proyek ini dicatat di berkas ini. Format mengikuti [Keep a Changelog](https://keepachangelog.com/id/1.1.0/) dan penomoran versi mengikuti [Semantic Versioning](https://semver.org/lang/id/).

## [1.0.0] - 2026-12-21

Rilis publik pertama Workspace (AstraFactory): aplikasi desktop multi-agen untuk pemrograman.

### Ditambahkan

- **Tim lintas penyedia**: Coordinator dan kartu pekerja terstruktur (Codex, harness ACP seperti OpenCode, Gemini CLI, Qwen Code, Claude Code ACP) serta kartu terminal CLI asli (Codex, Claude Code, OpenCode, shell) dalam satu kanvas.
- **Worktree per agen**: setiap agen bekerja di git worktree dan branch `workspace/<nama>-xxxx` sendiri; proyek asli berubah hanya lewat **Merge** atau **Merge all into project**.
- **Shared memory**: `MEMORY.md` per proyek dibaca semua agen setiap giliran; dapat diganti lewat adapter `memoryStore` (`read`/`write`/`append`) tanpa mengubah format.
- **Koordinator aktif**: perencanaan tugas, prompt komisi per tugas, penjadwalan paralel dengan dependensi, pemantauan berkala dan berbasis kejadian, aksi `message`/`answer`/`assign`/`add`/`retry`/`stop`/`note`/`report`.
- **Delegasi dari obrolan Coordinator**: blok `<delegate agent="...">`, fenced `delegate`, dan baris `DELEGATE nama:` diteruskan ke kartu agen tujuan (termasuk terminal OpenCode yang sudah terbuka).
- **Papan tugas**: bilah kemajuan, jumlah selesai/berjalan/antre/gagal, waktu dan aktivitas terakhir tiap tugas, tombol **Cancel** dan **Mark done**, daftar pertanyaan agen, log aktivitas orchestrator, pemberitahuan Coordinator, tombol **Ask coordinator for status**, serta pengarahan lewat kotak bawah saat tim berjalan.
- **Protokol `ASK:` dan `DONE`**: agen terstruktur mengajukan pertanyaan lewat baris `ASK:`, kartu CLI menandai selesai lewat baris `DONE <kunci>` di shared memory.
- **Multi-akun dan fallback**: beberapa akun ChatGPT/Codex dan Claude, perpindahan akun/model saat kuota habis, serta penugasan ulang pekerja bila penyedia gagal saat cabang masih bersih.
- **Mode CLI Astra** (`astra.mjs`): alur satu tujuan → kandidat perubahan → QA → review independen → PR GitHub, dengan dukungan pemeriksaan `node`/`docker` dan cadangan API berbayar yang memerlukan persetujuan sekali pakai.
- **Launcher Windows** (`Workspace.exe`), ikon, dan `Mulai Workspace.cmd`.
- **Dokumentasi**: README, `docs/ARCHITECTURE.md`, `docs/ORCHESTRATOR.md`, `docs/DEVELOPMENT.md`, serta lisensi Apache License 2.0.

### Pengujian

- 32 tes otomatis tanpa model (`node --test tests/*.test.mjs`) yang mencakup orkestrasi, koordinator aktif, delegasi, tim paralel, harness ACP, kartu terminal CLI, API desktop, dan alur rilis.

[1.0.0]: https://github.com/HaikalSatrio/My-Workspace/releases/tag/v1.0.0
