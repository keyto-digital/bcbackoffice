import { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { saveAs } from "file-saver";
import { hasAccess } from "@/lib/hasAccess";
import { supabase } from "@/lib/supabaseClient";
import {
  getCustomAuthToken,
  getCustomUser,
  getCustomUserId,
} from "@/lib/authUser";
import { usePagination } from "@/lib/pagination/usePagination";
import { formatDateIndonesia } from "@/pages/procurement/utils/date";
import { createPaginationMeta } from "@/lib/pagination/types";
import Pagination from "@/components/common/Pagination";
import DateInput from "@/components/common/DateInput";
import { Eye, Printer, RotateCcw, Pencil, Send, Trash2 } from "lucide-react";

type PoDetail = {
  id: string;
  item_code_snapshot: string;
  item_name_snapshot: string;
  unit_code_snapshot: string;
  quantity_ordered: number;
  quantity_received: number;
  unit_price: number;
  discount_amount: number;
  tax_amount: number;
  line_total: number;
};

type PurchaseOrder = {
  id: string;
  entity_id: string | null;
  po_number: string;
  supplier_id: string;
  supplier_name_snapshot: string;
  payment_term_days: number;
  store_id: string | null;
  purchase_order_details: PoDetail[];
};

type Store = {
  id: string;
  code: string;
  name: string;
};

type SettlementMethod = {
  id: string;
  code: string;
  name: string;
  settlement_type: "CREDIT_TERM" | "DEPOSIT" | "CASH_BANK" | "OTHER";
  requires_amount: boolean;
};

type ReceivingLine = {
  purchase_order_detail_id: string;
  quantity_received: string;
  unit_cost: string;
  discount_amount: number;
  tax_amount: number;
  notes: string;
};

type SettlementLine = {
  settlement_method_id: string;
  amount: number;
  notes: string;
};

type ReceivingRecord = {
  id: string;
  receiving_number: string;
  receiving_date: string;
  posted_at: string | null;
  created_at: string;

  purchase_order_number_snapshot: string;
  supplier_name_snapshot: string;
  store_name_snapshot: string;

  supplier_invoice_number: string | null;
  supplier_invoice_date: string | null;
  supplier_due_date: string | null;

  grand_total: number;
  status: "DRAFT" | "POSTED" | "CANCELLED";

  created_by?: string | null;
  updated_by?: string | null;
  posted_by?: string | null;
  created_by_user_id?: string | null;
  updated_by_user_id?: string | null;
  posted_by_user_id?: string | null;
};

type ReceivingRecordDetailRow = {
  purchase_order_detail_id: string;
  quantity_received: number;
  unit_cost: number;
  discount_amount: number | null;
  tax_amount: number | null;
  notes: string | null;
};

type ReceivingSettlementRow = {
  settlement_method_id: string;
  supplier_deposit_id: string | null;
  amount: number;
  notes: string | null;
};

function formatInputDate(date: Date) {
  const offset = date.getTimezoneOffset() * 60_000;

  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function today() {
  return formatInputDate(new Date());
}

function firstDayOfCurrentMonth() {
  const now = new Date();

  return formatInputDate(new Date(now.getFullYear(), now.getMonth(), 1));
}

function rupiah(value: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

function rupiahDecimal(value: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

function escapeHtml(value: string | null | undefined) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Harga Aktual Receiving = harga NETTO PO per unit, yaitu
// (qty PO x harga PO - diskon PO + pajak PO) / qty PO.
// Diskon/pajak di PO adalah nominal total per baris, jadi dibagi
// quantity_ordered agar receiving sebagian (partial) tetap proporsional.
// Contoh: PO 1 x Rp195.000 diskon Rp7.000 -> Harga Aktual Rp188.000.
function netPoUnitCost(detail: PoDetail): number {
  const quantityOrdered = Number(detail.quantity_ordered || 0);

  if (quantityOrdered <= 0) {
    return Number(detail.unit_price || 0);
  }

  const lineTotal =
    Number(detail.line_total || 0) > 0
      ? Number(detail.line_total)
      : quantityOrdered * Number(detail.unit_price || 0) -
        Number(detail.discount_amount || 0) +
        Number(detail.tax_amount || 0);

  return Math.round((lineTotal / quantityOrdered) * 100) / 100;
}

// Tanggal posting untuk ditampilkan. Receiving bisa dibuat/draft pada
// tanggal berbeda dari tanggal post-nya, jadi kedua tanggal harus
// selalu ditampilkan berlabel agar tidak miss informasi.
function formatPostedDate(record: ReceivingRecord): string {
  return record.posted_at
    ? formatDateIndonesia(new Date(record.posted_at))
    : "";
}

function getLineNumber(value: string | number): number {
  const text = String(value ?? "").trim();

  if (text === "") {
    return 0;
  }

  // Receiving menerima titik maupun koma sebagai desimal.
  const normalized = text.replace(",", ".");

  const result = Number(normalized);

  return Number.isFinite(result) ? result : 0;
}

export default function ReceivingPage() {
  const [records, setRecords] = useState<ReceivingRecord[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [draftPurchaseOrderIds, setDraftPurchaseOrderIds] = useState<Set<string>>(new Set());
  const [stores, setStores] = useState<Store[]>([]);
  const [methods, setMethods] = useState<SettlementMethod[]>([]);
  const [userNameMap, setUserNameMap] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [printingList, setPrintingList] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isReopenedDraft, setIsReopenedDraft] = useState(false);
  const [reopenedReceivingIds, setReopenedReceivingIds] = useState<Set<string>>(
    new Set(),
  );

  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState(firstDayOfCurrentMonth());
  const [dateTo, setDateTo] = useState(today());
  const [statusFilter, setStatusFilter] = useState<
    "POSTED" | "DRAFT" | "CANCELLED" | "ALL"
  >("ALL");
  const [access, setAccess] = useState({
    create: false,
    editDraft: false,
    deleteDraft: false,
    post: false,
    print: false,
    export: false,
    reopen: false,
  });

  const [showReopenModal, setShowReopenModal] = useState(false);
  const [reopenRecord, setReopenRecord] =
    useState<ReceivingRecord | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showDetailModal, setShowDetailModal] = useState(false);
  const [detailRecord, setDetailRecord] =
    useState<ReceivingRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRows, setDetailRows] = useState<
    Array<{
      item_code_snapshot: string;
      item_name_snapshot: string;
      unit_code_snapshot: string;
      quantity_received: number;
      unit_cost: number;
      line_total: number;
      notes: string | null;
    }>
  >([]);

  const { page, pageSize, setPage, setPageSize } = usePagination();

  const [totalCount, setTotalCount] = useState(0);

  const [showForm, setShowForm] = useState(false);
  const [selectedPoId, setSelectedPoId] = useState("");
  const [storeId, setStoreId] = useState("");
  const [receivingDate, setReceivingDate] = useState(today());

  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState("");
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState("");
  const [supplierPaymentTermDays, setSupplierPaymentTermDays] = useState(0);

  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<ReceivingLine[]>([]);
  const [settlements, setSettlements] = useState<SettlementLine[]>([]);

  const selectedPo = useMemo(
    () => purchaseOrders.find((po) => po.id === selectedPoId) ?? null,
    [purchaseOrders, selectedPoId],
  );

  useEffect(() => {
    const loadSupplierPaymentTerm = async () => {
      if (!selectedPo?.supplier_id) {
        setSupplierPaymentTermDays(0);
        return;
      }

      const { data, error } = await supabase
        .from("suppliers")
        .select("default_payment_term_days")
        .eq("id", selectedPo.supplier_id)
        .single();

      if (error) {
        console.error("Gagal mengambil payment term supplier:", error);
        setSupplierPaymentTermDays(0);
        return;
      }

      setSupplierPaymentTermDays(Number(data?.default_payment_term_days ?? 0));
    };

    loadSupplierPaymentTerm();
  }, [selectedPo?.supplier_id]);

  const totalReceiving = useMemo(
    () =>
      lines.reduce(
        (total, line) =>
          total +
          getLineNumber(line.quantity_received) *
            getLineNumber(line.unit_cost) -
          Number(line.discount_amount || 0) +
          Number(line.tax_amount || 0),
        0,
      ),
    [lines],
  );

  const totalSettlement = useMemo(
    () =>
      settlements.reduce((total, settlement) => {
        const method = methods.find(
          (row) => row.id === settlement.settlement_method_id,
        );

        // CREDIT_TERM / Tempo tidak dibayar sekarang.
        if (method?.settlement_type === "CREDIT_TERM") {
          return total;
        }

        return total + Number(settlement.amount || 0);
      }, 0),
    [settlements, methods],
  );

  const settlementDifference = totalSettlement - totalReceiving;

  const loadData = async (): Promise<void> => {
    setLoading(true);
    setError(null);

    const safePage = Math.max(1, Number(page) || 1);
    const safePageSize = Math.max(1, Number(pageSize) || 25);
    const from = (safePage - 1) * safePageSize;
    const to = from + safePageSize - 1;

    let recordQuery = supabase
      .from("receiving_records")
      .select("*", { count: "exact" })
      .order(statusFilter === "POSTED" ? "posted_at" : "created_at", {
        ascending: false,
      });

    if (statusFilter !== "ALL") {
      recordQuery = recordQuery.eq("status", statusFilter);
    }

    const dateColumn = statusFilter === "POSTED" ? "posted_at" : "created_at";

    if (dateFrom) {
      recordQuery = recordQuery.gte(dateColumn, `${dateFrom}T00:00:00.000`);
    }

    if (dateTo) {
      recordQuery = recordQuery.lte(dateColumn, `${dateTo}T23:59:59.999`);
    }

    const keyword = search.trim();

    if (keyword) {
      const safeKeyword = keyword.replace(/[%_]/g, "\\$&").replace(/,/g, " ");

      recordQuery = recordQuery.or(
        [
          `receiving_number.ilike.%${safeKeyword}%`,
          `purchase_order_number_snapshot.ilike.%${safeKeyword}%`,
          `supplier_name_snapshot.ilike.%${safeKeyword}%`,
          `store_name_snapshot.ilike.%${safeKeyword}%`,
          `status.ilike.%${safeKeyword}%`,
          `supplier_invoice_number.ilike.%${safeKeyword}%`,
        ].join(","),
      );
    }

    const [
      recordResult,
      poResult,
      storeResult,
      methodResult,
      draftPoResult,
      customUserResult,
    ] = await Promise.all([
        recordQuery.range(from, to),

        supabase
          .from("purchase_orders")
          .select(
            `
          id,
          entity_id,
          po_number,
          supplier_id,
          supplier_name_snapshot,
          payment_term_days,
          store_id,
          purchase_order_details (
            id,
            item_code_snapshot,
            item_name_snapshot,
            unit_code_snapshot,
            quantity_ordered,
            quantity_received,
            unit_price,
            discount_amount,
            tax_amount,
            line_total
          )
        `,
          )
          .in("status", ["OPEN", "PARTIAL_RECEIVED"])
          .order("order_date", { ascending: false }),

        supabase
          .from("stores")
          .select("id, code, name")
          .eq("is_active", true)
          .order("code"),

        supabase
          .from("purchase_settlement_methods")
          .select("id, code, name, settlement_type, requires_amount")
          .eq("is_active", true)
          .order("code"),

        // PO yang masih memiliki Receiving DRAFT tidak boleh muncul
        // sebagai pilihan Receiving baru, agar tidak terjadi double take.
        supabase
          .from("receiving_records")
          .select("purchase_order_id")
          .eq("status", "DRAFT")
          .not("purchase_order_id", "is", null),

        supabase.from("custom_users").select("id, user_id, name"),
      ]);

    if (recordResult.error) {
      setError(recordResult.error.message);
      setRecords([]);
      setTotalCount(0);
    } else {
      setRecords((recordResult.data ?? []) as ReceivingRecord[]);
      setTotalCount(recordResult.count ?? 0);
    }

    if (poResult.error) {
      setError(poResult.error.message);
    }

    if (storeResult.error) {
      setError(storeResult.error.message);
    }

    if (methodResult.error) {
      setError(methodResult.error.message);
    }

    if (draftPoResult.error) {
      setError(draftPoResult.error.message);
      setDraftPurchaseOrderIds(new Set());
    } else {
      setDraftPurchaseOrderIds(
        new Set(
          (draftPoResult.data ?? [])
            .map((row) => row.purchase_order_id)
            .filter((id): id is string => Boolean(id)),
        ),
      );
    }

    setPurchaseOrders((poResult.data ?? []) as unknown as PurchaseOrder[]);
    setStores((storeResult.data ?? []) as Store[]);
    setMethods((methodResult.data ?? []) as SettlementMethod[]);

    if (!customUserResult.error && customUserResult.data) {
      const nextUserMap: Record<string, string> = {};
      for (const row of customUserResult.data as Array<{
        id: string | null;
        user_id: string | null;
        name: string | null;
      }>) {
        const displayName = row.name?.trim();
        if (!displayName) continue;
        if (row.id) nextUserMap[String(row.id).trim()] = displayName;
        if (row.user_id) nextUserMap[String(row.user_id).trim()] = displayName;
      }
      setUserNameMap(nextUserMap);
    }

    setLoading(false);
  };

  useEffect(() => {
    void loadData();
  }, [page, pageSize, search, dateFrom, dateTo, statusFilter]);

  useEffect(() => {
    async function loadAccess() {
      const [
        create,
        editDraft,
        deleteDraft,
        post,
        print,
        exportExcel,
        reopen,
      ] = await Promise.all([
        hasAccess("receiving.create"),
        hasAccess("receiving.edit_draft"),
        hasAccess("receiving.delete_draft"),
        hasAccess("receiving.post"),
        hasAccess("receiving.print"),
        hasAccess("receiving.export"),
        hasAccess("receiving.reopen"),
      ]);

      setAccess({
        create,
        editDraft,
        deleteDraft,
        post,
        print,
        export: exportExcel,
        reopen,
      });
    }

    void loadAccess();
  }, []);

  const paginationMeta = useMemo(
    () => createPaginationMeta(page, pageSize, totalCount),
    [page, pageSize, totalCount],
  );

  const resetForm = () => {
    setEditingId(null);
    setIsReopenedDraft(false);
    setSelectedPoId("");
    setStoreId("");
    setReceivingDate(today());

    setSupplierInvoiceNumber("");
    setSupplierInvoiceDate("");
    setSupplierPaymentTermDays(0);

    setNotes("");
    setLines([]);
    setSettlements([]);

    setShowForm(false);
  };

  const calculateSupplierDueDate = (
    invoiceDate: string,
    termDays: number,
  ): string => {
    if (!invoiceDate) return "";

    const parts = invoiceDate.slice(0, 10).split("-");

    if (parts.length !== 3) {
      return "";
    }

    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);

    if (
      !Number.isInteger(year) ||
      !Number.isInteger(month) ||
      !Number.isInteger(day)
    ) {
      return "";
    }

    const date = new Date(year, month - 1, day);

    if (Number.isNaN(date.getTime())) {
      return "";
    }

    date.setDate(date.getDate() + Number(termDays || 0));

    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");

    return `${yyyy}-${mm}-${dd}`;
  };

  const supplierDueDate = calculateSupplierDueDate(
    supplierInvoiceDate,
    supplierPaymentTermDays,
  );

  const choosePo = async (
    poId: string,
    poOverride?: PurchaseOrder,
    preserveExistingValues = false,
  ) => {
    const po = poOverride ?? purchaseOrders.find((row) => row.id === poId);
    // Jika PO diganti saat mengedit draft, data yang terikat ke PO lama
    // (invoice supplier dan settlement/deposit) tidak boleh ikut terbawa.
    if (!preserveExistingValues && poId !== selectedPoId) {
      setSupplierInvoiceNumber("");
      setSupplierInvoiceDate("");
      setSettlements([]);
    }

    setSelectedPoId(poId);

    if (!po) {
      setStoreId("");
      setLines([]);
      return;
    }

    if (!po.store_id) {
      setStoreId("");
      setLines([]);

      window.alert(
        `PO ${po.po_number} belum memiliki Store/Gudang Tujuan. ` +
          `PO harus diedit terlebih dahulu dan Store Tujuan harus dipilih.`,
      );

      return;
    }

    // Store otomatis mengikuti PO
    setStoreId(po.store_id);

    setLines(
      (po.purchase_order_details ?? [])
        .filter(
          (detail) =>
            Number(detail.quantity_ordered) > Number(detail.quantity_received),
        )
        .map((detail) => ({
          purchase_order_detail_id: detail.id,
          quantity_received: "",
          // Harga Aktual mengikuti harga netto PO (sudah termasuk
          // diskon/pajak PO per unit), bukan harga kotor PO.
          unit_cost:
            netPoUnitCost(detail) > 0 ? String(netPoUnitCost(detail)) : "",
          discount_amount: 0,
          tax_amount: 0,
          notes: "",
        })),
    );
  };

 const handleEditDraft = async (record: ReceivingRecord) => {
  // Scroll ke bagian paling atas halaman agar form edit langsung terlihat
  window.scrollTo({
    top: 0,
    behavior: "smooth",
  });

  setSaving(true);
  setError(null);

    const { data, error } = await supabase
      .from("receiving_records")
      .select(
        `
        id,
        purchase_order_id,
        store_id,
        receiving_date,
        supplier_invoice_number,
        supplier_invoice_date,
        supplier_due_date,
        notes,
        receiving_record_details (
          purchase_order_detail_id,
          quantity_received,
          unit_cost,
          discount_amount,
          tax_amount,
          notes
        ),
        receiving_settlements (
          settlement_method_id,
          supplier_deposit_id,
          amount,
          notes
        )
      `,
      )
      .eq("id", record.id)
      .single();

    setSaving(false);

    if (error) {
      setError(error.message);
      return;
    }

    // Hanya Draft yang baru saja berhasil di-Reopen pada sesi ini
    // yang boleh mengoreksi historical unit cost.
    setIsReopenedDraft(reopenedReceivingIds.has(record.id));

    // Draft Receiving disembunyikan dari dropdown PO untuk mencegah double-ambil.
    // Karena itu, saat Edit Draft kita harus mengambil PO-nya secara khusus.
    const { data: editPo, error: editPoError } = await supabase
      .from("purchase_orders")
      .select(
        `
        id,
        entity_id,
        po_number,
        supplier_id,
        supplier_name_snapshot,
        payment_term_days,
        store_id,
        purchase_order_details (
          id,
          item_code_snapshot,
          item_name_snapshot,
          unit_code_snapshot,
          quantity_ordered,
          quantity_received,
          unit_price,
          discount_amount,
          tax_amount,
          line_total
        )
      `,
      )
      .eq("id", data.purchase_order_id)
      .single();

    if (editPoError || !editPo) {
      setError(editPoError?.message ?? "Purchase Order untuk Receiving ini tidak ditemukan.");
      return;
    }

    setPurchaseOrders((previous) => {
      const exists = previous.some((po) => po.id === editPo.id);
      return exists
        ? previous.map((po) => (po.id === editPo.id ? (editPo as unknown as PurchaseOrder) : po))
        : [...previous, editPo as unknown as PurchaseOrder];
    });

    // buka form
    setEditingId(record.id);
    setIsReopenedDraft(reopenedReceivingIds.has(record.id));
    setShowForm(true);

    // isi header
    setSelectedPoId(data.purchase_order_id);
    setReceivingDate(data.receiving_date);
    setNotes(data.notes ?? "");

    setSupplierInvoiceNumber(data.supplier_invoice_number ?? "");

    setSupplierInvoiceDate(data.supplier_invoice_date ?? "");

    // Gunakan objek PO hasil query langsung. setPurchaseOrders bersifat
    // asynchronous, jadi choosePo tidak boleh bergantung pada state lama.
    await choosePo(
      data.purchase_order_id,
      editPo as unknown as PurchaseOrder,
      true,
    );

    // detail barang
    // Draft biasa: Harga Aktual dihitung ulang dari harga netto PO,
    // agar draft lama yang terlanjur memakai harga kotor PO (diskon PO
    // tidak ikut) terkoreksi saat dibuka dan disimpan kembali.
    // Draft hasil Reopen: harga koreksi yang tersimpan dipertahankan,
    // KECUALI bila harga tersimpan persis sama dengan harga kotor PO
    // padahal PO berdiskon/berpajak dan diskon/pajak receiving nol —
    // itu sisa bug lama (diskon PO tidak ikut), jadi diganti harga
    // netto PO. Koreksi manual yang nilainya berbeda tetap utuh.
    const isReopened = reopenedReceivingIds.has(record.id);
    const editPoDetails =
      (editPo as unknown as PurchaseOrder).purchase_order_details ?? [];

    setLines(
      ((data.receiving_record_details ?? []) as ReceivingRecordDetailRow[]).map(
        (item) => {
          const poDetail = editPoDetails.find(
            (detail) => detail.id === item.purchase_order_detail_id,
          );
          const netUnitCost = poDetail ? netPoUnitCost(poDetail) : 0;
          const storedUnitCost = Number(item.unit_cost || 0);
          const grossPoUnitPrice = poDetail
            ? Number(poDetail.unit_price || 0)
            : 0;
          const isLegacyGrossPrice =
            poDetail !== undefined &&
            Math.abs(storedUnitCost - grossPoUnitPrice) < 0.01 &&
            Math.abs(netUnitCost - grossPoUnitPrice) > 0.01 &&
            Number(item.discount_amount ?? 0) === 0 &&
            Number(item.tax_amount ?? 0) === 0;
          const keepStoredPrice = isReopened && !isLegacyGrossPrice;

          return {
            purchase_order_detail_id: item.purchase_order_detail_id,
            quantity_received:
              Number(item.quantity_received || 0) > 0
                ? String(item.quantity_received)
                : "",

            unit_cost: keepStoredPrice
              ? storedUnitCost > 0
                ? String(item.unit_cost)
                : ""
              : netUnitCost > 0
                ? String(netUnitCost)
                : storedUnitCost > 0
                  ? String(item.unit_cost)
                  : "",
            discount_amount: keepStoredPrice
              ? Number(item.discount_amount ?? 0)
              : 0,
            tax_amount: keepStoredPrice ? Number(item.tax_amount ?? 0) : 0,
            notes: item.notes ?? "",
          };
        },
      ),
    );

    // settlement
    setSettlements(
      ((data.receiving_settlements ?? []) as ReceivingSettlementRow[]).map(
        (item) => ({
          settlement_method_id: item.settlement_method_id,
          supplier_deposit_id: item.supplier_deposit_id ?? "",
          amount: Number(item.amount),
          notes: item.notes ?? "",
        }),
      ),
    );
  };

  const updateLine = (
    index: number,
    field: keyof ReceivingLine,
    value: string | number,
  ) => {
    setLines((previous) =>
      previous.map((line, lineIndex) =>
        lineIndex === index ? { ...line, [field]: value } : line,
      ),
    );
  };

  const addSettlement = () => {
    setSettlements((previous) => [
      ...previous,
      {
        settlement_method_id: "",
        supplier_deposit_id: "",
        amount: 0,
        notes: "",
      },
    ]);
  };

  const updateSettlement = (
    index: number,
    field: keyof SettlementLine,
    value: string | number,
  ) => {
    setSettlements((previous) =>
      previous.map((line, lineIndex) =>
        lineIndex === index ? { ...line, [field]: value } : line,
      ),
    );
  };

  const buildSettlementsForSave = (): SettlementLine[] => {
    const creditTermMethod = methods.find(
      (method) => method.settlement_type === "CREDIT_TERM",
    );

    if (!creditTermMethod) {
      throw new Error(
        "Metode settlement CREDIT_TERM / Tempo tidak ditemukan atau tidak aktif.",
      );
    }

    const currentSettlements = settlements.filter(
      (settlement) => settlement.settlement_method_id,
    );

    const hasCreditTerm = currentSettlements.some((settlement) => {
      const method = methods.find(
        (row) => row.id === settlement.settlement_method_id,
      );

      return method?.settlement_type === "CREDIT_TERM";
    });

    /**
     * Hitung seluruh settlement yang benar-benar
     * mengurangi nilai Receiving.
     *
     * CREDIT_TERM amount selalu 0 karena
     * nominal AP Trade dihitung oleh
     * post_receiving_record().
     */
    const cashSettlementTotal = currentSettlements.reduce(
      (total, settlement) => {
        const method = methods.find(
          (row) => row.id === settlement.settlement_method_id,
        );

        if (method?.settlement_type === "CREDIT_TERM") {
          return total;
        }

        return total + Number(settlement.amount || 0);
      },
      0,
    );

    /**
     * Jika masih ada nilai yang belum
     * diselesaikan, maka otomatis masuk
     * AP Trade / Tempo.
     */
    const remainingAmount = Number(totalReceiving || 0) - cashSettlementTotal;

    if (remainingAmount > 0 && !hasCreditTerm) {
      return [
        ...currentSettlements,
        {
          settlement_method_id: creditTermMethod.id,
          amount: 0,
          notes: "",
        },
      ];
    }

    return currentSettlements;
  };

  const removeSettlement = (index: number) => {
    setSettlements((previous) =>
      previous.filter((_, lineIndex) => lineIndex !== index),
    );
  };

  const saveDraft = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!selectedPo || !storeId) {
      window.alert("PO dan Store/Gudang tujuan wajib dipilih.");
      return;
    }

    const validLines = lines
    .map((line) => ({
      ...line,
      quantity_received: getLineNumber(line.quantity_received),
      unit_cost: getLineNumber(line.unit_cost),
    }))
    .filter(
      (line) => line.quantity_received > 0,
    );

    if (validLines.length === 0) {
      window.alert("Isi minimal satu qty barang yang benar-benar diterima.");
      return;
    }

    let settlementsForSave: SettlementLine[];
    try {
      settlementsForSave = buildSettlementsForSave();
    } catch (error) {
      window.alert(
        error instanceof Error
          ? error.message
          : "Metode settlement Tempo tidak ditemukan.",
      );
      return;
    }

    const hasCreditTerm = settlementsForSave.some((settlement) => {
      const method = methods.find(
        (row) => row.id === settlement.settlement_method_id,
      );

      return method?.settlement_type === "CREDIT_TERM";
    });

    if (settlementDifference > 0.005) {
      window.alert(
        `Total settlement melebihi Total Receiving sebesar ${rupiahDecimal(
          settlementDifference,
        )}.\n\n` +
          `Total Receiving: ${rupiahDecimal(totalReceiving)}\n` +
          `Total Settlement: ${rupiahDecimal(totalSettlement)}\n\n` +
          "Periksa kembali nominal settlement sebelum menyimpan.",
      );
      return;
    }

    if (hasCreditTerm) {
      if (!supplierInvoiceNumber.trim()) {
        window.alert("No. Invoice Supplier wajib diisi untuk Receiving Tempo.");
        return;
      }

      if (!supplierInvoiceDate) {
        window.alert(
          "Tanggal Invoice Supplier wajib diisi untuk Receiving Tempo.",
        );
        return;
      }
    }

    setSaving(true);
    setError(null);

    const customUserId = getCustomUserId();

    const { data, error: saveError } = editingId
      ? await supabase.rpc("update_receiving_record_draft", {
          p_receiving_record_id: editingId,
          p_purchase_order_id: selectedPo.id,
          p_receiving_date: receivingDate,
          p_store_id: storeId,
          p_notes: notes || null,
          p_details: validLines,
          p_settlements: settlementsForSave,

          p_supplier_invoice_number: supplierInvoiceNumber.trim() || null,

          p_supplier_invoice_date: supplierInvoiceDate || null,
          p_user_id: customUserId,
        })
      : await supabase.rpc("create_receiving_record_draft", {
          p_entity_id: selectedPo.entity_id,
          // Tanggal Receiving baru selalu tanggal berjalan (readonly di form),
          // tidak bisa dimundurkan/dimajukan manual.
          p_receiving_date: today(),
          p_purchase_order_id: selectedPo.id,
          p_store_id: storeId,
          p_notes: notes || null,
          p_details: validLines,
          p_settlements: settlementsForSave,

          p_supplier_invoice_number: supplierInvoiceNumber.trim() || null,

          p_supplier_invoice_date: supplierInvoiceDate || null,
          p_user_id: customUserId,
        });

    setSaving(false);

    if (saveError) {
      console.error("SAVE RECEIVING DRAFT ERROR:", {
        message: saveError.message,
        details: saveError.details,
        hint: saveError.hint,
        code: saveError.code,
      });
      setError(
        [saveError.message, saveError.details, saveError.hint, saveError.code]
          .filter(Boolean)
          .join(" | "),
      );
      return;
    }

    const result = data as {
      success: boolean;
      receiving_number: string;
    };

    window.alert(
      editingId
        ? `Draft Receiving ${result.receiving_number} berhasil diperbarui.`
        : `Receiving ${result.receiving_number} berhasil dibuat sebagai Draft.`,
    );

    setShowForm(false);
    setEditingId(null);
    setSelectedPoId("");
    setStoreId("");
    setReceivingDate(today());
    setNotes("");
    setLines([]);
    setSettlements([]);

    setSupplierInvoiceNumber("");
    setSupplierInvoiceDate("");

    resetForm();
    await loadData();
  };

  const postReceiving = async (record: ReceivingRecord) => {
    const confirmed = window.confirm(
      `Post Receiving ${record.receiving_number}?\n\n` +
        "Stok, harga average, PO, AP/Deposit, dan jurnal akan diproses.",
    );

    if (!confirmed) return;

    setSaving(true);
    setError(null);

    const customUserId = getCustomUserId();

    const { data, error: postError } = await supabase.rpc(
      "post_receiving_record",
      {
        p_receiving_record_id: record.id,
        p_user_id: customUserId,
      },
    );

    setSaving(false);

    if (postError) {
      console.error("POST RECEIVING ERROR:", {
        message: postError.message,
        details: postError.details,
        hint: postError.hint,
        code: postError.code,
      });

      // Jangan tampilkan kode teknis P0001 kepada pengguna.
      if (postError.code === "P0001") {
        setError(postError.message);
      } else {
        setError(
          [
            postError.message,
            postError.details,
            postError.hint,
          ]
            .filter(Boolean)
            .join(" | ") || "Gagal melakukan posting receiving.",
        );
      }

      return;
    }

    const result = data as {
      receiving_number: string;
      purchase_order_status: string;
      ap_trade_amount: number;
    };

    window.alert(
      `Receiving ${result.receiving_number} berhasil diposting.\n` +
        `Status PO: ${result.purchase_order_status}\n` +
        `AP Trade: ${rupiah(result.ap_trade_amount)}`,
    );

    await loadData();
  };

  const resolveReceivingUserName = (record: ReceivingRecord | null): string => {
    if (!record) return "-";
    const rawUserId = (
      record.created_by_user_id ||
      record.posted_by_user_id ||
      record.updated_by_user_id ||
      record.created_by ||
      record.posted_by ||
      ""
    ).trim();

    if (!rawUserId) return "-";
    return userNameMap[rawUserId] || rawUserId;
  };

  const openDetailModal = async (record: ReceivingRecord) => {
    setDetailRecord(record);
    setShowDetailModal(true);
    setDetailLoading(true);
    setDetailRows([]);
    setError(null);

    const { data, error: detailError } = await supabase
      .from("receiving_record_details")
      .select(
        `
        item_code_snapshot,
        item_name_snapshot,
        unit_code_snapshot,
        quantity_received,
        unit_cost,
        line_total,
        notes
      `,
      )
      .eq("receiving_record_id", record.id)
      .order("line_number");

    setDetailLoading(false);

    if (detailError) {
      setError(detailError.message);
      return;
    }

    setDetailRows(
      (data ?? []).map((row) => ({
        item_code_snapshot: row.item_code_snapshot ?? "",
        item_name_snapshot: row.item_name_snapshot ?? "",
        unit_code_snapshot: row.unit_code_snapshot ?? "",
        quantity_received: Number(row.quantity_received ?? 0),
        unit_cost: Number(row.unit_cost ?? 0),
        line_total: Number(row.line_total ?? 0),
        notes: row.notes ?? null,
      })),
    );
  };

  const closeDetailModal = () => {
    if (detailLoading) return;

    setShowDetailModal(false);
    setDetailRecord(null);
    setDetailRows([]);
  };

  const openReopenModal = (record: ReceivingRecord) => {
    setReopenRecord(record);
    setReopenReason("");
    setError(null);
    setShowReopenModal(true);
  };

  const closeReopenModal = () => {
    if (reopening) return;

    setShowReopenModal(false);
    setReopenRecord(null);
    setReopenReason("");
  };

  const reopenReceiving = async () => {
    if (!reopenRecord) return;

    const reason = reopenReason.trim();

    if (!reason) {
      window.alert("Alasan Reopen wajib diisi.");
      return;
    }

    const customUserId = getCustomUserId();

    if (!customUserId) {
      setError(
        "User aplikasi tidak ditemukan. Silakan login kembali sebelum melakukan Reopen.",
      );
      return;
    }

    const confirmed = window.confirm(
      `Reopen Receiving ${reopenRecord.receiving_number}?\n\n` +
        "Transaksi POSTED akan dikembalikan menjadi DRAFT.\n" +
        "Receipt inventory, PO, dan jurnal Receiving akan dikembalikan.\n" +
        "Transaksi transfer / Surat Jalan yang sudah POSTED tetap dipertahankan.\n" +
        "Setelah Receiving diposting kembali, inventory akan dihitung ulang mengikuti harga terbaru.\n\n" +
        `Alasan: ${reason}`,
    );

    if (!confirmed) return;

    setReopening(true);
    setSaving(true);
    setError(null);

    const { data, error: reopenError } = await supabase.rpc(
      "reopen_receiving_record",
      {
        p_receiving_record_id: reopenRecord.id,
        p_user_id: customUserId,
        p_reason: reason,
      },
    );

    setReopening(false);
    setSaving(false);

    if (reopenError) {
      setError(reopenError.message);
      return;
    }

    const result = data as {
      success: boolean;
      receiving_number: string;
      new_status: string;
      purchase_order_status?: string;
      inventory_movements_rolled_back?: number;
      audit_logged?: boolean;
    };

    if (!result?.success) {
      setError("Reopen Receiving gagal diproses.");
      return;
    }

    // Tandai RR ini sebagai hasil Reopen pada sesi halaman saat ini.
    // Flag ini dipakai oleh form Edit Draft untuk membuka field Harga Aktual.
    setReopenedReceivingIds((previous) => {
      const next = new Set(previous);
      next.add(reopenRecord.id);
      return next;
    });
    setIsReopenedDraft(true);

    setShowReopenModal(false);
    setReopenRecord(null);
    setReopenReason("");

    window.alert(
      `Receiving ${result.receiving_number} berhasil di-Reopen.\n\n` +
        `Status: ${result.new_status}\n` +
        `Status PO: ${result.purchase_order_status ?? "-"}\n` +
        `Movement rollback: ${
          result.inventory_movements_rolled_back ?? 0
        }\n` +
        `Audit Log: ${result.audit_logged ? "Tersimpan" : "Tidak tersedia"}`,
    );

    await loadData();
  };

  
  const deleteReceivingDraft = async (record: ReceivingRecord) => {
    const confirmed = window.confirm(
      `Hapus Draft Receiving ${record.receiving_number}?`,
    );

    if (!confirmed) return;

    const token = getCustomAuthToken();

    if (!token) {
      setError("Sesi login tidak ditemukan. Silakan login ulang.");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      // Lokal menggunakan backend Express port 3001.
      // Production menggunakan Vercel Function.
      const apiUrl = import.meta.env.PROD
        ? "/api/receiving/delete-draft"
        : "http://localhost:3001/receiving/delete-draft";

      const response = await fetch(apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          receivingRecordId: record.id,
        }),
      });

      const payload = await response.json().catch(() => null);

      if (!response.ok || !payload?.success) {
        throw new Error(
          payload?.message || "Gagal menghapus Draft Receiving.",
        );
      }

      const result = payload.result as {
        receiving_number?: string;
      };

      window.alert(
        `Draft Receiving ${
          result?.receiving_number || record.receiving_number
        } dihapus.`,
      );

      await loadData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Gagal menghapus Draft Receiving.",
      );
    } finally {
      setSaving(false);
    }
  };


  const exportReceivingExcel = async () => {
    try {
      if (totalCount === 0) {
        window.alert("Tidak ada Receiving yang dapat diexport.");
        return;
      }

      const exportRows: ReceivingRecord[] = [];
      const batchSize = 1000;
      let offset = 0;

      const keyword = search.trim();

      while (true) {
        let query = supabase
          .from("receiving_records")
          .select("*")
          .order(statusFilter === "POSTED" ? "posted_at" : "created_at", {
            ascending: false,
          });

        if (statusFilter !== "ALL") {
          query = query.eq("status", statusFilter);
        }

        const dateColumn =
          statusFilter === "POSTED" ? "posted_at" : "created_at";

        if (dateFrom) {
          query = query.gte(dateColumn, `${dateFrom}T00:00:00.000`);
        }

        if (dateTo) {
          query = query.lte(dateColumn, `${dateTo}T23:59:59.999`);
        }

        if (keyword) {
          const safeKeyword = keyword
            .replace(/[%_]/g, "\\$&")
            .replace(/,/g, " ");

          query = query.or(
            [
              `receiving_number.ilike.%${safeKeyword}%`,
              `purchase_order_number_snapshot.ilike.%${safeKeyword}%`,
              `supplier_name_snapshot.ilike.%${safeKeyword}%`,
              `store_name_snapshot.ilike.%${safeKeyword}%`,
              `status.ilike.%${safeKeyword}%`,
              `supplier_invoice_number.ilike.%${safeKeyword}%`,
            ].join(","),
          );
        }

        const { data, error: exportError } = await query.range(
          offset,
          offset + batchSize - 1,
        );

        if (exportError) {
          throw new Error(exportError.message);
        }

        const batch = (data ?? []) as ReceivingRecord[];

        exportRows.push(...batch);

        if (batch.length < batchSize) {
          break;
        }

        offset += batchSize;
      }

      const rows = exportRows.map((record) => ({
        "Tanggal Post": formatPostedDate(record) || "Belum posting",
        "Tanggal Receiving": formatDateIndonesia(record.receiving_date),
        "Nomor Receiving": record.receiving_number,
        "Invoice Supplier": record.supplier_invoice_number,
        "Nomor PO": record.purchase_order_number_snapshot,
        Supplier: record.supplier_name_snapshot,
        Store: record.store_name_snapshot,
        Total: Number(record.grand_total),
        "Jatuh Tempo": formatDateIndonesia(record.supplier_due_date),
        Status: record.status,
      }));

      const worksheet = XLSX.utils.json_to_sheet(rows);

      worksheet["!cols"] = [
        { wch: 16 },
        { wch: 18 },
        { wch: 22 },
        { wch: 24 },
        { wch: 18 },
        { wch: 30 },
        { wch: 24 },
        { wch: 18 },
        { wch: 16 },
        { wch: 14 },
      ];

      const workbook = XLSX.utils.book_new();

      XLSX.utils.book_append_sheet(workbook, worksheet, "Receiving Record");

      const file = XLSX.write(workbook, {
        bookType: "xlsx",
        type: "array",
      });

      saveAs(
        new Blob([file], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        `Receiving_${formatDateIndonesia(today())}.xlsx`,
      );
    } catch (err) {
      window.alert(
        err instanceof Error ? err.message : "Gagal export Receiving.",
      );
    }
  };

  // Print Receiving List: hanya Receiving POSTED, berdasarkan tanggal
  // posting (posted_at) sesuai filter Dari/Sampai Tanggal yang sedang
  // dipilih. Draft yang belum diposting TIDAK masuk list; setelah
  // diposting, receiving masuk list mengikuti tanggal post-nya,
  // bukan tanggal input/receiving_date.
  const printReceivingList = async () => {
    setPrintingList(true);

    try {
      const printRows: ReceivingRecord[] = [];
      const batchSize = 1000;
      let offset = 0;

      const keyword = search.trim();

      while (true) {
        let query = supabase
          .from("receiving_records")
          .select("*")
          .eq("status", "POSTED")
          .order("posted_at", { ascending: true })
          .order("receiving_number", { ascending: true });

        if (dateFrom) {
          query = query.gte("posted_at", `${dateFrom}T00:00:00.000`);
        }

        if (dateTo) {
          query = query.lte("posted_at", `${dateTo}T23:59:59.999`);
        }

        if (keyword) {
          const safeKeyword = keyword
            .replace(/[%_]/g, "\\$&")
            .replace(/,/g, " ");

          query = query.or(
            [
              `receiving_number.ilike.%${safeKeyword}%`,
              `purchase_order_number_snapshot.ilike.%${safeKeyword}%`,
              `supplier_name_snapshot.ilike.%${safeKeyword}%`,
              `store_name_snapshot.ilike.%${safeKeyword}%`,
              `supplier_invoice_number.ilike.%${safeKeyword}%`,
            ].join(","),
          );
        }

        const { data, error: printError } = await query.range(
          offset,
          offset + batchSize - 1,
        );

        if (printError) {
          throw new Error(printError.message);
        }

        const batch = (data ?? []) as ReceivingRecord[];

        printRows.push(...batch);

        if (batch.length < batchSize) {
          break;
        }

        offset += batchSize;
      }

      if (printRows.length === 0) {
        window.alert(
          "Tidak ada Receiving Posted pada periode posting tersebut.\n\n" +
            "Draft yang belum diposting tidak masuk Receiving List. " +
            "Setelah diposting, receiving masuk list mengikuti tanggal post-nya.",
        );
        return;
      }

      const printedByName =
        getCustomUser()?.name ||
        (getCustomUserId() ? userNameMap[getCustomUserId() as string] : "") ||
        "-";

      const grandTotal = printRows.reduce(
        (total, record) => total + Number(record.grand_total || 0),
        0,
      );

      const rows = printRows
        .map(
          (record, index) => `
          <tr>
            <td style="text-align:center">${index + 1}</td>
            <td style="text-align:center"><div style="white-space:nowrap">${escapeHtml(
              formatDateIndonesia(
                record.posted_at ? new Date(record.posted_at) : null,
              ),
            )}</div>${
              formatPostedDate(record) !==
              formatDateIndonesia(record.receiving_date)
                ? `<div class="small">Receiving<br />${escapeHtml(
                    formatDateIndonesia(record.receiving_date),
                  )}</div>`
                : ""
            }</td>
            <td style="white-space:nowrap">${escapeHtml(
              record.receiving_number,
            )}</td>
            <td>${escapeHtml(record.supplier_invoice_number || "-")}${
              record.supplier_invoice_date
                ? `<div class="small">${escapeHtml(
                    formatDateIndonesia(record.supplier_invoice_date),
                  )}</div>`
                : ""
            }</td>
            <td>${escapeHtml(record.purchase_order_number_snapshot)}<div class="small">${escapeHtml(
              record.supplier_name_snapshot,
            )}</div></td>
            <td>${escapeHtml(record.store_name_snapshot)}</td>
            <td style="text-align:right;white-space:nowrap">${escapeHtml(
              rupiah(record.grand_total),
            )}</td>
          </tr>
        `,
        )
        .join("");

      const periodePosting = `${formatDateIndonesia(dateFrom) || "-"} s/d ${
        formatDateIndonesia(dateTo) || "-"
      }`;

      const printWindow = window.open("", "_blank", "width=900,height=1100");

      if (!printWindow) {
        window.alert("Popup print diblokir browser.");
        return;
      }

      printWindow.document.write(`
      <!doctype html>
      <html>
        <head>
          <title>Receiving List ${escapeHtml(periodePosting)}</title>
          <style>
            @page { size: A4 portrait; margin: 12mm; }
            body { font-family: Arial, sans-serif; font-size: 11px; color: #111827; }
            h1 { margin: 0; font-size: 20px; letter-spacing: 1px; }
            .header {
              display: flex;
              justify-content: space-between;
              align-items: flex-start;
              border-bottom: 2px solid #111827;
              padding-bottom: 12px;
              margin-bottom: 14px;
            }
            .header-info { text-align: right; line-height: 1.5; }
            .small { font-size: 9.5px; color: #6b7280; }
            table { width: 100%; border-collapse: collapse; table-layout: fixed; }
            thead { display: table-header-group; }
            tr { page-break-inside: avoid; }
            th, td {
              border: 1px solid #374151;
              padding: 5px 6px;
              vertical-align: top;
              overflow-wrap: break-word;
            }
            th { background: #e5e7eb; text-align: left; }
            tfoot td { background: #f3f4f6; font-weight: bold; }
            .signatures {
              display: flex;
              justify-content: space-between;
              margin-top: 42px;
              page-break-inside: avoid;
            }
            .signature { width: 220px; text-align: center; }
            .signature .space { height: 64px; }
            .signature .name {
              border-top: 1px solid #111827;
              padding-top: 6px;
              text-align: center;
            }
          </style>
        </head>
        <body>
          <div class="header">
            <div>
              <h1>RECEIVING LIST</h1>
              <div>Daftar Penerimaan Barang (Posted)</div>
            </div>
            <div class="header-info">
              <strong>Periode Posting:</strong> ${escapeHtml(periodePosting)}<br />
              <strong>Jumlah Receiving:</strong> ${printRows.length}<br />
              <strong>Dicetak:</strong> ${escapeHtml(
                formatDateIndonesia(new Date()),
              )}${
                keyword
                  ? `<br /><strong>Kata kunci:</strong> ${escapeHtml(keyword)}`
                  : ""
              }
            </div>
          </div>

          <table>
            <colgroup>
              <col style="width:5%" />
              <col style="width:14%" />
              <col style="width:16%" />
              <col style="width:16%" />
              <col style="width:23%" />
              <col style="width:11%" />
              <col style="width:15%" />
            </colgroup>
            <thead>
              <tr>
                <th style="text-align:center">No</th>
                <th style="text-align:center">Tanggal Post</th>
                <th>Nomor Receiving</th>
                <th>Invoice Supplier</th>
                <th>PO / Supplier</th>
                <th>Store</th>
                <th style="text-align:right">Total</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
              <tr>
                <td colspan="6" style="text-align:right">Grand Total</td>
                <td style="text-align:right;white-space:nowrap">${escapeHtml(
                  rupiah(grandTotal),
                )}</td>
              </tr>
            </tfoot>
          </table>

          <div class="signatures">
            <div class="signature">
              <div>Printed by,</div>
              <div class="space"></div>
              <div class="name">( ${escapeHtml(printedByName)} )</div>
            </div>
            <div class="signature">
              <div>Checked by,</div>
              <div class="space"></div>
              <div class="name">( Accounting )</div>
            </div>
          </div>

          <script>
            window.onload = () => {
              window.print();
              window.onafterprint = () => window.close();
            };
          </script>
        </body>
      </html>
    `);

      printWindow.document.close();
    } catch (err) {
      window.alert(
        err instanceof Error ? err.message : "Gagal print Receiving List.",
      );
    } finally {
      setPrintingList(false);
    }
  };

  const printReceivingA4 = async (record: ReceivingRecord) => {
    const { data: details, error: detailError } = await supabase
      .from("receiving_record_details")
      .select(
        `
        line_number,
        item_code_snapshot,
        item_name_snapshot,
        unit_code_snapshot,
        quantity_received,
        unit_cost,
        line_total
      `,
      )
      .eq("receiving_record_id", record.id)
      .order("line_number");

    if (detailError) {
      setError(detailError.message);
      return;
    }

    const rows = (details ?? [])
      .map(
        (detail, index) => `
          <tr>
            <td style="text-align:center">${index + 1}</td>
            <td>${detail.item_code_snapshot}</td>
            <td>${detail.item_name_snapshot}</td>
            <td style="text-align:center">${detail.quantity_received}</td>
            <td style="text-align:center">${detail.unit_code_snapshot}</td>
            <td style="text-align:right">${rupiah(detail.unit_cost)}</td>
            <td style="text-align:right">${rupiah(detail.line_total)}</td>
          </tr>
        `,
      )
      .join("");

    const printWindow = window.open("", "_blank", "width=1000,height=800");

    if (!printWindow) {
      window.alert("Popup print diblokir browser.");
      return;
    }

    printWindow.document.write(`
      <!doctype html>
      <html>
        <head>
          <title>Receiving ${record.receiving_number}</title>
          <style>
            @page { size: A4 portrait; margin: 15mm; }
            body { font-family: Arial, sans-serif; font-size: 12px; color: #111827; }
            h1 { margin: 0; font-size: 22px; }
            .header {
              display: flex;
              justify-content: space-between;
              border-bottom: 2px solid #111827;
              padding-bottom: 14px;
              margin-bottom: 18px;
            }
            .header-info {
              display: grid;
              grid-template-columns: 125px 10px 1fr;
              row-gap: 4px;
              min-width: 300px;
            }
            .header-info .colon { text-align: center; }
            .header-info .value { text-align: right; }
            .info-header {
              display: grid;
              grid-template-columns: 1fr 300px;
              column-gap: 40px;
              align-items: start;
              margin-bottom: 16px;
            }
            .info {
              display: grid;
              grid-template-columns: 140px 10px 1fr;
              row-gap: 6px;
            }
            .info .colon { text-align: center; }
            .info-right {
              display: grid;
              grid-template-columns: 105px 10px 1fr;
              row-gap: 6px;
              justify-self: end;
              width: 300px;
            }
            .info-right .colon { text-align: center; }
            .info-right .value { text-align: right; }
            table { width: 100%; border-collapse: collapse; }
            th, td { border: 1px solid #374151; padding: 7px; }
            th { background: #e5e7eb; }
            .total {
              width: 300px;
              margin: 14px 0 0 auto;
            }
          </style>
        </head>
        <body>
          <div class="header">
            <div>
              <h1>RECEIVING REPORT</h1>
              <div>Laporan Penerimaan Barang</div>
            </div>
            <div class="header-info">
              <strong>Tanggal Receiving</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                formatDateIndonesia(record.receiving_date),
              )}</span>

              <strong>Tanggal Post</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                formatPostedDate(record) || "Belum posting",
              )}</span>

              <strong>No. Receiving</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(record.receiving_number)}</span>

              <strong>Status</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(record.status)}</span>

              <strong>User Input</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                resolveReceivingUserName(record),
              )}</span>
            </div>
          </div>

          <div class="info-header">
            <div class="info">
              <strong>Purchase Order</strong>
              <span class="colon">:</span>
              <span>${escapeHtml(record.purchase_order_number_snapshot)}</span>

              <strong>No. Invoice Supplier</strong>
              <span class="colon">:</span>
              <span>${escapeHtml(record.supplier_invoice_number || "-")}</span>

              <strong>Tanggal Invoice</strong>
              <span class="colon">:</span>
              <span>${escapeHtml(
                formatDateIndonesia(record.supplier_invoice_date) || "-",
              )}</span>
            </div>

            <div class="info-right">
              <strong>Jatuh Tempo</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                formatDateIndonesia(record.supplier_due_date) || "-",
              )}</span>

              <strong>Supplier</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                record.supplier_name_snapshot,
              )}</span>

              <strong>Store / Gudang</strong>
              <span class="colon">:</span>
              <span class="value">${escapeHtml(
                record.store_name_snapshot,
              )}</span>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th>No</th>
                <th>Kode Barang</th>
                <th>Nama Barang</th>
                <th>Qty</th>
                <th>Satuan</th>
                <th>Harga</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>

          <table class="total">
            <tr>
              <td><strong>Grand Total</strong></td>
              <td style="text-align:right"><strong>${rupiah(
                record.grand_total,
              )}</strong></td>
            </tr>
          </table>

          <script>
            window.onload = () => {
              window.print();
              window.onafterprint = () => window.close();
            };
          </script>
        </body>
      </html>
    `);

    printWindow.document.close();
  };

  return (
    <div className="w-full pr-2 space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">
            
          </h1>
          <p className="mt-1 text-sm text-gray-500">
            Terima barang berdasarkan Purchase Order, koreksi Draft, dan kelola
            Receiving Posted dengan proses Reopen yang tercatat.
          </p>
        </div>

        <div className="flex w-full flex-col gap-2 md:w-auto md:flex-row">
          <input
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm md:w-80"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            placeholder="Cari nomor RR atau supplier..."
          />
          {access.export && (
            <button
              type="button"
              onClick={exportReceivingExcel}
              className="rounded-md border border-green-300 bg-green-50 px-4 py-2 text-sm font-medium text-green-700 hover:bg-green-100"
            >
              Export Excel
            </button>
          )}

          {access.print && (
            <button
              type="button"
              disabled={printingList}
              onClick={printReceivingList}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {printingList ? "Menyiapkan Print..." : "Print Receiving List"}
            </button>
          )}

          {access.create && (
            <button
              type="button"
              onClick={() => {
                setReceivingDate(today());
                setShowForm(true);
              }}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              + Buat Receiving
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {showForm && (
        <form
          onSubmit={saveDraft}
          className="space-y-5 rounded-lg border border-gray-200 bg-white p-5 shadow-sm"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-gray-900">
                {editingId ? "Edit Receiving Draft" : "Buat Receiving Draft"}
              </h2>

              <p className="mt-1 text-sm text-gray-500">
                {editingId
                  ? "Draft dapat diubah sebelum Receiving diposting."
                  : "Nomor Receiving dibuat otomatis saat Draft disimpan."}
              </p>
            </div>

            <button
              type="button"
              onClick={resetForm}
              className="rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700"
            >
              Batal
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="mb-1 block text-sm font-medium">
                Tanggal Receiving
              </label>
              <DateInput
                value={receivingDate}
                onChange={() => undefined}
                disabled
                className="text-sm"
              />
              <p className="mt-1 text-xs text-gray-500">
                Otomatis mengikuti tanggal berjalan dan tidak dapat diubah.
                Di Receiving List, receiving masuk mengikuti tanggal
                posting-nya.
              </p>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">
                Purchase Order
              </label>
              <select
                value={selectedPoId}
                onChange={(event) => choosePo(event.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              >
                <option value="">Pilih PO Open</option>
                {purchaseOrders
                  .filter(
                    (po) =>
                      !draftPurchaseOrderIds.has(po.id) ||
                      po.id === selectedPoId,
                  )
                  .map((po) => (
                    <option key={po.id} value={po.id}>
                      {po.po_number} - {po.supplier_name_snapshot}
                      {draftPurchaseOrderIds.has(po.id) ? " (Draft Receiving)" : ""}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium">
                Store / Gudang Tujuan
              </label>

              <select
                value={storeId}
                disabled
                onChange={() => undefined}
                className="w-full rounded-md border border-gray-300 bg-gray-100 px-3 py-2 text-sm disabled:cursor-not-allowed"
              >
                <option value="">Pilih Store/Gudang</option>

                {stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.code} - {store.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                No. Invoice Supplier
              </label>

              <input
                type="text"
                value={supplierInvoiceNumber}
                onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                placeholder="Contoh: INV-VJ-001"
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />

              <p className="mt-1 text-xs text-gray-500">
                Invoice wajib diisi jika transaksi memiliki sisa AP / Tempo.
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Tanggal Invoice
              </label>

              <DateInput
                value={supplierInvoiceDate}
                onChange={setSupplierInvoiceDate}
                className="text-sm"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Jatuh Tempo
              </label>

              <input
                type="date"
                value={supplierDueDate}
                readOnly
                className="w-full rounded-md border border-gray-300 bg-gray-100 px-3 py-2 text-sm"
              />

              <p className="mt-1 text-xs text-gray-500">
                Term supplier: {supplierPaymentTermDays} hari
              </p>
            </div>
          </div>

          {selectedPo && (
            <>
              {editingId && isReopenedDraft && (
                <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800">
                  <strong>Koreksi Receiving hasil Reopen:</strong> Harga Aktual
                  dapat diubah. Setelah diposting kembali, sistem akan otomatis
                  menghitung ulang inventory average cost dan propagasi biaya ke
                  transaksi transfer terkait.
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-gray-200">
              <table className="min-w-[950px] w-full text-sm">
                <thead className="bg-gray-50 text-left">
                  <tr>
                    <th className="px-3 py-3">Item</th>
                    <th className="px-3 py-3 text-right">Sisa PO</th>
                    <th className="px-3 py-3 text-right">Qty Fisik</th>
                    <th className="px-3 py-3">Satuan</th>
                    <th className="px-3 py-3 text-right">Harga Aktual</th>
                    <th className="px-3 py-3 text-right">Total</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-gray-200">
                  {lines.map((line, index) => {
                    const poDetail = selectedPo.purchase_order_details.find(
                      (detail) => detail.id === line.purchase_order_detail_id,
                    );

                    const total =
                      getLineNumber(line.quantity_received) *
                        getLineNumber(line.unit_cost) -
                      Number(line.discount_amount || 0) +
                      Number(line.tax_amount || 0);

                    return (
                      <tr key={line.purchase_order_detail_id}>
                        <td className="px-3 py-3">
                          <div className="font-medium">
                            {poDetail?.item_code_snapshot}
                          </div>
                          <div className="text-gray-600">
                            {poDetail?.item_name_snapshot}
                          </div>
                        </td>

                        <td className="px-3 py-3 text-right">
                          {Number(poDetail?.quantity_ordered || 0) -
                            Number(poDetail?.quantity_received || 0)}
                        </td>

                        <td className="px-3 py-3 text-right">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={line.quantity_received}
                            onChange={(event) => {
                              const rawValue = event.target.value;

                              if (!/^\d*[.,]?\d*$/.test(rawValue)) {
                                return;
                              }

                              updateLine(
                                index,
                                "quantity_received",
                                rawValue,
                              );
                            }}
                            onBlur={() => {
                              if (line.quantity_received.trim() === "") {
                                return;
                              }

                              const quantityReceived = getLineNumber(
                                line.quantity_received,
                              );

                              const remainingQuantity =
                                Number(poDetail?.quantity_ordered || 0) -
                                Number(poDetail?.quantity_received || 0);

                              if (quantityReceived > remainingQuantity) {
                                updateLine(
                                  index,
                                  "quantity_received",
                                  String(remainingQuantity),
                                );
                              }
                            }}
                            className="w-24 rounded-md border border-gray-300 px-2 py-2 text-right"
                            placeholder="0"
                          />
                        </td>

                        <td className="px-3 py-3">
                          {poDetail?.unit_code_snapshot}
                        </td>

                        <td className="px-3 py-3 text-right">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={line.unit_cost}
                            readOnly={!isReopenedDraft}
                            onChange={(event) => {
                              if (!isReopenedDraft) return;

                              const rawValue = event.target.value;

                              if (!/^\d*[.,]?\d*$/.test(rawValue)) {
                                return;
                              }

                              updateLine(index, "unit_cost", rawValue);
                            }}
                            onBlur={() => {
                              if (!isReopenedDraft || line.unit_cost.trim() === "") {
                                return;
                              }

                              const unitCost = getLineNumber(line.unit_cost);

                              if (unitCost < 0) {
                                updateLine(index, "unit_cost", "0");
                              }
                            }}
                            className={`w-32 rounded-md border px-2 py-2 text-right ${
                              isReopenedDraft
                                ? "border-orange-300 bg-orange-50 focus:border-orange-500 focus:ring-1 focus:ring-orange-500"
                                : "border-gray-300 bg-gray-100 cursor-not-allowed"
                            }`}
                            placeholder="0"
                            title={
                              isReopenedDraft
                                ? "Harga dapat dikoreksi karena Receiving ini hasil Reopen."
                                : "Harga tidak dapat dikoreksi pada Draft biasa."
                            }
                          />
                          {poDetail &&
                            (Number(poDetail.discount_amount || 0) > 0 ||
                              Number(poDetail.tax_amount || 0) > 0) && (
                              <div className="mt-1 text-xs text-gray-500">
                                Netto PO: {rupiah(poDetail.unit_price)}
                                {Number(poDetail.discount_amount || 0) > 0 &&
                                  ` − diskon ${rupiah(
                                    Number(poDetail.discount_amount) /
                                      Number(poDetail.quantity_ordered || 1),
                                  )}/unit`}
                                {Number(poDetail.tax_amount || 0) > 0 &&
                                  ` + pajak ${rupiah(
                                    Number(poDetail.tax_amount) /
                                      Number(poDetail.quantity_ordered || 1),
                                  )}/unit`}
                              </div>
                            )}
                        </td>

                        <td className="px-3 py-3 text-right font-medium">
                          {rupiah(total)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </>
          )}

          <div>
            <label className="mb-1 block text-sm font-medium">Catatan</label>
            <input
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              placeholder="Opsional"
            />
          </div>

          <div className="rounded-lg border border-gray-200 p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="font-semibold text-gray-900">
                  Settlement Pembayaran
                </h3>
                <p className="text-sm text-gray-500">
                  Nominal positif menjadi kredit; nominal minus menjadi debit pada akun metode settlement. Kosongkan jika seluruh nilai masuk AP Trade/Tempo.
                </p>
              </div>

              <button
                type="button"
                onClick={addSettlement}
                className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-700"
              >
                + Tambah Settlement
              </button>
            </div>

            {settlements.map((settlement, index) => {
              const method = methods.find(
                (row) => row.id === settlement.settlement_method_id,
              );

              return (
                <div
                  key={index}
                  className="mb-3 grid grid-cols-1 gap-3 rounded-md bg-gray-50 p-3 md:grid-cols-4"
                >
                  <select
                    value={settlement.settlement_method_id}
                    onChange={(event) =>
                      updateSettlement(
                        index,
                        "settlement_method_id",
                        event.target.value,
                      )
                    }
                    className="rounded-md border border-gray-300 px-3 py-2 text-sm"
                  >
                    <option value="">Pilih metode</option>
                    {methods.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </select>

                  <input
                    type="number"
                    step="0.01"
                    value={settlement.amount}
                    disabled={method?.settlement_type === "CREDIT_TERM"}
                    onChange={(event) =>
                      updateSettlement(
                        index,
                        "amount",
                        event.target.value === "" ? 0 : Number(event.target.value),
                      )
                    }
                    placeholder="Nominal (minus = debit)"
                    title={
                      method?.settlement_type === "CREDIT_TERM"
                        ? "Tempo tidak menggunakan nominal."
                        : "Nominal positif = kredit; nominal negatif = debit."
                    }
                    className="rounded-md border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
                  />

                  <button
                    type="button"
                    onClick={() => removeSettlement(index)}
                    className="rounded-md text-red-600 hover:text-red-800"
                  >
                    Hapus
                  </button>
                </div>
              );
            })}
          </div>

          <div className="rounded-lg bg-gray-50 p-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-gray-900">
                Total Receiving
              </span>

              <span className="text-lg font-bold text-gray-900">
                {rupiahDecimal(totalReceiving)}
              </span>
            </div>

            <div className="mt-2 flex items-center justify-between border-t border-gray-200 pt-2">
              <span className="text-sm text-gray-600">
                Total Settlement
              </span>

              <span className="text-sm font-semibold text-gray-800">
                {rupiah(totalSettlement)}
              </span>
            </div>

            {Math.abs(settlementDifference) > 0.005 && (
              <div
                className={`mt-2 flex items-center justify-between border-t pt-2 ${
                  settlementDifference > 0
                    ? "border-red-200 text-red-700"
                    : "border-orange-200 text-orange-700"
                }`}
              >
                <span className="text-sm font-semibold">
                  {settlementDifference > 0
                    ? "Lebih Bayar / Selisih"
                    : "Sisa / Selisih"}
                </span>

                <span className="text-sm font-bold">
                  {rupiahDecimal(Math.abs(settlementDifference))}
                </span>
              </div>
            )}

            {settlementDifference > 0.005 && (
              <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                <strong>Perhatian:</strong> Total settlement melebihi Total
                Receiving. Periksa kembali nominal pembayaran sebelum menyimpan.
              </div>
            )}
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={resetForm}
              className="rounded-md border border-gray-300 px-4 py-2 text-sm"
            >
              Batal
            </button>

            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              {saving
                ? "Menyimpan..."
                : editingId
                  ? "Simpan Perubahan Draft"
                  : "Simpan Draft Receiving"}
            </button>
          </div>
        </form>
      )}

      {showReopenModal && reopenRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-lg rounded-xl bg-white shadow-xl">
            <div className="border-b border-gray-200 px-5 py-4">
              <h2 className="text-lg font-semibold text-gray-900">
                Reopen Receiving
              </h2>

              <p className="mt-1 text-sm text-gray-500">
                Receiving POSTED akan dikembalikan menjadi DRAFT.
              </p>
            </div>

            <div className="space-y-4 px-5 py-5">
              <div className="rounded-lg bg-gray-50 p-4">
                <div className="text-xs font-medium uppercase text-gray-500">
                  Nomor Receiving
                </div>

                <div className="mt-1 font-semibold text-gray-900">
                  {reopenRecord.receiving_number}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">
                  Alasan Reopen <span className="text-red-600">*</span>
                </label>

                <textarea
                  value={reopenReason}
                  onChange={(event) => setReopenReason(event.target.value)}
                  rows={4}
                  disabled={reopening}
                  placeholder="Contoh: Koreksi qty penerimaan karena hasil pengecekan fisik tidak sesuai dokumen."
                  className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 disabled:bg-gray-100"
                />

                <p className="mt-1 text-xs text-gray-500">
                  Alasan ini akan disimpan ke Audit Log Reopen Receiving.
                </p>
              </div>

              <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800">
                <strong>Perhatian:</strong> Reopen mengembalikan Receiving menjadi
                Draft. Transfer / Surat Jalan yang sudah POSTED tidak dibuka kembali.
                Setelah Post ulang, inventory akan direcalculate mengikuti Receiving terbaru.
              </div>
            </div>

            <div className="flex justify-end gap-3 border-t border-gray-200 px-5 py-4">
              <button
                type="button"
                disabled={reopening}
                onClick={closeReopenModal}
                className="rounded-md border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Batal
              </button>

              <button
                type="button"
                disabled={reopening || !reopenReason.trim()}
                onClick={reopenReceiving}
                className="rounded-md bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {reopening ? "Memproses Reopen..." : "Reopen Receiving"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDetailModal && detailRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="w-full max-w-5xl rounded-xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-200 px-5 py-4">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Detail Receiving
                </h2>

                <p className="mt-1 text-sm text-gray-500">
                  {detailRecord.receiving_number} · Receiving{" "}
                  {formatDateIndonesia(detailRecord.receiving_date)} · Post{" "}
                  {formatPostedDate(detailRecord) || "belum posting"}
                </p>
              </div>

              <button
                type="button"
                onClick={closeDetailModal}
                disabled={detailLoading}
                className="rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Tutup
              </button>
            </div>

            <div className="px-5 py-5">
              <div className="mb-4 grid grid-cols-1 gap-3 rounded-lg bg-gray-50 p-4 sm:grid-cols-2 md:grid-cols-5">
                <div>
                  <div className="text-xs text-gray-500">No. Receiving</div>
                  <div className="mt-1 font-medium text-gray-900">
                    {detailRecord.receiving_number}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-gray-500">Purchase Order</div>
                  <div className="mt-1 font-medium text-gray-900">
                    {detailRecord.purchase_order_number_snapshot}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-gray-500">Supplier</div>
                  <div className="mt-1 font-medium text-gray-900">
                    {detailRecord.supplier_name_snapshot}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-gray-500">Store / Gudang</div>
                  <div className="mt-1 font-medium text-gray-900">
                    {detailRecord.store_name_snapshot}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-gray-500">Input Oleh</div>
                  <div className="mt-1 font-medium text-gray-900">
                    {resolveReceivingUserName(detailRecord)}
                  </div>
                </div>
              </div>

              {detailLoading ? (
                <div className="py-10 text-center text-sm text-gray-500">
                  Memuat detail barang...
                </div>
              ) : detailRows.length === 0 ? (
                <div className="rounded-lg border border-gray-200 py-10 text-center text-sm text-gray-500">
                  Tidak ada detail barang.
                </div>
              ) : (
                <div className="max-h-[55vh] overflow-auto rounded-lg border border-gray-200">
                  <table className="min-w-[850px] w-full text-sm">
                    <thead className="sticky top-0 bg-gray-50 text-left">
                      <tr>
                        <th className="px-3 py-3 font-medium">No</th>
                        <th className="px-3 py-3 font-medium">Kode Barang</th>
                        <th className="px-3 py-3 font-medium">Nama Barang</th>
                        <th className="px-3 py-3 text-right font-medium">
                          Qty
                        </th>
                        <th className="px-3 py-3 font-medium">Satuan</th>
                        <th className="px-3 py-3 text-right font-medium">
                          Harga
                        </th>
                        <th className="px-3 py-3 text-right font-medium">
                          Total
                        </th>
                        <th className="px-3 py-3 font-medium">Catatan</th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-gray-200">
                      {detailRows.map((row, index) => (
                        <tr key={`${detailRecord.id}-${index}`}>
                          <td className="px-3 py-3 text-center">
                            {index + 1}
                          </td>

                          <td className="px-3 py-3 font-medium">
                            {row.item_code_snapshot}
                          </td>

                          <td className="px-3 py-3">
                            {row.item_name_snapshot}
                          </td>

                          <td className="px-3 py-3 text-right">
                            {row.quantity_received}
                          </td>

                          <td className="px-3 py-3">
                            {row.unit_code_snapshot}
                          </td>

                          <td className="px-3 py-3 text-right">
                            {rupiah(row.unit_cost)}
                          </td>

                          <td className="px-3 py-3 text-right font-medium">
                            {rupiah(row.line_total)}
                          </td>

                          <td className="px-3 py-3 text-gray-600">
                            {row.notes || "-"}
                          </td>
                        </tr>
                      ))}
                    </tbody>

                    <tfoot className="border-t border-gray-300 bg-gray-50">
                      <tr>
                        <td
                          colSpan={6}
                          className="px-3 py-3 text-right font-semibold"
                        >
                          Grand Total
                        </td>

                        <td className="px-3 py-3 text-right font-bold">
                          {rupiahDecimal(detailRecord.grand_total)}
                        </td>

                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">
              Dari Tanggal
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(event) => setDateFrom(event.target.value)}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">
              Sampai Tanggal
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(event) => setDateTo(event.target.value)}
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700">
              Status
            </label>
            <select
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(
                  event.target.value as
                    "POSTED" | "DRAFT" | "CANCELLED" | "ALL",
                )
              }
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            >
              <option value="POSTED">Posted</option>
              <option value="DRAFT">Draft</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="ALL">Semua Status</option>
            </select>
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={() => {
                setDateFrom(firstDayOfCurrentMonth());
                setDateTo(today());
                setStatusFilter("ALL");
                setPage(1);
              }}
              className="w-full rounded-md border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            >
              Periode Bulan Berjalan
            </button>
          </div>
        </div>

        <p className="mt-3 text-xs text-gray-500">
          Receiving Posted menggunakan tanggal Posting. Draft dan Cancelled
          menggunakan tanggal dibuat. Print Receiving List hanya memuat
          Receiving Posted berdasarkan tanggal posting pada filter di atas;
          Draft masuk list setelah diposting, mengikuti tanggal post-nya.
          Kolom tanggal di tabel menampilkan Tanggal Post (baris utama) dan
          Tanggal Receiving (baris kecil di bawahnya) agar tidak tertukar.
        </p>
      </div>

      <div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-200 px-5 py-4">
          <h2 className="font-semibold">Daftar Receiving Record</h2>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left">
              <tr>
                <th className="px-4 py-3 font-medium">
                  Tanggal Post / Receiving
                </th>
                <th className="px-4 py-3 font-medium">Nomor Receiving</th>
                <th className="px-4 py-3 font-medium">Invoice Supplier</th>
                <th className="px-4 py-3 font-medium">PO / Supplier</th>
                <th className="px-4 py-3 font-medium">Store</th>
                <th className="px-4 py-3 text-right font-medium">Total</th>
                <th className="px-4 py-3 font-medium">Jatuh Tempo</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Aksi</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-gray-200">
              {loading ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-8 text-center text-gray-500"
                  >
                    Memuat Receiving...
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-8 text-center text-gray-500"
                  >
                    Belum ada Receiving Record.
                  </td>
                </tr>
              ) : (
                records.map((record) => (
                  <tr key={record.id}>
                    <td className="px-4 py-3">
                      {record.posted_at ? (
                        <>
                          <div>{formatPostedDate(record)}</div>
                          <div className="text-xs text-gray-500">
                            Receiving{" "}
                            {formatDateIndonesia(record.receiving_date)}
                          </div>
                        </>
                      ) : (
                        <>
                          <div>
                            {formatDateIndonesia(record.receiving_date)}
                          </div>
                          <div className="text-xs text-gray-500">
                            Belum posting
                          </div>
                        </>
                      )}
                    </td>

                    <td className="px-4 py-3 font-medium">
                      {record.receiving_number}
                    </td>

                    <td className="px-4 py-3">
                      {record.supplier_invoice_number || "-"}
                      {record.supplier_invoice_date && (
                        <div className="text-xs text-gray-500">
                          {formatDateIndonesia(record.supplier_invoice_date)}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      <div>{record.purchase_order_number_snapshot}</div>
                      <div className="text-xs text-gray-500">
                        {record.supplier_name_snapshot}
                      </div>
                    </td>

                    <td className="px-4 py-3">{record.store_name_snapshot}</td>
                    <td className="px-4 py-3 text-right">
                      {rupiah(record.grand_total)}
                    </td>

                    <td className="px-4 py-3">
                      {formatDateIndonesia(record.supplier_due_date) || "-"}
                    </td>

                    <td className="px-4 py-3">
                      <span
                        className={
                          record.status === "POSTED"
                            ? "rounded-full bg-green-100 px-2 py-1 text-xs text-green-700"
                            : record.status === "CANCELLED"
                              ? "rounded-full bg-red-100 px-2 py-1 text-xs text-red-700"
                              : "rounded-full bg-yellow-100 px-2 py-1 text-xs text-yellow-700"
                        }
                      >
                        {record.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1">
                        {/* Detail */}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => openDetailModal(record)}
                          title="Lihat detail Receiving"
                          aria-label={`Lihat detail ${record.receiving_number}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-blue-50 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <Eye size={18} strokeWidth={2.25} className="!text-gray-700 !stroke-current shrink-0" />
                        </button>

                        {/* Print */}
                        {access.print && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => printReceivingA4(record)}
                            title="Print A4"
                            aria-label={`Print A4 ${record.receiving_number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Printer size={18} strokeWidth={2.25} className="!text-gray-700 !stroke-current shrink-0" />
                          </button>
                        )}

                        {/* Reopen */}
                        {record.status === "POSTED" && access.reopen && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => openReopenModal(record)}
                            title="Reopen Receiving"
                            aria-label={`Reopen ${record.receiving_number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-orange-600 transition-colors hover:bg-orange-50 hover:text-orange-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <RotateCcw size={18} strokeWidth={2.25} className="!text-orange-600 !stroke-current shrink-0" />
                          </button>
                        )}

                        {/* Edit */}
                        {record.status === "DRAFT" && access.editDraft && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleEditDraft(record)}
                            title="Edit Draft"
                            aria-label={`Edit ${record.receiving_number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-blue-600 transition-colors hover:bg-blue-50 hover:text-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Pencil size={18} strokeWidth={2.25} className="!text-blue-600 !stroke-current shrink-0" />
                          </button>
                        )}

                        {/* Post */}
                        {record.status === "DRAFT" && access.post && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => postReceiving(record)}
                            title="Post Receiving"
                            aria-label={`Post ${record.receiving_number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-green-600 transition-colors hover:bg-green-50 hover:text-green-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Send size={18} strokeWidth={2.25} className="!text-green-600 !stroke-current shrink-0" />
                          </button>
                        )}

                        {/* Hapus */}
                        {record.status === "DRAFT" && access.deleteDraft && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => deleteReceivingDraft(record)}
                            title="Hapus Draft"
                            aria-label={`Hapus ${record.receiving_number}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-red-600 transition-colors hover:bg-red-50 hover:text-red-800 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Trash2 size={18} strokeWidth={2.25} className="!text-red-600 !stroke-current shrink-0" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-gray-200 px-5 py-4">
          <Pagination
            meta={paginationMeta}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      </div>
    </div>
  );
}