import { useEffect, useMemo, useState } from "react";

import { supabase } from "@/lib/supabaseClient";
import { formatDateIndonesia } from "@/pages/procurement/utils/date";
import { getWIBTimestampFromUTC } from "@/utils/time";

import { money, quantity } from "../../../utils/format";
import { useMovementDetail } from "../../hooks/useMovementDetail";
import type { OpnameDocument } from "../types";

interface Props {
  open: boolean;
  row: OpnameDocument | null;
  onClose: () => void;
}

const detailItemGridClass =
  "grid min-w-[1230px] grid-cols-[48px_92px_minmax(320px,1.55fr)_70px_88px_92px_82px_118px_128px_minmax(205px,1fr)]";

function formatAccountLabel(
  code?: string | null,
  name?: string | null,
): string {
  const cleanCode = (code ?? "").trim();
  const cleanName = (name ?? "").trim();

  if (cleanCode && cleanName) {
    return `${cleanCode} - ${cleanName}`;
  }

  return cleanCode || cleanName || "-";
}

function compareAccountThenItem(
  a: {
    accountCode: string;
    accountName: string;
    itemCode: string;
    itemName: string;
  },
  b: {
    accountCode: string;
    accountName: string;
    itemCode: string;
    itemName: string;
  },
): number {
  const hasAccA = Boolean(a.accountCode || a.accountName);
  const hasAccB = Boolean(b.accountCode || b.accountName);

  if (hasAccA !== hasAccB) {
    return hasAccA ? -1 : 1;
  }

  const accountCompare =
    a.accountCode.localeCompare(b.accountCode, "id", { numeric: true }) ||
    a.accountName.localeCompare(b.accountName, "id");

  if (accountCompare !== 0) {
    return accountCompare;
  }

  return (
    a.itemCode.localeCompare(b.itemCode, "id", { numeric: true }) ||
    a.itemName.localeCompare(b.itemName, "id")
  );
}

export default function OpnameDetailModal({ open, row, onClose }: Props) {
  const { loading, rows, loadDetail } = useMovementDetail();
  const [resolvedUserName, setResolvedUserName] = useState<string>("");

  useEffect(() => {
    if (!open || !row?.reference) {
      return;
    }

    void loadDetail(row.reference);
  }, [open, row?.reference, loadDetail]);

  useEffect(() => {
    let cancelled = false;

    if (!open || !row) {
      setResolvedUserName("");
      return;
    }

    const rawCreatedBy = row.created_by?.trim() ?? "";
    const preResolved = row.created_by_name?.trim() ?? "";

    if (preResolved && preResolved !== rawCreatedBy) {
      setResolvedUserName(preResolved);
      return;
    }

    if (!rawCreatedBy) {
      setResolvedUserName("-");
      return;
    }

    setResolvedUserName(preResolved || rawCreatedBy);

    const fetchUserName = async () => {
      const { data, error } = await supabase
        .from("custom_users")
        .select("id,user_id,name")
        .eq("id", rawCreatedBy)
        .maybeSingle();

      if (cancelled) return;

      if (!error && data?.name) {
        setResolvedUserName(data.name.trim());
        return;
      }

      if (/^[0-9a-f-]{36}$/i.test(rawCreatedBy)) {
        const { data: byUuid } = await supabase
          .from("custom_users")
          .select("name")
          .eq("user_id", rawCreatedBy)
          .maybeSingle();

        if (!cancelled && byUuid?.name) {
          setResolvedUserName(byUuid.name.trim());
        }
      }
    };

    void fetchUserName();

    return () => {
      cancelled = true;
    };
  }, [open, row]);

  const movementAccountByItemCode = useMemo(() => {
    const map = new Map<string, { code: string; name: string }>();

    for (const line of rows) {
      const itemCode = (line.item?.code ?? "").trim();
      const accCode = (line.offset_account?.code ?? "").trim();
      const accName = (line.offset_account?.name ?? "").trim();

      if (itemCode && (accCode || accName) && !map.has(itemCode)) {
        map.set(itemCode, { code: accCode, name: accName });
      }
    }

    return map;
  }, [rows]);

  const sortedItems = useMemo(() => {
    if (!row) return [];

    return row.items
      .map((item) => {
        const fallbackAcc = movementAccountByItemCode.get(
          (item.code ?? "").trim(),
        );
        const accountCode =
          (item.account_code ?? "").trim() || fallbackAcc?.code || "";
        const accountName =
          (item.account_name ?? "").trim() || fallbackAcc?.name || "";

        return {
          ...item,
          resolvedAccountCode: accountCode,
          resolvedAccountName: accountName,
          resolvedAccountLabel: formatAccountLabel(accountCode, accountName),
        };
      })
      .sort((a, b) =>
        compareAccountThenItem(
          {
            accountCode: a.resolvedAccountCode,
            accountName: a.resolvedAccountName,
            itemCode: (a.code ?? "").trim(),
            itemName: (a.name ?? "").trim(),
          },
          {
            accountCode: b.resolvedAccountCode,
            accountName: b.resolvedAccountName,
            itemCode: (b.code ?? "").trim(),
            itemName: (b.name ?? "").trim(),
          },
        ),
      );
  }, [row, movementAccountByItemCode]);

  const sortedMovements = useMemo(() => {
    return [...rows].sort((a, b) =>
      compareAccountThenItem(
        {
          accountCode: (a.offset_account?.code ?? "").trim(),
          accountName: (a.offset_account?.name ?? "").trim(),
          itemCode: (a.item?.code ?? "").trim(),
          itemName: (a.item?.name ?? "").trim(),
        },
        {
          accountCode: (b.offset_account?.code ?? "").trim(),
          accountName: (b.offset_account?.name ?? "").trim(),
          itemCode: (b.item?.code ?? "").trim(),
          itemName: (b.item?.name ?? "").trim(),
        },
      ),
    );
  }, [rows]);

  if (!open || !row) {
    return null;
  }

  const displayUser =
    resolvedUserName || row.created_by_name || row.created_by || "-";

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto bg-black/40 px-4 py-10">
      <div className="mx-auto my-4 max-h-[calc(100vh-7rem)] w-full max-w-[1300px] overflow-auto rounded-lg bg-white shadow-xl">
        {/* HEADER */}
        <div className="flex items-center justify-between border-b p-4">
          <h2 className="text-lg font-semibold">Detail Stock Opname</h2>

          <button
            type="button"
            onClick={onClose}
            className="rounded border px-3 py-1"
          >
            ✕
          </button>
        </div>

        <div className="space-y-6 p-5">
          {/* INFORMASI HEADER */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Info label="No Opname" value={row.reference} />

            <Info
              label="Tanggal"
              value={formatDateIndonesia(row.movement_date) || "-"}
            />

            <Info
              label="Posting"
              value={getWIBTimestampFromUTC(row.created_at) || "-"}
            />

            <Info label="User" value={displayUser} />

            <Info
              label="Gudang"
              value={
                row.store ? `${row.store.code} - ${row.store.name}` : "-"
              }
            />

            <Info label="Jumlah Item" value={String(row.items.length)} />
          </div>

          {/* DETAIL ITEM */}
          <div>
            <div className="mb-2 font-semibold">Detail Item</div>

            <div className="overflow-x-auto rounded border">
              <div
                className={`${detailItemGridClass} bg-slate-100 text-sm font-semibold`}
              >
                <div className="border-r border-b p-2 text-center">No</div>
                <div className="border-r border-b p-2">Kode</div>
                <div className="border-r border-b p-2">Artikel</div>
                <div className="border-r border-b p-2">Satuan</div>
                <div className="border-r border-b p-2 text-right">
                  Qty Sistem
                </div>
                <div className="border-r border-b p-2 text-right">
                  Qty Opname
                </div>
                <div className="border-r border-b p-2 text-right">Selisih</div>
                <div className="border-r border-b p-2 text-right">
                  Avg Cost
                </div>
                <div className="border-r border-b p-2 text-right">Nilai</div>
                <div className="border-b p-2">Akun Selisih</div>
              </div>

              {sortedItems.map((item, index) => (
                <div
                  key={`${item.item_id}-${index}`}
                  className={`${detailItemGridClass} text-sm hover:bg-slate-50`}
                >
                  <div className="border-r border-b p-2 text-center">
                    {index + 1}
                  </div>

                  <div className="border-r border-b p-2">{item.code}</div>

                  <div className="border-r border-b p-2">{item.name}</div>

                  <div className="border-r border-b p-2">
                    {item.unit_code ?? "-"}
                  </div>

                  <div className="border-r border-b p-2 text-right">
                    {quantity(item.qtySystem)}
                  </div>

                  <div className="border-r border-b p-2 text-right">
                    {quantity(item.qtyOpname)}
                  </div>

                  <div
                    className={`border-r border-b p-2 text-right font-semibold ${
                      Number(item.difference) < 0
                        ? "text-red-600"
                        : Number(item.difference) > 0
                          ? "text-green-600"
                          : ""
                    }`}
                  >
                    {quantity(item.difference)}
                  </div>

                  <div className="border-r border-b p-2 text-right">
                    {money(item.averageCost)}
                  </div>

                  <div className="border-r border-b p-2 text-right">
                    {money(item.value)}
                  </div>

                  <div className="border-b p-2">
                    {item.resolvedAccountLabel}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* RIWAYAT MOVEMENT */}
          <div>
            <div className="mb-2 font-semibold">Riwayat Movement</div>

            <div className="overflow-x-auto rounded border">
              <div className="grid min-w-[1200px] grid-cols-[380px_160px_380px_80px_100px_140px] bg-slate-100 text-sm font-semibold">
                <div className="border-r border-b p-2">Artikel</div>
                <div className="border-r border-b p-2">Movement</div>
                <div className="border-r border-b p-2">Akun Selisih</div>
                <div className="border-r border-b p-2 text-right">Qty</div>
                <div className="border-r border-b p-2 text-right">Saldo</div>
                <div className="border-b p-2 text-right">Avg Cost</div>
              </div>

              {loading ? (
                <div className="p-4 text-center text-gray-500">
                  Memuat detail...
                </div>
              ) : sortedMovements.length === 0 ? (
                <div className="p-4 text-center text-gray-500">
                  Tidak ada riwayat movement.
                </div>
              ) : (
                sortedMovements.map((line, index) => (
                  <div
                    key={line.id ?? index}
                    className="grid min-w-[1200px] grid-cols-[380px_160px_380px_80px_100px_140px] text-sm hover:bg-slate-50"
                  >
                    <div className="border-r border-b p-2">
                      {line.item
                        ? formatAccountLabel(line.item.code, line.item.name)
                        : "-"}
                    </div>

                    <div className="border-r border-b p-2">
                      {line.movement_type}
                    </div>

                    <div className="border-r border-b p-2">
                      {line.offset_account
                        ? formatAccountLabel(
                            line.offset_account.code,
                            line.offset_account.name,
                          )
                        : "-"}
                    </div>

                    <div className="border-r border-b p-2 text-right">
                      {quantity(
                        Number(line.quantity_in ?? 0) -
                          Number(line.quantity_out ?? 0),
                      )}
                    </div>

                    <div className="border-r border-b p-2 text-right">
                      {quantity(line.quantity_after)}
                    </div>

                    <div className="border-b p-2 text-right">
                      {money(line.average_cost_after)}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* TOTAL */}
          <div className="flex justify-end">
            <table>
              <tbody>
                <tr>
                  <td className="py-2 pr-8 font-medium">Total Selisih</td>
                  <td className="text-right font-semibold">
                    {quantity(row.totalDifference)}
                  </td>
                </tr>

                <tr>
                  <td className="py-2 pr-8 font-medium">Total Nilai</td>
                  <td className="text-right font-semibold">
                    {money(row.totalValue)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* FOOTER */}
          <div className="flex justify-end gap-2 border-t pt-4">
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(row.reference)}
              className="rounded border px-4 py-2"
            >
              Copy Reference
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded bg-blue-600 px-4 py-2 text-white"
            >
              Tutup
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}
