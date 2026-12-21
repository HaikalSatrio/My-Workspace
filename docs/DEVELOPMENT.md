# Pengembangan

## Prasyarat

- Windows 10/11 x64
- Node.js 24 (memakai `node:sqlite` dan Permission Model)
- Git
- Microsoft Edge (atau browser bawaan)
- Codex CLI (dan opsional OpenCode, Gemini CLI, Qwen Code, Claude Code CLI) yang sudah login

## Menjalankan

```powershell
npm install
npm start
```

`npm start` menjalankan `node desktop.mjs`, membuka server lokal `127.0.0.1` dan antarmuka web. Untuk pengalaman penuh, jalankan `Workspace.exe` atau `Mulai Workspace.cmd`. Untuk CLI:

```powershell
node astra.mjs
# atau
Astra.cmd
```

## Menjalankan tes

```powershell
npm test
# sama dengan
node --test tests/*.test.mjs
```

Tes memakai repositori Git sementara, Codex/ACP tiruan, dan terminal PTY tiruan; tidak memanggil model sungguhan dan tidak memublikasikan apa pun ke GitHub. Jalankan satu berkas bila iterasi cepat:

```powershell
node --test tests/supervisor.test.mjs tests/delegate.test.mjs
```

## Pemeriksaan sintaks

```powershell
node --check team.mjs
node --check orchestration.mjs
node --check desktop.mjs
```

Skrip inline di `workspace.html` dapat diperiksa dengan:

```powershell
node -e "const fs=require('fs'),vm=require('vm');const h=fs.readFileSync('workspace.html','utf8');const re=/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;let m,i=0;while((m=re.exec(h))){new vm.Script(m[1],{filename:'workspace.html#script'+(++i)});}console.log('inline scripts ok:',i)"
```

## Membangun ulang peluncur

```powershell
powershell -File launcher\build.ps1
```

Menghasilkan `Workspace.exe` di folder aplikasi. `Workspace.exe` menjalankan `desktop.mjs` dengan Node.js yang terpasang; log kesalahan ada di `%LOCALAPPDATA%\Astra\workspace-*.log`.

## Konvensi kode

- ES module (`.mjs`), tanpa build step dan tanpa framework.
- UI/README string berbahasa Inggris; README dan dokumen di `docs/` berbahasa Indonesia. Agen menjawab dalam bahasa pengguna.
- Helper orkestrasi murni diletakkan di `orchestration.mjs` agar mudah diuji tanpa `Team`.
- `Team` memakai `Object.assign(this, o)` di konstruktor: opsi yang namanya bentrok dengan method (mis. `memory`) harus diberi nama lain (`memoryStore`).
- Skema output terstruktur harus strict: semua properti tercantum di `required`, `additionalProperties: false`; field kosong diisi `""` atau `[]`.

## Struktur folder

```
.
├── desktop.mjs          server lokal + operasi API
├── team.mjs             tim agen, papan tugas, koordinator aktif
├── orchestration.mjs    helper murni & skema
├── workspace.html       antarmuka web
├── workspace.mjs        utilitas Git/berkas
├── acp.mjs / codex.mjs  adapter harness
├── harness.mjs / catalog.mjs / providers.mjs / runtime.mjs
├── engine.mjs / store.mjs / release.mjs / astra.mjs   (CLI Workspace)
├── launcher/            sumber Workspace.exe
├── github/              gh.exe bawaan + lisensi MIT
├── docs/                dokumentasi
└── tests/               tes tanpa model
```

## Rilis

Versi proyek mengikuti [Semantic Versioning](https://semver.org/lang/id/). Lihat [CHANGELOG.md](../CHANGELOG.md) untuk riwayat perubahan.

Langkah rilis:

1. Perbarui `version` di `package.json` dan tambahkan catatan di `CHANGELOG.md`.
2. Jalankan seluruh tes (`npm test`).
3. Commit, lalu buat tag anotasi `git tag -a v1.0.0 -m "Workspace 1.0.0"` dan push tag.
4. Buat GitHub Release dari tag tersebut beserta catatan rilis.

## Lisensi

Kode ini dilisensikan di bawah Apache License 2.0. Lihat [LICENSE](../LICENSE) dan [NOTICE](../NOTICE).
