import { useCallback, useEffect, useState } from "react";

import { supabase } from "@/lib/supabaseClient";

import type { MisMacroRow } from "./types";

type RpcMisMacroRow = {
  account_id: string;
  account_code: string;
  account_name: string;
  category_code: string;
  division_code: string;

  jan: number | string | null;
  feb: number | string | null;
  mar: number | string | null;
  apr: number | string | null;
  may: number | string | null;
  jun: number | string | null;
  jul: number | string | null;
  aug: number | string | null;
  sep: number | string | null;
  oct: number | string | null;
  nov: number | string | null;
  december: number | string | null;

  last_month: number | string | null;
  actual: number | string | null;
  budget: number | string | null;
  last_year: number | string | null;
  ytd: number | string | null;
  ytd_budget: number | string | null;
  last_year_ytd: number | string | null;
};

type RpcMisMonthlyRow = {
  account_id: string;
  month: number | string | null;
  actual_amount: number | string | null;
  budget_amount: number | string | null;
};

function toNumber(
  value: number | string | null | undefined,
) {
  const number = Number(value ?? 0);

  return Number.isFinite(number)
    ? number
    : 0;
}

function mapRow(
  row: RpcMisMacroRow,
  selectedMonth: number,
  budgetMonths?: number[],
  lastYearMonths?: number[],
): MisMacroRow {
  const fallbackBudgets = Array.from(
    { length: 12 },
    (_, idx) =>
      idx === selectedMonth - 1
        ? toNumber(row.budget)
        : 0,
  );
  const fallbackLastYear = Array.from(
    { length: 12 },
    (_, idx) =>
      idx === selectedMonth - 1
        ? toNumber(row.last_year)
        : 0,
  );

  return {
    account_id: row.account_id,
    account_code: row.account_code,
    account_name: row.account_name,
    category_code: row.category_code,
    division_code: row.division_code,

    jan: selectedMonth >= 1 ? toNumber(row.jan) : 0,
    feb: selectedMonth >= 2 ? toNumber(row.feb) : 0,
    mar: selectedMonth >= 3 ? toNumber(row.mar) : 0,
    apr: selectedMonth >= 4 ? toNumber(row.apr) : 0,
    may: selectedMonth >= 5 ? toNumber(row.may) : 0,
    jun: selectedMonth >= 6 ? toNumber(row.jun) : 0,
    jul: selectedMonth >= 7 ? toNumber(row.jul) : 0,
    aug: selectedMonth >= 8 ? toNumber(row.aug) : 0,
    sep: selectedMonth >= 9 ? toNumber(row.sep) : 0,
    oct: selectedMonth >= 10 ? toNumber(row.oct) : 0,
    nov: selectedMonth >= 11 ? toNumber(row.nov) : 0,
    december: selectedMonth >= 12 ? toNumber(row.december) : 0,

    budget_months: budgetMonths ?? fallbackBudgets,
    last_year_months: lastYearMonths ?? fallbackLastYear,

    last_month: toNumber(
      row.last_month,
    ),
    actual: toNumber(row.actual),
    budget: toNumber(row.budget),
    last_year: toNumber(row.last_year),
    ytd: toNumber(row.ytd),
    ytd_budget: toNumber(
      row.ytd_budget,
    ),
    last_year_ytd: toNumber(
      row.last_year_ytd,
    ),
  };
}

export function useMisMacro(
  entityId: string | null,
  year: number,
  month: number,
) {
  const [rows, setRows] =
    useState<MisMacroRow[]>([]);

  const [loading, setLoading] =
    useState(false);

  const [error, setError] =
    useState<string | null>(null);

  const load = useCallback(async () => {
    if (!entityId) {
      setRows([]);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const [
        macroRes,
        currentMonthlyRes,
        prevMonthlyRes,
      ] = await Promise.all([
        supabase.rpc("get_mis_macro", {
          p_entity_id: entityId,
          p_year: year,
          p_month: month,
        }),
        supabase.rpc("get_mis_monthly", {
          p_entity_id: entityId,
          p_year: year,
        }),
        supabase.rpc("get_mis_monthly", {
          p_entity_id: entityId,
          p_year: year - 1,
        }),
      ]);

      if (macroRes.error) {
        throw macroRes.error;
      }

      if (currentMonthlyRes.error) {
        throw currentMonthlyRes.error;
      }

      if (prevMonthlyRes.error) {
        throw prevMonthlyRes.error;
      }

      const budgetByAccount = new Map<string, number[]>();
      for (const item of (currentMonthlyRes.data ?? []) as RpcMisMonthlyRow[]) {
        const m = Number(item.month);
        if (!item.account_id || m < 1 || m > 12) continue;
        let arr = budgetByAccount.get(item.account_id);
        if (!arr) {
          arr = Array(12).fill(0);
          budgetByAccount.set(item.account_id, arr);
        }
        arr[m - 1] = m <= month ? toNumber(item.budget_amount) : 0;
      }

      const lastYearByAccount = new Map<string, number[]>();
      for (const item of (prevMonthlyRes.data ?? []) as RpcMisMonthlyRow[]) {
        const m = Number(item.month);
        if (!item.account_id || m < 1 || m > 12) continue;
        let arr = lastYearByAccount.get(item.account_id);
        if (!arr) {
          arr = Array(12).fill(0);
          lastYearByAccount.set(item.account_id, arr);
        }
        arr[m - 1] = m <= month ? toNumber(item.actual_amount) : 0;
      }

      const result =
        (macroRes.data ?? []) as RpcMisMacroRow[];

      setRows(
        result.map((r) =>
          mapRow(
            r,
            month,
            budgetByAccount.get(r.account_id),
            lastYearByAccount.get(r.account_id),
          ),
        ),
      );
    } catch (err) {
      console.error(
        "load MIS macro error:",
        err,
      );

      setError(
        err instanceof Error
          ? err.message
          : "Gagal memuat MACRO MIS.",
      );

      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [
    entityId,
    year,
    month,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  return {
    rows,
    loading,
    error,
    reload: load,
  };
}