# Koordinator Aktif dan Orkestrasi Tim

Dokumen ini menjelaskan cara Coordinator mengawasi tim, cara memberi tugas ke agen lain, dan titik penyesuaian untuk pengembangan.

## Peran Coordinator

Coordinator adalah agen terstruktur (Codex atau harness ACP) dengan `id: "coordinator"`. Ia memiliki dua mode kerja:

1. **Perencanaan & pengawasan berbasis papan** — dipanggil oleh `Team.plan()`, `Team.supervise()`, dan `Team.finish()`. Semua giliran Coordinator diserialkan lewat antrean `coordTask()` agar thread yang sama tidak dipakai bersamaan.
2. **Obrolan langsung** — pengguna mengirim pesan ke kartu Coordinator atau kotak bawah dengan target Coordinator (`chat`). Dalam mode ini Coordinator juga dapat mendelegasikan pekerjaan ke agen lain lewat blok delegasi.

## Skema keluaran terstruktur

`PLAN_SCHEMA` dan `SUPERVISE_SCHEMA` di `orchestration.mjs` mengikuti aturan strict structured output Codex/OpenAI:

- setiap objek memiliki `additionalProperties: false`;
- **setiap** key di `properties` juga tercantum di `required`;
- field yang tidak berlaku diisi `""` (string) atau `[]` (array).

Hal ini diuji oleh tes invarian di `tests/supervisor.test.mjs`.

### Rencana (`PLAN_SCHEMA`)

```json
{
  "summary": "ringkasan rencana",
  "tasks": [
    {
      "id": "t1",
      "title": "Judul tugas",
      "detail": "rincian, area berkas, kriteria selesai, cara menguji",
      "prompt": "prompt siap kirim untuk agen (boleh kosong)",
      "agent": "nama agen persis untuk mematok tugas (boleh kosong)",
      "role": "salah satu peran pekerja",
      "needs": ["t0"]
    }
  ]
}
```

Jika `prompt` diisi, prompt itu yang dikirim ke agen; jika tidak, `detail` dipakai. Jika `agent` cocok dengan nama/id/peran agen, tugas dipatok ke agen tersebut (`agentPin`).

### Pengawasan (`SUPERVISE_SCHEMA`)

```json
{
  "summary": "ringkasan singkat",
  "actions": [
    {
      "type": "message | answer | assign | add | retry | stop | note | report",
      "task": "id tugas terkait",
      "agent": "nama atau id agen",
      "text": "isi pesan/catatan/laporan",
      "id": "id tugas baru",
      "title": "judul tugas baru",
      "detail": "rincian tugas baru",
      "prompt": "prompt tugas baru atau pengganti",
      "role": "peran tugas baru",
      "needs": []
    }
  ]
}
```

Aksi yang tersedia:

| Aksi | Efek |
| --- | --- |
| `message` / `answer` | Mengirim pesan ke agen (`send`). Agen sibuk menerima lewat inbox pada giliran berikutnya; kartu terminal langsung menerima tempelan di TUI. |
| `assign` | Mematok tugas ke agen (`agentPin`), opsional mengganti `prompt`; tugas `failed` dikembalikan ke antrean. |
| `add` | Menambah tugas tindak lanjut (bisa dengan `agent` untuk mematok). |
| `retry` | Mengembalikan tugas gagal/terhenti ke antrean dan mengosongkan percobaan. |
| `stop` / `cancel` | Membatalkan tugas dan menghentikan agen yang sedang mengerjakannya. |
| `note` | Menulis keputusan ke aktivitas tim. |
| `report` | Mengisi `board.notice` yang tampil ke pengguna di Board. |

## Ritme pengawasan

`Team` memanggil `supervise(reason)` pada kejadian berikut:

- setelah rencana dibuat (`wake(superviseQuiet)`);
- saat agen menulis `ASK:` atau bertanya (`urgent`);
- saat tugas selesai/gagal atau agen mengirim pesan;
- saat papan macet (`reason: "stalled"`, sekali per kemacetan lewat `maxStalledRounds`);
- saat pengguna mengirim arahan (`reason: "user"`, lewat `tell()`);
- berkala setiap `superviseEvery` ms selama papan berjalan (default `45000`; `0` mematikan pengawasan berbasis event).

Batas pengaman:

| Opsi `Team` / `buildDesktop` | Default | Arti |
| --- | --- | --- |
| `superviseEvery` | `45000` | Jeda minimum antar putaran pengawasan berkala (ms). |
| `superviseQuiet` | `1500` | Jeda setelah kejadian sebelum koordinator dipanggil (ms). |
| `maxSuperviseRounds` | `24` | Batas total putaran pengawasan per papan. |
| `maxStalledRounds` | `1` | Batas pengawasan saat papan macet. |

Jika progres tidak berubah, pengawasan event dilewati (`progressSignature`).

## Delegasi dari obrolan Coordinator

Ketika pengguna meminta Coordinator memakai agen lain secara langsung, Coordinator menulis blok delegasi di jawabannya. `parseDelegations()` mengenali tiga bentuk:

```xml
<delegate agent="planner">
Prompt lengkap untuk planner.
</delegate>
```

````markdown
```delegate planner
Prompt lengkap untuk planner.
```
````

```
DELEGATE planner: Prompt lengkap untuk planner.
```

Alurnya di `Team.applyDelegations()`:

1. Nama agen dicocokkan lewat `resolveWorker()` (id, nama persis, nama tanpa tanda baca, peran, lalu kecocokan sebagian).
2. `send(id, prompt, "Coordinator")` mengirim pesan:
   - agen terstruktur sibuk → masuk `a.inbox`, dipakai pada giliran berikutnya (dikembalikan bila giliran gagal);
   - agen terstruktur senggang → langsung menjalankan giliran;
   - kartu terminal yang PTY-nya terbuka → `settle()` lalu `paste()` (bracketed paste + Enter);
   - kartu CLI yang belum terbuka dan papan tidak berjalan → `openTerm()` lalu tempel.
3. Delegasi dicatat di aktivitas tim (`Coordinator → nama: ...`), item event kartu Coordinator (`Delegated to ...`), dan `board.log`.
4. Blok delegasi dihapus dari teks jawaban yang tampil di kartu.

Roster agen (`Team agents you can coordinate ...`) beserta protokol delegasi selalu disertakan di `context()` untuk Coordinator, sehingga thread lama pun langsung mengetahuinya. `instructions()` juga memuat aturan yang sama.

## Papan tugas dan progres

`progressOf(board, agents, at)` menghasilkan:

- `total`, `done`, `doing`, `todo`, `failed`, `remaining`, `percent`;
- `active`: tugas berjalan beserta agen, harness, `elapsed`, aktivitas terakhir (`last`), dan panjang antrean;
- `pending` dan `blocked` (tugas yang menunggu prasyarat).

`view()` menyertakan `board.progress`, `board.log`, `board.inbox`, dan tiap agen `route`, `live`, `queued`, `inbox`, `last`, `items`, `worktree`.

## Kanal pesan

| Kanal | Isi |
| --- | --- |
| `board.inbox` | Pesan untuk Coordinator: pertanyaan agen (`ask`), kegagalan, arahan pengguna (`user`), dengan status `read`. |
| `a.inbox` | Pesan untuk agen sibuk; dikonsumsi `takeInbox()` pada giliran berikutnya (`turn()`/`workCli()`). |
| `board.log` | Log aksi orchestrator: delegasi, pesan, assign, add, retry, stop, report, error pengawasan. |
| `activity` | Umpan aktivitas tim (dipakai tab Memory dan konteks agen). |
| `board.notice` | Pengumuman terakhir Coordinator untuk pengguna. |

## Protokol `ASK:` dan `DONE`

- Agen terstruktur yang terblokir mengakhiri balasan dengan baris `ASK: pertanyaan`. `asksIn()` mendeteksinya, `ask()` memasukkannya ke `board.inbox` dan menandai pengawasan urgent agar Coordinator menjawab.
- Kartu CLI menandai tugas selesai dengan menulis baris `- [<nama agen>] DONE <kunci>: <ringkasan>` ke shared memory. `watch()` memantau berkas memori dan mencocokkan kunci lewat `receipt()`.

## Adapter shared memory (`memoryStore`)

`Team` menerima opsi `memoryStore` (jangan pakai nama `memory` karena konstruktor melakukan `Object.assign(this, o)` dan akan menimpa method `memory()`):

```js
const team = new Team({
  ...options,
  memoryStore: {
    read: () => string,        // isi memori saat ini
    write: (text) => void,     // ganti seluruh isi
    append: (text) => void,    // tambah di akhir
  },
})
```

Tanpa `memoryStore`, tim memakai `MEMORY.md` di folder shared memory. Format `MEMORY.md` dan protokol `DONE <kunci>` tidak berubah. Lewat `buildDesktop({ memory })`, adapter yang sama diteruskan ke `Team`.

## Operasi API desktop terkait tim

Selain `team`, `chat`, `stop`, `retry`, `merge`, `memory`, `diff`:

- `supervise` → `team.supervise("user")`, mengembalikan `{ progress, notice }`.
- `assign` (`task`, `agent`) → `team.assign()`.
- `cancel` (`task`) → `team.cancelTask()`.
- `team` saat `board.running` → `team.tell(goal)` (arahan pengguna ke Coordinator).
- `done` (`task`, `text`) → `team.markDone()` untuk kartu terminal.

## Alur pengujian

Tes yang relevan:

- `tests/orchestration.test.mjs` — helper murni, skema, parsing.
- `tests/supervisor.test.mjs` — progres, prompt tugas, briefing, pengawasan aktif, papan macet, invarian skema.
- `tests/delegate.test.mjs` — parsing blok delegasi, delegasi ke agen terstruktur dan terminal OpenCode, pin agen pada rencana.
- `tests/team.test.mjs` — integrasi tim dengan Codex tiruan dan worktree nyata.
- `tests/harness.test.mjs` — ACP dan kartu terminal CLI.
- `tests/desktop.test.mjs`, `tests/flow.test.mjs` — API desktop, alur rilis, dan sesi.
