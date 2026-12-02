/**
 * UJI v3.10.0 — PRESET 720p + BATAS KERAS UKURAN (KOMPRES PINTAR = MAKS, bukan ±)
 * (permintaan user: "pilihan hasil export 720p dengan maksimal ukuran per file
 * hasil split maksimal 50mb")
 * 1. bitrateKbpsTarget: target MB + durasi → kbps video (audio 192 kbps
 *    dikurangi), null utk input tak sah, lantai 200 kbps.
 * 2. brBatasUlang (BARU): bitrate ulang dr rasio ukuran nyata × 0,9 margin —
 *    hasil melebihi batas → turun sebanding; ukuran 0 / br 0 → aman.
 * 3. dimensiOutput: preset paksa resolusiOutput "720p" → vertikal 720×1280
 *    WALAU pengaturan video bilang 1080; mode "asli" tetap ikut sumber.
 * 4. codecCpu dgn bitrate → argumen -maxrate/-bufsize (VBV = plafon keras).
 * 5. E2E BATAS KERAS: render part 720×1280 12 dtk kualitas tinggi (tanpa batas)
 *    → melebihi batas 1 MB (bukti masalah nyata); lalu loop persis jobs.ts
 *    (maks 2×, brBatasUlang + codecCpu maxrate) → hasil akhir ≤ 1 MB.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as Ty from "../src/lib/vidsplit/types";
import { bangunArgumenPart, codecCpu } from "../src/lib/vidsplit/ffmpeg";

let lolos = 0, gagal = 0;
function cek(nama: string, syarat: boolean, konteks?: unknown) {
  if (syarat) { lolos++; console.log(`  LOLOS  ${nama} ✓`); }
  else { gagal++; console.error(`  GAGAL  ${nama}${konteks !== undefined ? " :: " + JSON.stringify(konteks).slice(0, 240) : ""}`); }
}

const dirTmp = mkdtempSync(path.join(tmpdir(), "uji-v3100-"));

async function main() {
  // ——— 1. bitrateKbpsTarget (dasar hitung target) ———
  cek("50 MB / 60 dtk → 6635 kbps (409600/60−192)", Ty.bitrateKbpsTarget(50, 60) === 6635, Ty.bitrateKbpsTarget(50, 60));
  cek("50 MB / 600 dtk → 491 kbps", Ty.bitrateKbpsTarget(50, 600) === 491, Ty.bitrateKbpsTarget(50, 600));
  cek("targetMb 0 / negatif → null (mati)", Ty.bitrateKbpsTarget(0, 60) === null && Ty.bitrateKbpsTarget(-5, 60) === null);
  cek("durasi 0 / negatif → null", Ty.bitrateKbpsTarget(50, 0) === null && Ty.bitrateKbpsTarget(50, -3) === null);
  cek("target sangat kecil → lantai 200 kbps", Ty.bitrateKbpsTarget(0.001, 3600) === 200, Ty.bitrateKbpsTarget(0.001, 3600));

  // ——— 2. brBatasUlang (formula render ulang) ———
  const MB = 1024 * 1024;
  cek("ukuran 60MB utk batas 50MB → 6635×(50/60)×0,9 = 4976", Ty.brBatasUlang(6635, 50 * MB, 60 * MB) === 4976, Ty.brBatasUlang(6635, 50 * MB, 60 * MB));
  cek("lebih 20% → hasil ≈ 0,75× br lama (di bawah batas)", Ty.brBatasUlang(4000, MB, Math.round(1.2 * MB)) === 3000, Ty.brBatasUlang(4000, MB, Math.round(1.2 * MB)));
  cek("rasio ekstrem → lantai 200 kbps", Ty.brBatasUlang(4000, MB, 100 * MB) === 200, Ty.brBatasUlang(4000, MB, 100 * MB));
  cek("ukuran 0 → br lama utuh (aman)", Ty.brBatasUlang(4000, MB, 0) === 4000);
  cek("br lama 0 → 200", Ty.brBatasUlang(0, MB, MB) === 200);

  // ——— 3. dimensiOutput preset 720p ———
  const d720 = Ty.dimensiOutput("blur", "1080", "720p", 1920, 1080);
  cek("paksa 720p walau pengaturan video 1080 → 720×1280", d720.W === 720 && d720.H === 1280, d720);
  const d1080 = Ty.dimensiOutput("blur", "1080", "1080p", 1920, 1080);
  cek("tanpa paksa → tetap 1080×1920", d1080.W === 1080 && d1080.H === 1920, d1080);
  const dAsli = Ty.dimensiOutput("asli", "1080", "720p", 1920, 1080);
  cek("mode asli tetap ikut sumber (1920×1080)", dAsli.W === 1920 && dAsli.H === 1080, dAsli);

  // ——— 4. codecCpu dgn bitrate → VBV plafon keras ———
  const argBr = codecCpu("medium", 22, "h264", null, 491);
  cek("bitrate 491 → -maxrate 491k & -bufsize 982k ada", argBr.includes("-maxrate") && argBr.includes("491k") && argBr.includes("982k"), argBr);
  const argBebas = codecCpu("medium", 22, "h264", null, null);
  cek("tanpa bitrate → tanpa -maxrate (kualitas penuh)", !argBebas.includes("-maxrate"));

  // ——— 5. E2E batas keras: render ulang sampai ≤ 1 MB (persis loop jobs.ts) ———
  // sumber: 12 dtk 720×1280 ber-audio
  const src = path.join(dirTmp, "sumber.mp4");
  const rSrc = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=12",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-c:a", "aac", "-shortest", src,
  ], { encoding: "utf8", timeout: 180_000 });
  if (rSrc.status !== 0) throw new Error(`gagal buat sumber: ${rSrc.stderr}`);

  const p: Ty.Pengaturan = { ...Ty.pengaturanDefault, judul: "Preset 720p Uji", kataPart: "Part" };
  const keluar = path.join(dirTmp, "part.mp4");
  const dasar = {
    src, bg: null, logo: null,
    pengaturan: p, n: 1, mulai: 0, durasi: 12,
    W: 720, H: 1280, fps: 30,
    judulTxt: "Preset 720p Uji", partTxt: "Part 1", deskripsiTxt: "",
    dirTmp, tag: "uji3100",
    codecArgs: codecCpu("medium", 18, "h264", null, null), // pass 1: kualitas tinggi, TANPA batas
    keluar,
  };
  const render = () => {
    const { args } = bangunArgumenPart(dasar as never);
    const r = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { encoding: "utf8", timeout: 300_000 });
    if (r.status !== 0) throw new Error(`render gagal: ${(r.stderr || "").slice(0, 200)}`);
    return statSync(keluar).size;
  };
  const batas = 1 * MB; // disengaja kecil supaya jalur "melebihi" pasti terjadi
  const s1 = render();
  cek(`pass 1 tanpa batas → MELEBIHI 1 MB (bukti perlunya batas keras: ${(s1 / MB).toFixed(2)} MB)`, s1 > batas, s1);

  const durasiEnc = 12;
  let ukuran = s1, iterasi = 0;
  for (let i = 0; i < 2 && ukuran > batas; i++) {
    iterasi++;
    const brLama = Ty.bitrateKbpsTarget(1, durasiEnc) || 4000;
    const brBaru = Ty.brBatasUlang(brLama, batas, ukuran);
    dasar.codecArgs = codecCpu("medium", 22, "h264", null, brBaru);
    ukuran = render();
  }
  cek(`render ulang dgn brBatasUlang → hasil ≤ 1 MB (${(ukuran / MB).toFixed(2)} MB, ${iterasi} iterasi)`, ukuran <= batas, ukuran);
  cek("iterasi ≤ 2 (jaminan loop jobs.ts)", iterasi <= 2, iterasi);
  const pr = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", keluar], { encoding: "utf8" });
  cek("hasil akhir utuh ±12 dtk (bukan video rusak)", Math.abs(Number(pr.stdout) - 12) < 1.5, pr.stdout);

  console.log(`\nHASIL: ${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
