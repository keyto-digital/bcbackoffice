// ======================= JURNAL.tsx =======================
// FULL ADAPTASI DARI KAS_HARIAN (SIMPLIFIED UNTUK JURNAL)

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabaseClient";
import { FiEdit, FiTrash2, FiPlus } from "react-icons/fi";
import { DateRangePicker } from "react-date-range";
import { format } from "date-fns";
import { id } from "date-fns/locale";
import { createPortal } from "react-dom";
import "react-date-range/dist/styles.css";
import "react-date-range/dist/theme/default.css";
import type { Range } from "react-date-range";
import {
  toWIBDateString,
  toWIBTimeString,
} from "../utils/time";
import { FiDownload, FiPrinter } from "react-icons/fi";
import { getCustomUser, getCustomUserId } from "@/lib/authUser";
import { createPaginationMeta } from "../lib/pagination/types";
import { usePagination } from "../lib/pagination/usePagination";
import Pagination from "../components/common/Pagination";
import { printReport } from "@/utils/printReport";
import { exportReport, formatReportDateRange } from "@/utils/exportReport";
import { number as formatNumber } from "@/pages/procurement/utils/format";

// ================= TYPES =================
type Journal = {
  id: string;
  tanggal: string;
  waktu: string;
  reference: string;
  description: string;
  created_at: string;
  updated_at: string;
  user_id: string | null;
  created_by?: string | null;
  entity_id: string;
  source_table?: string | null;
  source_id?: string | null;

  journal_details?: {
    id: string;
    debit: number;
    credit: number;
    description: string;
    account: {
      id: string;
      code: string;
      name: string;
    };
  }[];
};

function formatUpdatedAt(value?: string | null) {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const tanggal = toWIBDateString(date, "display");
  const waktu = toWIBTimeString(value);

  return `${tanggal} ${waktu}`;
}

// Supabase PostgrestError tidak selalu merupakan instance dari Error.
function getSupabaseErrorMessage(
  error: unknown,
  fallback: string,
): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }

  return fallback;
}

// ================= PAGE =================
export default function Jurnal() {
  /*
   * ==========================================================
   * CURRENT USER / ENTITY
   * ==========================================================
   *
   * selectedEntity = FILTER TAMPILAN
   * currentUser.entity_id = ENTITY PEMILIK JURNAL
   *
   * Jangan menggunakan selectedEntity sebagai entity_id
   * ketika membuat jurnal baru.
   */
  
  const [data, setData] = useState<Journal[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);

  const { page, pageSize, from, to, setPage, setPageSize, resetPage } =
    usePagination();

  const [q, setQ] = useState("");
  const [searchKeyword, setSearchKeyword] = useState("");

  const [filterBy, setFilterBy] = useState("reference");

  const [selectedEntity, setSelectedEntity] = useState("");
  const [postingEntityId, setPostingEntityId] = useState("");
  const [isPusat, setIsPusat] = useState(false);

  const getUserEntityId = () => {
    const currentUser = getCustomUser();
    return currentUser?.entity_id ?? "";
  };

  type Entity = {
    id: string;
    kode: string;
    nama: string;
    tipe: "pusat" | "outlet";
  };

  type Account = {
    id: string;
    code: string;
    name: string;
  };

  type CustomUserOption = {
    id: string;
    user_id: string | null;
    name: string;
  };

  const [entities, setEntities] = useState<Entity[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [customUsers, setCustomUsers] = useState<CustomUserOption[]>([]);
  const [userNameMap, setUserNameMap] = useState<Record<string, string>>({});

  const [editId, setEditId] = useState<string | null>(null);

  const today = new Date();

  const firstDayOfCurrentMonth = new Date(
    today.getFullYear(),
    today.getMonth(),
    1,
  );

  const [range, setRange] = useState<Range[]>([
    {
      startDate: firstDayOfCurrentMonth,
      endDate: today,
      key: "selection",
    },
  ]);

  const [showPicker, setShowPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const [pickerStyle, setPickerStyle] = useState({ top: 0, left: 0 });

  const [showForm, setShowForm] = useState(false);

  const [tanggal, setTanggal] = useState("");
  const [reference, setReference] = useState("");

  type RowType = {
    account_id: string;
    search: string;
    selectedLabel: string;
    desc: string;
    debit: number;
    credit: number;

    // Menyimpan teks yang sedang diketik user.
    // Ini penting agar user bisa mengetik nilai desimal
    // seperti 1000.5 atau 1000.50 tanpa input langsung berubah.
    debitInput: string;
    creditInput: string;

    open: boolean;
    highlightIndex: number;
  };

  const defaultRows: RowType[] = [
    {
      account_id: "",
      search: "",
      selectedLabel: "",
      desc: "",
      debit: 0,
      credit: 0,
      debitInput: "",
      creditInput: "",
      open: false,
      highlightIndex: 0,
    },
    {
      account_id: "",
      search: "",
      selectedLabel: "",
      desc: "",
      debit: 0,
      credit: 0,
      debitInput: "",
      creditInput: "",
      open: false,
      highlightIndex: 0,
    },
  ];

  const [rows, setRows] = useState<RowType[]>(defaultRows);
  const [dropdownDirection, setDropdownDirection] = useState<
    Record<number, "up" | "down">
  >({});

  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  function openAccountDropdown(index: number) {
    const rowElement = rowRefs.current[index];

    if (rowElement) {
      const rect = rowElement.getBoundingClientRect();

      const estimatedDropdownHeight = 185;

      const spaceBelow =
        window.innerHeight - rect.bottom;

      const direction =
        spaceBelow < estimatedDropdownHeight
          ? "up"
          : "down";

      setDropdownDirection((prev) => ({
        ...prev,
        [index]: direction,
      }));
    }

    updateRow(index, "open", true);
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as Node;

      setRows((prev) =>
        prev.map((r, i) => {
          const el = rowRefs.current[i];
          if (el && !el.contains(target)) {
            return { ...r, open: false };
          }
          return r;
        }),
      );
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const loadAccounts = async () => {
    const { data } = await supabase
      .from("accounts")
      .select("id, code, name")
      .order("code", { ascending: true });
    setAccounts(data || []);
  };

  const loadCustomUsers = async () => {
    const { data } = await supabase
      .from("custom_users")
      .select("id, user_id, name");

    if (!data) return;

    const nextList: CustomUserOption[] = [];
    const nextMap: Record<string, string> = {};

    for (const row of data as Array<{
      id: string | null;
      user_id: string | null;
      name: string | null;
    }>) {
      const displayName = row.name?.trim();
      const idText = row.id ? String(row.id).trim() : "";
      const uuidText = row.user_id ? String(row.user_id).trim() : null;

      if (displayName) {
        if (idText) nextMap[idText] = displayName;
        if (uuidText) nextMap[uuidText] = displayName;
        nextList.push({
          id: idText,
          user_id: uuidText,
          name: displayName,
        });
      }
    }

    setCustomUsers(nextList);
    setUserNameMap(nextMap);
  };

  const resolveUserName = useCallback(
    (rawUserId?: string | null, fallbackUuid?: string | null): string => {
      const key = String(rawUserId || fallbackUuid || "").trim();
      if (!key) return "";
      return userNameMap[key] || key;
    },
    [userNameMap],
  );

  const getMatchingUserIds = useCallback(
    (keyword: string): string[] => {
      const lower = keyword.trim().toLowerCase();
      if (!lower) return [];

      return Array.from(
        new Set(
          customUsers
            .filter(
              (u) =>
                u.name.toLowerCase().includes(lower) ||
                u.id.toLowerCase().includes(lower),
            )
            .flatMap((u) => [u.id, u.user_id])
            .filter((val): val is string => Boolean(val && val.trim()))
            .map((val) => `"${val.trim().replace(/"/g, "")}"`),
        ),
      );
    },
    [customUsers],
  );

  useEffect(() => {
    loadAccounts();
    loadCustomUsers();
  }, []);

  // ================= LOAD DATA =================
  const loadData = useCallback(async () => {
    setLoading(true);

    try {
      const startDate = range[0].startDate;
      const endDate = range[0].endDate;

      let query = supabase
        .from("journals")
        .select(
          `
            id,
            tanggal,
            waktu,
            reference,
            description,
            created_at,
            updated_at,
            user_id,
            created_by,
            entity_id,
            source_table,
            source_id
          `,
          {
            count: "exact",
          },
        )
        .order("created_at", {
          ascending: false,
        });

      // ================= ENTITY =================
      if (selectedEntity) {
        query = query.eq("entity_id", selectedEntity);
      }

      // ================= DATE FROM =================
      if (startDate) {
        query = query.gte("tanggal", format(startDate, "yyyy-MM-dd"));
      }

      // ================= DATE TO =================
      if (endDate) {
        query = query.lte("tanggal", format(endDate, "yyyy-MM-dd"));
      }

      // ================= SEARCH =================
      const keyword = searchKeyword.trim();
      const escapedKeyword = keyword.replace(/[%_]/g, "\\$&");

      if (keyword) {
        if (filterBy === "reference") {
          query = query.ilike("reference", `%${escapedKeyword}%`);
        }

        if (filterBy === "description") {
          query = query.ilike("description", `%${escapedKeyword}%`);
        }

        if (filterBy === "user_id") {
          const matchingUserIds = getMatchingUserIds(keyword);
          if (matchingUserIds.length > 0) {
            const safeOrKeyword = escapedKeyword.replace(/,/g, " ");
            query = query.or(
              `user_id.ilike.%${safeOrKeyword}%,user_id.in.(${matchingUserIds.join(",")})`,
            );
          } else {
            query = query.ilike("user_id", `%${escapedKeyword}%`);
          }
        }
      }

      // ================= PAGINATION =================
      query = query.range(from, to);

      const { data: journals, count, error } = await query;

      if (error) {
        console.error("ERROR LOAD JURNAL:", error.message);

        setData([]);
        setTotal(0);

        return;
      }

      const journalRows = journals ?? [];

      setTotal(count ?? 0);

      // ================= JOURNAL DETAIL =================
      const journalIds = journalRows.map((journal) => journal.id);

      if (journalIds.length === 0) {
        setData([]);
        return;
      }

      const { data: details, error: detailError } = await supabase
        .from("journal_details")
        .select(
          `
          id,
          journal_id,
          debit,
          credit,
          description,
          account:accounts (
            id,
            code,
            name
          )
        `,
        )
        .in("journal_id", journalIds);

      if (detailError) {
        console.error("ERROR LOAD DETAIL JURNAL:", detailError.message);

        setData(
          journalRows.map((journal) => ({
            ...journal,
            journal_details: [],
          })),
        );

        return;
      }

      // ================= GABUNG JOURNAL + DETAIL =================
      const journalsWithDetails = journalRows.map((journal) => ({
        ...journal,

        journal_details: (details ?? [])
          .filter((detail) => detail.journal_id === journal.id)
          .map((detail) => ({
            id: detail.id,
            debit: Number(detail.debit ?? 0),
            credit: Number(detail.credit ?? 0),
            description: detail.description ?? "",
            account: Array.isArray(detail.account)
              ? (detail.account[0] ?? undefined)
              : detail.account,
          })),
      }));

      setData(journalsWithDetails as Journal[]);
    } catch (error) {
      console.error("ERROR LOAD JURNAL:", error);

      setData([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [
    selectedEntity,
    page,
    pageSize,
    searchKeyword,
    filterBy,
    range,
    getMatchingUserIds,
  ]);

  // ================= FETCH SEMUA DATA UNTUK EXPORT / PRINT =================
  const fetchAllFilteredJournals = async (): Promise<
    Array<Record<string, unknown>>
  > => {
    const startDate = range[0].startDate;
    const endDate = range[0].endDate;
    const keyword = searchKeyword.trim();
    const escapedKeyword = keyword.replace(/[%_]/g, "\\$&");

    const PAGE_SIZE = 1000;
    let offset = 0;

    type JournalExportRow = {
      tanggal: string;
      waktu: string;
      reference: string;
      description: string;
      debit: number | string;
      credit: number | string;
      user_id: string;
      updated_at: string;
    };

    const result: JournalExportRow[] = [];

    while (true) {
      let query = supabase
        .from("journals")
        .select(
          `
            id,
            tanggal,
            waktu,
            reference,
            description,
            updated_at,
            user_id,
            created_by,
            entity_id
          `,
        )
        .order("created_at", {
          ascending: false,
        })
        .range(offset, offset + PAGE_SIZE - 1);

      // ================= ENTITY =================
      if (selectedEntity) {
        query = query.eq("entity_id", selectedEntity);
      }

      // ================= DATE FROM =================
      if (startDate) {
        query = query.gte("tanggal", format(startDate, "yyyy-MM-dd"));
      }

      // ================= DATE TO =================
      if (endDate) {
        query = query.lte("tanggal", format(endDate, "yyyy-MM-dd"));
      }

      // ================= SEARCH =================
      if (keyword) {
        if (filterBy === "reference") {
          query = query.ilike("reference", `%${escapedKeyword}%`);
        }

        if (filterBy === "description") {
          query = query.ilike("description", `%${escapedKeyword}%`);
        }

        if (filterBy === "user_id") {
          const matchingUserIds = getMatchingUserIds(keyword);
          if (matchingUserIds.length > 0) {
            const safeOrKeyword = escapedKeyword.replace(/,/g, " ");
            query = query.or(
              `user_id.ilike.%${safeOrKeyword}%,user_id.in.(${matchingUserIds.join(",")})`,
            );
          } else {
            query = query.ilike("user_id", `%${escapedKeyword}%`);
          }
        }
      }

      const { data: journals, error } = await query;

      if (error) {
        throw error;
      }

      const journalRows = journals ?? [];

      if (journalRows.length === 0) {
        break;
      }

      // ================= AMBIL DETAIL =================
      const journalIds = journalRows.map((journal) => journal.id);

      const { data: details, error: detailError } = await supabase
        .from("journal_details")
        .select(
          `
          id,
          journal_id,
          debit,
          credit,
          description,
          account:accounts (
            id,
            code,
            name
          )
        `,
        )
        .in("journal_id", journalIds);

      if (detailError) {
        throw detailError;
      }

      // ================= FLATTEN DATA =================
      journalRows.forEach((journal) => {
        const journalDetails = (details ?? []).filter(
          (detail) => detail.journal_id === journal.id,
        );

        // Header jurnal
        result.push({
          tanggal: journal.tanggal
            ? toWIBDateString(new Date(journal.tanggal), "display")
            : "",

          waktu: journal.waktu ? toWIBTimeString(journal.waktu) : "",

          reference: journal.reference ?? "",

          description: journal.description ?? "",

          debit: "",
          credit: "",

          user_id: resolveUserName(journal.user_id, journal.created_by),

          updated_at: formatUpdatedAt(
            journal.updated_at,
          ),
        });

        // Detail akun
        journalDetails.forEach((detail) => {
          const account = Array.isArray(detail.account)
            ? detail.account[0]
            : detail.account;

          result.push({
            tanggal: "",
            waktu: "",

            reference: account
              ? `${account.code ?? ""} ${account.name ?? ""}`.trim()
              : "",

            description: detail.description ?? "",

            debit: Number(detail.debit ?? 0),

            credit: Number(detail.credit ?? 0),

            user_id: "",
            updated_at: "",
          });
        });
      });

      // Kalau kurang dari 1000 berarti batch terakhir.
      if (journalRows.length < PAGE_SIZE) {
        break;
      }

      offset += PAGE_SIZE;
    }

    return result;
  };

  // ================= FETCH ENTITY =================
  const fetchEntities = async () => {
    const userEntityId = getUserEntityId();

    if (!userEntityId) {
      console.error("Entity user tidak ditemukan.");
      return;
    }

    // ==========================================================
    // AMBIL ENTITY USER LOGIN
    // ==========================================================
    const { data: userEntity, error: userEntityError } = await supabase
      .from("entities")
      .select("id, kode, nama, tipe")
      .eq("id", userEntityId)
      .single();

    if (userEntityError || !userEntity) {
      console.error(
        "Gagal memuat entity user:",
        userEntityError?.message
      );
      return;
    }

    const pusat = userEntity.tipe === "pusat";

    setIsPusat(pusat);

    // ==========================================================
    // USER OUTLET
    // HANYA BOLEH MELIHAT ENTITY MILIKNYA SENDIRI
    // ==========================================================
    if (!pusat) {
      setEntities([userEntity]);
      setSelectedEntity(userEntity.id);
      setPostingEntityId(userEntity.id);
      return;
    }

    // ==========================================================
    // USER PUSAT
    // BOLEH MELIHAT DAN MEMILIH SEMUA ENTITY
    // ==========================================================
    const { data, error } = await supabase
      .from("entities")
      .select("id, kode, nama, tipe")
      .order("nama");

    if (error) {
      console.error("Gagal memuat cabang:", error.message);
      return;
    }

    const entityList = data || [];

    setEntities(entityList);

    // Default FILTER tetap entity user sendiri.
    // Jadi Pusat tidak langsung berada di "Semua Cabang".
    setSelectedEntity(userEntity.id);

    // Default POSTING juga entity user sendiri.
    setPostingEntityId(userEntity.id);
  };

  useEffect(() => {
    fetchEntities();
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (total > 0 && page > Math.max(1, Math.ceil(total / pageSize))) {
      setPage(Math.max(1, Math.ceil(total / pageSize)));
    }

    if (total === 0 && page !== 1) {
      setPage(1);
    }
  }, [total, page, pageSize, setPage]);

  // ================= DATE PICKER =================
  useEffect(() => {
    if (showPicker && pickerRef.current && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();

      setPickerStyle({
        top: rect.bottom + window.scrollY,
        left: rect.left + window.scrollX,
      });

      function handleClickOutside(e: MouseEvent) {
        if (
          pickerRef.current &&
          !pickerRef.current.contains(e.target as Node) &&
          !triggerRef.current?.contains(e.target as Node)
        ) {
          setShowPicker(false);
        }
      }

      document.addEventListener("mousedown", handleClickOutside);
      return () =>
        document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [showPicker]);

  // ================= EDIT =================
  const handleEdit = (row: Journal) => {
    if (row.source_table) {
      alert("Jurnal otomatis harus diedit dari transaksi sumbernya.");
      return;
    }
    setEditId(row.id); // 🔥 penting
    setPostingEntityId(row.entity_id);

    setTanggal(row.tanggal);
    setReference(row.reference);

    const newRows =
      row.journal_details?.map((d) => ({
        account_id: d.account?.id || "",
        search: "",
        selectedLabel: `${d.account?.code} - ${d.account?.name}`,
        desc: d.description,

        debit: Number(d.debit || 0),
        credit: Number(d.credit || 0),

        debitInput: d.debit
          ? Number(d.debit).toFixed(2)
          : "",

        creditInput: d.credit
          ? Number(d.credit).toFixed(2)
          : "",

        open: false,
        highlightIndex: 0,
      })) || [];
      
    setRows(newRows);
    setShowForm(true);
  };

  // ================= DELETE =================
  const handleDelete = async (row: Journal) => {
    if (row.source_table) {
      alert(
        "Jurnal otomatis tidak dapat dihapus dari sini. Hapus transaksi sumbernya.",
      );
      return;
    }

    if (!confirm("Hapus data?")) return;

    try {
      const { error: detailError } = await supabase
        .from("journal_details")
        .delete()
        .eq("journal_id", row.id);

      if (detailError) {
        throw detailError;
      }

      const { error: journalError } = await supabase
        .from("journals")
        .delete()
        .eq("id", row.id);

      if (journalError) {
        throw journalError;
      }

      if (data.length === 1 && page > 1) {
        setPage(page - 1);
      } else {
        await loadData();
      }
    } catch (error: unknown) {
      const message = getSupabaseErrorMessage(
        error,
        "Gagal menghapus jurnal.",
      );

      console.error("Detail error hapus jurnal:", error);
      alert("❌ Gagal hapus jurnal: " + message);
    }
  };

  // ================== FORMAT DECIMAL JURNAL ==================

  function normalizeDecimalInput(value: string) {
    // Hapus spasi
    let cleaned = value.replace(/\s/g, "");

    // Izinkan hanya angka, titik, dan koma
    cleaned = cleaned.replace(/[^0-9.,]/g, "");

    // Jika menggunakan koma sebagai desimal,
    // ubah menjadi titik untuk proses internal.
    cleaned = cleaned.replace(",", ".");

    // Hanya boleh ada satu titik desimal.
    const parts = cleaned.split(".");

    if (parts.length > 2) {
      cleaned = `${parts[0]}.${parts.slice(1).join("")}`;
    }

    // Batasi maksimal 2 angka di belakang desimal.
    if (cleaned.includes(".")) {
      const [integerPart, decimalPart = ""] = cleaned.split(".");

      cleaned = `${integerPart}.${decimalPart.slice(0, 2)}`;
    }

    return cleaned;
  }

  function parseDecimal(value: string) {
    const parsed = Number(value);

    return Number.isFinite(parsed) ? parsed : 0;
  }

  // ================== INPUT JURNAL =============
  function updateRow(
    i: number,
    field: keyof RowType,
    val: string | number | boolean,
  ) {
    const newRows = [...rows];

    if (field === "debit") {
      const inputValue = normalizeDecimalInput(String(val));

      newRows[i].debitInput = inputValue;
      newRows[i].debit = parseDecimal(inputValue);

      // Jika Debit diisi, Kredit otomatis dikosongkan
      newRows[i].credit = 0;
      newRows[i].creditInput = "";
    } else if (field === "credit") {
      const inputValue = normalizeDecimalInput(String(val));

      newRows[i].creditInput = inputValue;
      newRows[i].credit = parseDecimal(inputValue);

      // Jika Kredit diisi, Debit otomatis dikosongkan
      newRows[i].debit = 0;
      newRows[i].debitInput = "";
    } else {
      (newRows[i][field] as RowType[keyof RowType]) = val;
    }

    setRows(newRows);
  }

  function selectAccount(i: number, acc: Account) {
    const newRows = [...rows];
    newRows[i].account_id = acc.id;
    newRows[i].selectedLabel = `${acc.code} - ${acc.name}`; // 🔥 simpan label
    newRows[i].search = ""; // 🔥 kosongkan search biar dropdown bebas lagi
    newRows[i].open = false;
    setRows(newRows);
  }

  function totalDebit() {
  return rows.reduce((s, r) => s + Number(r.debit || 0), 0);
}

function totalCredit() {
  return rows.reduce((s, r) => s + Number(r.credit || 0), 0);
}

function formatJournalTotal(value: number) {
  return value.toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function journalDifference() {
  return Number((totalDebit() - totalCredit()).toFixed(2));
}

  // ================== SAVE JURNAL =================
  const saveJurnal = async () => {
    if (!tanggal) {
      alert("❌ Tanggal wajib diisi");
      return;
    }

    if (!reference || reference.trim() === "") {
      alert("❌ No Referensi wajib diisi");
      return;
    }

    /*
    * ==========================================================
    * ENTITY POSTING JURNAL
    * ==========================================================
    *
    * selectedEntity  = FILTER tampilan jurnal.
    * postingEntityId = ENTITY TUJUAN POSTING jurnal baru.
    *
    * User Pusat dapat memilih entity/cabang tujuan.
    * User Outlet hanya boleh menggunakan entity miliknya.
    *
    * Jangan gunakan selectedEntity untuk menentukan entity
    * posting jurnal.
    */
    if (!editId && !postingEntityId) {
      alert("❌ Cabang posting wajib dipilih.");
      return;
    }

    if (rows.length < 2) {
      alert("❌ Minimal harus ada 2 baris jurnal.");
      return;
    }

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];

      if (!row.account_id) {
        alert(`❌ Baris ke-${index + 1}: Akun belum dipilih.`);
        return;
      }

      if (!row.desc || row.desc.trim() === "") {
        alert(`❌ Baris ke-${index + 1}: Keterangan wajib diisi.`);
        return;
      }

      if ((!row.debit && !row.credit) || (row.debit > 0 && row.credit > 0)) {
        alert(`❌ Baris ke-${index + 1}: Isi debit atau kredit saja.`);
        return;
      }
    }

    const debitTotal = Number(totalDebit().toFixed(2));
    const creditTotal = Number(totalCredit().toFixed(2));

    if (debitTotal !== creditTotal) {
      alert("❌ Debit dan Kredit harus sama (balance).");
      return;
    }

    const userId = getCustomUserId();

    if (!userId) {
      alert(
        "❌ User login tidak ditemukan. Silakan logout lalu login kembali.",
      );
      return;
    }

    try {
      let journalId = editId;

      if (!editId) {
        const { data: journal, error: insertError } = await supabase
          .from("journals")
          .insert({
            tanggal,
            waktu: new Date().toISOString(),
            reference: reference.trim(),
            entity_id: postingEntityId,
            user_id: userId,
            updated_at: new Date().toISOString(),
          })
          .select("id")
          .single();

        if (insertError) {
          throw insertError;
        }

        journalId = journal.id;
      } else {
        const { error: updateError } = await supabase
          .from("journals")
          .update({
            tanggal,
            waktu: new Date().toISOString(),
            reference: reference.trim(),
            user_id: userId,
            updated_at: new Date().toISOString(),
          })
          .eq("id", editId);

        if (updateError) {
          throw updateError;
        }

        const { error: deleteDetailError } = await supabase
          .from("journal_details")
          .delete()
          .eq("journal_id", editId);

        if (deleteDetailError) {
          throw deleteDetailError;
        }
      }

      if (!journalId) {
        throw new Error("ID jurnal tidak ditemukan.");
      }

      const details = rows.map((row) => ({
        journal_id: journalId,
        account_id: row.account_id,
        debit: Number(row.debit || 0),
        credit: Number(row.credit || 0),
        description: row.desc.trim(),
      }));

      const { error: detailError } = await supabase
        .from("journal_details")
        .insert(details);

      if (detailError) {
        throw detailError;
      }

      alert("✅ Jurnal berhasil disimpan.");

      setEditId(null);
      setShowForm(false);
      resetForm();
      await loadData();
    } catch (err: unknown) {
      const message = getSupabaseErrorMessage(
        err,
        "Terjadi kesalahan saat menyimpan jurnal.",
      );

      console.error("Detail error simpan jurnal:", err);
      alert("❌ Gagal simpan: " + message);
    }
  };

  // ========== RESETFORM ======
  function resetForm() {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    const today = local.toISOString().split("T")[0];

    setTanggal(today);
    setReference("");
    setRows(defaultRows);
  }

  // ========== EXPORT EXCEL ======
  const handleExportExcel = async () => {
    try {
      const rows = await fetchAllFilteredJournals();

      const filename = `Jurnal_Umum${formatReportDateRange(
        range[0].startDate,
        range[0].endDate,
      )}.xlsx`;

      exportReport({
        filename,
        sheetName: "Jurnal_Umum",
        columns: [
          {
            label: "Tanggal",
            key: "tanggal",
          },
          {
            label: "Waktu",
            key: "waktu",
          },
          {
            label: "Referensi",
            key: "reference",
          },
          {
            label: "Keterangan",
            key: "description",
          },
          {
            label: "Debit",
            key: "debit",
            format: (value) => formatNumber(Number(value ?? 0)),
          },
          {
            label: "Kredit",
            key: "credit",
            format: (value) => formatNumber(Number(value ?? 0)),
          },
          {
            label: "User",
            key: "user_id",
          },
          {
            label: "Updated At",
            key: "updated_at",
          },
        ],
        rows,
      });
    } catch (error) {
      console.error("Export jurnal gagal:", error);
      alert("Gagal melakukan export jurnal.");
    }
  };

  // ========== CETAK HALAMAN ======
  const handlePrint = async () => {
    try {
      const rows = await fetchAllFilteredJournals();

      const currentUser = getCustomUser();

      const printedBy = currentUser?.name ?? getCustomUserId() ?? "-";

      printReport({
        title: "JURNAL UMUM",

        period: `${
          range[0].startDate ? format(range[0].startDate, "dd-MM-yyyy") : "-"
        } s/d ${
          range[0].endDate ? format(range[0].endDate, "dd-MM-yyyy") : "-"
        }`,

        orientation: "landscape",

        printedBy,

        columns: [
          {
            label: "Tanggal",
            key: "tanggal",
          },
          {
            label: "Waktu",
            key: "waktu",
          },
          {
            label: "Referensi",
            key: "reference",
          },
          {
            label: "Keterangan",
            key: "description",
          },
          {
            label: "Debit",
            key: "debit",
            align: "right",
            format: (value) => formatNumber(Number(value ?? 0)),
          },
          {
            label: "Kredit",
            key: "credit",
            align: "right",
            format: (value) => formatNumber(Number(value ?? 0)),
          },
          {
            label: "User",
            key: "user_id",
          },
          {
            label: "Updated At",
            key: "updated_at",
          },
        ],

        rows,
      });
    } catch (error) {
      console.error("Print jurnal gagal:", error);
      alert("Gagal mencetak jurnal.");
    }
  };

  // ================= UI =================
  return (
    <div className="w-full space-y-4">
      {/* ================= HEADER ================= */}
      <div className="mb-4 flex flex-col gap-3">
        {/* BARIS 1 */}
        <div className="flex flex-wrap items-center gap-3">
          {/* KIRI : DATE + SEARCH */}
          <div className="flex flex-wrap items-center gap-3">
            {/* DATE RANGE */}
            <div ref={triggerRef} className="flex items-center gap-2">
              <label className="font-semibold">Date range:</label>

              <input
                readOnly
                value={`${format(range[0].startDate!, "dd-MM-yyyy", { locale: id })} - ${format(range[0].endDate!, "dd-MM-yyyy", { locale: id })}`}
                onClick={() => setShowPicker(true)}
                className="border px-2 py-1 rounded cursor-pointer w-[210px]"
              />

              {showPicker &&
                createPortal(
                  <div
                    ref={pickerRef}
                    className="z-50 shadow border bg-white"
                    style={{
                      position: "fixed",
                      top: pickerStyle.top,
                      left: pickerStyle.left,
                    }}
                  >
                    <DateRangePicker
                      className="custom-datepicker"
                      onChange={(ranges) => {
                        const selection = ranges.selection;

                        if (selection.startDate && selection.endDate) {
                          setRange([selection]);
                          resetPage();
                        }
                      }}
                      moveRangeOnFirstSelection={false}
                      showMonthAndYearPickers={true}
                      staticRanges={[]}
                      inputRanges={[]}
                      months={1}
                      ranges={range}
                      direction="horizontal"
                      locale={id}
                      preventSnapRefocus={true}
                      calendarFocus="forwards"
                    />
                  </div>,
                  document.body,
                )}
            </div>

            {/* OUTLET */}
            <div className="flex flex-wrap items-center gap-2 border p-2 rounded bg-gray-100 w-fit">
              <label>Outlet:</label>
              <select
                value={selectedEntity}
                onChange={(e) => {
                  setSelectedEntity(e.target.value);
                  resetPage();
                }}
                disabled={!isPusat}
              >
                {isPusat && <option value="">Semua Cabang</option>}

                {entities.map((entity) => (
                  <option key={entity.id} value={entity.id}>
                    {entity.kode} - {entity.nama}
                  </option>
                ))}
              </select>
            </div>

            {/* FILTER */}
            <select
              value={filterBy}
              onChange={(e) => setFilterBy(e.target.value)}
              className="border px-2 py-1"
            >
              <option value="reference">No Referensi</option>
              <option value="description">Keterangan</option>
              <option value="user_id">User</option>
            </select>

            {/* SEARCH */}
            <input
              placeholder="Kata kunci..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="border px-2 py-1"
            />

            <button
              onClick={() => {
                setSearchKeyword(q.trim());
                resetPage();
              }}
              className="bg-blue-600 text-white px-3 py-1 rounded"
            >
              Cari
            </button>

            <div className="flex items-center gap-3 ml-6">
              <button
                onClick={() => {
                  const now = new Date();
                  const local = new Date(
                    now.getTime() - now.getTimezoneOffset() * 60000,
                  );
                  const today = local.toISOString().split("T")[0];

                  const userEntityId = getUserEntityId();

                  setEditId(null);

                  // Default cabang posting selalu entity user.
                  setPostingEntityId(userEntityId);

                  setTanggal(today);
                  resetForm();
                  setShowForm(true);
                }}
                className="bg-green-600 text-white px-3 py-1 rounded flex items-center gap-2"
              >
                <FiPlus /> Tambah Jurnal
              </button>

              <button
                onClick={handleExportExcel}
                className="bg-blue-600 text-white px-3 py-1 rounded flex items-center gap-2"
              >
                <FiDownload /> Export
              </button>

              <button
                onClick={handlePrint}
                className="bg-orange-500 text-white px-3 py-1 rounded flex items-center gap-2"
              >
                <FiPrinter /> Cetak
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ================= TABLE ================= */}
      <div className="w-full pr-8">
        <table className="w-full table-auto border border-gray-300 text-sm">
          <thead className="bg-gray-500 text-white">
            <tr>
              <th className="border p-2 w-[80px]">Aksi</th>
              <th className="border p-2">Tanggal</th>
              <th className="border p-2">Waktu</th>
              <th className="border p-2">No Referensi</th>
              <th className="border p-2">Keterangan</th>
              <th className="border p-2">Debit</th>
              <th className="border p-2">Kredit</th>
              <th className="border p-2">User</th>
              <th className="border p-2">Updated</th>
            </tr>
          </thead>

          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} className="text-center py-3">
                  Memuat...
                </td>
              </tr>
            ) : data.length === 0 ? (
              <tr>
                <td colSpan={9} className="text-center py-3">
                  Tidak ada data
                </td>
              </tr>
            ) : (
              data.map((row) => {
                const detailRows =
                  row.journal_details?.map((d) => (
                    <tr
                      key={d.id}
                      className="hover:bg-yellow-100 transition text-sm"
                    >
                      <td className="border p-2"></td>
                      <td className="border p-2"></td>
                      <td className="border p-2"></td>

                      <td className="border p-2">
                        {d.account?.code} {d.account?.name}
                      </td>

                      <td className="border p-2 text-left">{d.description}</td>

                      <td className="border p-2 text-right">
                        {d.debit ? Number(d.debit).toLocaleString("id-ID") : ""}
                      </td>

                      <td className="border p-2 text-right">
                        {d.credit
                          ? Number(d.credit).toLocaleString("id-ID")
                          : ""}
                      </td>

                      <td className="border p-2"></td>
                      <td className="border p-2"></td>
                    </tr>
                  )) || [];

                return [
                  <tr
                    key={`header-${row.id}`}
                    className="bg-gray-300 font-semibold text-center"
                  >
                    <td className="border p-2 align-top">
                      <div className="flex justify-center gap-1">
                        <FiEdit
                          className="cursor-pointer text-blue-600"
                          onClick={() => handleEdit(row)}
                        />
                        <FiTrash2
                          className="cursor-pointer text-red-500"
                          onClick={() => handleDelete(row)}
                        />
                      </div>
                    </td>

                    <td className="tengah p-2 border">
                      {row.tanggal
                        ? toWIBDateString(new Date(row.tanggal), "display")
                        : ""}
                    </td>

                    <td className="tengah p-2 border">
                      {row.waktu ? toWIBTimeString(row.waktu) : ""}
                    </td>

                    <td className="border p-2 align-top font-semibold">
                      {row.reference}
                    </td>

                    <td className="border p-2"></td>
                    <td className="border p-2"></td>
                    <td className="border p-2"></td>

                    <td className="border p-2 align-top">
                      {resolveUserName(row.user_id, row.created_by)}
                    </td>

                    <td className="tengah p-2 border whitespace-nowrap">
                      {formatUpdatedAt(row.updated_at)}
                    </td>
                  </tr>,

                  ...detailRows,
                ];
              })
            )}
          </tbody>
        </table>

        <Pagination
          meta={createPaginationMeta(page, pageSize, total)}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </div>

      {showForm && (
        <div className="fixed inset-0 bg-black/40 z-50 flex justify-center p-4 overflow-y-auto">
          <div className="bg-white w-full max-w-[900px] max-h-[calc(100vh-2rem)] rounded-lg shadow-lg flex flex-col my-auto">
            <div className="px-6 pt-6 pb-4 border-b">
              <h2 className="text-lg font-semibold text-center">
                Input Jurnal
              </h2>
            </div>
            
            {/* CONTENT */}
            <div className="flex-1 overflow-y-auto px-6 py-4">

              {/* HEADER */}
              <div className="flex flex-wrap gap-3 mb-4 items-center">
                <input
                  type="date"
                  className="border px-3 py-2 rounded w-[180px]"
                  value={tanggal}
                  onChange={(e) => setTanggal(e.target.value)}
                />

                <input
                  placeholder="No Referensi"
                  className="border px-3 py-2 rounded w-[220px]"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                />

                <select
                  value={postingEntityId}
                  onChange={(e) => setPostingEntityId(e.target.value)}
                  disabled={!!editId || !isPusat}
                  className="border px-3 py-2 rounded w-[220px]"
                >
                  <option value="">-- CABANG POSTING --</option>

                  {entities.map((entity) => (
                    <option key={entity.id} value={entity.id}>
                      {entity.kode} - {entity.nama}
                    </option>
                  ))}
                </select>
              </div>

              {/* ROWS */}
              <div className="max-h-[48vh] overflow-y-auto space-y-2 pr-2 pb-40">
                {rows.map((row, i) => {
                  const keyword = (row.search || "").toLowerCase();
                  const filtered =
                    keyword === ""
                      ? accounts // 🔥 kalau kosong tampilkan semua
                      : accounts.filter((a: Account) =>
                          `${a.code} ${a.name}`.toLowerCase().includes(keyword),
                        );

                  const highlightIndex = row.highlightIndex ?? 0;

                  return (
                    <div
                      key={i}
                      ref={(el) => (rowRefs.current[i] = el)}
                      className="flex items-center gap-2 border rounded px-2 py-2"
                    >
                      {/* DELETE */}
                      <button
                        onClick={() => {
                          if (rows.length <= 2) return;
                          setRows(rows.filter((_, idx) => idx !== i));
                        }}
                        className="text-red-500 text-lg px-2"
                      >
                        ×
                      </button>

                      {/* DESKRIPSI */}
                      <input
                        className="border px-2 py-1 rounded w-[160px]"
                        placeholder="Keterangan"
                        value={row.desc}
                        onChange={(e) => updateRow(i, "desc", e.target.value)}
                      />

                      {/* AKUN */}
                      <div className="relative w-full min-w-[240px]">
                        <input
                          className="border px-2 py-1 rounded w-full"
                          placeholder="-- PILIH AKUN --"
                          value={row.open ? row.search : row.selectedLabel}
                          onFocus={() => {
                            openAccountDropdown(i);
                            updateRow(i, "search", "");
                          }}
                          onClick={() => {
                            openAccountDropdown(i);
                            updateRow(i, "search", "");
                          }}
                          onChange={(e) => {
                            updateRow(i, "search", e.target.value);
                            if (!row.open) {
                              openAccountDropdown(i);
                            }
                            updateRow(i, "highlightIndex", 0);
                          }}
                          onKeyDown={(e) => {
                            let idx = highlightIndex;

                            if (e.key === "ArrowDown") {
                              e.preventDefault();

                              if (filtered.length > 0) {
                                idx = (idx + 1) % filtered.length;

                                updateRow(i, "highlightIndex", idx);
                              }
                            }

                            if (e.key === "ArrowUp") {
                              e.preventDefault();

                              if (filtered.length > 0) {
                                idx =
                                  (idx - 1 + filtered.length) % filtered.length;

                                updateRow(i, "highlightIndex", idx);
                              }
                            }

                            if (e.key === "Enter") {
                              e.preventDefault();
                              if (filtered[idx]) {
                                selectAccount(i, filtered[idx]);
                              }
                            }

                            if (e.key === "Escape") {
                              updateRow(i, "open", false);
                            }
                          }}
                        />

                        {/* DROPDOWN */}
                        {row.open && (
                          <div
                            ref={(el) => {
                              if (el && row.open) {
                                const item = el.querySelector(`[data-idx="${highlightIndex}"]`) as HTMLElement;
                                if (item) {
                                  item.scrollIntoView({ block: "nearest" });
                                }
                              }
                            }}
                            className={`absolute left-0 z-[60] w-full max-h-[185px] overflow-y-auto overflow-x-hidden bg-white border border-gray-300 shadow-lg rounded ${
                              dropdownDirection[i] === "up" ? "bottom-full mb-1" : "top-full mt-1"
                            }`}
                          >                            
                            <div className="px-2 py-1 bg-gray-100 text-xs text-gray-500">
                              -- PILIH AKUN --
                            </div>

                            {filtered.map((a, idx) => (
                              <div
                                key={a.id}
                                data-idx={idx}
                                className={`px-2 py-1 cursor-pointer text-sm ${
                                  idx === highlightIndex
                                    ? "bg-blue-200"
                                    : "hover:bg-blue-100"
                                }`}
                                onMouseEnter={() =>
                                  updateRow(i, "highlightIndex", idx)
                                }
                                onClick={() => selectAccount(i, a)}
                              >
                                {a.code} {a.name}
                              </div>
                            ))}

                            {filtered.length === 0 && (
                              <div className="px-2 py-1 text-gray-400 text-sm">
                                Tidak ditemukan
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* DEBIT */}
                      <input
                        type="text"
                        inputMode="decimal"
                        className="border px-2 py-1 rounded w-[120px] text-right"
                        placeholder="Debit"
                        value={row.debitInput}
                        onChange={(e) =>
                          updateRow(i, "debit", e.target.value)
                        }
                        onBlur={() => {
                          if (row.debit > 0) {
                            updateRow(
                              i,
                              "debit",
                              Number(row.debit).toFixed(2),
                            );
                          }
                        }}
                      />

                      {/* CREDIT */}
                      <input
                        type="text"
                        inputMode="decimal"
                        className="border px-2 py-1 rounded w-[120px] text-right"
                        placeholder="Kredit"
                        value={row.creditInput}
                        onChange={(e) =>
                          updateRow(
                            i,
                            "credit",
                            e.target.value,
                          )
                        }
                        onBlur={() => {
                          if (row.credit > 0) {
                            updateRow(
                              i,
                              "credit",
                              Number(row.credit).toFixed(2),
                            );
                          }
                        }}
                      />
                    </div>
                  );
                })}
              </div>

              {/* TAMBAH BARIS */}
              <button
                onClick={() =>
                  setRows([
                    ...rows,
                    {
                      account_id: "",
                      search: "",
                      selectedLabel: "",
                      desc: "",

                      debit: 0,
                      credit: 0,

                      debitInput: "",
                      creditInput: "",

                      open: false,
                      highlightIndex: 0,
                    },
                  ])
                }
                className="mt-3 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded"
              >
                + Tambah Baris
              </button>

              {/* TOTAL JURNAL */}
              <div className="mt-3 border-t pt-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 font-semibold">
                  <span>
                    Total Debit:{" "}
                    {formatJournalTotal(totalDebit())}
                  </span>

                  <span>
                    Total Kredit:{" "}
                    {formatJournalTotal(totalCredit())}
                  </span>

                  <span
                    className={
                      journalDifference() === 0
                        ? "text-green-600"
                        : "text-red-600"
                    }
                  >
                    Selisih:{" "}
                    {formatJournalTotal(Math.abs(journalDifference()))}
                  </span>
                </div>

                {journalDifference() !== 0 && (
                  <div className="mt-1 text-red-600 font-medium">
                    ⚠ Debit dan Kredit belum balance.
                  </div>
                )}

                {journalDifference() === 0 && (
                  <div className="mt-1 text-green-600 font-medium">
                    ✓ Jurnal balance.
                  </div>
                )}
              </div>

              {/* ACTION */}
              <div className="flex justify-end gap-2 mt-4">
                <button
                  onClick={() => {
                    setEditId(null);
                    setShowForm(false);
                    resetForm();
                  }}
                  className="bg-gray-400 px-3 py-1 text-white rounded"
                >
                  Batal
                </button>

                <button
                  onClick={saveJurnal}
                  className="bg-green-600 hover:bg-green-700 px-3 py-1 text-white rounded"
                >
                  Simpan
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
