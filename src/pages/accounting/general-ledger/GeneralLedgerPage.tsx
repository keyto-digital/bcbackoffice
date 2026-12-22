import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ExternalLink, Pencil, Plus, Trash2, X } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import Pagination from "@/components/common/Pagination";
import {
  exportReport,
  formatReportDateRange,
  formatReportDisplayDate,
} from "@/utils/exportReport";
import { printReport } from "@/utils/printReport";
import { getCustomUser, getCustomUserId } from "@/lib/authUser";
import { formatDateIndonesia } from "@/pages/procurement/utils/date";
import SearchableSelect from "@/components/common/SearchableSelect";
import OpnameDetailModal from "@/pages/procurement/storekeeper/opname-report/components/OpnameDetailModal";
import { fetchOpnameDocumentByReference } from "@/pages/procurement/storekeeper/opname-report/hooks/useOpnameList";
import type { OpnameDocument } from "@/pages/procurement/storekeeper/opname-report/types";

type Account = {
  id: string;
  code: string;
  name: string;
  normal_balance: "D" | "C" | null;
};

type Entity = {
  id: string;
  kode: string;
  nama: string;
};

type JournalDetail = {
  id: string;
  debit: number | null;
  credit: number | null;
  description: string | null;
  account_id?: string | null;
  account?: {
    code: string;
    name: string;
  } | null;
};

type Journal = {
  id: string;
  tanggal: string;
  waktu: string | null;
  reference: string | null;
  description: string | null;
  entity_id: string | null;
  user_id?: string | null;
  created_by?: string | null;
  source_table?: string | null;
  source_id?: string | null;
  journal_details: JournalDetail[];
};

type EditJournalRow = {
  rowKey: string;
  account_id: string;
  accountFallbackLabel?: string;
  desc: string;
  debit: number;
  credit: number;
  debitInput: string;
  creditInput: string;
};

type LedgerEntry = {
  id: string;
  tanggal: string;
  waktu: string | null;
  reference: string | null;
  description: string;
  debit: number;
  credit: number;
  balance: number;
};

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);

const today = new Date().toISOString().slice(0, 10);
const firstDayOfMonth = `${today.slice(0, 8)}01`;

const OPENING_FETCH_SIZE = 1000;

const isValidDateParam = (value: string | null): value is string =>
  Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));

function normalizeDecimalInput(value: string): string {
  let cleaned = value.replace(/\s/g, "").replace(/[^0-9.,]/g, "");
  cleaned = cleaned.replace(",", ".");

  const parts = cleaned.split(".");
  if (parts.length > 2) {
    cleaned = `${parts[0]}.${parts.slice(1).join("")}`;
  }

  if (cleaned.includes(".")) {
    const [integerPart, decimalPart = ""] = cleaned.split(".");
    cleaned = `${integerPart}.${decimalPart.slice(0, 2)}`;
  }

  return cleaned;
}

function parseDecimal(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatJournalTotal(value: number): string {
  return value.toLocaleString("id-ID", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function GeneralLedgerPage() {
  const [searchParams] = useSearchParams();
  const urlAccountId = searchParams.get("accountId")?.trim() ?? "";
  const urlAccountCode = searchParams.get("accountCode")?.trim() ?? "";
  const urlEntityId = searchParams.get("entityId")?.trim() ?? "";
  const urlStartDate = searchParams.get("startDate");
  const urlEndDate = searchParams.get("endDate");

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [journals, setJournals] = useState<Journal[]>([]);
  const [detailJournal, setDetailJournal] = useState<Journal | null>(null);
  const [detailUserName, setDetailUserName] = useState<string>("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [opnameDetailDoc, setOpnameDetailDoc] =
    useState<OpnameDocument | null>(null);
  const [opnameDetailLoading, setOpnameDetailLoading] = useState(false);

  const [refreshTick, setRefreshTick] = useState(0);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editTanggal, setEditTanggal] = useState("");
  const [editReference, setEditReference] = useState("");
  const [editEntityId, setEditEntityId] = useState<string | null>(null);
  const [editRows, setEditRows] = useState<EditJournalRow[]>([]);

  const canEditManualJournal = useMemo(() => {
    const currentUser = getCustomUser();
    const accessList = Array.isArray(currentUser?.access)
      ? currentUser.access
      : [];
    const normalizedSet = new Set(
      accessList.map((item) => String(item ?? "").toLowerCase().trim()),
    );
    return (
      normalizedSet.has("accounting -> jurnal") || normalizedSet.has("jurnal")
    );
  }, []);

  const [selectedAccountId, setSelectedAccountId] = useState(urlAccountId);
  const [selectedEntityId, setSelectedEntityId] = useState(urlEntityId);
  const [startDate, setStartDate] = useState(
    isValidDateParam(urlStartDate) ? urlStartDate : firstDayOfMonth,
  );
  const [endDate, setEndDate] = useState(
    isValidDateParam(urlEndDate) ? urlEndDate : today,
  );

  const [loading, setLoading] = useState(false);
  const [masterLoading, setMasterLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [openingBalance, setOpeningBalance] = useState(0);
  const [pageOpeningBalance, setPageOpeningBalance] = useState(0);
  const [pageOpeningLoading, setPageOpeningLoading] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [total, setTotal] = useState(0);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    const loadMasterData = async () => {
      setMasterLoading(true);

      const [accountsResult, entitiesResult] = await Promise.all([
        supabase
          .from("accounts")
          .select("id, code, name, normal_balance")
          .eq("is_active", true)
          .eq("is_posting", true)
          .order("code"),

        supabase.from("entities").select("id, kode, nama").order("nama"),
      ]);

      if (accountsResult.error) {
        setError(`Gagal memuat COA: ${accountsResult.error.message}`);
      } else {
        const accountRows = (accountsResult.data ?? []) as Account[];

        setAccounts(accountRows);

        if (accountRows.length > 0) {
          const matchedById = urlAccountId
            ? accountRows.find((acc) => acc.id === urlAccountId)
            : undefined;
          const matchedByCode =
            !matchedById && urlAccountCode
              ? accountRows.find((acc) => acc.code === urlAccountCode)
              : undefined;

          if (matchedById) {
            setSelectedAccountId(matchedById.id);
          } else if (matchedByCode) {
            setSelectedAccountId(matchedByCode.id);
          } else {
            setSelectedAccountId((prev) =>
              prev && accountRows.some((acc) => acc.id === prev)
                ? prev
                : accountRows[0].id,
            );
          }
        }
      }

      if (entitiesResult.error) {
        setError(`Gagal memuat cabang: ${entitiesResult.error.message}`);
      } else {
        setEntities((entitiesResult.data ?? []) as Entity[]);
      }

      setMasterLoading(false);
    };

    loadMasterData();
  }, []);

  /*
   * Ambil saldo sebelum tanggal awal.
   *
   * Tidak menggunakan satu query besar karena Supabase
   * dapat membatasi hasil pada 1000 baris.
   *
   * Data diambil bertahap 1000 baris sampai selesai.
   */
  useEffect(() => {
    let cancelled = false;

    const loadOpeningBalance = async () => {
      if (
        masterLoading ||
        !selectedAccountId ||
        !startDate ||
        startDate > endDate
      ) {
        setOpeningBalance(0);
        return;
      }

      let offset = 0;
      let balance = 0;

      try {
        while (true) {
          let query = supabase
            .from("journal_details")
            .select(
              `
              debit,
              credit,
              journals!inner (
                entity_id,
                tanggal
              )
            `,
            )
            .eq("account_id", selectedAccountId)
            .lt("journals.tanggal", startDate)
            .range(offset, offset + OPENING_FETCH_SIZE - 1);

          if (selectedEntityId) {
            query = query.eq("journals.entity_id", selectedEntityId);
          }

          const { data, error: openingError } = await query;

          if (openingError) {
            throw openingError;
          }

          const rows = (data ?? []) as Array<{
            debit: number | null;
            credit: number | null;
          }>;

          for (const detail of rows) {
            balance += getBalanceChangeForAccount(
              detail.debit,
              detail.credit,
              selectedAccountId,
              accounts,
            );
          }

          if (rows.length < OPENING_FETCH_SIZE) {
            break;
          }

          offset += OPENING_FETCH_SIZE;
        }

        if (!cancelled) {
          setOpeningBalance(balance);
        }
      } catch (openingError) {
        console.error("Gagal menghitung saldo awal:", openingError);

        if (!cancelled) {
          setOpeningBalance(0);
          setError(
            openingError instanceof Error
              ? `Gagal menghitung saldo awal: ${openingError.message}`
              : "Gagal menghitung saldo awal.",
          );
        }
      }
    };

    void loadOpeningBalance();

    return () => {
      cancelled = true;
    };
  }, [
    selectedAccountId,
    selectedEntityId,
    startDate,
    endDate,
    accounts,
    masterLoading,
    refreshTick,
  ]);

  /*
   * Ambil data Buku Besar yang sedang ditampilkan.
   *
   * Berbeda dengan kode lama:
   * - tanggal difilter langsung di database
   * - hanya halaman aktif yang diambil
   * - count exact digunakan untuk pagination
   */
  useEffect(() => {
    const loadLedgerData = async () => {
      if (
        masterLoading ||
        !selectedAccountId ||
        !startDate ||
        !endDate ||
        startDate > endDate
      ) {
        setJournals([]);
        setTotal(0);
        return;
      }

      setLoading(true);
      setError(null);

      try {
        let query = supabase
          .from("journals")
          .select(
            `
              id,
              tanggal,
              waktu,
              reference,
              description,
              entity_id,
              journal_details!inner (
                id,
                debit,
                credit,
                description
              )
            `,
            {
              count: "exact",
            },
          )
          .eq("journal_details.account_id", selectedAccountId)
          .gte("tanggal", startDate)
          .lte("tanggal", endDate)
          .order("tanggal", {
            ascending: true,
          })
          .order("waktu", {
            ascending: true,
          })
          .order("id", {
            ascending: true,
          });

        if (selectedEntityId) {
          query = query.eq("entity_id", selectedEntityId);
        }

        const from = (page - 1) * pageSize;

        const to = from + pageSize - 1;

        query = query.range(from, to);

        const { data, error: journalError, count } = await query;

        if (journalError) {
          throw journalError;
        }

        setJournals((data ?? []) as Journal[]);

        setTotal(count ?? 0);
      } catch (journalError) {
        console.error("Gagal memuat Buku Besar:", journalError);

        setError(
          journalError instanceof Error
            ? `Gagal memuat Buku Besar: ${journalError.message}`
            : "Gagal memuat Buku Besar.",
        );

        setJournals([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
    };

    loadLedgerData();
  }, [
    selectedAccountId,
    selectedEntityId,
    startDate,
    endDate,
    page,
    pageSize,
    masterLoading,
    refreshTick,
  ]);

  /*
   * Jika filter berubah, kembali ke halaman pertama.
   */
  useEffect(() => {
    setPage(1);
  }, [selectedAccountId, selectedEntityId, startDate, endDate]);

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(total / pageSize));

    if (page > maxPage) {
      setPage(maxPage);
    }

    if (total === 0 && page !== 1) {
      setPage(1);
    }
  }, [total, page, pageSize]);

  const selectedAccount = accounts.find(
    (account) => account.id === selectedAccountId,
  );

  const normalBalance = selectedAccount?.normal_balance ?? "D";

  const getBalanceChange = (debit: number, credit: number) => {
    return normalBalance === "D" ? debit - credit : credit - debit;
  };

  /*
   * Saldo awal halaman aktif.
   *
   * Halaman 1 dimulai dari saldo sebelum periode.
   * Halaman berikutnya dimulai dari saldo setelah seluruh transaksi
   * pada halaman-halaman sebelumnya. Dengan demikian running balance
   * tidak kembali ke saldo awal periode ketika pagination berpindah.
   */
  useEffect(() => {
    let cancelled = false;

    const loadPageOpeningBalance = async () => {
      if (
        !selectedAccountId ||
        !startDate ||
        !endDate ||
        startDate > endDate
      ) {
        setPageOpeningBalance(0);
        setPageOpeningLoading(false);
        return;
      }

      if (page <= 1) {
        setPageOpeningBalance(openingBalance);
        setPageOpeningLoading(false);
        return;
      }

      setPageOpeningLoading(true);

      const rowsNeeded = (page - 1) * pageSize;
      const FETCH_SIZE = 1000;
      let offset = 0;
      let balance = openingBalance;

      try {
        while (offset < rowsNeeded) {
          const remaining = rowsNeeded - offset;
          const rangeSize = Math.min(FETCH_SIZE, remaining);

          let query = supabase
            .from("journals")
            .select(
              `
                id,
                tanggal,
                waktu,
                entity_id,
                journal_details!inner (
                  id,
                  debit,
                  credit
                )
              `,
            )
            .eq("journal_details.account_id", selectedAccountId)
            .gte("tanggal", startDate)
            .lte("tanggal", endDate)
            .order("tanggal", { ascending: true })
            .order("waktu", { ascending: true })
            .order("id", { ascending: true })
            .range(offset, offset + rangeSize - 1);

          if (selectedEntityId) {
            query = query.eq("entity_id", selectedEntityId);
          }

          const { data, error: pageOpeningError } = await query;

          if (pageOpeningError) {
            throw pageOpeningError;
          }

          const rows = (data ?? []) as Array<{
            journal_details?: Array<{
              debit: number | null;
              credit: number | null;
            }>;
          }>;

          for (const journal of rows) {
            for (const detail of journal.journal_details ?? []) {
              balance += getBalanceChangeForAccount(
                detail.debit,
                detail.credit,
                selectedAccountId,
                accounts,
              );
            }
          }

          if (rows.length < rangeSize) {
            break;
          }

          offset += rows.length;
        }

        if (!cancelled) {
          setPageOpeningBalance(balance);
          setPageOpeningLoading(false);
        }
      } catch (pageOpeningError) {
        console.error("Gagal menghitung saldo awal halaman:", pageOpeningError);

        if (!cancelled) {
          setPageOpeningBalance(openingBalance);
          setPageOpeningLoading(false);
          setError(
            pageOpeningError instanceof Error
              ? `Gagal menghitung saldo awal halaman: ${pageOpeningError.message}`
              : "Gagal menghitung saldo awal halaman.",
          );
        }
      }
    };

    void loadPageOpeningBalance();

    return () => {
      cancelled = true;
    };
  }, [
    selectedAccountId,
    selectedEntityId,
    startDate,
    endDate,
    page,
    pageSize,
    openingBalance,
    accounts,
    refreshTick,
  ]);

  const ledger = useMemo(() => {
    if (!selectedAccountId || startDate > endDate) {
      return {
        openingBalance: 0,
        entries: [] as LedgerEntry[],
        totalDebit: 0,
        totalCredit: 0,
      };
    }

    let runningBalance = pageOpeningBalance;

    const allEntries = journals
      .flatMap((journal) =>
        (journal.journal_details ?? []).map((detail) => ({
          id: detail.id,
          tanggal: journal.tanggal,
          waktu: journal.waktu,
          reference: journal.reference,
          description: detail.description || journal.description || "-",
          debit: Number(detail.debit ?? 0),
          credit: Number(detail.credit ?? 0),
        })),
      )
      .sort((a, b) => {
        const first = `${a.tanggal} ${a.waktu ?? "00:00:00"}`;

        const second = `${b.tanggal} ${b.waktu ?? "00:00:00"}`;

        return first.localeCompare(second);
      });

    const entries = allEntries.map((entry) => {
      runningBalance += getBalanceChange(entry.debit, entry.credit);

      return {
        ...entry,
        balance: runningBalance,
      };
    });

    return {
      openingBalance: pageOpeningBalance,
      entries,
      totalDebit: entries.reduce(
        (totalValue, entry) => totalValue + entry.debit,
        0,
      ),
      totalCredit: entries.reduce(
        (totalValue, entry) => totalValue + entry.credit,
        0,
      ),
    };
  }, [
    journals,
    normalBalance,
    selectedAccountId,
    startDate,
    endDate,
    openingBalance,
    pageOpeningBalance,
  ]);

  const formatBalance = (value: number) => {
    if (value === 0) {
      return "";
    }

    return formatCurrency(value);
  };

  const endingBalance =
    ledger.openingBalance +
    ledger.totalDebit * (normalBalance === "D" ? 1 : -1) +
    ledger.totalCredit * (normalBalance === "D" ? -1 : 1);

  const fetchAllFilteredLedgerEntries = async (): Promise<LedgerEntry[]> => {
    if (!selectedAccountId || !startDate || !endDate || startDate > endDate) {
      return [];
    }

    const PAGE_SIZE = 1000;
    let offset = 0;
    const allEntries: LedgerEntry[] = [];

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
            entity_id,
            journal_details!inner (
              id,
              debit,
              credit,
              description
            )
          `,
        )
        .eq("journal_details.account_id", selectedAccountId)
        .gte("tanggal", startDate)
        .lte("tanggal", endDate)
        .order("tanggal", {
          ascending: true,
        })
        .order("waktu", {
          ascending: true,
        })
        .order("id", {
          ascending: true,
        })
        .range(offset, offset + PAGE_SIZE - 1);

      if (selectedEntityId) {
        query = query.eq("entity_id", selectedEntityId);
      }

      const { data, error: fetchError } = await query;

      if (fetchError) {
        throw fetchError;
      }

      const rows = (data ?? []) as Journal[];

      for (const journal of rows) {
        for (const detail of journal.journal_details ?? []) {
          allEntries.push({
            id: detail.id,
            tanggal: journal.tanggal,
            waktu: journal.waktu,
            reference: journal.reference,
            description: detail.description || journal.description || "-",
            debit: Number(detail.debit ?? 0),
            credit: Number(detail.credit ?? 0),
            balance: 0,
          });
        }
      }

      if (rows.length < PAGE_SIZE) {
        break;
      }

      offset += PAGE_SIZE;
    }

    allEntries.sort((a, b) => {
      const first = `${a.tanggal} ${a.waktu ?? "00:00:00"}`;

      const second = `${b.tanggal} ${b.waktu ?? "00:00:00"}`;

      return first.localeCompare(second);
    });

    let runningBalance = openingBalance;

    return allEntries.map((entry) => {
      runningBalance += getBalanceChange(entry.debit, entry.credit);

      return {
        ...entry,
        balance: runningBalance,
      };
    });
  };

  const handleOpenJournalDetail = async (journalId: string) => {
    if (!journalId) return;

    setDetailLoading(true);
    setDetailError(null);
    setDetailJournal(null);
    setDetailUserName("");

    try {
      const { data: journal, error: journalError } = await supabase
        .from("journals")
        .select(`
          id,
          tanggal,
          waktu,
          reference,
          description,
          entity_id,
          user_id,
          created_by,
          source_table,
          source_id
        `)
        .eq("id", journalId)
        .single();

      if (journalError) throw journalError;

      const { data: details, error: detailsError } = await supabase
        .from("journal_details")
        .select(`
          id,
          debit,
          credit,
          description,
          account_id,
          account:accounts (
            code,
            name
          )
        `)
        .eq("journal_id", journalId)
        .order("id", { ascending: true });

      if (detailsError) throw detailsError;

      const normalizedDetails: JournalDetail[] = (details ?? []).map((detail) => ({
        id: detail.id,
        debit: detail.debit,
        credit: detail.credit,
        description: detail.description,
        account_id: detail.account_id,
        account: Array.isArray(detail.account)
          ? (detail.account[0] ?? null)
          : detail.account ?? null,
      }));

      setDetailJournal({
        id: journal.id,
        tanggal: journal.tanggal,
        waktu: journal.waktu,
        reference: journal.reference,
        description: journal.description,
        entity_id: journal.entity_id,
        user_id: journal.user_id,
        created_by: journal.created_by,
        source_table: journal.source_table,
        source_id: journal.source_id,
        journal_details: normalizedDetails,
      });

      const rawUserKey = String(
        journal.user_id ?? journal.created_by ?? "",
      ).trim();

      if (rawUserKey) {
        const { data: userById } = await supabase
          .from("custom_users")
          .select("name")
          .eq("id", rawUserKey)
          .maybeSingle();

        if (userById?.name) {
          setDetailUserName(userById.name.trim());
        } else if (/^[0-9a-f-]{36}$/i.test(rawUserKey)) {
          const { data: userByUuid } = await supabase
            .from("custom_users")
            .select("name")
            .eq("user_id", rawUserKey)
            .maybeSingle();

          setDetailUserName(userByUuid?.name?.trim() ?? "");
        }
      }
    } catch (journalDetailError) {
      console.error("Gagal memuat detail jurnal:", journalDetailError);
      setDetailError(
        journalDetailError instanceof Error
          ? journalDetailError.message
          : "Gagal memuat detail jurnal.",
      );
    } finally {
      setDetailLoading(false);
    }
  };

  const handleCloseJournalDetail = () => {
    if (editSaving) return;
    setShowEditModal(false);
    setEditError(null);
    setDetailJournal(null);
    setDetailUserName("");
    setDetailError(null);
  };

  const isManualJournalDetail = Boolean(
    detailJournal &&
      !detailJournal.source_table &&
      !detailJournal.source_id,
  );

  const editAccountOptions = useMemo(() => {
    const baseOptions = accounts.map((acc) => ({
      value: acc.id,
      label: `${acc.code} - ${acc.name}`,
      searchText: `${acc.code} ${acc.name}`,
    }));
    const existingIds = new Set(baseOptions.map((opt) => opt.value));

    for (const row of editRows) {
      if (
        row.account_id &&
        row.accountFallbackLabel &&
        !existingIds.has(row.account_id)
      ) {
        existingIds.add(row.account_id);
        baseOptions.push({
          value: row.account_id,
          label: row.accountFallbackLabel,
          searchText: row.accountFallbackLabel,
        });
      }
    }

    return baseOptions;
  }, [accounts, editRows]);

  const handleOpenEditManualJournal = () => {
    if (!detailJournal || !isManualJournalDetail) return;

    setEditError(null);
    setEditTanggal(detailJournal.tanggal || "");
    setEditReference(detailJournal.reference ?? "");
    setEditEntityId(detailJournal.entity_id ?? null);

    const initialRows: EditJournalRow[] = (
      detailJournal.journal_details ?? []
    ).map((detail, idx) => {
      const debitVal = Number(detail.debit ?? 0);
      const creditVal = Number(detail.credit ?? 0);
      const fallbackLabel = detail.account
        ? `${detail.account.code} - ${detail.account.name}`
        : undefined;

      return {
        rowKey: `${detail.id || idx}-${Date.now()}`,
        account_id: detail.account_id ?? "",
        accountFallbackLabel: fallbackLabel,
        desc: detail.description ?? "",
        debit: debitVal,
        credit: creditVal,
        debitInput: debitVal > 0 ? debitVal.toFixed(2) : "",
        creditInput: creditVal > 0 ? creditVal.toFixed(2) : "",
      };
    });

    while (initialRows.length < 2) {
      initialRows.push({
        rowKey: `new-${initialRows.length}-${Date.now()}`,
        account_id: "",
        desc: "",
        debit: 0,
        credit: 0,
        debitInput: "",
        creditInput: "",
      });
    }

    setEditRows(initialRows);
    setShowEditModal(true);
  };

  const handleCloseEditModal = () => {
    if (editSaving) return;
    setShowEditModal(false);
    setEditError(null);
  };

  const handleUpdateEditRow = (
    index: number,
    field: "account_id" | "desc" | "debit" | "credit",
    rawValue: string,
  ) => {
    setEditRows((prev) =>
      prev.map((row, i) => {
        if (i !== index) return row;

        if (field === "debit") {
          const normalized = normalizeDecimalInput(rawValue);
          return {
            ...row,
            debitInput: normalized,
            debit: parseDecimal(normalized),
            credit: 0,
            creditInput: "",
          };
        }

        if (field === "credit") {
          const normalized = normalizeDecimalInput(rawValue);
          return {
            ...row,
            creditInput: normalized,
            credit: parseDecimal(normalized),
            debit: 0,
            debitInput: "",
          };
        }

        if (field === "account_id") {
          return { ...row, account_id: rawValue };
        }

        return { ...row, desc: rawValue };
      }),
    );
  };

  const handleFormatEditRowAmount = (
    index: number,
    field: "debit" | "credit",
  ) => {
    setEditRows((prev) =>
      prev.map((row, i) => {
        if (i !== index) return row;
        if (field === "debit" && row.debit > 0) {
          return { ...row, debitInput: Number(row.debit).toFixed(2) };
        }
        if (field === "credit" && row.credit > 0) {
          return { ...row, creditInput: Number(row.credit).toFixed(2) };
        }
        return row;
      }),
    );
  };

  const editTotalDebit = useMemo(
    () => editRows.reduce((sum, r) => sum + Number(r.debit || 0), 0),
    [editRows],
  );

  const editTotalCredit = useMemo(
    () => editRows.reduce((sum, r) => sum + Number(r.credit || 0), 0),
    [editRows],
  );

  const editDifference = useMemo(
    () => Number((editTotalDebit - editTotalCredit).toFixed(2)),
    [editTotalDebit, editTotalCredit],
  );

  const handleSaveManualJournal = async () => {
    if (!detailJournal || !isManualJournalDetail) {
      setEditError("Jurnal otomatis harus diedit dari transaksi sumbernya.");
      return;
    }

    if (!editTanggal) {
      setEditError("Tanggal wajib diisi.");
      return;
    }

    if (!editReference.trim()) {
      setEditError("No. Referensi wajib diisi.");
      return;
    }

    if (editRows.length < 2) {
      setEditError("Minimal harus ada 2 baris jurnal.");
      return;
    }

    for (let index = 0; index < editRows.length; index++) {
      const row = editRows[index];
      if (!row.account_id) {
        setEditError(`Baris ke-${index + 1}: Akun belum dipilih.`);
        return;
      }
      if (!row.desc || row.desc.trim() === "") {
        setEditError(`Baris ke-${index + 1}: Keterangan wajib diisi.`);
        return;
      }
      if ((!row.debit && !row.credit) || (row.debit > 0 && row.credit > 0)) {
        setEditError(`Baris ke-${index + 1}: Isi debit atau kredit saja.`);
        return;
      }
    }

    const debitTotal = Number(editTotalDebit.toFixed(2));
    const creditTotal = Number(editTotalCredit.toFixed(2));

    if (debitTotal <= 0 || creditTotal <= 0) {
      setEditError("Total Debit dan Kredit harus lebih dari nol.");
      return;
    }

    if (debitTotal !== creditTotal) {
      setEditError("Debit dan Kredit harus sama (balance).");
      return;
    }

    const userId = getCustomUserId();
    if (!userId) {
      setEditError(
        "User login tidak ditemukan. Silakan logout lalu login kembali.",
      );
      return;
    }

    setEditSaving(true);
    setEditError(null);

    const targetJournalId = detailJournal.id;
    const backupDetails = detailJournal.journal_details.map((d) => ({
      journal_id: targetJournalId,
      account_id: d.account_id ?? null,
      debit: Number(d.debit ?? 0),
      credit: Number(d.credit ?? 0),
      description: d.description ?? "",
    }));

    try {
      const { data: updatedRows, error: updateError } = await supabase
        .from("journals")
        .update({
          tanggal: editTanggal,
          waktu: new Date().toISOString(),
          reference: editReference.trim(),
          user_id: userId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", targetJournalId)
        .is("source_table", null)
        .is("source_id", null)
        .select("id");

      if (updateError) {
        throw updateError;
      }

      if (!updatedRows || updatedRows.length === 0) {
        throw new Error(
          "Jurnal ini tidak dapat diedit karena bukan jurnal manual.",
        );
      }

      const { error: deleteDetailError } = await supabase
        .from("journal_details")
        .delete()
        .eq("journal_id", targetJournalId);

      if (deleteDetailError) {
        throw deleteDetailError;
      }

      const nextDetails = editRows.map((row) => ({
        journal_id: targetJournalId,
        account_id: row.account_id,
        debit: Number(row.debit || 0),
        credit: Number(row.credit || 0),
        description: row.desc.trim(),
      }));

      const { error: insertDetailError } = await supabase
        .from("journal_details")
        .insert(nextDetails);

      if (insertDetailError) {
        if (backupDetails.length > 0) {
          await supabase.from("journal_details").insert(backupDetails);
        }
        throw insertDetailError;
      }

      setShowEditModal(false);
      setRefreshTick((prev) => prev + 1);
      await handleOpenJournalDetail(targetJournalId);
    } catch (err) {
      console.error("Gagal menyimpan perubahan jurnal:", err);
      const message =
        err instanceof Error && err.message
          ? err.message
          : err &&
              typeof err === "object" &&
              "message" in err &&
              typeof (err as { message?: unknown }).message === "string"
            ? ((err as { message: string }).message ||
                "Gagal menyimpan perubahan jurnal.")
            : "Gagal menyimpan perubahan jurnal.";
      setEditError(message);
    } finally {
      setEditSaving(false);
    }
  };

  const handleOpenOpnameFromReference = async (reference: string) => {
    const cleanRef = reference.trim();
    if (!cleanRef || opnameDetailLoading) return;

    setOpnameDetailLoading(true);
    try {
      const doc = await fetchOpnameDocumentByReference(cleanRef);
      if (!doc) {
        window.alert(`Dokumen Stock Opname "${cleanRef}" tidak ditemukan.`);
        return;
      }
      setOpnameDetailDoc(doc);
    } catch (err) {
      console.error("Gagal memuat detail Stock Opname:", err);
      window.alert(
        err instanceof Error
          ? `Gagal memuat detail Stock Opname: ${err.message}`
          : "Gagal memuat detail Stock Opname.",
      );
    } finally {
      setOpnameDetailLoading(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      const rows = await fetchAllFilteredLedgerEntries();

      const accountName = selectedAccount
        ? `${selectedAccount.code} - ${selectedAccount.name}`
        : "Buku Besar";

      const exportTotalDebit = rows.reduce(
        (totalValue, row) => totalValue + row.debit,
        0,
      );
      const exportTotalCredit = rows.reduce(
        (totalValue, row) => totalValue + row.credit,
        0,
      );
      const exportEndingBalance =
        openingBalance +
        exportTotalDebit * (normalBalance === "D" ? 1 : -1) +
        exportTotalCredit * (normalBalance === "D" ? -1 : 1);

      const exportRows = [
        {
          tanggal: "",
          reference: "",
          description: `Saldo Awal - ${accountName}`,
          debit: 0,
          credit: 0,
          balance: openingBalance,
        },
        ...rows.map((row) => ({
          ...row,
          tanggal: formatDateIndonesia(row.tanggal),
        })),
        {
          tanggal: "",
          reference: "",
          description: "Saldo Akhir",
          debit: exportTotalDebit,
          credit: exportTotalCredit,
          balance: exportEndingBalance,
        },
      ];

      exportReport({
        filename: `General_Ledger_${formatReportDateRange(
          new Date(`${startDate}T00:00:00`),
          new Date(`${endDate}T00:00:00`),
        )}.xlsx`,

        sheetName: "General Ledger",

        columns: [
          {
            label: "Tanggal",
            key: "tanggal",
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
            // Tetap number + format angka Excel, jangan dijadikan teks
            // berformat Indonesia agar bisa langsung dihitung di Excel.
            format: (value) => (Number(value ?? 0) ? Number(value) : null),
            numberFormat: "#,##0.00",
          },
          {
            label: "Kredit",
            key: "credit",
            format: (value) => (Number(value ?? 0) ? Number(value) : null),
            numberFormat: "#,##0.00",
          },
          {
            label: "Saldo",
            key: "balance",
            format: (value) =>
              Number(value ?? 0) ? Number(value) : null,
            numberFormat: "#,##0.00",
          },
        ],

        rows: exportRows,
      });
    } catch (error) {
      console.error("Export General Ledger gagal:", error);

      alert("Gagal melakukan export General Ledger.");
    }
  };

  const handlePrint = async () => {
    try {
      const rows = await fetchAllFilteredLedgerEntries();

      const accountName = selectedAccount
        ? `${selectedAccount.code} - ${selectedAccount.name}`
        : "Buku Besar";

      const printTotalDebit = rows.reduce(
        (totalValue, row) => totalValue + row.debit,
        0,
      );
      const printTotalCredit = rows.reduce(
        (totalValue, row) => totalValue + row.credit,
        0,
      );
      const printEndingBalance =
        openingBalance +
        printTotalDebit * (normalBalance === "D" ? 1 : -1) +
        printTotalCredit * (normalBalance === "D" ? -1 : 1);

      const printRows = [
        {
          tanggal: "",
          reference: "",
          description: `Saldo Awal - ${accountName}`,
          debit: 0,
          credit: 0,
          balance: openingBalance,
        },
        ...rows.map((row) => ({
          ...row,
          tanggal: formatDateIndonesia(row.tanggal),
        })),
        {
          tanggal: "",
          reference: "",
          description: "Saldo Akhir",
          debit: printTotalDebit,
          credit: printTotalCredit,
          balance: printEndingBalance,
        },
      ];

      const currentUser = getCustomUser();

      const printedBy = currentUser?.name || "-";

      printReport({
        title: "GENERAL LEDGER",

        period: `${formatReportDisplayDate(
          new Date(`${startDate}T00:00:00`),
        )} s/d ${formatReportDisplayDate(new Date(`${endDate}T00:00:00`))}`,

        orientation: "landscape",

        printedBy,

        columns: [
          {
            label: "Tanggal",
            key: "tanggal",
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
            format: (value) =>
              Number(value ?? 0) ? formatCurrency(Number(value)) : "",
          },
          {
            label: "Kredit",
            key: "credit",
            align: "right",
            format: (value) =>
              Number(value ?? 0) ? formatCurrency(Number(value)) : "",
          },
          {
            label: "Saldo",
            key: "balance",
            align: "right",
            format: (value) => formatBalance(Number(value ?? 0)),
          },
        ],

        rows: printRows,
      });
    } catch (error) {
      console.error("Print General Ledger gagal:", error);

      alert("Gagal mencetak General Ledger.");
    }
  };

  return (
    <div className="w-full pr-2 space-y-4">
      <div className="grid gap-4 rounded-md border border-gray-200 bg-white p-4 md:grid-cols-4">
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">
            Akun COA
          </label>

          <SearchableSelect
            value={selectedAccountId}
            onChange={setSelectedAccountId}
            disabled={masterLoading}
            placeholder="Pilih akun"
            clearLabel="Pilih akun"
            options={accounts.map((account) => ({
              value: account.id,
              label: `${account.code} - ${account.name}`,
              searchText: `${account.code} ${account.name}`,
            }))}
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">
            Cabang
          </label>

          <select
            value={selectedEntityId}
            onChange={(event) => setSelectedEntityId(event.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          >
            <option value="">Semua Cabang</option>

            {entities.map((entity) => (
              <option key={entity.id} value={entity.id}>
                {entity.kode} - {entity.nama}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">
            Dari Tanggal
          </label>

          <input
            type="date"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
            }}
            onClick={(e) => {
              const input = e.currentTarget as HTMLInputElement & {
                showPicker?: () => void;
              };
              input.showPicker?.();
            }}
            className="cursor-pointer w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-gray-700">
            Sampai Tanggal
          </label>

          <input
            type="date"
            value={endDate}
            onChange={(e) => {
              setEndDate(e.target.value);
            }}
            onClick={(e) => {
              const input = e.currentTarget as HTMLInputElement & {
                showPicker?: () => void;
              };
              input.showPicker?.();
            }}
            className="cursor-pointer w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 mb-4 py-4">
        <button
          type="button"
          onClick={handleExportExcel}
          disabled={loading || !selectedAccountId || startDate > endDate}
          className="bg-green-600 text-white px-3 py-1 rounded flex items-center gap-2"
        >
          Export Excel
        </button>

        <button
          type="button"
          onClick={handlePrint}
          disabled={loading || !selectedAccountId || startDate > endDate}
          className="bg-blue-600 text-white px-3 py-1 rounded flex items-center gap-2"
        >
          Cetak
        </button>
      </div>

      {error && (
        <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {startDate > endDate && (
        <div className="mt-4 rounded-md border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-700">
          Tanggal awal tidak boleh melebihi tanggal akhir.
        </div>
      )}

      <div className="overflow-x-auto rounded-md border border-gray-200 bg-white">
        <table className="min-w-full text-sm leading-tight">
          <thead className="bg-gray-100 text-gray-700">
            <tr>
              <th className="px-4 py-2.5">Tanggal</th>
              <th className="px-4 py-2.5 text-left">Referensi</th>
              <th className="px-4 py-2.5 text-left">Keterangan</th>
              <th className="px-4 py-2.5 text-right">Debit</th>
              <th className="px-4 py-2.5 text-right">Kredit</th>
              <th className="px-4 py-2.5 text-right">Saldo</th>
            </tr>
          </thead>

          <tbody>
            {!loading && !pageOpeningLoading && selectedAccount && (
              <tr className="border-t bg-blue-50 font-medium text-gray-800">
                <td className="px-4 py-2" colSpan={5}>
                  Saldo Awal — {selectedAccount.code} - {selectedAccount.name}
                </td>

                <td className="px-4 py-2 text-right">
                  {formatBalance(ledger.openingBalance)}
                </td>
              </tr>
            )}

            {(loading || pageOpeningLoading) && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                  Memuat Buku Besar...
                </td>
              </tr>
            )}

            {!loading && !pageOpeningLoading && ledger.entries.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                  Tidak ada mutasi pada periode ini.
                </td>
              </tr>
            )}

            {!loading &&
              !pageOpeningLoading &&
              ledger.entries.map((entry) => (
                <tr key={entry.id} className="border-t">
                  <td className="px-4 py-2">{formatDateIndonesia(entry.tanggal)}</td>

                  <td className="px-4 py-2 text-left">
                  {entry.reference ? (
                    <button
                      type="button"
                      onClick={() => {
                        const journal = journals.find((item) =>
                          (item.journal_details ?? []).some(
                            (detail) => detail.id === entry.id,
                          ),
                        );
                        if (journal) void handleOpenJournalDetail(journal.id);
                      }}
                      disabled={detailLoading}
                      className="text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline disabled:cursor-wait disabled:opacity-60"
                    >
                      {entry.reference}
                    </button>
                  ) : (
                    "-"
                  )}
                </td>

                  <td className="px-4 py-2 text-left">{entry.description}</td>

                  <td className="px-4 py-2 text-right">
                    {entry.debit ? formatCurrency(entry.debit) : ""}
                  </td>

                  <td className="px-4 py-2 text-right">
                    {entry.credit ? formatCurrency(entry.credit) : ""}
                  </td>

                  <td className="px-4 py-2 text-right font-medium">
                    {formatBalance(entry.balance)}
                  </td>
                </tr>
              ))}

            {!loading && !pageOpeningLoading && selectedAccount && (
              <tr className="border-t bg-gray-100 font-semibold">
                <td className="px-4 py-2" colSpan={3}>
                  Saldo Akhir
                </td>

                <td className="px-4 py-2 text-right">
                  {ledger.totalDebit ? formatCurrency(ledger.totalDebit) : ""}
                </td>

                <td className="px-4 py-2 text-right">
                  {ledger.totalCredit ? formatCurrency(ledger.totalCredit) : ""}
                </td>

                <td className="px-4 py-2 text-right">
                  {formatBalance(endingBalance)}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {detailJournal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) handleCloseJournalDetail();
          }}
        >
          <div className="w-full max-w-4xl overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b bg-gray-50 px-5 py-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Detail Jurnal</h2>
                <p className="text-sm text-gray-500">
                  {detailJournal.description || "Rincian transaksi jurnal"}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseJournalDetail}
                className="rounded-md p-1.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800"
                aria-label="Tutup detail jurnal"
              >
                <X size={20} />
              </button>
            </div>

            <div className="grid gap-3 border-b px-5 py-4 md:grid-cols-4">
              <div>
                <div className="text-xs text-gray-500">Tanggal</div>
                <div className="font-medium text-gray-900">{formatDateIndonesia(detailJournal.tanggal)}</div>
              </div>
              <div>
                <div className="text-xs text-gray-500">No. Referensi</div>
                <div className="font-medium text-gray-900">
                  {detailJournal.reference &&
                  /^OPN-/i.test(detailJournal.reference.trim()) ? (
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenOpnameFromReference(
                          detailJournal.reference!,
                        )
                      }
                      disabled={opnameDetailLoading}
                      title="Klik untuk membuka Detail Stock Opname"
                      className="m-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-base font-semibold leading-normal text-blue-600 hover:text-blue-800 hover:underline disabled:cursor-wait disabled:opacity-60"
                    >
                      <span>
                        {opnameDetailLoading
                          ? `Memuat ${detailJournal.reference}...`
                          : detailJournal.reference}
                      </span>
                      <ExternalLink size={14} className="shrink-0" />
                    </button>
                  ) : (
                    detailJournal.reference || "-"
                  )}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Tanggal & Jam</div>
                <div className="font-medium text-gray-900">
                  {formatDateIndonesia(detailJournal.tanggal)}{detailJournal.waktu ? ` ${detailJournal.waktu}` : ""}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Input Oleh</div>
                <div className="font-medium text-gray-900">
                  {detailUserName ||
                    detailJournal.user_id ||
                    detailJournal.created_by ||
                    "-"}
                </div>
              </div>
            </div>

            {detailLoading ? (
              <div className="px-5 py-10 text-center text-gray-500">Memuat detail jurnal...</div>
            ) : detailError ? (
              <div className="m-5 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
                {detailError}
              </div>
            ) : (
              <div className="max-h-[55vh] overflow-auto px-5 py-4">
                <table className="min-w-full text-sm leading-tight">
                  <thead className="sticky top-0 bg-gray-100 text-gray-700">
                    <tr>
                      <th className="px-3 py-2 text-left">Kode Akun</th>
                      <th className="px-3 py-2 text-left">Nama Akun</th>
                      <th className="px-3 py-2 text-left">Keterangan</th>
                      <th className="px-3 py-2 text-right">Debit</th>
                      <th className="px-3 py-2 text-right">Kredit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailJournal.journal_details.map((detail) => (
                      <tr key={detail.id} className="border-t">
                        <td className="px-3 py-2 font-medium">{detail.account?.code || "-"}</td>
                        <td className="px-3 py-2">{detail.account?.name || "-"}</td>
                        <td className="px-3 py-2">{detail.description || "-"}</td>
                        <td className="px-3 py-2 text-right">
                          {Number(detail.debit ?? 0) ? formatCurrency(Number(detail.debit)) : ""}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {Number(detail.credit ?? 0) ? formatCurrency(Number(detail.credit)) : ""}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 bg-gray-50 font-semibold">
                    <tr>
                      <td className="px-3 py-3" colSpan={3}>Total</td>
                      <td className="px-3 py-3 text-right">
                        {formatCurrency(detailJournal.journal_details.reduce((sum, detail) => sum + Number(detail.debit ?? 0), 0))}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {formatCurrency(detailJournal.journal_details.reduce((sum, detail) => sum + Number(detail.credit ?? 0), 0))}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t bg-gray-50 px-5 py-3">
              {!detailLoading &&
                !detailError &&
                isManualJournalDetail &&
                canEditManualJournal && (
                  <button
                    type="button"
                    onClick={handleOpenEditManualJournal}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  >
                    <Pencil size={15} />
                    <span>Edit Jurnal</span>
                  </button>
                )}
              <button
                type="button"
                onClick={handleCloseJournalDetail}
                className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {showEditModal && detailJournal && isManualJournalDetail && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/50 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) handleCloseEditModal();
          }}
        >
          <div className="my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b bg-gray-50 px-6 py-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Edit Jurnal
                </h2>
                <p className="text-xs text-gray-500">
                  Perubahan jurnal manual akan langsung memperbarui Buku Besar
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseEditModal}
                disabled={editSaving}
                className="rounded-md p-1.5 text-gray-500 hover:bg-gray-200 hover:text-gray-800 disabled:opacity-50"
                aria-label="Tutup edit jurnal"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-4">
              {editError && (
                <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
                  {editError}
                </div>
              )}

              <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Tanggal
                  </label>
                  <input
                    type="date"
                    value={editTanggal}
                    onChange={(e) => setEditTanggal(e.target.value)}
                    disabled={editSaving}
                    className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    No. Referensi
                  </label>
                  <input
                    type="text"
                    placeholder="No Referensi"
                    value={editReference}
                    onChange={(e) => setEditReference(e.target.value)}
                    disabled={editSaving}
                    className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-600">
                    Cabang Posting
                  </label>
                  <input
                    type="text"
                    readOnly
                    disabled
                    value={
                      (() => {
                        const matched = entities.find(
                          (ent) => ent.id === editEntityId,
                        );
                        return matched
                          ? `${matched.kode} - ${matched.nama}`
                          : "-";
                      })()
                    }
                    className="w-full rounded-md border border-gray-200 bg-gray-100 px-3 py-2 text-sm text-gray-600"
                  />
                </div>
              </div>

              <div className="mb-1.5 hidden grid-cols-[36px_minmax(170px,0.9fr)_minmax(240px,1.4fr)_135px_135px] gap-2 px-2.5 text-xs font-medium text-gray-500 md:grid">
                <div />
                <div>Keterangan</div>
                <div>Akun COA</div>
                <div className="text-right">Debit</div>
                <div className="text-right">Kredit</div>
              </div>

              <div className="max-h-[46vh] space-y-2 overflow-y-auto pr-1">
                {editRows.map((row, idx) => (
                  <div
                    key={row.rowKey}
                    className="grid grid-cols-1 items-center gap-2 rounded-lg border border-gray-200 bg-gray-50/50 p-2.5 md:grid-cols-[36px_minmax(170px,0.9fr)_minmax(240px,1.4fr)_135px_135px]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (editRows.length <= 2 || editSaving) return;
                        setEditRows((prev) =>
                          prev.filter((_, itemIdx) => itemIdx !== idx),
                        );
                      }}
                      disabled={editRows.length <= 2 || editSaving}
                      title={
                        editRows.length <= 2
                          ? "Minimal harus ada 2 baris jurnal"
                          : "Hapus baris"
                      }
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md p-0 text-red-500 hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <Trash2 size={16} />
                    </button>

                    <input
                      type="text"
                      placeholder="Keterangan"
                      value={row.desc}
                      disabled={editSaving}
                      onChange={(e) =>
                        handleUpdateEditRow(idx, "desc", e.target.value)
                      }
                      className="min-h-[44px] w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                    />

                    <div>
                      <SearchableSelect
                        value={row.account_id}
                        options={editAccountOptions}
                        placeholder="-- PILIH AKUN --"
                        clearLabel="-- PILIH AKUN --"
                        emptyMessage="Akun tidak ditemukan."
                        disabled={editSaving}
                        onChange={(nextAccountId) =>
                          handleUpdateEditRow(idx, "account_id", nextAccountId)
                        }
                      />
                    </div>

                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="Debit"
                      value={row.debitInput}
                      disabled={editSaving}
                      onChange={(e) =>
                        handleUpdateEditRow(idx, "debit", e.target.value)
                      }
                      onBlur={() => handleFormatEditRowAmount(idx, "debit")}
                      className="min-h-[44px] w-full rounded border border-gray-300 bg-white px-3 py-2 text-right text-sm focus:border-blue-500 focus:outline-none"
                    />

                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="Kredit"
                      value={row.creditInput}
                      disabled={editSaving}
                      onChange={(e) =>
                        handleUpdateEditRow(idx, "credit", e.target.value)
                      }
                      onBlur={() => handleFormatEditRowAmount(idx, "credit")}
                      className="min-h-[44px] w-full rounded border border-gray-300 bg-white px-3 py-2 text-right text-sm focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={editSaving}
                onClick={() =>
                  setEditRows((prev) => [
                    ...prev,
                    {
                      rowKey: `new-${prev.length}-${Date.now()}`,
                      account_id: "",
                      desc: "",
                      debit: 0,
                      credit: 0,
                      debitInput: "",
                      creditInput: "",
                    },
                  ])
                }
                className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Plus size={15} />
                <span>Tambah Baris</span>
              </button>

              <div className="mt-4 border-t pt-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 font-semibold">
                  <span>
                    Total Debit: {formatJournalTotal(editTotalDebit)}
                  </span>
                  <span>
                    Total Kredit: {formatJournalTotal(editTotalCredit)}
                  </span>
                  <span
                    className={
                      editDifference === 0 ? "text-green-600" : "text-red-600"
                    }
                  >
                    Selisih: {formatJournalTotal(Math.abs(editDifference))}
                  </span>
                </div>

                {editDifference !== 0 ? (
                  <div className="mt-1 font-medium text-red-600">
                    Debit dan Kredit belum balance.
                  </div>
                ) : (
                  <div className="mt-1 font-medium text-green-600">
                    Jurnal balance.
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t bg-gray-50 px-6 py-3">
              <button
                type="button"
                onClick={handleCloseEditModal}
                disabled={editSaving}
                className="rounded-md bg-gray-500 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600 disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => void handleSaveManualJournal()}
                disabled={editSaving}
                className="rounded-md bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:cursor-wait disabled:opacity-60"
              >
                {editSaving ? "Menyimpan..." : "Simpan"}
              </button>
            </div>
          </div>
        </div>
      )}

      <OpnameDetailModal
        open={opnameDetailDoc !== null}
        row={opnameDetailDoc}
        onClose={() => setOpnameDetailDoc(null)}
      />

      <Pagination
        meta={{
          page,
          pageSize,
          total,
          totalPages,
          from: total === 0 ? 0 : (page - 1) * pageSize,
          to: total === 0 ? 0 : Math.min(page * pageSize - 1, total - 1),
          hasPreviousPage: page > 1,
          hasNextPage: page < totalPages,
        }}
        onPageChange={setPage}
        onPageSizeChange={(newPageSize) => {
          setPageSize(newPageSize);
          setPage(1);
        }}
      />
    </div>
  );
}

/*
 * Helper untuk menghitung perubahan saldo
 * berdasarkan normal balance akun.
 */
function getBalanceChangeForAccount(
  debit: number | null,
  credit: number | null,
  accountId: string,
  accounts: Account[],
): number {
  const account = accounts.find((item) => item.id === accountId);

  const normalBalance = account?.normal_balance ?? "D";

  const debitValue = Number(debit ?? 0);

  const creditValue = Number(credit ?? 0);

  return normalBalance === "D"
    ? debitValue - creditValue
    : creditValue - debitValue;
}
