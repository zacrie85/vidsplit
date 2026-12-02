"use client";

// VidSplit — panel ekspor ANTREAN: semua video dirender berurutan dari atas ke bawah,
// progres per video, unduh per file / ZIP tersusun folder per video
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Ban,
  CheckCircle2,
  Cpu,
  Download,
  FileArchive,
  Loader2,
  Merge,
  Rocket,
  Square,
  Timer,
  XCircle,
  Zap,
} from "lucide-react";
import type { InfoJob, KeluaranJob } from "@/lib/vidsplit/jobs";
import type { SetelanTujuan } from "@/lib/vidsplit/tujuan";
import { hitungPartV2, slugify, type Pengaturan } from "@/lib/vidsplit/types";
import { eksporVideoKilat, gerbangKilat } from "@/lib/vidsplit/kilat/eksporKilat";
import { BarisSlider, Kartu, fmtUkuran } from "./bits";
import { PanelTujuan } from "./PanelTujuan";

interface ItemVideo {
  file: string;
  nama: string;
  durasi: number;
  pengaturan: Pengaturan;
  /** v2.9.0 — info sumber utk MESIN KILAT (WebCodecs renderer) */
  ukuran?: number;
  lebar?: number;
  tinggi?: number;
  fps?: number;
  adaAudio?: boolean;
  /** v3.4.0 — teks BUAT SUBTITEL / IMPOR SRT (mod 06 VOCALIS v4) — override
   *  ekspor: server memakai baris ini apa adanya (tanpa analisis ulang AI) */
  subs?: Array<{ a: number; b: number; t: string }>;
}

const LABEL_STATUS: Record<string, string> = {
  menunggu: "menunggu",
  proses: "merender…",
  selesai: "selesai",
  gagal: "gagal",
  dibatalkan: "dibatalkan",
};

/** v3.10.0 — override resolusi PRESET 720p: ditempel ke pengaturan tiap video
 *  saat ekspor (tanpa mengubah pengaturan tersimpan user). Mode "asli" tetap
 *  ikut sumber — 720p berlaku untuk mode vertikal (blur/crop/warna/template). */
const PAKSA_720P = { resolusi: "720" as const, resolusiOutput: "720p" as const };

export function PanelEkspor({
  daftar,
  opsiEkspor,
  onOpsiEkspor,
}: {
  daftar: ItemVideo[];
  opsiEkspor: {
    paralel: number;
    pakaiGpu: boolean;
    /** v2.1.0 — THUMBNAIL OTOMATIS */
    thumbnailAktif: boolean;
    thumbnailKata: "Part" | "Bagian" | "Episode";
    thumbnailFormat: "jpg" | "png";
    /** v2.3.0 — cakupan frame & gaya bingkai cover (v2.5.0: + identik)
     *  v3.3.0 — gaya = id template cover (3 dasar / 100 NOVACUT) */
    thumbnailMode: "per-part" | "satu" | "identik";
    thumbnailGaya: string;
  };
  onOpsiEkspor: (o: {
    paralel: number;
    pakaiGpu: boolean;
    thumbnailAktif: boolean;
    thumbnailKata: "Part" | "Bagian" | "Episode";
    thumbnailFormat: "jpg" | "png";
    thumbnailMode: "per-part" | "satu" | "identik";
    thumbnailGaya: string;
  }) => void;
}) {
  // v3.7.0 — BAWAAN = CEPAT (permintaan user: "proses render export & split
  // menjadi 100 kali lebih cepat"): preset veryfast + part paralel — dulu bawaan
  // "presisi" (preset medium) yang bikin render terasa lambat. "presisi" tetap ada.
  const [modeEkspor, setModeEkspor] = useState<"presisi" | "cepat">("cepat");
  const [job, setJob] = useState<InfoJob | null>(null);
  const [mulai, setMulai] = useState(false);
  const [batalKirim, setBatalKirim] = useState(false);
  const [setelanTujuan, setSetelanTujuan] = useState<SetelanTujuan | null>(null);
  // v2.0.0 — GABUNG VIDEO + KOMPRES PINTAR
  const [menggabung, setMenggabung] = useState(false);
  const [targetMb, setTargetMb] = useState<string>("");
  // v3.10.0 — PRESET 720p + MAKS UKURAN: satu klik → resolusi semua video
  // dipaksa 720p saat ekspor + targetMb jadi batas KERAS (≤, bukan ±)
  const [paksa720, setPaksa720] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // v0.58.0 — pengaman poling: respons >800 ms dulu MENUMPUK request (respons LAMA
  // bisa menimpa progres BARU → bar mundur) dan kegagalan jaring ditelan diam
  // (status macet "Sedang merender…" selamanya tanpa pesan apa pun)
  const polingSibuk = useRef(false);
  const gagalBeruntun = useRef(0);
  // v2.9.0 — MESIN KILAT (WebCodecs renderer): video bersih dirender GPU di
  // perangkat ini SEBELUM antrean server; hasil tetap dicatat riwayat/tujuan.
  const kilatAktif = useRef(false);
  const kilatBatal = useRef(false);
  const [hasilKilat, setHasilKilat] = useState<{ id: string; outputs: KeluaranJob[] } | null>(null);

  const hentikanPoling = () => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  };

  // polling status job
  useEffect(() => {
    if (!job || job.selesaiSemua || job.error) {
      hentikanPoling();
      if (job?.selesaiSemua) {
        // beri tahu panel Riwayat agar menyegarkan daftarnya
        try {
          window.dispatchEvent(new Event("vidsplit:riwayat-berubah"));
        } catch {
          /* abaikan */
        }
        if (job.dibatalkan) {
          toast.warning(
            `Ekspor dibatalkan — ${job.outputs.length} part yang sudah jadi tetap bisa diunduh`,
          );
        } else {
          const gagal = job.antrean.filter((v) => v.status === "gagal").length;
          if (gagal > 0) {
            toast.warning(`Ekspor selesai — ${job.antrean.length - gagal} video jadi, ${gagal} gagal`);
          } else {
            toast.success(`Ekspor selesai — ${job.outputs.length} file siap unduh`);
          }
        }
        // v0.6.4 — kabari hasil penyalinan otomatis ke folder tujuan
        if (job.folderTersimpan && !job.peringatanSalin) {
          toast.success("Hasil tersalin ke folder tujuan — tinggal pakai, tanpa unduh ulang");
        }
        if (job.peringatanSalin) {
          toast.warning(job.peringatanSalin);
        }
        // v0.44.0 — kabari peringatan subtitle AI (ekspor tetap sukses)
        if (job.peringatanSubtitle) {
          toast.warning(job.peringatanSubtitle);
        }
        // v3.9.2 — sumber ternyata tanpa trek audio → hasil diberi audio senyap
        if (job.catatanAudio) {
          toast.info(job.catatanAudio);
        }
      }
      if (job?.error && !job.selesaiSemua) toast.error(`Ekspor gagal: ${job.error}`);
      return;
    }
    if (!timer.current) {
      timer.current = setInterval(async () => {
        if (polingSibuk.current) return; // respons sebelumnya belum tiba — jangan tumpuk
        polingSibuk.current = true;
        try {
          const r = await fetch(`/api/job?id=${job.id}`, { cache: "no-store" });
          const j = (await r.json()) as { ok: boolean; job?: InfoJob };
          if (j.ok && j.job) {
            gagalBeruntun.current = 0;
            setJob(j.job);
          } else {
            // job tak dikenal server (restart/eviksi) — bukan galat jaring, berhenti saja
            gagalBeruntun.current += 1;
            if (gagalBeruntun.current >= 5) {
              hentikanPoling();
              toast.error(
                "Proses ekspor tidak ditemukan di server (aplikasi mungkin direstart) — hasil yang sudah jadi tetap ada di Riwayat",
              );
            }
          }
        } catch {
          gagalBeruntun.current += 1;
          if (gagalBeruntun.current >= 5) {
            hentikanPoling();
            toast.error(
              "Koneksi ke server terputus saat ekspor — periksa jendela VidSplit; hasil sejauh ini tetap aman",
            );
          }
        } finally {
          polingSibuk.current = false;
        }
      }, 800);
    }
    return hentikanPoling;
  }, [job]);

  /** jalur SERVER (ffmpeg) — dipakai utk video yang tidak layak kilat / fallback */
  const eksporServer = async (items: ItemVideo[]) => {
    setMulai(true);
    setBatalKirim(false);
    try {
      const r = await fetch("/api/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // daftar video diproses BERURUTAN dari atas; tiap video bawa pengaturannya sendiri
        body: JSON.stringify({
          daftar: items.map((v) => ({
            file: v.file,
            nama: v.nama,
            logo: v.pengaturan.logoId || undefined,
            // v3.10.0 — preset 720p: resolusi SEMUA video dipaksa 720p saat ekspor
            pengaturan: { ...v.pengaturan, ...(paksa720 ? PAKSA_720P : {}) },
            // v3.4.0 — override subtitle VOCALIS/SRT ikut dikirim per video
            ...(v.subs && v.subs.length ? { subs: v.subs.slice(0, 5000) } : {}),
          })),
          modeEkspor,
          // v2.0.0 — KOMPRES PINTAR: target ukuran MB (kosong = bebas)
          ...(Number(targetMb) > 0 ? { targetMb: Number(targetMb) } : {}),
          // v2.1.0 — THUMBNAIL OTOMATIS
          thumbnail: {
            aktif: opsiEkspor.thumbnailAktif,
            kata: opsiEkspor.thumbnailKata,
            format: opsiEkspor.thumbnailFormat,
            mode: opsiEkspor.thumbnailMode,
            gaya: opsiEkspor.thumbnailGaya,
          },
        }),
      });
      const j = (await r.json()) as { ok: boolean; id?: string; error?: string };
      if (!j.ok || !j.id) throw new Error(j.error || "Ekspor gagal dimulai");
      setJob({
        id: j.id,
        antrean: items.map((v) => ({
          nama: v.nama,
          // v0.58.0 — estimasi part kini MENGHORMATI zona hapus (Potong & Hapus
          // Bagian) — sama dgn hitungan server, angka tidak lagi loncat saat
          // data server tiba
          total: Math.max(
            1,
            hitungPartV2(
              v.durasi,
              v.pengaturan,
              v.pengaturan.mulaiDetik,
              v.pengaturan.akhirDetik,
              v.pengaturan.zonaHapus || [],
            ),
          ),
          selesai: 0,
          status: "menunggu",
        })),
        videoAktif: 0,
        partAktif: 0,
        progresPart: 0,
        progresTotal: 0,
        outputs: [],
        error: null,
        adaGagal: false,
        selesaiSemua: false,
        batalDiminta: false,
        dibatalkan: false,
        dibuat: Date.now(),
        akselerasi: "mendeteksi…",
        paralel: opsiEkspor.paralel,
      });
      toast.info("Ekspor dimulai — video diproses berurutan dari atas");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Ekspor gagal");
    } finally {
      setMulai(false);
    }
  };

  /**
   * v2.9.0 — DISPATCHER EKSPOR (transplantasi mesin KINOSTRA):
   * 1. video "bersih" (4 mode dasar tanpa teks/bingkai/intro/…, lihat
   *    gerbangKilat) dirender dulu DI PERANGKAT INI via WebCodecs GPU
   *    (mesin KILAT — dekoder+enkoder GPU, paralel per part, anti-gagal);
   * 2. sisanya (dan video kilat yang gagal) diteruskan ke jalur server
   *    ffmpeg seperti biasa — nol regresi untuk fitur apa pun.
   * Server-set (potong langsung fastcut) jalan otomatis di jalur server.
   */
  const ekspor = async () => {
    // v3.8.0 — FOLDER HASIL WAJIB (permintaan user: "folder output dihilangkan —
    // pengguna harus memilih dulu folder hasil eksport & split"). Belum memilih →
    // tolak & arahkan; hasil TIDAK lagi tersimpan otomatis di folder output aplikasi.
    if (!setelanTujuan?.folder) {
      toast.error(
        "Pilih dulu FOLDER HASIL EKSPOR di kartu di atas — hasil ekspor & split akan tersimpan ke folder pilihanmu, tanpa salinan menumpuk di aplikasi",
      );
      return;
    }
    const siapKilat =
      typeof window !== "undefined" &&
      "VideoDecoder" in window &&
      "VideoEncoder" in window &&
      "VideoFrame" in window;
    const targetMbAngka = Number(targetMb) > 0 ? Number(targetMb) : 0;
    const layak = siapKilat
      ? daftar.filter(
          (v) =>
            !gerbangKilat(v.pengaturan, targetMbAngka) &&
            !!v.lebar && !!v.tinggi && !!v.durasi,
        )
      : [];
    if (!layak.length) {
      await eksporServer(daftar);
      return;
    }
    /* ---------- FASE KILAT (klien) ---------- */
    setMulai(true);
    setBatalKirim(false);
    kilatBatal.current = false;
    kilatAktif.current = true;
    setHasilKilat(null);
    const idKilat = `kilat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const antreanLokal: InfoJob["antrean"] = daftar.map((v) => ({
      nama: v.nama,
      total: Math.max(
        1,
        hitungPartV2(
          v.durasi,
          v.pengaturan,
          v.pengaturan.mulaiDetik,
          v.pengaturan.akhirDetik,
          v.pengaturan.zonaHapus || [],
        ),
      ),
      selesai: 0,
      status: "menunggu" as const,
    }));
    setJob({
      id: idKilat,
      antrean: antreanLokal,
      videoAktif: 0,
      partAktif: 0,
      progresPart: 0,
      progresTotal: 0,
      outputs: [],
      error: null,
      adaGagal: false,
      selesaiSemua: false,
      batalDiminta: false,
      dibatalkan: false,
      dibuat: Date.now(),
      akselerasi: "KILAT GPU (WebCodecs) + ffmpeg server",
      paralel: opsiEkspor.paralel,
    });
    toast.info(`Mesin KILAT GPU aktif — ${layak.length} video dirender di perangkat ini dulu`);
    const keluaranKilat: KeluaranJob[] = [];
    let dibatalkan = false;
    try {
      for (const v of layak) {
        if (kilatBatal.current) {
          dibatalkan = true;
          break;
        }
        const vi = daftar.indexOf(v);
        const mutakhir = (m: Partial<InfoJob["antrean"][number]>) => {
          antreanLokal[vi] = { ...antreanLokal[vi], ...m };
          setJob((j) =>
            j ? { ...j, antrean: antreanLokal.map((a, i) => (i === vi ? { ...a } : a)) } : j,
          );
        };
        mutakhir({ status: "proses", tahap: "Menyiapkan dekoder GPU…", mesin: "KILAT GPU" });
        try {
          const parts = await eksporVideoKilat(
            {
              file: v.file,
              nama: v.nama,
              ukuran: v.ukuran || 0,
              durasi: v.durasi,
              lebar: v.lebar || 0,
              tinggi: v.tinggi || 0,
              fps: v.fps || 30,
              adaAudio: v.adaAudio !== false,
              pengaturan: v.pengaturan,
            },
            idKilat,
            {
              paralel: Math.max(1, Math.min(4, opsiEkspor.paralel)),
              isAborted: () => kilatBatal.current,
              onProgres: (p) =>
                mutakhir({
                  total: p.total,
                  selesai: p.selesai,
                  tahap: p.tahap || `${p.selesai}/${p.total} part`,
                }),
            },
          );
          /* finalisasi server: thumbnail dari sumber + tujuan + riwayat */
          mutakhir({ tahap: "Menyusun cover & riwayat…" });
          const r = await fetch("/api/kilat/selesai", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              idKilat,
              hasil: parts,
              sumber: v.file,
              nama: v.nama,
              pengaturan: v.pengaturan,
              durasi: v.durasi,
              lebar: v.lebar || 1080,
              tinggi: v.tinggi || 1920,
              thumbnail: opsiEkspor.thumbnailAktif
                ? {
                    aktif: true,
                    kata: opsiEkspor.thumbnailKata,
                    format: opsiEkspor.thumbnailFormat,
                    mode: opsiEkspor.thumbnailMode,
                    gaya: opsiEkspor.thumbnailGaya,
                  }
                : null,
            }),
          });
          const j = (await r.json()) as {
            ok: boolean;
            outputs?: KeluaranJob[];
            folderTersimpan?: string | null;
            error?: string;
          };
          if (!j.ok || !j.outputs) throw new Error(j.error || "Finalisasi kilat gagal");
          keluaranKilat.push(...j.outputs);
          setHasilKilat({ id: idKilat, outputs: [...keluaranKilat] });
          mutakhir({ status: "selesai", selesai: parts.length, tahap: undefined });
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e);
          if (kilatBatal.current || /DIBATALKAN/i.test(m)) {
            dibatalkan = true;
            mutakhir({ status: "dibatalkan", tahap: undefined });
            break;
          }
          /* ANTI-GAGAL: kilat gagal utk video ini → jalur server menangani */
          console.warn("kilat gagal, fallback server:", m);
          mutakhir({ status: "menunggu", selesai: 0, tahap: undefined, mesin: "RENDER" });
        }
      }
    } finally {
      kilatAktif.current = false;
      setMulai(false);
      setBatalKirim(false);
    }
    /* ---------- SISA: jalur server ---------- */
    const sisa = dibatalkan
      ? []
      : daftar.filter((v, i) => antreanLokal[i].status === "menunggu");
    if (sisa.length && !dibatalkan) {
      await eksporServer(sisa);
      return;
    }
    /* semua selesai di fase kilat (atau dibatalkan) → tutup job lokal */
    setJob((j) =>
      j && j.id === idKilat
        ? {
            ...j,
            outputs: keluaranKilat,
            progresTotal: 100,
            selesaiSemua: true,
            dibatalkan,
            batalDiminta: dibatalkan,
            adaGagal: false,
          }
        : j,
    );
    if (dibatalkan) {
      toast.warning(`Ekspor dibatalkan — ${keluaranKilat.length} file yang sudah jadi tetap bisa diunduh`);
    } else {
      toast.success(`Ekspor selesai — ${keluaranKilat.length} file siap (mesin KILAT GPU)`);
    }
  };

  const totalProgres = job ? job.progresTotal : 0;
  const berjalan = !!job && !job.selesaiSemua;

  /** v2.0.0 — GABUNG VIDEO: semua video di Kotak Video → SATU MP4 utuh */
  const gabung = async () => {
    if (!setelanTujuan?.folder) {
      toast.error(
        "Pilih dulu FOLDER HASIL EKSPOR di kartu di atas — hasil gabungan akan tersimpan ke folder pilihanmu",
      );
      return;
    }
    if (daftar.length < 2) {
      toast.error("GABUNG VIDEO butuh minimal 2 video di Kotak Video");
      return;
    }
    setMenggabung(true);
    try {
      const r = await fetch("/api/gabung", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          daftar: daftar.map((v) => ({
            file: v.file,
            nama: v.nama,
            logo: v.pengaturan.logoId || undefined,
            // v3.10.0 — preset 720p ikut di jalur GABUNG
            pengaturan: { ...v.pengaturan, ...(paksa720 ? PAKSA_720P : {}) },
          })),
          modeEkspor,
          ...(Number(targetMb) > 0 ? { targetMb: Number(targetMb) } : {}),
          // v2.1.0 — THUMBNAIL utk hasil gabungan
          thumbnail: {
            aktif: opsiEkspor.thumbnailAktif,
            kata: opsiEkspor.thumbnailKata,
            format: opsiEkspor.thumbnailFormat,
            mode: opsiEkspor.thumbnailMode,
            gaya: opsiEkspor.thumbnailGaya,
          },
        }),
      });
      const j = (await r.json()) as { ok: boolean; id?: string; error?: string };
      if (!j.ok || !j.id) throw new Error(j.error || "GABUNG VIDEO gagal dimulai");
      setJob({
        id: j.id,
        antrean: daftar.map((v) => ({
          nama: v.nama,
          total: 1,
          selesai: 0,
          status: "menunggu" as const,
        })),
        videoAktif: -1,
        partAktif: 0,
        progresPart: 0,
        progresTotal: 0,
        outputs: [],
        error: null,
        adaGagal: false,
        selesaiSemua: false,
        batalDiminta: false,
        dibatalkan: false,
        dibuat: Date.now(),
        akselerasi: "mendeteksi…",
        paralel: 1,
      });
      toast.info("GABUNG VIDEO dimulai — urutan atas ke bawah, satu file utuh di akhir");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "GABUNG VIDEO gagal");
    } finally {
      setMenggabung(false);
    }
  };

  /** tombol Batalkan: minta server membunuh ffmpeg yang sedang merender
   *  v2.9.0 — saat FASE KILAT: setel bendera batal lokal (engine berhenti),
   *  part yang sudah terunggah tetap bisa diunduh & tercatat riwayat */
  const batalkan = async () => {
    if (kilatAktif.current) {
      kilatBatal.current = true;
      setBatalKirim(true);
      toast.info("Menghentikan mesin kilat… part yang sudah jadi tetap bisa diunduh");
      return;
    }
    if (!job || job.selesaiSemua || batalKirim) return;
    setBatalKirim(true);
    try {
      const r = await fetch("/api/job", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.id, aksi: "batal" }),
      });
      const j = (await r.json()) as { ok: boolean; error?: string };
      if (!j.ok) throw new Error(j.error || "Gagal membatalkan");
      toast.info("Menghentikan proses… part yang sudah jadi tetap bisa diunduh");
    } catch (e) {
      setBatalKirim(false);
      toast.error(e instanceof Error ? e.message : "Gagal membatalkan");
    }
  };

  /** unduh ZIP (server-side streaming) — seluruh antrean atau satu video saja (v0.8.0) */
  const unduhZip = (video?: string) => {
    if (!job?.outputs.length) return;
    // ZIP dirakit DI SERVER secara streaming — memori browser tidak terbebani
    // (fix "Array buffer allocation failed" saat unduh semua video)
    const a = document.createElement("a");
    a.href = video
      ? `/api/zip?id=${job.id}&video=${encodeURIComponent(video)}`
      : `/api/zip?id=${job.id}`;
    a.download = video
      ? `vidsplit-${video.replace(/\.[^.]+$/, "")}.zip`
      : `vidsplit-antrean-${job.antrean.length}video.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.info(
      video
        ? `ZIP "${video}" mulai diunduh — berisi part video itu yang sudah selesai`
        : "ZIP mulai diunduh — dirakit di server, tinggal tunggu selesai",
    );
  };

  const ikonStatus = (status: string) => {
    if (status === "selesai") return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />;
    if (status === "gagal") return <XCircle className="h-4 w-4 shrink-0 text-red-400" />;
    if (status === "dibatalkan") return <Ban className="h-4 w-4 shrink-0 text-slate-500" />;
    if (status === "proses") return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-400" />;
    return <span className="h-4 w-4 shrink-0 rounded-full border-2 border-slate-600" />;
  };

  return (
    <Kartu
      nomor="09"
      judul="Ekspor & split antrean"
      deskripsi="Semua video dirender berurutan dari atas ke bawah"
      ikon={<Rocket className="h-4 w-4" />}
    >
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setModeEkspor("presisi")}
          className={`rounded-xl border p-3 text-left transition ${
            modeEkspor === "presisi"
              ? "border-amber-400/80 bg-amber-400/15"
              : "border-slate-700 bg-slate-800/60 hover:border-slate-500"
          }`}
        >
          <span className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
            <Timer className="h-4 w-4 text-amber-400" /> Presisi
          </span>
          <span className="mt-1 block text-[11px] text-slate-400">
            Potongan tepat di batas part, kualitas terbaik (agak lama)
          </span>
        </button>
        <button
          type="button"
          onClick={() => setModeEkspor("cepat")}
          className={`rounded-xl border p-3 text-left transition ${
            modeEkspor === "cepat"
              ? "border-amber-400/80 bg-amber-400/15"
              : "border-slate-700 bg-slate-800/60 hover:border-slate-500"
          }`}
        >
          <span className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
            <Rocket className="h-4 w-4 text-amber-400" /> Cepat
          </span>
          <span className="mt-1 block text-[11px] text-slate-400">
            Render kilat untuk uji coba, kualitas standar
          </span>
        </button>
      </div>

      {/* kecepatan render */}
      <div className="mt-3 rounded-xl border border-slate-700/50 bg-slate-800/40 p-3">
        <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-300">
          <Zap className="h-3.5 w-3.5 text-amber-400" /> Kecepatan render
        </p>
        <BarisSlider
          label="Proses paralel (part dalam satu video)"
          nilai={opsiEkspor.paralel}
          min={1}
          max={10}
          onChange={(n) => onOpsiEkspor({ ...opsiEkspor, paralel: n })}
          fmt={(n) => `${n} video kecil sekaligus`}
        />
        <button
          type="button"
          onClick={() => onOpsiEkspor({ ...opsiEkspor, pakaiGpu: !opsiEkspor.pakaiGpu })}
          className={`mt-2 flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
            opsiEkspor.pakaiGpu
              ? "border-emerald-400/50 bg-emerald-400/10 text-emerald-200"
              : "border-slate-700 bg-slate-800/60 text-slate-400"
          }`}
        >
          <span className="flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5" />
            Akselerasi GPU (NVIDIA / Intel / AMD)
          </span>
          <span className="font-medium">{opsiEkspor.pakaiGpu ? "Aktif" : "Mati"}</span>
        </button>
        <p className="mt-1.5 text-[11px] text-slate-500">
          Video diproses satu per satu sesuai urutan antrean; di dalam tiap video, part
          dirender {opsiEkspor.paralel} sekaligus. Video yang gagal dilewati, antrean lanjut.
        </p>
      </div>

      {/* v2.5.0 — THUMBNAIL OTOMATIS PINDAH ke menu "6. Cover & Intro — frame dari
          video" (kolom kanan) sesuai permintaan user: "bisakah ke dua menu ini
          kamu gabungkan dalam 1 menu (di dalam tempat yang sama)" — opsi
          thumbnailAktif/Kata/Format/Mode/Gaya tetap global & tetap dikirim ke API. */}

      {/* v0.6.4 — folder tujuan hasil ekspor: pilih dulu, hasil otomatis tersalin */}
      <PanelTujuan job={job} setelan={setelanTujuan} onSetelan={setSetelanTujuan} />

      <button
        type="button"
        onClick={ekspor}
        disabled={berjalan || mulai || daftar.length === 0}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 py-2.5 text-sm font-semibold text-slate-900 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {berjalan ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
        {berjalan
          ? "Sedang merender…"
          : `Mulai ekspor & split (${daftar.length} video berurutan)`}
      </button>

      {/* v2.0.0 — GABUNG VIDEO → SATU FILE: kebalikan split */}
      <button
        type="button"
        onClick={gabung}
        disabled={berjalan || menggabung || daftar.length < 2}
        className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/60 bg-emerald-400/10 py-2.5 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {berjalan || menggabung ? <Loader2 className="h-4 w-4 animate-spin" /> : <Merge className="h-4 w-4" />}
        {berjalan || menggabung
          ? "Sedang menggabung…"
          : `GABUNG VIDEO → SATU FILE (${daftar.length} video, urutan atas ke bawah)`}
      </button>

      {/* v2.0.0 — KOMPRES PINTAR: target ukuran MB (opsional) */}
      <div className="mt-2 rounded-xl border border-slate-700/50 bg-slate-800/40 p-3">
        {/* v3.10.0 — PRESET SATU KLIK: 720p + maks 50MB per file */}
        <button
          type="button"
          onClick={() => {
            const nyala = !paksa720;
            setPaksa720(nyala);
            setTargetMb(nyala ? "50" : "");
            if (nyala) {
              toast.success("Preset aktif — 720p HD & maksimal 50 MB per file hasil split");
            }
          }}
          aria-pressed={paksa720}
          className={`mb-2 flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
            paksa720
              ? "border-amber-400 bg-amber-400/20 text-amber-200"
              : "border-amber-400/40 bg-amber-400/10 text-amber-300 hover:bg-amber-400/20"
          }`}
        >
          {paksa720 ? "✓" : "🎯"} PRESET 720p · MAKS 50MB / FILE {paksa720 ? "AKTIF" : ""}
        </button>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">
            KOMPRES PINTAR — target ukuran hasil (MB, kosong = bebas)
          </span>
          <input
            type="number"
            min={0}
            placeholder="mis. 45 → hasil MAKS 45 MB per part / segmen"
            value={targetMb}
            onChange={(e) => setTargetMb(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-800/70 p-2 text-sm text-slate-100 outline-none placeholder:text-slate-500 focus:border-amber-400/70"
          />
        </label>
        <p className="mt-1 text-[11px] text-slate-500">
          Bila diisi, bitrate video dihitung dari durasi tiap video (audio 192 kbps
          dikurangi) — dan target ini dijaga keras: bila hasil masih lebih besar,
          part dirender ulang otomatis dengan bitrate lebih kecil sampai ≤ target.
          Preset 720p dipaksa saat ekspor (pengaturan per video tak berubah); mode
          &quot;asli&quot; tetap mengikuti resolusi sumber.
        </p>
      </div>

      {berjalan && (
        <button
          type="button"
          onClick={batalkan}
          disabled={batalKirim}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/60 bg-red-500/10 py-2.5 text-sm font-semibold text-red-300 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {batalKirim ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
          {batalKirim ? "Menghentikan proses…" : "Batalkan proses"}
        </button>
      )}

      {/* v2.9.0 — hasil FASE KILAT: tetap tampil saat antrean server berjalan
          (job server hanya memuat daftarnya sendiri; hasil kilat disimpan di
          output/<idKilat> dan tercatat di Riwayat) */}
      {hasilKilat && hasilKilat.outputs.length > 0 && (
        <div className="mt-3 space-y-1.5 rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-2.5">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-200">
              <Zap className="h-3.5 w-3.5" /> Hasil mesin KILAT GPU ({hasilKilat.outputs.length})
            </p>
            {hasilKilat.outputs.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const a = document.createElement("a");
                  a.href = `/api/zip?id=${hasilKilat.id}`;
                  a.download = "vidsplit-kilat-gpu.zip";
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                }}
                className="flex items-center gap-1.5 rounded-lg border border-sky-400/50 px-2.5 py-1 text-xs text-sky-300 hover:bg-sky-400/10"
              >
                <FileArchive className="h-3.5 w-3.5" /> ZIP
              </button>
            )}
          </div>
          <ul className="max-h-40 space-y-1 overflow-auto pr-1">
            {hasilKilat.outputs.map((o, i) => (
              <li
                key={`kilat-${o.video}-${o.file}-${i}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/60 bg-slate-800/50 px-2.5 py-1.5"
              >
                <span className="min-w-0 truncate text-xs text-slate-200">{o.file}</span>
                <span className="shrink-0 text-[10px] text-slate-500">{fmtUkuran(o.ukuran)}</span>
                <a
                  href={`/api/file?p=${encodeURIComponent(`output/${hasilKilat.id}/${o.file}`)}&dl=1`}
                  download={o.file}
                  className="shrink-0 rounded-md border border-slate-600 p-1 text-slate-300 hover:border-amber-400 hover:text-amber-300"
                  title="Unduh file ini"
                >
                  <Download className="h-3.5 w-3.5" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      {job && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>
              {job.antrean.filter((v) => v.status === "selesai").length}/{job.antrean.length}{" "}
              video · {job.partAktif > 0 ? `${job.partAktif} part serentak · ` : ""}
              selesai {job.outputs.length} file
            </span>
            <span className="font-medium text-slate-200">{totalProgres.toFixed(0)}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-500 to-amber-300 transition-all"
              style={{ width: `${totalProgres}%` }}
            />
          </div>

          {/* status antrean per video */}
          <ul className="space-y-1">
            {job.antrean.map((v, i) => (
              <li
                key={`${v.nama}-${i}`}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                  v.status === "gagal"
                    ? "border-red-500/40 bg-red-500/10 text-red-200"
                    : v.status === "proses"
                      ? "border-amber-400/50 bg-amber-400/10 text-amber-100"
                      : v.status === "dibatalkan"
                        ? "border-slate-700/60 bg-slate-800/50 text-slate-500"
                        : "border-slate-700/60 bg-slate-800/50 text-slate-300"
                }`}
              >
                {ikonStatus(v.status)}
                <span className="min-w-0 flex-1 truncate">
                  {i + 1}. {v.nama}
                </span>
                {/* v0.8.0 — video selesai → langsung bisa diunduh ZIP-nya tanpa nunggu antrean tuntas */}
                {v.status === "selesai" && (
                  <button
                    type="button"
                    onClick={() => unduhZip(v.nama)}
                    title={`Unduh ZIP ${v.selesai} part video ini`}
                    className="flex shrink-0 items-center gap-1 rounded-md border border-sky-400/50 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-400/10"
                  >
                    <FileArchive className="h-3 w-3" /> ZIP
                  </button>
                )}
                <span className="shrink-0 text-[10px] opacity-80">
                  {/* v0.53.0 — tahap AI tampil BARENG hitungan part (transkrip
                      latar berjalan berbarengan dgn render) — dulu saling
                      menggantikan sehingga hitungan part hilang saat AI aktif */}
                  {v.status === "proses"
                    ? [v.tahap, `${v.selesai}/${v.total} part`].filter(Boolean).join(" · ")
                    : [
                        LABEL_STATUS[v.status] ?? v.status,
                        v.mesin && v.status === "selesai" ? v.mesin : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </li>
            ))}
          </ul>

          {job.akselerasi && (
            <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <Cpu className="h-3 w-3" /> Encoder: {job.akselerasi}
            </p>
          )}
          {job.error && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">{job.error}</p>
          )}
          {job.peringatanSubtitle && (
            <p className="rounded-lg bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
              {job.peringatanSubtitle}
            </p>
          )}
          {job.batalDiminta && !job.selesaiSemua && (
            <p className="flex items-center gap-1.5 rounded-lg bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
              <Ban className="h-3 w-3 shrink-0" /> Pembatalan diminta — menghentikan semua part…
            </p>
          )}
          {job.dibatalkan && job.selesaiSemua && (
            <p className="rounded-lg bg-slate-700/40 px-3 py-2 text-xs text-slate-300">
              Ekspor dibatalkan. {job.outputs.length} part yang sudah selesai tetap bisa diunduh di
              bawah.
            </p>
          )}
          {job.outputs.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between pt-1">
                <p className="text-xs text-slate-400">
                  Hasil ({job.outputs.length})
                  {!job.selesaiSemua && (
                    <span className="ml-1 text-[10px] text-emerald-300">· muncul otomatis begitu part selesai</span>
                  )}
                </p>
                {job.outputs.length > 1 && (
                  <button
                    type="button"
                    onClick={() => unduhZip()}
                    className="flex items-center gap-1.5 rounded-lg border border-sky-400/50 px-2.5 py-1.5 text-xs text-sky-300 hover:bg-sky-400/10"
                  >
                    <FileArchive className="h-3.5 w-3.5" />{" "}
                    {job.selesaiSemua ? "Unduh semua (ZIP per video)" : "Unduh hasil sejauh ini (ZIP)"}
                  </button>
                )}
              </div>
              <ul className="max-h-52 space-y-1 overflow-auto pr-1">
                {job.outputs.map((o, i) => (
                  <li
                    key={`${o.video}-${o.file}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/60 bg-slate-800/50 px-2.5 py-1.5"
                  >
                    <span className="min-w-0 truncate text-xs text-slate-200">
                      <span className="text-slate-500">{slugify(o.video).slice(0, 18)}›</span>{" "}
                      {o.file}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-500">
                      {fmtUkuran(o.ukuran)}
                    </span>
                    <a
                      href={`/api/file?p=${encodeURIComponent(`output/${job.id}/${o.file}`)}&dl=1`}
                      download={o.file}
                      className="shrink-0 rounded-md border border-slate-600 p-1 text-slate-300 hover:border-amber-400 hover:text-amber-300"
                      title="Unduh file ini"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Kartu>
  );
}
