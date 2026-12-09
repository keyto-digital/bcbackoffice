// utils/time.ts
export function toWIBDateString(
  date: Date,
  format: "iso" | "display" = "iso",
): string {
  // Konversi dari UTC ke WIB (UTC+7)
  const utc = date.getTime();
  const wibDate = new Date(utc + 7 * 60 * 60 * 1000); // tambah 7 jam dari UTC

  const yyyy = wibDate.getUTCFullYear();
  const mm = String(wibDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(wibDate.getUTCDate()).padStart(2, "0");

  if (format === "display") return `${dd}-${mm}-${yyyy}`;
  return `${yyyy}-${mm}-${dd}`;
}

export function getWIBTimestamp(format: "display" | "iso" = "display"): string {
  const utc = new Date().getTime();
  const wib = new Date(utc + 7 * 60 * 60 * 1000); // UTC+7

  const yyyy = wib.getUTCFullYear();
  const mm = String(wib.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(wib.getUTCDate()).padStart(2, "0");
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const min = String(wib.getUTCMinutes()).padStart(2, "0");
  const ss = String(wib.getUTCSeconds()).padStart(2, "0");

  if (format === "iso") return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
  return `${dd}-${mm}-${yyyy} ${hh}:${min}:${ss}`;
}

export function getWIBTimestampFromUTC(val: string) {
  if (!val) return "";

  const trimmed = val.trim();

  /*
   * Jika timestamp tidak memiliki timezone,
   * anggap nilainya sudah waktu lokal dan
   * jangan ditambah +7 jam lagi.
   * Catatan: Postgres dapat mengirim offset 2 digit seperti "+00".
   */
  const hasTimezone =
    /Z$/i.test(trimmed) ||
    /[+-]\d{2}(?::?\d{2})?$/.test(trimmed);

  if (!hasTimezone) {
    const normalized = trimmed.replace("T", " ");

    const [datePart, rawTimePart = "00:00:00"] =
      normalized.split(" ");
    const timePart = rawTimePart.split(".")[0] || "00:00:00";

    const [yyyy, mm, dd] =
      datePart.split("-");

    return `${dd}-${mm}-${yyyy} ${timePart}`;
  }

  /*
   * Normalisasi spasi menjadi "T" dan offset 2 digit ("+00") menjadi "+00:00"
   * agar new Date() konsisten di semua browser.
   */
  const isoNormalized = trimmed
    .replace(" ", "T")
    .replace(/([+-]\d{2})$/, "$1:00");

  /*
   * Timestamp UTC / memiliki timezone.
   * Konversi menggunakan timezone Asia/Jakarta.
   */
  const date = new Date(isoNormalized);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const parts = new Intl.DateTimeFormat(
    "id-ID",
    {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    },
  ).formatToParts(date);

  const getPart = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${getPart("day")}-${getPart(
    "month",
  )}-${getPart("year")} ${getPart(
    "hour",
  )}:${getPart("minute")}:${getPart("second")}`;
}

export function toWIBTimeString(val: string) {
  if (!val) return "";

  let date: Date;

  // 🔥 kalau format ISO
  if (val.includes("T")) {
    date = new Date(val);
  }
  // 🔥 kalau format HH:mm:ss (KasHarian)
  else {
    date = new Date(`1970-01-01T${val}`);
  }

  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);

  const hh = String(wib.getHours()).padStart(2, "0");
  const mm = String(wib.getMinutes()).padStart(2, "0");
  const ss = String(wib.getSeconds()).padStart(2, "0");

  return `${hh}:${mm}:${ss}`;
}

export function getWIBTimeOnly(val: string | null | undefined) {
  if (!val) return "";

  const d = new Date(val);

  if (Number.isNaN(d.getTime())) {
    return "";
  }

  const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000);

  return `${String(wib.getHours()).padStart(2, "0")}:${String(
    wib.getMinutes(),
  ).padStart(2, "0")}:${String(wib.getSeconds()).padStart(2, "0")} WIB`;
}
