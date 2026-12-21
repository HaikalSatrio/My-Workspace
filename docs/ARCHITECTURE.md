# Arsitektur

Workspace adalah aplikasi desktop lokal berbasis Node.js yang menjalankan antarmuka web (Microsoft Edge/browser) di `127.0.0.1` dengan port acak dan token sesi. Semua data proyek tetap di mesin pengguna; model diakses lewat CLI/harness yang sudah login di komputer tersebut.

## Alur besar

```
Pengguna (workspace.html)
        │  HTTP POST /api (token sesi)
        ▼
desktop.mjs ── server lokal, sesi proyek, operasi tim
        │
        ├── team.mjs          tim agen, papan tugas, koordinator aktif, worktree, shared memory
        │       ├── orchestration.mjs   skema & helper murni (rencana, pengawasan, delegasi, progres)
        │       ├── codex.mjs           klien JSON-RPC `codex app-server` (satu proses per akun)
        │       ├── acp.mjs             klien Agent Client Protocol (OpenCode, Gemini, Qwen, Claude Code ACP)
        │       └── terminal            PTY untuk kartu CLI (Codex, Claude Code, OpenCode, shell)
        │
        ├── workspace.mjs     utilitas Git, hash, verifikasi berkas, proteksi berkas pengguna
        ├── harness.mjs       deteksi harness & CLI yang terpasang
        ├── catalog.mjs       katalog model, effort, skill
        ├── providers.mjs     lokasi CLI Codex, profil akun, konfigurasi API
        ├── runtime.mjs       login akun, pemanggilan Codex sekali jalan (dipakai CLI Workspace)
        ├── engine.mjs        mesin CLI Workspace (write manager, QA, reviewer, rilis)
        ├── store.mjs         penyimpanan sesi SQLite (Node `node:sqlite`)
        ├── release.mjs       publikasi branch/PR GitHub lewat `gh`
        └── astra.mjs         antarmuka terminal CLI Workspace
```

## Modul utama

| Berkas | Tanggung jawab |
| --- | --- |
| `desktop.mjs` | Server HTTP lokal, autentikasi origin/token, state sesi proyek, semua operasi API (`team`, `chat`, `supervise`, `assign`, `cancel`, `merge`, `memory`, dll.), dan konstruksi `Team`. Menerima opsi `memory`, `superviseEvery`, `superviseQuiet`, `maxSuperviseRounds`, `maxStalledRounds` untuk pengujian/penyesuaian. |
| `team.mjs` | Inti tim multi-agen: agen terstruktur (Codex/ACP) dan kartu terminal (CLI di PTY), git worktree per agen, shared memory, papan tugas, perencanaan, penjadwalan, koordinator aktif, delegasi, kotak masuk, dan penggabungan cabang. |
| `orchestration.mjs` | Helper murni tanpa efek samping: `PLAN_SCHEMA`, `SUPERVISE_SCHEMA`, `taskPrompt`, `parseDelegations`, `parseSupervision`, `progressOf`, `progressSignature`, `superviseBriefing`, `describeItem`, `formatDuration`, `route`, `receipt`. |
| `acp.mjs` | Klien ACP: satu proses per harness, banyak sesi paralel, persetujuan izin otomatis dengan penolakan path di luar worktree/shared memory. |
| `codex.mjs` | Klien `codex app-server`: thread, turn, event streaming, tool call, token usage, interrupt. |
| `workspace.mjs` | `git()`, `hash()`, `assert()`, `rootOf()`, `verify()`, `Writer`, `restricted()`, `protectedFiles()`. |
| `catalog.mjs` | Daftar model/effort/skill dari cache Codex lokal dan folder skill. |
| `harness.mjs` | Deteksi Codex, OpenCode, Gemini CLI, Qwen Code, Claude Code (ACP/CLI), dan terminal lain yang terpasang. |
| `engine.mjs` + `astra.mjs` | Mode CLI Workspace: satu tujuan → kandidat perubahan → QA/review → PR. Tidak dipakai oleh antarmuka desktop. |
| `workspace.html` | Aplikasi web satu berkas (HTML + CSS + JS inline): kanvas kartu, tab Agents/Board/Memory, dialog pengaturan akun/agen, kotak bawah. |
| `launcher/` | Sumber peluncur `Workspace.exe` (C# + PowerShell `build.ps1`), ikon, dan `startup.cjs`. |

## Penyimpanan lokal

Semua data runtime berada di `%LOCALAPPDATA%\Astra`:

- `teams\<hash>.json` — daftar agen, papan tugas, aktivitas, layout kartu per proyek.
- `memory\<hash>\MEMORY.md` — shared memory proyek (bisa diganti lewat `memoryStore`).
- `worktrees\<hash>\<agen>` — git worktree dan branch `workspace/<nama>-xxxx` tiap agen.
- `agents\<hash>\<id>.md` — berkas instruksi yang ditulis untuk kartu terminal.
- `factory\` — SQLite dan log sesi CLI Workspace.
- `usage.json`, `profile-names.json`, `desktop-projects.json` — catatan token, nama tampilan akun, proyek terakhir.

Tidak ada token atau rahasia yang sengaja disimpan di repositori.

## Alur tugas tim

1. Pengguna mengirim tujuan dengan target **Team** (`op: "team"`).
2. `Team.plan()` meminta Coordinator (mode `planning`, skema `PLAN_SCHEMA`) memecah tujuan menjadi tugas.
3. `Team.schedule()` memilih agen yang siap untuk setiap tugas (`pick` menghormati `agentPin`, role, lalu agen bebas pertama) dan memanggil `work()` (agen terstruktur) atau `workCli()` (kartu terminal).
4. Agen terstruktur menerima `taskPrompt` lengkap dan hasilnya di-commit otomatis ke branch agen. Kartu terminal menerima prompt yang ditempel ke TUI dan menandai selesai dengan menulis `DONE <kunci>` ke shared memory (atau tombol **Mark done**).
5. Selama papan berjalan, koordinator aktif memantau dan dapat menjawab pertanyaan agen (`ASK:`), mengirim instruksi, mematok/menambah/mengulang/menghentikan tugas, serta melapor ke pengguna.
6. Setelah semua tugas selesai, koordinator menulis laporan akhir. Pengguna memutuskan **Merge** per agen atau **Merge all into project**.

Detail lengkap orkestrasi ada di [ORCHESTRATOR.md](ORCHESTRATOR.md).

## Keamanan dan batasan

- Server hanya mendengarkan di `127.0.0.1`, memeriksa header `Origin` dan token sesi.
- Worktree terpisah per agen; proyek asli tidak disentuh sampai pengguna memilih merge.
- Codex berjalan dengan sandbox `workspace-write` tanpa akses jaringan; ACP menyetujui izin alat tetapi menolak path di luar worktree dan folder shared memory.
- Berkas sensitif dan terkunci (`AGENTS.md`, `.github`, konfigurasi sensitif, lockfile) dilindungi dari penulisan oleh agen CLI Workspace.
- Merge dibatalkan bila ada konflik atau perubahan lokal yang belum di-commit.
