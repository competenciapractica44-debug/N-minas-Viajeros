import {
  DayAssignment,
  ShiftDefinition,
  ConvenioYearRate,
  ConvenioInfo,
  WorkerProfile,
  PayrollBreakdown,
  ExtrasCutoffMode,
  PayrollExtraItemDetail,
  MonthlySalaryEvolution,
  PayrollLineItem,
  ValidatedMonthRecord,
  ValidatedMonthsMap,
  AnnualYearOverrideData,
  PayrollAdjustmentItem,
} from '../types';
import {
  getEffectiveYearRate,
  getOfficialConvenioExtraAmount,
  isFTExtraName,
  isFestivaHoursExtraName,
  getExplicitFestivasHoursFromExtras,
} from '../data/convenioZaragoza';
import { ALL_INITIAL_SHIFTS } from '../data/defaultTurnos';

export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeAssignmentDateStr(dateStr?: string): string {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim().split('T')[0];
  const m = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return trimmed;
}

function normalizeShiftCodeCandidate(rawCode?: string): string | undefined {
  if (!rawCode) return undefined;
  const trimmed = String(rawCode).trim().replace(/\/L/gi, '');
  return trimmed || undefined;
}

function resolveShiftDefinition(
  assignment: DayAssignment | undefined,
  shiftsMap: Map<string, ShiftDefinition>
): ShiftDefinition | undefined {
  if (!assignment) return undefined;
  if (assignment.shiftSnapshot) {
    return assignment.shiftSnapshot;
  }
  const rawCode = normalizeShiftCodeCandidate(assignment.shiftCode);
  const rawId = assignment.shiftId ? String(assignment.shiftId).trim() : undefined;

  if (rawCode) {
    const exact = shiftsMap.get(rawCode);
    if (exact) return exact;
    const upper = rawCode.toUpperCase();
    for (const s of shiftsMap.values()) {
      if (s.code.trim().toUpperCase() === upper) return s;
    }
  }
  if (rawId) {
    for (const s of shiftsMap.values()) {
      if (s.id === rawId) return s;
    }
  }
  // Fallback to base shifts catalog in case the shift was modified/removed from active map
  if (rawCode) {
    const upper = rawCode.toUpperCase();
    const baseMatch = ALL_INITIAL_SHIFTS.find((s) => s.code.trim().toUpperCase() === upper);
    if (baseMatch) return baseMatch;
  }
  if (rawId) {
    const baseIdMatch = ALL_INITIAL_SHIFTS.find((s) => s.id === rawId);
    if (baseIdMatch) return baseIdMatch;
  }
  return undefined;
}

function hasAnyAssignmentRecord(a?: DayAssignment): boolean {
  if (!a) return false;
  return Boolean(
    (a.shiftCode && a.shiftCode.trim() !== '') ||
      (a.shiftId && a.shiftId.trim() !== '') ||
      a.isRest ||
      a.isVacation ||
      a.isSickLeave ||
      a.isHoliday ||
      (a.extras && a.extras.length > 0) ||
      (a.lateFinishMinutes && a.lateFinishMinutes > 0) ||
      (a.notes && a.notes.trim() !== '') ||
      (a.customLine && a.customLine.trim() !== '')
  );
}

const MONTH_NAMES_SHORT = [
  'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
  'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
];

/**
 * Format total minutes into human Spanish duration (e.g. 65 -> "1h y 5min", 40 -> "40min")
 */
export function formatMinutesToHoursAndMinutes(totalMinutes: number): string {
  if (!totalMinutes || totalMinutes <= 0) return '0 min';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = Math.round(totalMinutes % 60);
  if (hours > 0 && minutes > 0) {
    return `${hours}h y ${minutes}min`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${minutes}min`;
}

/**
 * Returns date bounds and description for extras/variable calculation cutoff
 */
export function getExtrasDateRange(
  year: number,
  month: number, // 1 to 12
  cutoffMode: ExtrasCutoffMode = 'direxis_25_24',
  customStartDay = 25
): {
  startDateStr: string;
  endDateStr: string;
  label: string;
  periodText: string;
} {
  const daysInCurrentMonth = new Date(year, month, 0).getDate();
  const clampedCustomStart = Math.max(1, Math.min(28, customStartDay || 25));

  if (cutoffMode === 'mes_natural' || (cutoffMode === 'personalizado' && clampedCustomStart === 1)) {
    const startDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDateStr = `${year}-${String(month).padStart(2, '0')}-${String(daysInCurrentMonth).padStart(2, '0')}`;
    const isNatural = cutoffMode === 'mes_natural';
    return {
      startDateStr,
      endDateStr,
      label: isNatural
        ? `Mes natural (del 1 al ${daysInCurrentMonth} de ${MONTH_NAMES_SHORT[month - 1]}, incluidos)`
        : `Corte personalizado (del 1 al ${daysInCurrentMonth} de ${MONTH_NAMES_SHORT[month - 1]}, incluidos)`,
      periodText: `1 ${MONTH_NAMES_SHORT[month - 1]} - ${daysInCurrentMonth} ${MONTH_NAMES_SHORT[month - 1]}`,
    };
  }

  // Direxis (25 prev month to 24 current month) or custom (day X prev month to X-1 current month)
  const startDay = cutoffMode === 'direxis_25_24' ? 25 : clampedCustomStart;

  // Previous month and year
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const maxPrevDays = new Date(prevYear, prevMonth, 0).getDate();
  const safeStartDay = Math.min(startDay, maxPrevDays);
  const safeEndDay = Math.min(startDay - 1, daysInCurrentMonth);

  const startDateStr = `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(safeStartDay).padStart(2, '0')}`;
  const endDateStr = `${year}-${String(month).padStart(2, '0')}-${String(safeEndDay).padStart(2, '0')}`;

  const isDirexis = cutoffMode === 'direxis_25_24';
  const label = isDirexis
    ? `Ciclo Direxis Zaragoza (del ${safeStartDay} ${MONTH_NAMES_SHORT[prevMonth - 1]} al ${safeEndDay} ${MONTH_NAMES_SHORT[month - 1]}, incluidos)`
    : `Corte personalizado (del ${safeStartDay} ${MONTH_NAMES_SHORT[prevMonth - 1]} al ${safeEndDay} ${MONTH_NAMES_SHORT[month - 1]}, incluidos)`;

  const periodText = `${safeStartDay} ${MONTH_NAMES_SHORT[prevMonth - 1]} - ${safeEndDay} ${MONTH_NAMES_SHORT[month - 1]}`;

  return {
    startDateStr,
    endDateStr,
    label,
    periodText,
  };
}

/**
 * Enumerates YYYY-MM-DD strings inclusively between startDateStr and endDateStr using UTC (DST-safe)
 */
export function getDateRangeStrings(startDateStr: string, endDateStr: string): string[] {
  const [sy, sm, sd] = startDateStr.split('-').map(Number);
  const [ey, em, ed] = endDateStr.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return [];
  const dates: string[] = [];
  let cursor = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  while (cursor <= end) {
    const dt = new Date(cursor);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    dates.push(`${y}-${m}-${d}`);
    cursor += 24 * 60 * 60 * 1000;
  }
  return dates;
}

/**
 * Calculates night hours worked between 22:00 and 06:00 for given start and end time
 */
export function calculateNightHours(startTime: string, endTime: string): number {
  if (!startTime || !endTime) return 0;

  const [sH, sM] = startTime.split(':').map(Number);
  const [eH, eM] = endTime.split(':').map(Number);

  const startMinutes = sH * 60 + sM;
  let endMinutes = eH * 60 + eM;
  if (endMinutes <= startMinutes) {
    endMinutes += 24 * 60; // Crosses midnight
  }

  let nightMinutes = 0;
  // Step through each 5-minute slice or calculate overlap
  for (let m = startMinutes; m < endMinutes; m++) {
    const minuteOfDay = m % 1440;
    // Night window: 22:00 (1320) to 24:00 (1440), and 00:00 (0) to 06:00 (360)
    if (minuteOfDay >= 1320 || minuteOfDay < 360) {
      nightMinutes++;
    }
  }

  return Math.round((nightMinutes / 60) * 100) / 100;
}

/**
 * Computes exact duration in minutes from start to end (including overnight)
 */
export function calculateTotalMinutes(startTime: string, endTime: string): number {
  if (!startTime || !endTime) return 0;
  const [sH, sM] = startTime.split(':').map(Number);
  const [eH, eM] = endTime.split(':').map(Number);
  if (!Number.isFinite(sH) || !Number.isFinite(sM) || !Number.isFinite(eH) || !Number.isFinite(eM)) {
    return 0;
  }
  let diff = (eH * 60 + eM) - (sH * 60 + sM);
  if (diff < 0) diff += 24 * 60;
  return diff;
}

/**
 * Computes total duration in integer minutes for a ShiftDefinition (supports continuado & partido)
 */
export function computeShiftWorkedMinutes(shift?: ShiftDefinition): number {
  if (!shift) return 0;
  const code = (shift.code || '').trim().toUpperCase();
  if (code === 'D' || code === 'V' || code === 'B') return 0;
  if (shift.modality === 'partido' && shift.secondStartTime && shift.secondEndTime) {
    return (
      calculateTotalMinutes(shift.startTime, shift.endTime) +
      calculateTotalMinutes(shift.secondStartTime, shift.secondEndTime)
    );
  }
  return calculateTotalMinutes(shift.startTime, shift.endTime);
}

/**
 * Computes duration in hours from start to end (including overnight)
 */
export function calculateTotalHours(startTime: string, endTime: string): number {
  return Math.round((calculateTotalMinutes(startTime, endTime) / 60) * 100) / 100;
}

export const ANNUAL_VACATION_DAYS_CONVENIO = 31;

export function getDaysInYear(year: number): number {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365;
}

/**
 * Calculates target ordinary hours for a specific month/year by discounting the 31 annual
 * Convenio vacation days from the year (334 active days in normal years, 335 in leap years),
 * and prorating across the exact days of the month (28/29 Feb, 30, 31) minus vacation/sick days in that month.
 */
export function calculateMonthlyConvenioHoursTarget(
  annualHoursTarget: number,
  year: number,
  month: number,
  vacationDaysInMonth = 0,
  sickDaysInMonth = 0
): {
  daysInYear: number;
  activeDaysInYear: number;
  daysInMonth: number;
  activeDaysInMonth: number;
  dailyTargetRate: number;
  monthlyTargetHours: number;
  monthlyActiveAverage: number;
} {
  const daysInYear = getDaysInYear(year);
  const activeDaysInYear = Math.max(1, daysInYear - ANNUAL_VACATION_DAYS_CONVENIO);
  const daysInMonth = new Date(year, month, 0).getDate();
  const activeDaysInMonth = Math.max(0, daysInMonth - vacationDaysInMonth - sickDaysInMonth);
  const dailyTargetRate = annualHoursTarget / activeDaysInYear;
  const monthlyTargetHours = parseFloat((dailyTargetRate * activeDaysInMonth).toFixed(2));
  const monthlyActiveAverage = parseFloat((annualHoursTarget / 11).toFixed(2));
  return {
    daysInYear,
    activeDaysInYear,
    daysInMonth,
    activeDaysInMonth,
    dailyTargetRate,
    monthlyTargetHours,
    monthlyActiveAverage,
  };
}

export interface AnnualScheduleMonthInput {
  month: number; // 1..12
  daysInMonth: number;
  vacDays: number;
  sickDays: number;
  partTimeFactor: number;
  cuotaManual?: number;
}

export interface AnnualScheduleMonthOutput {
  month: number;
  daysInMonth: number;
  vacDays: number;
  sickDays: number;
  activeDays: number;
  partTimeFactor: number;
  cuotaFijaEntera: number;
  cuotaForBolsa: number;
  baseActiveQuota: number;
  vacBolsaSpend: number;
  sickCredit: number;
  bolsaAporte: number;
  horasTeoricas: number;
  bolsaNetTheoretical: number;
  bolsaAcumTheoretical: number;
  isPostVacacionesRegularizado: boolean;
}

export interface AnnualHoursSchedule {
  year: number;
  daysInYear: number;
  annualHoursTarget: number;
  cuotaFijaEnteraDefault: number;
  scheduledVacDays: number;
  lastVacMonth: number | null;
  hasAllStatutoryVacations: boolean;
  months: AnnualScheduleMonthOutput[];
}

const roundScheduleHours = (v: number): number => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
};

/**
 * Calcula el cuadrante anual de horas siguiendo las reglas de:
 * 1) Cuota fija mensual redondeada al entero superior (Math.ceil(anual / 12)).
 * 2) Meses de vacaciones repartidos en proporción a sus días activos/vacaciones.
 * 3) Acumulación proporcional de bolsa hasta llegar a 0,00 h exactas al cierre del último mes de vacaciones.
 * 4) Regularización en los meses posteriores tras disfrutar los 31 días de vacaciones para cuadrar exactamente la jornada anual.
 */
export function computeAnnualHoursSchedule(
  year: number,
  convenioAnnualHoursBase: number,
  monthInputs: AnnualScheduleMonthInput[],
  vacReglamentarias: number = ANNUAL_VACATION_DAYS_CONVENIO
): AnnualHoursSchedule {
  const daysInYear = getDaysInYear(year);
  const normInputs: AnnualScheduleMonthInput[] = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const found = monthInputs.find((item) => item.month === m);
    const daysInMonth = found?.daysInMonth && found.daysInMonth > 0 ? found.daysInMonth : new Date(year, m, 0).getDate();
    return {
      month: m,
      daysInMonth,
      vacDays: Math.max(0, Math.min(daysInMonth, Math.round(found?.vacDays ?? 0))),
      sickDays: Math.max(0, Math.round(found?.sickDays ?? 0)),
      partTimeFactor: found?.partTimeFactor !== undefined ? Math.min(1, Math.max(0.01, found.partTimeFactor)) : 1,
      cuotaManual:
        typeof found?.cuotaManual === 'number' && Number.isFinite(found.cuotaManual)
          ? Math.max(0, roundScheduleHours(found.cuotaManual))
          : undefined,
    };
  });

  const firstFactor = normInputs[0]?.partTimeFactor ?? 1;
  const hasMidYearChange = normInputs.some(
    (m) => Math.round(m.partTimeFactor * 100) !== Math.round(firstFactor * 100)
  );
  const annualHoursTarget = hasMidYearChange
    ? roundScheduleHours(
        normInputs.reduce((sum, m) => sum + (convenioAnnualHoursBase * m.partTimeFactor) / 12, 0)
      )
    : roundScheduleHours(convenioAnnualHoursBase * firstFactor);

  const cuotaFijaEnteraDefault = Math.ceil(
    Number(((convenioAnnualHoursBase * firstFactor) / 12).toFixed(6))
  );

  const pre = normInputs.map((m) => {
    const vacEff = Math.min(m.daysInMonth, Math.max(0, m.vacDays));
    const sickEff = Math.min(Math.max(0, m.daysInMonth - vacEff), Math.max(0, m.sickDays));
    const activeDays = Math.max(0, m.daysInMonth - vacEff - sickEff);
    const activeFrac = m.daysInMonth > 0 ? activeDays / m.daysInMonth : 0;
    const vacFrac = m.daysInMonth > 0 ? vacEff / m.daysInMonth : 0;
    const sickFrac = m.daysInMonth > 0 ? sickEff / m.daysInMonth : 0;
    const cuotaFijaEntera = Math.ceil(
      Number(((convenioAnnualHoursBase * m.partTimeFactor) / 12).toFixed(6))
    );
    return {
      ...m,
      vacEff,
      sickEff,
      activeDays,
      activeFrac,
      vacFrac,
      sickFrac,
      cuotaFijaEntera,
    };
  });

  const scheduledVacDays = pre.reduce((s, m) => s + m.vacEff, 0);
  const vacMonths = pre.filter((m) => m.vacEff > 0);
  const lastVacMonth = vacMonths.length > 0 ? vacMonths[vacMonths.length - 1].month : null;
  const hasAllStatutoryVacations = scheduledVacDays >= vacReglamentarias && lastVacMonth !== null;

  const outputs: AnnualScheduleMonthOutput[] = [];

  if (hasAllStatutoryVacations && lastVacMonth !== null) {
    const upToLast = pre.filter((m) => m.month <= lastVacMonth);
    const afterLast = pre.filter((m) => m.month > lastVacMonth);

    const rawCommittedUpToLast = upToLast.reduce((s, m) => s + m.cuotaFijaEntera, 0);
    const totalWeightedActiveUpToLast = upToLast.reduce(
      (s, m) => s + m.activeFrac * m.partTimeFactor,
      0
    );
    const excessOverAnnual = Math.max(0, rawCommittedUpToLast - annualHoursTarget);

    // Si lastVacMonth == 12 (o la suma hasta lastVacMonth supera annualHoursTarget),
    // regularizamos el exceso sobre las horas activas/vacaciones del último tramo para cuadrar annualHoursTarget y bolsa = 0
    const effectiveTotalForUpToLast = rawCommittedUpToLast - excessOverAnnual;
    const upToLastSickSum = upToLast.reduce((s, m) => s + m.cuotaFijaEntera * m.sickFrac, 0);
    const totalActiveWorkTargetUpToLast = Math.max(0, effectiveTotalForUpToLast - upToLastSickSum);

    // Si excessOverAnnual > 0 y existen días activos, ajustamos cuota/vac para mantener bolsa = 0 al cierre de lastVacMonth
    let remainingExcessToTrim = excessOverAnnual;
    const trimActiveByMonth = new Map<number, number>();
    const trimVacByMonth = new Map<number, number>();
    if (remainingExcessToTrim > 0) {
      for (let i = upToLast.length - 1; i >= 0 && remainingExcessToTrim > 0.0001; i--) {
        const m = upToLast[i];
        const maxActiveTrim = m.cuotaFijaEntera * m.activeFrac;
        const tAct = Math.min(maxActiveTrim, remainingExcessToTrim);
        if (tAct > 0) {
          trimActiveByMonth.set(m.month, tAct);
          remainingExcessToTrim -= tAct;
        }
      }
      for (let i = upToLast.length - 1; i >= 0 && remainingExcessToTrim > 0.0001; i--) {
        const m = upToLast[i];
        const maxVacTrim = m.cuotaFijaEntera * m.vacFrac;
        const tVac = Math.min(maxVacTrim, remainingExcessToTrim);
        if (tVac > 0) {
          trimVacByMonth.set(m.month, tVac);
          remainingExcessToTrim -= tVac;
        }
      }
    }

    const adjustedTotalVacCost = upToLast.reduce(
      (s, m) => s + Math.max(0, m.cuotaFijaEntera * m.vacFrac - (trimVacByMonth.get(m.month) ?? 0)),
      0
    );

    // Calcular cuota regularizada para los meses posteriores al último mes de vacaciones
    const remainingAnnualPost = Math.max(0, annualHoursTarget - effectiveTotalForUpToLast);
    const totalPostWeight = afterLast.reduce(
      (s, m) => s + (m.activeFrac + m.sickFrac) * m.partTimeFactor,
      0
    );

    let runningBolsaTheoretical = 0;
    for (const m of pre) {
      if (m.month <= lastVacMonth) {
        const rawBaseActive = m.cuotaFijaEntera * m.activeFrac;
        const trimAct = trimActiveByMonth.get(m.month) ?? 0;
        const baseActiveQuota = Math.max(0, rawBaseActive - trimAct);
        const vacBolsaSpend = Math.max(0, m.cuotaFijaEntera * m.vacFrac - (trimVacByMonth.get(m.month) ?? 0));
        const sickCredit = m.cuotaFijaEntera * m.sickFrac;
        const autoCuotaForBolsa = Math.max(0, m.cuotaFijaEntera - trimAct - (trimVacByMonth.get(m.month) ?? 0));
        const isManualCuota = m.cuotaManual !== undefined && Number.isFinite(m.cuotaManual);
        const cuotaForBolsa = isManualCuota ? Math.max(0, m.cuotaManual!) : autoCuotaForBolsa;

        const monthActiveWeight = m.activeFrac * m.partTimeFactor;
        const autoBolsaAporte =
          totalWeightedActiveUpToLast > 0
            ? adjustedTotalVacCost * (monthActiveWeight / totalWeightedActiveUpToLast)
            : 0;
        const autoHorasTeoricas =
          totalWeightedActiveUpToLast > 0
            ? baseActiveQuota + autoBolsaAporte
            : Math.min(totalActiveWorkTargetUpToLast, baseActiveQuota);
        const horasTeoricas = isManualCuota
          ? Math.max(0, cuotaForBolsa - sickCredit)
          : autoHorasTeoricas;
        const bolsaAporte = isManualCuota ? 0 : autoBolsaAporte;
        const bolsaNetTheoretical = isManualCuota
          ? horasTeoricas + sickCredit - cuotaForBolsa
          : bolsaAporte - vacBolsaSpend;
        runningBolsaTheoretical += bolsaNetTheoretical;
        const cleanBolsaAcum = Math.abs(runningBolsaTheoretical) < 1e-9 ? 0 : runningBolsaTheoretical;

        outputs.push({
          month: m.month,
          daysInMonth: m.daysInMonth,
          vacDays: m.vacEff,
          sickDays: m.sickEff,
          activeDays: m.activeDays,
          partTimeFactor: m.partTimeFactor,
          cuotaFijaEntera: m.cuotaFijaEntera,
          cuotaForBolsa,
          baseActiveQuota,
          vacBolsaSpend,
          sickCredit,
          bolsaAporte,
          horasTeoricas,
          bolsaNetTheoretical,
          bolsaAcumTheoretical: cleanBolsaAcum,
          isPostVacacionesRegularizado: false,
        });
      } else {
        const baseWeight = m.activeFrac + m.sickFrac;
        const weight = baseWeight * m.partTimeFactor;
        const postQuota = totalPostWeight > 0 ? remainingAnnualPost * (weight / totalPostWeight) : 0;
        const baseActiveQuota = baseWeight > 0 ? postQuota * (m.activeFrac / baseWeight) : 0;
        const sickCredit = baseWeight > 0 ? postQuota * (m.sickFrac / baseWeight) : 0;
        const bolsaAporte = 0;
        const vacBolsaSpend = 0;
        const isManualCuota = m.cuotaManual !== undefined && Number.isFinite(m.cuotaManual);
        const cuotaForBolsa = isManualCuota ? Math.max(0, m.cuotaManual!) : postQuota;
        const horasTeoricas = isManualCuota
          ? Math.max(0, cuotaForBolsa - sickCredit)
          : baseActiveQuota;
        const bolsaNetTheoretical = isManualCuota
          ? horasTeoricas + sickCredit - cuotaForBolsa
          : 0;
        runningBolsaTheoretical += bolsaNetTheoretical;
        const cleanBolsaAcum = Math.abs(runningBolsaTheoretical) < 1e-9 ? 0 : runningBolsaTheoretical;

        outputs.push({
          month: m.month,
          daysInMonth: m.daysInMonth,
          vacDays: m.vacEff,
          sickDays: m.sickEff,
          activeDays: m.activeDays,
          partTimeFactor: m.partTimeFactor,
          cuotaFijaEntera: m.cuotaFijaEntera,
          cuotaForBolsa,
          baseActiveQuota,
          vacBolsaSpend,
          sickCredit,
          bolsaAporte,
          horasTeoricas,
          bolsaNetTheoretical,
          bolsaAcumTheoretical: cleanBolsaAcum,
          isPostVacacionesRegularizado: true,
        });
      }
    }
  } else {
    // Aún no están asignados los 31 días completos de vacaciones en el año:
    // Los días de vacaciones ya asignados gastan bolsa conforme se disfrutan;
    // las teóricas siguen la proporción diaria sobre (días año - 31) escalada a cada mes.
    const activeDaysInYearForRates = Math.max(1, daysInYear - vacReglamentarias);
    let runningBolsaTheoretical = 0;

    for (const m of pre) {
      const mAnnualTarget = convenioAnnualHoursBase * m.partTimeFactor;
      const dailyTargetRate = mAnnualTarget / activeDaysInYearForRates;
      const autoHorasTeoricas = dailyTargetRate * m.activeDays;
      const baseActiveQuota = m.cuotaFijaEntera * m.activeFrac;
      const vacBolsaSpend = m.cuotaFijaEntera * m.vacFrac;
      const sickCredit = dailyTargetRate * m.sickEff;
      const isManualCuota = m.cuotaManual !== undefined && Number.isFinite(m.cuotaManual);
      const cuotaForBolsa = isManualCuota ? Math.max(0, m.cuotaManual!) : m.cuotaFijaEntera;
      const horasTeoricas = isManualCuota
        ? Math.max(0, cuotaForBolsa - sickCredit)
        : autoHorasTeoricas;
      const bolsaAporte = isManualCuota
        ? 0
        : Math.max(0, horasTeoricas + sickCredit - (baseActiveQuota + m.cuotaFijaEntera * m.sickFrac));
      const bolsaNetTheoretical = horasTeoricas + sickCredit - cuotaForBolsa;
      runningBolsaTheoretical += bolsaNetTheoretical;

      outputs.push({
        month: m.month,
        daysInMonth: m.daysInMonth,
        vacDays: m.vacEff,
        sickDays: m.sickEff,
        activeDays: m.activeDays,
        partTimeFactor: m.partTimeFactor,
        cuotaFijaEntera: m.cuotaFijaEntera,
        cuotaForBolsa,
        baseActiveQuota,
        vacBolsaSpend,
        sickCredit,
        bolsaAporte,
        horasTeoricas,
        bolsaNetTheoretical,
        bolsaAcumTheoretical: runningBolsaTheoretical,
        isPostVacacionesRegularizado: false,
      });
    }
  }

  return {
    year,
    daysInYear,
    annualHoursTarget,
    cuotaFijaEnteraDefault,
    scheduledVacDays,
    lastVacMonth,
    hasAllStatutoryVacations,
    months: outputs,
  };
}

export interface MonthlyBolsaAndExcessInput {
  ordinaryHours: number;
  theoreticalActiveTarget: number;
  sickCredit: number;
  cuotaForBolsa: number;
  vacDays: number;
  isFinalVacationMonth: boolean;
  useCuotaBolsa: boolean;
  prevBolsa: number;
  prevDeficit: number;
}

export interface MonthlyBolsaAndExcessResult {
  rawMonthlyDiff: number;
  carriedDeficitAppliedHours: number;
  monthlyExcessOverTheoretical: number;
  bolsaLiquidadaVacacionesMes: number;
  deficitPendienteAlCierre: number;
  bolsaHorasMes: number;
  bolsaHorasAcumulada: number;
  umbralComplementariasMes: number;
}

/**
 * Calcula de forma unificada el exceso mensual a H. Complementarias y el movimiento/cierre de Bolsa.
 * Regla de vacaciones:
 * - En meses intermedios con vacaciones (isFinalVacationMonth = false), las complementarias se calculan
 *   directamente sobre las horas teóricas del mes (R - T, descontando déficit previo si existe), y la
 *   bolsa consume o genera su parte proporcional (T + IT - Cuota), acumulándose mes a mes.
 * - Únicamente en el último mes que termina de consumir todas las vacaciones reglamentarias (isFinalVacationMonth = true),
 *   si queda saldo positivo en la bolsa tras cubrir cuota y horas activas (rawMonthlyDiff >= 0), se liquida
 *   íntegramente la bolsa restante a favor junto con el exceso trabajado, dejando la bolsa al cierre a 0,00 h.
 */
export function computeMonthlyBolsaAndExcess(
  input: MonthlyBolsaAndExcessInput
): MonthlyBolsaAndExcessResult {
  const r2 = (val: number): number => {
    const res = Math.round(val * 100) / 100;
    return Math.abs(res) < 0.005 || Object.is(res, -0) ? 0 : res;
  };

  const ordinaryHours = Math.max(0, r2(input.ordinaryHours));
  const theoreticalActiveTarget = Math.max(0, r2(input.theoreticalActiveTarget));
  const sickCredit = Math.max(0, r2(input.sickCredit));
  const cuotaForBolsa = Math.max(0, r2(input.cuotaForBolsa));
  const hasVac = input.vacDays > 0;
  const isFinalVacationMonth = Boolean(input.isFinalVacationMonth);
  const prevBolsa = r2(input.prevBolsa);
  const prevDeficit = Math.min(0, r2(input.prevDeficit));

  const rawMonthlyDiff = r2(ordinaryHours - theoreticalActiveTarget);
  const cuotaNetOfSick = Math.max(0, r2(cuotaForBolsa - sickCredit));
  const umbralComplementariasMes =
    hasVac && input.useCuotaBolsa && isFinalVacationMonth
      ? r2(Math.max(theoreticalActiveTarget, cuotaNetOfSick))
      : theoreticalActiveTarget;

  const carriedDeficitOwed = Math.max(0, r2(-prevDeficit));

  // Únicamente al finalizar todas las vacaciones reglamentarias: liquidar la bolsa a favor restante a 0,00 h
  const netPoolAfterQuota = r2(prevBolsa + ordinaryHours + sickCredit - cuotaForBolsa);
  if (hasVac && isFinalVacationMonth && prevBolsa > 0.004 && netPoolAfterQuota > 0.004) {
    const posRawDiff = Math.max(0, rawMonthlyDiff);
    const carriedDeficitAppliedHours = r2(Math.min(posRawDiff, carriedDeficitOwed));
    const monthlyExcessOverTheoretical = netPoolAfterQuota;
    const netAfterDeficit = Math.max(0, r2(posRawDiff - carriedDeficitAppliedHours));
    const bolsaLiquidadaVacacionesMes = r2(
      Math.max(0, monthlyExcessOverTheoretical - netAfterDeficit)
    );
    const bolsaHorasMes = r2(ordinaryHours - monthlyExcessOverTheoretical + sickCredit - cuotaForBolsa);
    const bolsaHorasAcumulada = r2(prevBolsa + bolsaHorasMes);
    return {
      rawMonthlyDiff,
      carriedDeficitAppliedHours,
      monthlyExcessOverTheoretical,
      bolsaLiquidadaVacacionesMes,
      deficitPendienteAlCierre: rawMonthlyDiff < 0 ? r2(prevDeficit) : 0,
      bolsaHorasMes,
      bolsaHorasAcumulada,
      umbralComplementariasMes: theoreticalActiveTarget,
    };
  }

  if (rawMonthlyDiff < 0) {
    const bolsaHorasMes = r2(ordinaryHours + sickCredit - cuotaForBolsa);
    const bolsaHorasAcumulada = r2(prevBolsa + bolsaHorasMes);
    return {
      rawMonthlyDiff,
      carriedDeficitAppliedHours: 0,
      monthlyExcessOverTheoretical: 0,
      bolsaLiquidadaVacacionesMes: 0,
      deficitPendienteAlCierre: r2(prevDeficit + rawMonthlyDiff),
      bolsaHorasMes,
      bolsaHorasAcumulada,
      umbralComplementariasMes,
    };
  }

  const carriedDeficitAppliedHours = r2(Math.min(rawMonthlyDiff, carriedDeficitOwed));
  const surplusAfterDeficit = Math.max(0, r2(rawMonthlyDiff - carriedDeficitAppliedHours));
  const excessOverThreshold = Math.max(0, r2(ordinaryHours - umbralComplementariasMes));
  const monthlyExcessOverTheoretical =
    hasVac && input.useCuotaBolsa
      ? Math.min(surplusAfterDeficit, excessOverThreshold)
      : surplusAfterDeficit;

  const absorbedToDeficit = Math.max(0, r2(rawMonthlyDiff - monthlyExcessOverTheoretical));
  const deficitPendienteAlCierre = r2(Math.min(0, prevDeficit + absorbedToDeficit));
  const bolsaHorasMes = r2(ordinaryHours - monthlyExcessOverTheoretical + sickCredit - cuotaForBolsa);
  const bolsaHorasAcumulada = r2(prevBolsa + bolsaHorasMes);

  return {
    rawMonthlyDiff,
    carriedDeficitAppliedHours,
    monthlyExcessOverTheoretical,
    bolsaLiquidadaVacacionesMes: 0,
    deficitPendienteAlCierre,
    bolsaHorasMes,
    bolsaHorasAcumulada,
    umbralComplementariasMes,
  };
}

export interface ShiftRateCalculation {
  totalHours: number;
  dayHours: number;
  nightHours: number;
  hourlyRate: number; // Convenio horaOrdinaria for the year (e.g. 13.62 €/h en 2026)
  nightRate: number;  // Convenio plusNocturnidadHora (2.48 €/h)
  baseAmount: number; // totalHours * hourlyRate
  nightAmount: number; // nightHours * 2.48
  holidayAmount: number; // If Sunday / Festivo, Art. 17 plus (40.80 €)
  retenAmount?: number; // Plus de retén (+8.25 €) si aplica
  hasReten?: boolean;   // Si es turno de retén
  isReducedConductorPlus?: boolean; // Turno < 4 horas: 1/2 Plus conductor (3,14 €)
  conductorPlusAmount?: number;     // 6,27 € (>=4h), 3,14 € (<4h) o 0 € (retén)
  totalRate: number;  // baseAmount + nightAmount + holidayAmount (+ retenAmount)
  hasNight: boolean;  // nightHours > 0
}

/**
 * Computes official remuneration and hours for a shift according to Convenio Colectivo de Zaragoza
 * (hourly rate + night bonus for hours between 22:00 and 06:00 + holiday plus if applicable)
 */
export function computeShiftRateFromConvenio(
  shift: ShiftDefinition,
  yearRate: ConvenioYearRate,
  options?: { isHoliday?: boolean; isSunday?: boolean }
): ShiftRateCalculation {
  let totalHours = 0;
  let nightHours = 0;

  if (shift.code === 'D') {
    return {
      totalHours: 0,
      dayHours: 0,
      nightHours: 0,
      hourlyRate: yearRate.horaOrdinaria,
      nightRate: yearRate.plusNocturnidadHora ?? 2.48,
      baseAmount: 0,
      nightAmount: 0,
      holidayAmount: 0,
      isReducedConductorPlus: false,
      conductorPlusAmount: 0,
      totalRate: 0,
      hasNight: false,
    };
  }

  if (shift.code === 'V') {
    const baseDia = yearRate.salarioBaseDia;
    const plusVac = yearRate.plusVacacionesDia ?? 10.0;
    return {
      totalHours: 0,
      dayHours: 0,
      nightHours: 0,
      hourlyRate: yearRate.horaOrdinaria,
      nightRate: yearRate.plusNocturnidadHora ?? 2.48,
      baseAmount: baseDia,
      nightAmount: 0,
      holidayAmount: 0,
      isReducedConductorPlus: false,
      conductorPlusAmount: 0,
      totalRate: parseFloat((baseDia + plusVac).toFixed(2)),
      hasNight: false,
    };
  }

  if (shift.modality === 'partido' && shift.secondStartTime && shift.secondEndTime) {
    const h1 = calculateTotalHours(shift.startTime, shift.endTime);
    const h2 = calculateTotalHours(shift.secondStartTime, shift.secondEndTime);
    totalHours = h1 + h2;
    nightHours = calculateNightHours(shift.startTime, shift.endTime) +
                 calculateNightHours(shift.secondStartTime, shift.secondEndTime);
  } else {
    totalHours = calculateTotalHours(shift.startTime, shift.endTime);
    nightHours = calculateNightHours(shift.startTime, shift.endTime);
  }

  const dayHours = Math.max(0, Math.round((totalHours - nightHours) * 100) / 100);
  const hourlyRate = yearRate.horaOrdinaria;
  const nightRate = yearRate.plusNocturnidadHora ?? 2.48;

  // Base wage for regular shift day according to Convenio (bruto antes de impuestos)
  const baseAmount = yearRate.salarioBaseDia;
  // Plus nocturnidad (Art. 18: tramo 22:00 a 06:00)
  const nightAmount = parseFloat((nightHours * nightRate).toFixed(2));

  // Plus Festivo (Art. 17): Se cobra en festivos oficiales (nacionales, regionales y locales) y se marca manualmente
  const isFestivo = Boolean(options?.isHoliday);
  const holidayAmount = isFestivo
    ? (totalHours > 4 ? yearRate.plusFestivoMayor4h : yearRate.plusFestivoMenor4h)
    : 0;

  // Plus retén: si el turno es de retén o reserva, incluye el plus y excluye quebranto y plus conductor
  const codeUpper = (shift.code || '').trim().toUpperCase();
  const titleLower = (shift.title || '').toLowerCase();
  const badgesLower = (shift.badges || []).map((b) => String(b).toLowerCase());
  const isRetenShift =
    shift.hasPlusReten !== undefined
      ? shift.hasPlusReten
      : Boolean(
          codeUpper.includes('.LR') ||
          codeUpper.includes('.R0') ||
          titleLower.includes('retén') ||
          titleLower.includes('reten') ||
          badgesLower.some((b) => b.includes('retén') || b.includes('reten'))
        );
  const retenAmount = isRetenShift ? (yearRate.plusRetenDia ?? 8.25) : 0;

  // Turnos de menos de 4 horas de duración: el Plus Conductor-Perceptor es la mitad (1/2 Plus)
  const isReducedConductorPlus = !isRetenShift && totalHours > 0 && totalHours < 4;
  const reducedRate =
    yearRate.plusConductorPerceptorDiaReducido ??
    parseFloat(((yearRate.plusConductorPerceptorDia ?? 6.27) / 2).toFixed(2));
  const conductorPlusAmount = isRetenShift
    ? 0
    : isReducedConductorPlus
    ? reducedRate
    : (yearRate.plusConductorPerceptorDia ?? 6.27);

  // Total rate: if custom shift has an explicit override, respect it; otherwise compute exact Convenio sum
  const computedTotal = parseFloat((baseAmount + nightAmount + holidayAmount + retenAmount).toFixed(2));
  const totalRate = (shift.isCustom && shift.fixedRate !== undefined && shift.fixedRate > 0)
    ? shift.fixedRate
    : computedTotal;

  return {
    totalHours: Math.round(totalHours * 100) / 100,
    dayHours,
    nightHours: Math.round(nightHours * 100) / 100,
    hourlyRate,
    nightRate,
    baseAmount,
    nightAmount,
    holidayAmount,
    retenAmount,
    hasReten: isRetenShift,
    isReducedConductorPlus,
    conductorPlusAmount,
    totalRate,
    hasNight: nightHours > 0,
  };
}

function parseIsoOrEsDate(dateStr?: string): { year: number; month: number; day: number } | null {
  if (!dateStr) return null;
  const trimmed = String(dateStr).trim().split('T')[0];
  if (!trimmed) return null;
  const iso = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    return {
      year: parseInt(iso[1], 10),
      month: parseInt(iso[2], 10),
      day: parseInt(iso[3], 10),
    };
  }
  const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    return {
      year: parseInt(dmy[3], 10),
      month: parseInt(dmy[2], 10),
      day: parseInt(dmy[1], 10),
    };
  }
  return null;
}

/**
 * Calcula los días naturales liquidados en un mes/año teniendo en cuenta
 * fechas opcionales de alta y baja del trabajador.
 */
export function getLiquidatedMonthPeriod(
  year: number,
  month: number,
  fechaAlta?: string,
  fechaBaja?: string
): {
  diasTotalesMes: number;
  diaInicio: number;
  diaFin: number;
  diasLiquidados: number;
  hasAltaInMonth: boolean;
  hasBajaInMonth: boolean;
} {
  const diasTotalesMes = new Date(year, month, 0).getDate();
  const parsedAlta = parseIsoOrEsDate(fechaAlta);
  const parsedBaja = parseIsoOrEsDate(fechaBaja);

  const hasAltaInMonth = Boolean(parsedAlta && parsedAlta.year === year && parsedAlta.month === month);
  const hasBajaInMonth = Boolean(parsedBaja && parsedBaja.year === year && parsedBaja.month === month);

  const diaInicio = hasAltaInMonth
    ? Math.max(1, Math.min(diasTotalesMes, parsedAlta!.day))
    : 1;
  const diaFin = hasBajaInMonth
    ? Math.max(1, Math.min(diasTotalesMes, parsedBaja!.day))
    : diasTotalesMes;
  const diasLiquidados = Math.max(0, diaFin - diaInicio + 1);

  return {
    diasTotalesMes,
    diaInicio,
    diaFin,
    diasLiquidados,
    hasAltaInMonth,
    hasBajaInMonth,
  };
}

/**
 * Recalcula de forma homogénea las horas ordinarias (<=9h/día), exceso >9h, festivas, F/T y complementarias manuales
 * sobre una lista de fechas [startDateStr..endDateStr], garantizando que las horas festivas y F/T queden siempre fuera
 * de las horas ordinarias y nunca se dupliquen entre isHoliday/Plus Festivo y "Festivas (horas)".
 */
export function computePeriodHoursBreakdownFromMap(
  assignmentsByDate: Map<string, DayAssignment>,
  shiftsMap: Map<string, ShiftDefinition>,
  yearRate: ConvenioYearRate,
  startDateStr: string,
  endDateStr: string,
  monthStartDateStr?: string
): {
  ordinaryHours: number;
  dailyOver9Hours: number;
  festivasHours: number;
  ftHours: number;
  explicitComplementariasHours: number;
  totalWorkedHours: number;
  hasAnyActivity: boolean;
  workedDayCount: number;
  prevWorkedDayCount: number;
  currentWorkedDayCount: number;
} {
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const dates = getDateRangeStrings(startDateStr, endDateStr);
  const horaOrdinariaDay = yearRate.horaOrdinaria ?? 13.62;

  let ordinaryMinutes = 0;
  let dailyOver9Minutes = 0;
  let festivasMinutes = 0;
  let ftMinutes = 0;
  let explicitComplementariasMinutes = 0;
  let hasAnyActivity = false;
  let workedDayCount = 0;
  let prevWorkedDayCount = 0;
  let currentWorkedDayCount = 0;

  for (const dateStr of dates) {
    const asg = assignmentsByDate.get(dateStr);
    if (!asg) continue;
    if (hasAnyAssignmentRecord(asg)) hasAnyActivity = true;

    const uc = asg.shiftCode?.trim().toUpperCase();
    const isOff = Boolean(
      asg.isRest || uc === 'D' || asg.shiftId === 'D' ||
      asg.isVacation || uc === 'V' || asg.shiftId === 'V' ||
      asg.isSickLeave || uc === 'B' || asg.shiftId === 'B'
    );

    const dayExtras = asg.extras || [];
    let dayPlusFestivoQty = 0;
    for (const extra of dayExtras) {
      if (extra.id && /^(pc|mpc|qm)-\d+$/i.test(extra.id)) continue;
      if (extra.name.toLowerCase().includes('plus festivo')) {
        dayPlusFestivoQty += extra.quantity !== undefined && extra.quantity > 0 ? extra.quantity : 1;
      }
    }
    const isPaidHolidayDay = Boolean(asg.isHoliday) || dayPlusFestivoQty > 0;
    const dayHasFT = dayExtras.some((e) => isFTExtraName(e.name));
    const dayExplicitFestivaMinutes = Math.round(
      getExplicitFestivasHoursFromExtras(dayExtras, horaOrdinariaDay) * 60
    );

    const resolvedShiftDef = !isOff ? resolveShiftDefinition(asg, shiftsMap) : undefined;
    const hasCustomTimes = Boolean(asg.customStartTime && asg.customEndTime);
    const hasWorkedShift = !isOff && Boolean(
      (resolvedShiftDef && resolvedShiftDef.code !== 'D' && resolvedShiftDef.code !== 'V' && resolvedShiftDef.code !== 'B') ||
      (!resolvedShiftDef && (asg.shiftCode || asg.shiftId || hasCustomTimes))
    );

    let dayShiftAndLateMinutes = 0;
    if (hasWorkedShift) {
      workedDayCount++;
      if (monthStartDateStr && dateStr < monthStartDateStr) {
        prevWorkedDayCount++;
      } else {
        currentWorkedDayCount++;
      }
      hasAnyActivity = true;
      if (asg.customStartTime && asg.customEndTime) {
        dayShiftAndLateMinutes += calculateTotalMinutes(asg.customStartTime, asg.customEndTime);
      } else if (resolvedShiftDef) {
        dayShiftAndLateMinutes += computeShiftWorkedMinutes(resolvedShiftDef);
      }
    }
    if (!isOff && asg.lateFinishMinutes && asg.lateFinishMinutes > 0) {
      hasAnyActivity = true;
      dayShiftAndLateMinutes += Math.round(asg.lateFinishMinutes);
    }

    if (dayShiftAndLateMinutes > 0) {
      if (isPaidHolidayDay) {
        festivasMinutes += dayShiftAndLateMinutes;
      } else if (dayHasFT) {
        ftMinutes += dayShiftAndLateMinutes;
      } else {
        const nonFestivaMins = Math.max(0, dayShiftAndLateMinutes - dayExplicitFestivaMinutes);
        ordinaryMinutes += Math.min(540, nonFestivaMins);
        dailyOver9Minutes += Math.max(0, nonFestivaMins - 540);
      }
    }

    let holidayCoveredRemainingMins = isPaidHolidayDay || dayHasFT ? dayShiftAndLateMinutes : 0;
    for (const extra of dayExtras) {
      const lower = extra.name.toLowerCase();
      if (isFTExtraName(extra.name)) {
        if (hasWorkedShift) continue;
        const h = extra.quantity !== undefined && extra.quantity > 0
          ? extra.quantity
          : (extra.amount > 0 ? parseFloat((extra.amount / (horaOrdinariaDay || 13.62)).toFixed(2)) : 0);
        const mins = Math.round(h * 60);
        if (mins > 0) {
          if (isPaidHolidayDay) festivasMinutes += mins;
          else ftMinutes += mins;
        }
        continue;
      }
      if (isFestivaHoursExtraName(extra.name)) {
        const h = extra.quantity !== undefined && extra.quantity > 0
          ? extra.quantity
          : (extra.amount > 0 ? parseFloat((extra.amount / (horaOrdinariaDay || 13.62)).toFixed(2)) : 1);
        const hMins = Math.round(h * 60);
        const uncoveredMins = Math.max(0, hMins - holidayCoveredRemainingMins);
        holidayCoveredRemainingMins = Math.max(0, holidayCoveredRemainingMins - hMins);
        festivasMinutes += uncoveredMins;
      } else if (lower.includes('complementaria')) {
        const h = extra.quantity !== undefined && extra.quantity > 0
          ? extra.quantity
          : (extra.amount > 0 ? parseFloat((extra.amount / (horaOrdinariaDay || 13.62)).toFixed(2)) : 1);
        explicitComplementariasMinutes += Math.round(h * 60);
      }
    }
  }

  const totalWorkedMinutes =
    ordinaryMinutes + dailyOver9Minutes + festivasMinutes + ftMinutes + explicitComplementariasMinutes;

  return {
    ordinaryHours: r2(ordinaryMinutes / 60),
    dailyOver9Hours: r2(dailyOver9Minutes / 60),
    festivasHours: r2(festivasMinutes / 60),
    ftHours: r2(ftMinutes / 60),
    explicitComplementariasHours: r2(explicitComplementariasMinutes / 60),
    totalWorkedHours: r2(totalWorkedMinutes / 60),
    hasAnyActivity,
    workedDayCount,
    prevWorkedDayCount,
    currentWorkedDayCount,
  };
}

/**
 * Comprehensive payroll calculation according to Zaragoza Transport Collective Agreement & Spanish Labor / Tax Laws
 */
export function calculateMonthlyPayroll(
  assignments: DayAssignment[],
  shiftsMap: Map<string, ShiftDefinition>,
  yearRate: ConvenioYearRate,
  profile: WorkerProfile,
  year: number,
  month: number,
  validatedMonths?: ValidatedMonthsMap,
  annualYearOverride?: AnnualYearOverrideData
): PayrollBreakdown {
  const monthKey = `${year}-${String(month).padStart(2, '0')}`;
  const liquidatedPeriod = getLiquidatedMonthPeriod(year, month, profile.fechaAlta, profile.fechaBaja);
  const daysInMonth = liquidatedPeriod.diasTotalesMes;

  let workedDays = 0;
  let restDays = 0;
  let holidayDays = 0;
  let vacationDays = 0;
  let sickDays = 0;
  let sickDaysInLiquidatedPeriod = 0;

  let ordinaryShiftMinutes = 0;
  let dailyExcessOver9hMinutes = 0;
  let holidayShiftMinutes = 0;
  let ftShiftMinutes = 0;
  let totalNightHours = 0;

  let festivoPluses = 0;
  let customShiftExcess = 0;
  const customShiftItems: PayrollExtraItemDetail[] = [];

  // Part-time contract factor (resolviendo el % de jornada efectivo de este mes)
  const activeMonthKey = `${year}-${String(month).padStart(2, '0')}`;
  const activeValidatedRec = validatedMonths?.[activeMonthKey];
  const activeMonthOverride = annualYearOverride?.monthOverrides?.[month - 1];
  const rawProfilePartTimePct =
    profile.contractType === 'tiempo_parcial'
      ? (profile.partTimePercentage !== undefined && profile.partTimePercentage > 0 ? profile.partTimePercentage : 50)
      : 100;
  const partTimePercent =
    !activeValidatedRec &&
    activeMonthOverride?.jornadaPctManual !== undefined &&
    Number.isFinite(activeMonthOverride.jornadaPctManual)
      ? Math.min(100, Math.max(1, activeMonthOverride.jornadaPctManual))
      : activeValidatedRec
        ? Math.min(100, Math.max(1, activeValidatedRec.jornadaPct))
        : rawProfilePartTimePct;
  const isPartTime = partTimePercent < 100 - 0.01;
  const partTimeFactor = partTimePercent / 100;

  const cutoffMode = profile.extrasCutoffMode || 'direxis_25_24';
  const customStartDay = profile.customCutoffStartDay || 25;
  const cutoffRange = getExtrasDateRange(year, month, cutoffMode, customStartDay);
  const monthStartDateStr = `${year}-${String(month).padStart(2, '0')}-01`;
  const spansPreviousMonth = cutoffRange.startDateStr < monthStartDateStr;
  const prevMonthNum = month === 1 ? 12 : month - 1;
  const prevYearNum = month === 1 ? year - 1 : year;
  const prevMonthLastDay = new Date(prevYearNum, prevMonthNum, 0).getDate();
  const prevMonthCutoffStartDate = spansPreviousMonth ? cutoffRange.startDateStr : undefined;
  const prevMonthCutoffEndDate = spansPreviousMonth
    ? `${prevYearNum}-${String(prevMonthNum).padStart(2, '0')}-${String(prevMonthLastDay).padStart(2, '0')}`
    : undefined;
  const currentMonthCutoffStartDate = spansPreviousMonth ? monthStartDateStr : cutoffRange.startDateStr;
  const currentMonthCutoffEndDate = cutoffRange.endDateStr;

  const isMasatsMode = profile.salaryBaseRateMode === 'masats_39_89';

  // Acumuladores exactos para Retén, Conductor (entero y 1/2), Quebranto, Festivo y Vacaciones dentro del período de corte
  let cutoffHolidayCount = 0;
  let cutoffVacationPlusDays = 0;
  let computedRetenCount = 0;
  let computedFullConductorCount = 0;
  let computedMedioPlusCount = 0;
  let computedQuebrantoCount = 0;
  let computedPuntualidadCount = 0;
  let prevMonthCutoffWorkedDays = 0;
  let currentMonthCutoffWorkedDays = 0;
  let prevMonthCutoffRecordDays = 0;
  let currentMonthCutoffRecordDays = 0;
  let prevMonthCutoffRestDays = 0;
  let currentMonthCutoffRestDays = 0;
  let prevMonthCutoffVacationDays = 0;
  let currentMonthCutoffVacationDays = 0;

  const extrasItemsList: PayrollExtraItemDetail[] = [];

  // Map rápido por fecha YYYY-MM-DD (normalizando formato y fusionando duplicados sin perder registros)
  const assignmentsByDate = new Map<string, DayAssignment>();
  assignments.forEach((a) => {
    const key = normalizeAssignmentDateStr(a.date);
    if (!key) return;
    const normalizedItem: DayAssignment = {
      ...a,
      date: key,
      shiftCode: normalizeShiftCodeCandidate(a.shiftCode) || (a.shiftId && (a.shiftId === 'D' || a.shiftId === 'V' || a.shiftId === 'B') ? a.shiftId : undefined),
      extras: Array.isArray(a.extras) ? a.extras : [],
    };
    const existing = assignmentsByDate.get(key);
    if (!existing) {
      assignmentsByDate.set(key, normalizedItem);
    } else {
      const incomingHasShift = Boolean(
        normalizedItem.shiftCode || normalizedItem.shiftId || normalizedItem.isRest || normalizedItem.isVacation || normalizedItem.isSickLeave
      );
      assignmentsByDate.set(key, {
        ...existing,
        ...normalizedItem,
        shiftCode: incomingHasShift ? normalizedItem.shiftCode : existing.shiftCode,
        shiftId: incomingHasShift ? normalizedItem.shiftId : existing.shiftId,
        shiftSnapshot: incomingHasShift ? normalizedItem.shiftSnapshot : existing.shiftSnapshot,
        isRest: incomingHasShift ? normalizedItem.isRest : existing.isRest,
        isVacation: incomingHasShift ? normalizedItem.isVacation : existing.isVacation,
        isSickLeave: incomingHasShift ? normalizedItem.isSickLeave : existing.isSickLeave,
        isHoliday: Boolean(existing.isHoliday || normalizedItem.isHoliday),
        extras: normalizedItem.extras.length > 0 ? normalizedItem.extras : existing.extras,
        lateFinishMinutes: (normalizedItem.lateFinishMinutes || 0) > 0 ? normalizedItem.lateFinishMinutes : existing.lateFinishMinutes,
        notes: normalizedItem.notes || existing.notes,
        customLine: normalizedItem.customLine || existing.customLine,
      });
    }
  });

  // Helper para extraer cantidades manuales de pluses de turno en un día concreto
  const extractDayPlusQuantities = (dayExtras: DayAssignment['extras'] = []) => {
    let dayRetenQty = 0;
    let dayQuebrantoQty = 0;
    let dayMedioPlusQty = 0;
    let dayFullConductorQty = 0;
    let dayPlusFestivoQty = 0;
    let dayPuntualidadQty = 0;

    for (const extra of dayExtras) {
      // Ignorar antiguos extras autogenerados (pc-*, mpc-*, qm-*) para calcular siempre desde el turno vigente y el perfil
      if (extra.id && /^(pc|mpc|qm)-\d+$/i.test(extra.id)) continue;
      const lower = extra.name.toLowerCase();
      const qty = extra.quantity !== undefined && extra.quantity > 0 ? extra.quantity : 1;
      if (lower.includes('reten') || lower.includes('retén')) {
        dayRetenQty += qty;
      } else if (lower.includes('1/2') || lower.includes('medio plus')) {
        dayMedioPlusQty += qty;
      } else if (lower.includes('plus festivo')) {
        dayPlusFestivoQty += qty;
      } else if (lower.includes('quebranto')) {
        dayQuebrantoQty += qty;
      } else if (lower.includes('plus conductor')) {
        dayFullConductorQty += qty;
      } else if (lower.includes('puntualidad') || lower.includes('inicio temprano')) {
        dayPuntualidadQty += qty;
      }
    }
    return {
      dayRetenQty,
      dayQuebrantoQty,
      dayMedioPlusQty,
      dayFullConductorQty,
      dayPlusFestivoQty,
      dayPuntualidadQty,
    };
  };

  // =========================================================================
  // 1. MES NATURAL (del 1 al último día del mes): Salario Base, Prorrata, Vacaciones y Bajas
  // =========================================================================
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const assignment = assignmentsByDate.get(dateStr);
    const shiftCode = assignment?.shiftCode?.trim().toUpperCase();

    if (assignment?.isRest || shiftCode === 'D' || assignment?.shiftId === 'D') {
      restDays++;
      continue;
    }
    if (assignment?.isVacation || shiftCode === 'V' || assignment?.shiftId === 'V') {
      vacationDays++;
      continue;
    }
    if (assignment?.isSickLeave || shiftCode === 'B' || assignment?.shiftId === 'B') {
      sickDays++;
      if (d >= liquidatedPeriod.diaInicio && d <= liquidatedPeriod.diaFin) {
        sickDaysInLiquidatedPeriod++;
      }
      continue;
    }

    if (assignment && (assignment.shiftCode || assignment.shiftId)) {
      const shiftDef = resolveShiftDefinition(assignment, shiftsMap);
      if (
        (shiftDef && shiftDef.code !== 'D' && shiftDef.code !== 'V' && shiftDef.code !== 'B') ||
        (!shiftDef && shiftCode !== 'D' && shiftCode !== 'V' && shiftCode !== 'B')
      ) {
        workedDays++;
      }
    }
  }

  let dietasExentas = 0;
  let dietasTributables = 0;
  let totalLateFinishMinutes = 0;

  let explicitFestivasMinutes = 0;
  let explicitFTMinutes = 0;
  let explicitComplementariasMinutes = 0;
  let generalExtrasTotal = 0;
  const generalExtrasItems: PayrollLineItem[] = [];
  const pendingOrdinaryLateDetails: Array<{
    date: string;
    lateMinutes: number;
    lateOrdinaryHours: number;
    reason?: string;
  }> = [];

  const isShiftInherentExtraName = (name: string) => {
    const l = name.toLowerCase();
    return (
      l.includes('reten') ||
      l.includes('retén') ||
      l.includes('1/2') ||
      l.includes('medio plus') ||
      l.includes('plus festivo') ||
      l.includes('quebranto') ||
      l.includes('plus conductor') ||
      l.includes('puntualidad') ||
      l.includes('inicio temprano')
    );
  };

  const pushValidExtraDetail = (detail: PayrollExtraItemDetail) => {
    const roundedAmt = parseFloat((detail.amount || 0).toFixed(2));
    if (roundedAmt > 0) {
      extrasItemsList.push({
        ...detail,
        amount: roundedAmt,
      });
    }
  };

  const isAutoVacationPlusActive = profile.hasVacationPlus !== false;
  const basePlusVacacionesDiaForDetail =
    yearRate.plusVacacionesDia && yearRate.plusVacacionesDia > 0 ? yearRate.plusVacacionesDia : 10.00;
  const plusVacacionesDiaForDetail = roundCurrency(basePlusVacacionesDiaForDetail * partTimeFactor);

  // =========================================================================
  // 2. PERÍODO DE CORTE DE VARIABLES Y EXTRAS (ej. 25 mes anterior al 24 mes actual)
  // =========================================================================
  {
    const cutoffDates = getDateRangeStrings(cutoffRange.startDateStr, cutoffRange.endDateStr);
    for (const dateStr of cutoffDates) {
      const assignment = assignmentsByDate.get(dateStr);
      if (!assignment) continue;

      const isPrevStretch = dateStr < monthStartDateStr;
      if (hasAnyAssignmentRecord(assignment)) {
        if (isPrevStretch) {
          prevMonthCutoffRecordDays++;
        } else {
          currentMonthCutoffRecordDays++;
        }
      }

      const [cY, cM, cD] = dateStr.split('-').map(Number);
      const dateObj = new Date(cY, cM - 1, cD);
      const dow = dateObj.getDay();
      const isSunday = dow === 0;
      const shiftCode = assignment.shiftCode?.trim();
      const upperCode = shiftCode?.toUpperCase();
      const dayExtras = assignment.extras || [];
      const isHoliday = Boolean(assignment.isHoliday);
      const {
        dayRetenQty,
        dayQuebrantoQty,
        dayMedioPlusQty,
        dayFullConductorQty,
        dayPlusFestivoQty,
        dayPuntualidadQty,
      } = extractDayPlusQuantities(dayExtras);

      const isVacationDay = Boolean(assignment.isVacation || upperCode === 'V' || assignment.shiftId === 'V');
      const isRestOrSickDay = Boolean(
        assignment.isRest ||
        upperCode === 'D' ||
        assignment.shiftId === 'D' ||
        assignment.isSickLeave ||
        upperCode === 'B' ||
        assignment.shiftId === 'B'
      );

      if (isVacationDay) {
        cutoffVacationPlusDays++;
        if (isPrevStretch) {
          prevMonthCutoffVacationDays++;
        } else {
          currentMonthCutoffVacationDays++;
        }
        if (isAutoVacationPlusActive && plusVacacionesDiaForDetail > 0) {
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus de Vacaciones (Art. 9)',
            amount: plusVacacionesDiaForDetail,
            notes: partTimeFactor < 1 ? `Proporcional al ${Math.round(partTimeFactor * 100)}%` : 'Jornada 100%',
          });
        }
      } else if (isRestOrSickDay) {
        if (isPrevStretch) {
          prevMonthCutoffRestDays++;
        } else {
          currentMonthCutoffRestDays++;
        }
      }

      const isRestOrOff = Boolean(isRestOrSickDay || isVacationDay);

      const resolvedShiftDef = !isRestOrOff ? resolveShiftDefinition(assignment, shiftsMap) : undefined;
      const hasCustomTimes = Boolean(assignment.customStartTime && assignment.customEndTime);
      const hasUnmatchedWorkingShift = Boolean(
        !isRestOrOff && !resolvedShiftDef && (shiftCode || assignment.shiftId || hasCustomTimes)
      );
      const fallbackDisplayCode = shiftCode || assignment.shiftId || 'Turno';
      const shiftDef: ShiftDefinition | undefined = resolvedShiftDef
        ? resolvedShiftDef
        : hasUnmatchedWorkingShift
          ? {
              id: assignment.shiftId || `fallback-${fallbackDisplayCode}`,
              code: fallbackDisplayCode,
              title: `Servicio ${fallbackDisplayCode}`,
              category: 'mañana',
              dayType: 'todos',
              modality: 'continuado',
              terminal: 'Servicio registrado',
              startTime: assignment.customStartTime || '00:00',
              endTime: assignment.customEndTime || '00:00',
              drivingDuration: '00:00',
              computedDuration: 'Turno registrado',
              color: '#2563eb',
              badges: [],
              hasPlusReten: dayRetenQty > 0 || fallbackDisplayCode.toUpperCase().includes('.LR') || fallbackDisplayCode.toUpperCase().includes('.R0'),
              hasConductorPerceptor: true,
              hasQuebrantoMoneda: true,
            }
          : undefined;

      const dayHasFTExtra = dayExtras.some((e) => isFTExtraName(e.name));
      const hasWorkedShiftOnDay = Boolean(
        shiftDef && shiftDef.code !== 'D' && shiftDef.code !== 'V' && shiftDef.code !== 'B'
      );

      if (shiftDef && shiftDef.code !== 'D' && shiftDef.code !== 'V' && shiftDef.code !== 'B') {
        if (isPrevStretch) {
          prevMonthCutoffWorkedDays++;
        } else {
          currentMonthCutoffWorkedDays++;
        }
        const calc = computeShiftRateFromConvenio(shiftDef, yearRate, { isHoliday, isSunday });
        let effectiveTotalMinutes = computeShiftWorkedMinutes(shiftDef);
        let effectiveTotalHours = calc.totalHours;
        let effectiveNightHours = calc.nightHours;
        if (assignment.customStartTime && assignment.customEndTime) {
          effectiveTotalMinutes = calculateTotalMinutes(assignment.customStartTime, assignment.customEndTime);
          effectiveTotalHours = Math.round((effectiveTotalMinutes / 60) * 100) / 100;
          effectiveNightHours = calculateNightHours(assignment.customStartTime, assignment.customEndTime);
        }

        const lateMinsDay = assignment.lateFinishMinutes && assignment.lateFinishMinutes > 0
          ? Math.round(assignment.lateFinishMinutes)
          : 0;
        const lateHoursDay = lateMinsDay / 60;
        const dayTotalWorkedMinutes = effectiveTotalMinutes + lateMinsDay;
        const dayTotalWorkedHours = dayTotalWorkedMinutes / 60;

        totalNightHours += effectiveNightHours;
        if (lateMinsDay > 0) {
          totalLateFinishMinutes += lateMinsDay;
        }

        const horaOrdinariaDay = yearRate.horaOrdinaria ?? 13.62;
        const isPaidHolidayDay = isHoliday || dayPlusFestivoQty > 0;
        const dayExplicitFestivaHours = getExplicitFestivasHoursFromExtras(dayExtras, horaOrdinariaDay);
        const dayExplicitFestivaMinutes = Math.round(dayExplicitFestivaHours * 60);
        if (isPaidHolidayDay) {
          holidayShiftMinutes += dayTotalWorkedMinutes;
          if (effectiveTotalMinutes > 0) {
            pushValidExtraDetail({
              date: dateStr,
              name: `Horas festivas (${effectiveTotalHours.toFixed(2).replace('.', ',')} h)`,
              amount: (effectiveTotalMinutes / 60) * horaOrdinariaDay,
              notes: `Turno ${shiftDef.code} en festivo (aparte del salario base)`,
            });
          }
          if (lateMinsDay > 0) {
            const durationFormatted = formatMinutesToHoursAndMinutes(lateMinsDay);
            const reasonText = assignment.lateFinishReason ? ` (${assignment.lateFinishReason})` : '';
            pushValidExtraDetail({
              date: dateStr,
              name: `Terminado más tarde en festivo: +${durationFormatted}${reasonText}`,
              amount: lateHoursDay * horaOrdinariaDay,
              notes: `Computado como horas festivas a ${horaOrdinariaDay.toFixed(2)} €/h`,
            });
          }
        } else if (dayHasFTExtra) {
          ftShiftMinutes += dayTotalWorkedMinutes;
          if (dayTotalWorkedMinutes > 0) {
            pushValidExtraDetail({
              date: dateStr,
              name: `Horas F/T (${dayTotalWorkedHours.toFixed(2).replace('.', ',')} h)`,
              amount: dayTotalWorkedHours * horaOrdinariaDay,
              notes: `Turno ${shiftDef.code}${lateMinsDay > 0 ? ` + ${formatMinutesToHoursAndMinutes(lateMinsDay)}` : ''} en día F/T (aparte del salario base)`,
            });
          }
        } else {
          // Descontar primero cualquier hora festiva marcada explícitamente mediante extra "Festivas (horas)"
          // para que jamás compute como hora ordinaria ni como complementaria, además de aplicar el tope de 9h diarias.
          const nonFestivaWorkedMinutes = Math.max(0, dayTotalWorkedMinutes - dayExplicitFestivaMinutes);
          const ordinaryForDayMinutes = Math.min(540, nonFestivaWorkedMinutes);
          const over9ForDayMinutes = Math.max(0, nonFestivaWorkedMinutes - 540);
          ordinaryShiftMinutes += ordinaryForDayMinutes;
          dailyExcessOver9hMinutes += over9ForDayMinutes;

          const over9ForDay = over9ForDayMinutes / 60;
          if (over9ForDayMinutes > 0) {
            const over9Formatted = over9ForDay.toFixed(2).replace('.', ',');
            const totalFormatted = dayTotalWorkedHours.toFixed(2).replace('.', ',');
            pushValidExtraDetail({
              date: dateStr,
              name: `Exceso turno > 9h (${over9Formatted} h)`,
              amount: over9ForDay * horaOrdinariaDay,
              notes: `Turno ${shiftDef.code}${lateMinsDay > 0 ? ` + ${formatMinutesToHoursAndMinutes(lateMinsDay)}` : ''} (${totalFormatted} h): ${over9Formatted} h pasan a complementarias`,
            });
          }

          if (lateMinsDay > 0) {
            const festivaCoveredFromDayMins = Math.min(dayTotalWorkedMinutes, dayExplicitFestivaMinutes);
            const latePaidInNonOrdinaryMins = Math.min(lateMinsDay, over9ForDayMinutes + festivaCoveredFromDayMins);
            const lateOrdinaryMinutes = Math.max(0, lateMinsDay - latePaidInNonOrdinaryMins);
            if (lateOrdinaryMinutes > 0) {
              pendingOrdinaryLateDetails.push({
                date: dateStr,
                lateMinutes: lateOrdinaryMinutes,
                lateOrdinaryHours: lateOrdinaryMinutes / 60,
                reason: assignment.lateFinishReason,
              });
            }
          }
        }

        if (effectiveNightHours > 0) {
          pushValidExtraDetail({
            date: dateStr,
            name: `Plus nocturnidad (${effectiveNightHours.toFixed(2).replace('.', ',')} h)`,
            amount: effectiveNightHours * (yearRate.plusNocturnidadHora ?? 2.48),
            notes: `Turno ${shiftDef.code}`,
          });
        }

        // Retén, Quebranto y Plus Conductor (entero o 1/2) — solo se detallan si > 0 €
        const isRetenDay = Boolean(calc.hasReten) || dayRetenQty > 0;
        if (isRetenDay) {
          const retenQtyForDay = dayRetenQty > 0 ? dayRetenQty : 1;
          computedRetenCount += retenQtyForDay;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus retén',
            amount: retenQtyForDay * (yearRate.plusRetenDia ?? 8.25),
            notes: dayRetenQty > 0 ? 'Manual' : `Turno ${shiftDef.code}`,
          });
        } else {
          if (dayQuebrantoQty > 0) {
            computedQuebrantoCount += dayQuebrantoQty;
            pushValidExtraDetail({
              date: dateStr,
              name: 'Quebranto de moneda',
              amount: dayQuebrantoQty * (yearRate.quebrantoMonedaDia ?? 1.89),
              notes: 'Manual',
            });
          } else if (profile.hasMonetaryQuebranto !== false && shiftDef.hasQuebrantoMoneda !== false) {
            computedQuebrantoCount += 1;
            pushValidExtraDetail({
              date: dateStr,
              name: 'Quebranto de moneda',
              amount: yearRate.quebrantoMonedaDia ?? 1.89,
              notes: `Turno ${shiftDef.code}`,
            });
          }

          const redRate =
            yearRate.plusConductorPerceptorDiaReducido ??
            parseFloat(((yearRate.plusConductorPerceptorDia ?? 6.27) / 2).toFixed(2));
          if (dayMedioPlusQty > 0) {
            computedMedioPlusCount += dayMedioPlusQty;
            pushValidExtraDetail({
              date: dateStr,
              name: '1/2 Plus conductor',
              amount: dayMedioPlusQty * redRate,
              notes: 'Manual',
            });
          }
          if (dayFullConductorQty > 0) {
            computedFullConductorCount += dayFullConductorQty;
            pushValidExtraDetail({
              date: dateStr,
              name: 'Plus conductor',
              amount: dayFullConductorQty * (yearRate.plusConductorPerceptorDia ?? 6.27),
              notes: 'Manual',
            });
          }
          if (
            dayMedioPlusQty === 0 &&
            dayFullConductorQty === 0 &&
            profile.hasConductorPerceptorPlus !== false &&
            shiftDef.hasConductorPerceptor !== false
          ) {
            if (effectiveTotalHours > 0 && effectiveTotalHours < 4) {
              computedMedioPlusCount += 1;
              pushValidExtraDetail({
                date: dateStr,
                name: '1/2 Plus conductor',
                amount: redRate,
                notes: `Turno ${shiftDef.code} (<4h)`,
              });
            } else {
              computedFullConductorCount += 1;
              pushValidExtraDetail({
                date: dateStr,
                name: 'Plus conductor',
                amount: yearRate.plusConductorPerceptorDia ?? 6.27,
                notes: `Turno ${shiftDef.code}`,
              });
            }
          }
        }

        // Tarifa especial de turno personalizado
        if (shiftDef.isCustom && shiftDef.fixedRate && shiftDef.fixedRate > calc.totalRate) {
          const excess = parseFloat((shiftDef.fixedRate - calc.totalRate).toFixed(2));
          if (excess > 0) {
            customShiftExcess += excess;
            customShiftItems.push({
              date: dateStr,
              name: `Tarifa especial ${shiftDef.title || shiftDef.code}`,
              amount: excess,
              notes: 'Complemento de turno personalizado pactado',
            });
          }
        }

        // Plus Festivo (Art. 17) dentro del período de corte
        if (isHoliday) {
          cutoffHolidayCount++;
          const effectiveHolidayAmt =
            effectiveTotalHours > 4 ? yearRate.plusFestivoMayor4h : yearRate.plusFestivoMenor4h;
          festivoPluses += effectiveHolidayAmt;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus Festivo (Art. 17)',
            amount: effectiveHolidayAmt,
            notes: `Festivo trabajado (${shiftDef.code})`,
          });
        } else if (dayPlusFestivoQty > 0) {
          cutoffHolidayCount += dayPlusFestivoQty;
          const festAmt = parseFloat((dayPlusFestivoQty * (yearRate.plusFestivoMayor4h ?? 40.80)).toFixed(2));
          festivoPluses += festAmt;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus Festivo (Art. 17)',
            amount: festAmt,
            notes: 'Manual',
          });
        }

        // Plus especial 24/31 de diciembre si cae dentro del período de corte
        if ((cM === 12 && (cD === 24 || cD === 31)) && effectiveNightHours > 0) {
          festivoPluses += yearRate.plus24y31Diciembre;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus especial 24/31 Diciembre',
            amount: yearRate.plus24y31Diciembre,
          });
        }
      } else {
        // Día sin turno laboral (descanso, vacaciones o libre) pero con pluses manuales añadidos dentro del corte
        if (dayRetenQty > 0) {
          computedRetenCount += dayRetenQty;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus retén',
            amount: dayRetenQty * (yearRate.plusRetenDia ?? 8.25),
            notes: 'Manual',
          });
        } else {
          if (dayQuebrantoQty > 0) {
            computedQuebrantoCount += dayQuebrantoQty;
            pushValidExtraDetail({
              date: dateStr,
              name: 'Quebranto de moneda',
              amount: dayQuebrantoQty * (yearRate.quebrantoMonedaDia ?? 1.89),
              notes: 'Manual',
            });
          }
          const redRate =
            yearRate.plusConductorPerceptorDiaReducido ??
            parseFloat(((yearRate.plusConductorPerceptorDia ?? 6.27) / 2).toFixed(2));
          if (dayMedioPlusQty > 0) {
            computedMedioPlusCount += dayMedioPlusQty;
            pushValidExtraDetail({
              date: dateStr,
              name: '1/2 Plus conductor',
              amount: dayMedioPlusQty * redRate,
              notes: 'Manual',
            });
          }
          if (dayFullConductorQty > 0) {
            computedFullConductorCount += dayFullConductorQty;
            pushValidExtraDetail({
              date: dateStr,
              name: 'Plus conductor',
              amount: dayFullConductorQty * (yearRate.plusConductorPerceptorDia ?? 6.27),
              notes: 'Manual',
            });
          }
        }
        if (isHoliday) {
          cutoffHolidayCount++;
          const festAmt = parseFloat((yearRate.plusFestivoMayor4h ?? 40.80).toFixed(2));
          festivoPluses += festAmt;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus Festivo (Art. 17)',
            amount: festAmt,
            notes: 'Manual',
          });
        } else if (dayPlusFestivoQty > 0) {
          cutoffHolidayCount += dayPlusFestivoQty;
          const festAmt = parseFloat((dayPlusFestivoQty * (yearRate.plusFestivoMayor4h ?? 40.80)).toFixed(2));
          festivoPluses += festAmt;
          pushValidExtraDetail({
            date: dateStr,
            name: 'Plus Festivo (Art. 17)',
            amount: festAmt,
            notes: 'Manual',
          });
        }
      }

      // Plus puntualidad e inicio temprano opcional (solo si está habilitado en ficha del usuario)
      if (profile.hasPunctualityEarlyStartPlus === true && dayPuntualidadQty > 0) {
        computedPuntualidadCount += dayPuntualidadQty;
        pushValidExtraDetail({
          date: dateStr,
          name: 'Plus puntualidad e inicio temprano',
          amount: dayPuntualidadQty * (yearRate.plusPuntualidadDia ?? 12.00),
          notes: 'Opcional Convenio (marcado en calendario)',
        });
      }

      // Otros extras (Horas festivas, F/T, Complementarias, Dietas, Fuera de convenio) dentro del corte
      const isPaidHolidayDayForExtras = isHoliday || dayPlusFestivoQty > 0;
      let dayCoveredHolidayOrFTMinutes = 0;
      if (isPaidHolidayDayForExtras || dayHasFTExtra) {
        if (hasWorkedShiftOnDay && shiftDef) {
          const shiftMinsCap =
            assignment.customStartTime && assignment.customEndTime
              ? calculateTotalMinutes(assignment.customStartTime, assignment.customEndTime)
              : computeShiftWorkedMinutes(shiftDef);
          dayCoveredHolidayOrFTMinutes = shiftMinsCap + Math.round(assignment.lateFinishMinutes || 0);
        } else if (!hasWorkedShiftOnDay && !isRestOrOff && assignment.lateFinishMinutes && assignment.lateFinishMinutes > 0) {
          dayCoveredHolidayOrFTMinutes = Math.round(assignment.lateFinishMinutes);
        }
      }

      for (const extra of dayExtras) {
        const lower = extra.name.toLowerCase();
        if (isShiftInherentExtraName(extra.name)) continue;

        if (isFTExtraName(extra.name)) {
          // Si hay un turno asignado en este día F/T, sus horas ya se computaron en ftShiftMinutes o holidayShiftMinutes
          if (hasWorkedShiftOnDay) continue;
          const h = extra.quantity !== undefined && extra.quantity > 0
            ? extra.quantity
            : (extra.amount > 0 ? parseFloat((extra.amount / (yearRate.horaOrdinaria || 13.62)).toFixed(2)) : 0);
          const mins = Math.round(h * 60);
          if (mins > 0) {
            if (isPaidHolidayDayForExtras) {
              explicitFestivasMinutes += mins;
            } else {
              explicitFTMinutes += mins;
            }
            const amt = parseFloat(((mins / 60) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
            pushValidExtraDetail({
              date: dateStr,
              name: isPaidHolidayDayForExtras ? `Horas festivas (${(mins / 60).toFixed(2).replace('.', ',')} h)` : `Horas F/T (${(mins / 60).toFixed(2).replace('.', ',')} h)`,
              amount: amt,
              notes: extra.notes || 'Día marcado como F/T',
            });
          }
          continue;
        }

        const qty = extra.quantity !== undefined && extra.quantity > 0 ? extra.quantity : 1;
        const convenioUnitRate = getOfficialConvenioExtraAmount(extra.name, yearRate);
        let resolvedGrossExtraAmount = extra.amount;

        if (isFestivaHoursExtraName(extra.name)) {
          const h = extra.quantity !== undefined && extra.quantity > 0
            ? extra.quantity
            : (extra.amount > 0 ? parseFloat((extra.amount / (yearRate.horaOrdinaria || 13.62)).toFixed(2)) : 1);
          const hMins = Math.round(h * 60);
          // Si el día ya se marcó como festivo (isHoliday / Plus Festivo), las horas del turno ya fueron a holidayShiftMinutes;
          // solo computar cualquier exceso explícito para evitar doble cómputo.
          const uncoveredMins = Math.max(0, hMins - dayCoveredHolidayOrFTMinutes);
          dayCoveredHolidayOrFTMinutes = Math.max(0, dayCoveredHolidayOrFTMinutes - hMins);
          explicitFestivasMinutes += uncoveredMins;
          resolvedGrossExtraAmount = parseFloat(((uncoveredMins / 60) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
        } else if (lower.includes('complementaria')) {
          const h = extra.quantity !== undefined && extra.quantity > 0
            ? extra.quantity
            : (extra.amount > 0 ? parseFloat((extra.amount / (yearRate.horaOrdinaria || 13.62)).toFixed(2)) : 1);
          const hMins = Math.round(h * 60);
          explicitComplementariasMinutes += hMins;
          resolvedGrossExtraAmount = parseFloat(((hMins / 60) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
        } else {
          if (convenioUnitRate !== null) {
            resolvedGrossExtraAmount = parseFloat((qty * convenioUnitRate).toFixed(2));
          }
          if (resolvedGrossExtraAmount > 0) {
            generalExtrasTotal += resolvedGrossExtraAmount;
            generalExtrasItems.push({
              id: `extra-gen-${dateStr}-${extra.id || extra.name}`,
              name: extra.name,
              quantity: qty,
              quantityLabel: `${qty}`,
              unit: 'servicio',
              unitPrice: qty > 0 ? parseFloat((resolvedGrossExtraAmount / qty).toFixed(2)) : resolvedGrossExtraAmount,
              amount: resolvedGrossExtraAmount,
              category: 'extra',
              isOfficial: false,
            });
          }
        }

        if (lower.includes('dieta') && resolvedGrossExtraAmount > 0) {
          dietasExentas += resolvedGrossExtraAmount;
        }

        pushValidExtraDetail({
          date: dateStr,
          name: extra.name,
          amount: resolvedGrossExtraAmount,
          notes: extra.notes,
        });
      }

      // Terminado más tarde en días sin turno laboral asignado (días activos, no D/V/B)
      if (!hasWorkedShiftOnDay && !isRestOrOff && assignment.lateFinishMinutes && assignment.lateFinishMinutes > 0) {
        const isPaidHolidayDay = isHoliday || dayPlusFestivoQty > 0;
        const lateMinsDayOnly = Math.round(assignment.lateFinishMinutes);
        const lateHoursDay = lateMinsDayOnly / 60;
        const dayExplicitFestivaLateMins = Math.round(
          getExplicitFestivasHoursFromExtras(dayExtras, yearRate.horaOrdinaria ?? 13.62) * 60
        );
        const computedLateAmount = parseFloat(
          (lateHoursDay * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2)
        );
        const durationFormatted = formatMinutesToHoursAndMinutes(lateMinsDayOnly);
        const reasonText = assignment.lateFinishReason ? ` (${assignment.lateFinishReason})` : '';

        if (isPaidHolidayDay) {
          holidayShiftMinutes += lateMinsDayOnly;
          pushValidExtraDetail({
            date: dateStr,
            name: `Terminado más tarde en festivo: +${durationFormatted}${reasonText}`,
            amount: computedLateAmount,
            notes: `Computado como horas festivas a ${(yearRate.horaOrdinaria ?? 13.62).toFixed(2)} €/h`,
          });
        } else if (dayHasFTExtra) {
          ftShiftMinutes += lateMinsDayOnly;
          pushValidExtraDetail({
            date: dateStr,
            name: `Terminado más tarde en F/T: +${durationFormatted}${reasonText}`,
            amount: computedLateAmount,
            notes: `Computado como horas F/T a ${(yearRate.horaOrdinaria ?? 13.62).toFixed(2)} €/h`,
          });
        } else {
          totalLateFinishMinutes += lateMinsDayOnly;
          const nonFestLateMins = Math.max(0, lateMinsDayOnly - dayExplicitFestivaLateMins);
          const ordLateMins = Math.min(540, nonFestLateMins);
          const over9LateMins = Math.max(0, nonFestLateMins - 540);
          ordinaryShiftMinutes += ordLateMins;
          dailyExcessOver9hMinutes += over9LateMins;
          if (over9LateMins > 0) {
            pushValidExtraDetail({
              date: dateStr,
              name: `Exceso > 9h: +${durationFormatted}${reasonText}`,
              amount: parseFloat(((over9LateMins / 60) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2)),
              notes: `Exceso sobre 9h a complementarias`,
            });
          }
          if (ordLateMins > 0) {
            pendingOrdinaryLateDetails.push({
              date: dateStr,
              lateMinutes: ordLateMins,
              lateOrdinaryHours: ordLateMins / 60,
              reason: assignment.lateFinishReason,
            });
          }
        }
      }
    }

    holidayDays = cutoffHolidayCount;
    generalExtrasTotal += customShiftExcess;
    customShiftItems.forEach((item) => {
      extrasItemsList.push(item);
      generalExtrasItems.unshift({
        id: `extra-shift-${item.date}`,
        name: item.name,
        quantity: 1,
        quantityLabel: '1,00',
        unit: 'servicio',
        unitPrice: item.amount,
        amount: item.amount,
        category: 'extra',
        isOfficial: false,
      });
    });
  }

  // =========================================================================
  // 3. VARIABLES DEL MES ACTUAL POSTERIORES AL CIERRE (días 25 al 30/31 -> pasan al mes siguiente)
  // =========================================================================
  let pendingNextMonthExtrasCount = 0;
  let pendingNextMonthExtrasTotal = 0;
  const currentMonthLastDateStr = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;
  if (cutoffRange.endDateStr < currentMonthLastDateStr) {
    const currentMonthPrefix = `${year}-${String(month).padStart(2, '0')}-`;
    assignmentsByDate.forEach((assignment, dateStr) => {
      if (dateStr.startsWith(currentMonthPrefix) && dateStr > cutoffRange.endDateStr) {
        const shiftCode = assignment.shiftCode;
        const upperCodePost = shiftCode?.trim().toUpperCase();
        const isRestOrOff = Boolean(
          assignment.isRest ||
          upperCodePost === 'D' ||
          assignment.shiftId === 'D' ||
          assignment.isVacation ||
          upperCodePost === 'V' ||
          assignment.shiftId === 'V' ||
          assignment.isSickLeave ||
          upperCodePost === 'B' ||
          assignment.shiftId === 'B'
        );
        const shiftDef = !isRestOrOff ? resolveShiftDefinition(assignment, shiftsMap) : undefined;
        const dayExtras = assignment.extras || [];
        const {
          dayRetenQty,
          dayQuebrantoQty,
          dayMedioPlusQty,
          dayFullConductorQty,
          dayPlusFestivoQty,
          dayPuntualidadQty,
        } = extractDayPlusQuantities(dayExtras);

        {
          const isVacationDayPostCutoff = Boolean(
            assignment.isVacation || upperCodePost === 'V' || assignment.shiftId === 'V'
          );
          if (isVacationDayPostCutoff && profile.hasVacationPlus !== false) {
            const vacRate =
              yearRate.plusVacacionesDia && yearRate.plusVacacionesDia > 0
                ? yearRate.plusVacacionesDia
                : 10.00;
            pendingNextMonthExtrasCount++;
            pendingNextMonthExtrasTotal += roundCurrency(vacRate * partTimeFactor);
          }
          if (shiftDef && shiftDef.code !== 'D' && shiftDef.code !== 'V' && shiftDef.code !== 'B') {
            const calc = computeShiftRateFromConvenio(shiftDef, yearRate, { isHoliday: Boolean(assignment.isHoliday) });
            const effectiveTotalHours =
              assignment.customStartTime && assignment.customEndTime
                ? calculateTotalHours(assignment.customStartTime, assignment.customEndTime)
                : calc.totalHours;
            const effectiveNightHours =
              assignment.customStartTime && assignment.customEndTime
                ? calculateNightHours(assignment.customStartTime, assignment.customEndTime)
                : calc.nightHours;

            if (effectiveNightHours > 0) {
              pendingNextMonthExtrasCount++;
              pendingNextMonthExtrasTotal += parseFloat((effectiveNightHours * (yearRate.plusNocturnidadHora ?? 2.48)).toFixed(2));
            }
            const isRetenDay = Boolean(calc.hasReten) || dayRetenQty > 0;
            if (isRetenDay) {
              const rq = dayRetenQty > 0 ? dayRetenQty : 1;
              pendingNextMonthExtrasCount += rq;
              pendingNextMonthExtrasTotal += parseFloat((rq * (yearRate.plusRetenDia ?? 8.25)).toFixed(2));
            } else {
              if (dayQuebrantoQty > 0) {
                pendingNextMonthExtrasCount += dayQuebrantoQty;
                pendingNextMonthExtrasTotal += parseFloat((dayQuebrantoQty * (yearRate.quebrantoMonedaDia ?? 1.89)).toFixed(2));
              } else if (profile.hasMonetaryQuebranto !== false && shiftDef.hasQuebrantoMoneda !== false) {
                pendingNextMonthExtrasCount++;
                pendingNextMonthExtrasTotal += yearRate.quebrantoMonedaDia ?? 1.89;
              }
              const redRate =
                yearRate.plusConductorPerceptorDiaReducido ??
                parseFloat(((yearRate.plusConductorPerceptorDia ?? 6.27) / 2).toFixed(2));
              if (dayMedioPlusQty > 0) {
                pendingNextMonthExtrasCount += dayMedioPlusQty;
                pendingNextMonthExtrasTotal += parseFloat((dayMedioPlusQty * redRate).toFixed(2));
              } else if (dayFullConductorQty > 0) {
                pendingNextMonthExtrasCount += dayFullConductorQty;
                pendingNextMonthExtrasTotal += parseFloat((dayFullConductorQty * (yearRate.plusConductorPerceptorDia ?? 6.27)).toFixed(2));
              } else if (profile.hasConductorPerceptorPlus !== false && shiftDef.hasConductorPerceptor !== false) {
                pendingNextMonthExtrasCount++;
                pendingNextMonthExtrasTotal +=
                  effectiveTotalHours > 0 && effectiveTotalHours < 4
                    ? redRate
                    : (yearRate.plusConductorPerceptorDia ?? 6.27);
              }
            }
            if (assignment.isHoliday) {
              pendingNextMonthExtrasCount++;
              pendingNextMonthExtrasTotal +=
                effectiveTotalHours > 4 ? yearRate.plusFestivoMayor4h : yearRate.plusFestivoMenor4h;
            } else if (dayPlusFestivoQty > 0) {
              pendingNextMonthExtrasCount += dayPlusFestivoQty;
              pendingNextMonthExtrasTotal += parseFloat((dayPlusFestivoQty * (yearRate.plusFestivoMayor4h ?? 40.80)).toFixed(2));
            }
          } else {
            if (dayRetenQty > 0) {
              pendingNextMonthExtrasCount += dayRetenQty;
              pendingNextMonthExtrasTotal += parseFloat((dayRetenQty * (yearRate.plusRetenDia ?? 8.25)).toFixed(2));
            } else {
              if (dayQuebrantoQty > 0) {
                pendingNextMonthExtrasCount += dayQuebrantoQty;
                pendingNextMonthExtrasTotal += parseFloat((dayQuebrantoQty * (yearRate.quebrantoMonedaDia ?? 1.89)).toFixed(2));
              }
              const redRate =
                yearRate.plusConductorPerceptorDiaReducido ??
                parseFloat(((yearRate.plusConductorPerceptorDia ?? 6.27) / 2).toFixed(2));
              if (dayMedioPlusQty > 0) {
                pendingNextMonthExtrasCount += dayMedioPlusQty;
                pendingNextMonthExtrasTotal += parseFloat((dayMedioPlusQty * redRate).toFixed(2));
              } else if (dayFullConductorQty > 0) {
                pendingNextMonthExtrasCount += dayFullConductorQty;
                pendingNextMonthExtrasTotal += parseFloat((dayFullConductorQty * (yearRate.plusConductorPerceptorDia ?? 6.27)).toFixed(2));
              }
            }
            if (dayPlusFestivoQty > 0) {
              pendingNextMonthExtrasCount += dayPlusFestivoQty;
              pendingNextMonthExtrasTotal += parseFloat((dayPlusFestivoQty * (yearRate.plusFestivoMayor4h ?? 40.80)).toFixed(2));
            }
          }
        }

        if (profile.hasPunctualityEarlyStartPlus === true && dayPuntualidadQty > 0) {
          pendingNextMonthExtrasCount += dayPuntualidadQty;
          pendingNextMonthExtrasTotal += parseFloat((dayPuntualidadQty * (yearRate.plusPuntualidadDia ?? 12.00)).toFixed(2));
        }

        const hasWorkingShiftPost = Boolean(
          shiftDef && shiftDef.code !== 'D' && shiftDef.code !== 'V' && shiftDef.code !== 'B'
        );
        const hasFTPost = dayExtras.some((e) => isFTExtraName(e.name));
        const isHolidayPost = Boolean(assignment.isHoliday) || dayPlusFestivoQty > 0;
        const dayExplicitFestivaPost = getExplicitFestivasHoursFromExtras(dayExtras, yearRate.horaOrdinaria ?? 13.62);
        let dayPostHolidayCovered = 0;
        let effectiveTotalHoursPost = 0;
        if (hasWorkingShiftPost && shiftDef) {
          const calcPost = computeShiftRateFromConvenio(shiftDef, yearRate, { isHoliday: isHolidayPost });
          effectiveTotalHoursPost =
            assignment.customStartTime && assignment.customEndTime
              ? calculateTotalHours(assignment.customStartTime, assignment.customEndTime)
              : calcPost.totalHours;
          const latePostHrs = (assignment.lateFinishMinutes || 0) / 60;
          const dayTotalPost = effectiveTotalHoursPost + latePostHrs;
          if ((isHolidayPost || hasFTPost) && dayTotalPost > 0) {
            dayPostHolidayCovered = dayTotalPost;
            pendingNextMonthExtrasCount++;
            pendingNextMonthExtrasTotal += parseFloat((dayTotalPost * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
          } else if (Math.max(0, dayTotalPost - dayExplicitFestivaPost) > 9) {
            pendingNextMonthExtrasCount++;
            pendingNextMonthExtrasTotal += parseFloat(((Math.max(0, dayTotalPost - dayExplicitFestivaPost) - 9) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
          }
        } else if (!hasWorkingShiftPost && (isHolidayPost || hasFTPost) && assignment.lateFinishMinutes && assignment.lateFinishMinutes > 0) {
          dayPostHolidayCovered = assignment.lateFinishMinutes / 60;
        }

        for (const extra of dayExtras) {
          if (isShiftInherentExtraName(extra.name)) continue;
          if (isFTExtraName(extra.name)) {
            if (hasWorkingShiftPost) continue;
            const h = extra.quantity !== undefined && extra.quantity > 0
              ? extra.quantity
              : (extra.amount > 0 ? parseFloat((extra.amount / (yearRate.horaOrdinaria || 13.62)).toFixed(2)) : 0);
            if (h > 0) {
              pendingNextMonthExtrasCount++;
              pendingNextMonthExtrasTotal += parseFloat((h * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
            }
            continue;
          }
          if (isFestivaHoursExtraName(extra.name)) {
            const h = extra.quantity !== undefined && extra.quantity > 0
              ? extra.quantity
              : (extra.amount > 0 ? parseFloat((extra.amount / (yearRate.horaOrdinaria || 13.62)).toFixed(2)) : 1);
            const uncoveredPost = Math.max(0, h - dayPostHolidayCovered);
            dayPostHolidayCovered = Math.max(0, dayPostHolidayCovered - h);
            if (uncoveredPost > 0) {
              pendingNextMonthExtrasCount++;
              pendingNextMonthExtrasTotal += parseFloat((uncoveredPost * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
            }
            continue;
          }
          pendingNextMonthExtrasCount++;
          const qty = extra.quantity !== undefined && extra.quantity > 0 ? extra.quantity : 1;
          const convUnit = getOfficialConvenioExtraAmount(extra.name, yearRate);
          const isHourlyOfficial = extra.name.toLowerCase().includes('complementaria');
          const amt =
            convUnit !== null
              ? (isHourlyOfficial && extra.quantity === undefined ? extra.amount : parseFloat((qty * convUnit).toFixed(2)))
              : extra.amount;
          pendingNextMonthExtrasTotal += amt;
        }
        if (!hasWorkingShiftPost && assignment.lateFinishMinutes && assignment.lateFinishMinutes > 0) {
          const latePostHrs = assignment.lateFinishMinutes / 60;
          if (isHolidayPost || hasFTPost) {
            pendingNextMonthExtrasCount++;
            pendingNextMonthExtrasTotal += parseFloat((latePostHrs * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
          } else if (Math.max(0, latePostHrs - dayExplicitFestivaPost) > 9) {
            pendingNextMonthExtrasCount++;
            pendingNextMonthExtrasTotal += parseFloat(((Math.max(0, latePostHrs - dayExplicitFestivaPost) - 9) * (yearRate.horaOrdinaria ?? 13.62)).toFixed(2));
          }
        }
      }
    });
  }

  // =========================================================================
  // CÁLCULO EN BRUTO (ANTES DE IMPUESTOS) USANDO LAS CUANTÍAS DEL CONVENIO
  // =========================================================================

  // 1. Plus conductor perceptor jornada completa (Convenio: plusConductorPerceptorDia)
  const finalPlusConductorCount = computedFullConductorCount;
  const plusConductorUnitRate = yearRate.plusConductorPerceptorDia ?? 6.27;
  const plusConductorPerceptor = parseFloat(
    (finalPlusConductorCount * plusConductorUnitRate).toFixed(2)
  );

  // 2. 1/2 Plus conductor reducido < 4h (mitad del plus según Convenio: plusConductorPerceptorDiaReducido)
  const reducedConductorUnitRate =
    yearRate.plusConductorPerceptorDiaReducido ??
    parseFloat((plusConductorUnitRate / 2).toFixed(2));
  const finalMedioPlusCount = computedMedioPlusCount;
  const medioPlusConductorAmount = parseFloat(
    (finalMedioPlusCount * reducedConductorUnitRate).toFixed(2)
  );

  // 3. Quebranto de moneda (Convenio: quebrantoMonedaDia)
  const finalQuebrantoCount = computedQuebrantoCount;
  const quebrantoUnitRate = yearRate.quebrantoMonedaDia ?? 1.89;
  const plusQuebrantoMoneda = parseFloat(
    (finalQuebrantoCount * quebrantoUnitRate).toFixed(2)
  );

  // 4. Plus retén (Convenio: plusRetenDia)
  const finalRetenCount = computedRetenCount;
  const plusRetenUnitRate = yearRate.plusRetenDia ?? 8.25;
  const plusRetenAmount = parseFloat(
    (finalRetenCount * plusRetenUnitRate).toFixed(2)
  );

  // 4b. Plus puntualidad e inicio temprano (solo si está habilitado en ficha del usuario)
  const finalPuntualidadCount =
    profile.hasPunctualityEarlyStartPlus === true ? computedPuntualidadCount : 0;
  const plusPuntualidadUnitRate = yearRate.plusPuntualidadDia ?? 12.00;
  const plusPuntualidadAmount = parseFloat(
    (finalPuntualidadCount * plusPuntualidadUnitRate).toFixed(2)
  );

  // Horas Convenio objetivo (Art. 14, escalado por % de jornada de cada mes validado/actual)
  const overrideAnnualHours = annualYearOverride?.paramOverrides?.horasAnuales100;
  const convenioAnnualHoursBase =
    overrideAnnualHours && overrideAnnualHours > 0
      ? overrideAnnualHours
      : yearRate.horasJornadaAnual && yearRate.horasJornadaAnual > 0
        ? yearRate.horasJornadaAnual
        : 1776;
  const vacReglamentariasTarget =
    annualYearOverride?.paramOverrides?.vacReglamentarias !== undefined
      ? Math.max(0, Math.round(annualYearOverride.paramOverrides.vacReglamentarias))
      : ANNUAL_VACATION_DAYS_CONVENIO;
  const repartoBolsaMode = annualYearOverride?.paramOverrides?.repartoBolsa || 'lineal';

  const currentJornadaPct = Math.round(partTimeFactor * 100);
  const defaultProfileFactor = rawProfilePartTimePct / 100;
  const yearValidatedRecords = validatedMonths
    ? Object.values(validatedMonths)
        .filter((v) => v.year === year)
        .sort((a, b) => a.month - b.month)
    : [];
  const hasMidYearJornadaChange =
    yearValidatedRecords.some((v) => Math.round(v.jornadaPct) !== currentJornadaPct) ||
    Array.from({ length: 12 }, (_, idx) => idx).some((idx) => {
      const mKey = `${year}-${String(idx + 1).padStart(2, '0')}`;
      if (validatedMonths?.[mKey]) return false;
      const ovPct = annualYearOverride?.monthOverrides?.[idx]?.jornadaPctManual;
      return ovPct !== undefined && Number.isFinite(ovPct) && Math.round(ovPct) !== currentJornadaPct;
    });

  // Construir programación anual de los 12 meses combinando meses validados, calendario diario y cuadrante anual
  const scheduleInputs: AnnualScheduleMonthInput[] = [];
  for (let mIdx = 1; mIdx <= 12; mIdx++) {
    const mKey = `${year}-${String(mIdx).padStart(2, '0')}`;
    const vRec = validatedMonths?.[mKey];
    const daysInM = new Date(year, mIdx, 0).getDate();
    const ovM = annualYearOverride?.monthOverrides?.[mIdx - 1];
    const factorM = vRec
      ? Math.min(100, Math.max(1, vRec.jornadaPct)) / 100
      : ovM?.jornadaPctManual !== undefined && Number.isFinite(ovM.jornadaPctManual)
        ? Math.min(100, Math.max(1, ovM.jornadaPctManual)) / 100
        : defaultProfileFactor;

    let vacM = 0;
    let sickM = 0;
    if (vRec && vRec.payrollSnapshot) {
      vacM = vRec.payrollSnapshot.vacationDays;
      sickM = vRec.payrollSnapshot.sickDays;
      if (ovM?.vacNat !== undefined) {
        vacM = Math.max(0, Math.min(daysInM, Math.round(ovM.vacNat)));
      }
      if (ovM?.bajaNat !== undefined) {
        sickM = Math.max(0, Math.min(daysInM - vacM, Math.round(ovM.bajaNat)));
      }
    } else if (mIdx === month) {
      vacM = vacationDays;
      sickM = sickDays;
      if (ovM?.vacNat !== undefined) {
        vacM = Math.max(0, Math.min(daysInM, Math.round(ovM.vacNat)));
      }
      if (ovM?.bajaNat !== undefined) {
        sickM = Math.max(0, Math.min(daysInM - vacM, Math.round(ovM.bajaNat)));
      }
    } else {
      const mPrefix = `${mKey}-`;
      for (let d = 1; d <= daysInM; d++) {
        const dStr = `${mPrefix}${String(d).padStart(2, '0')}`;
        const asg = assignmentsByDate.get(dStr);
        if (!asg) continue;
        const uc = asg.shiftCode?.trim().toUpperCase();
        if (asg.isVacation || uc === 'V' || asg.shiftId === 'V') {
          vacM++;
        } else if (asg.isSickLeave || uc === 'B' || asg.shiftId === 'B') {
          sickM++;
        }
      }
      if (ovM?.vacNat !== undefined) {
        vacM = Math.max(0, Math.min(daysInM, Math.round(ovM.vacNat)));
      }
      if (ovM?.bajaNat !== undefined) {
        sickM = Math.max(0, Math.min(daysInM - vacM, Math.round(ovM.bajaNat)));
      }
    }

    scheduleInputs.push({
      month: mIdx,
      daysInMonth: daysInM,
      vacDays: vacM,
      sickDays: sickM,
      partTimeFactor: factorM,
      cuotaManual: ovM?.cuotaFijaManual,
    });
  }

  const annualSchedule = computeAnnualHoursSchedule(
    year,
    convenioAnnualHoursBase,
    scheduleInputs,
    vacReglamentariasTarget
  );

  const roundHours = (v: number): number => {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };

  const convenioAnnualHoursTarget = annualSchedule.annualHoursTarget;
  const currentSchedMonth = annualSchedule.months[month - 1];
  const convenioMonthlyHoursTarget = roundHours(currentSchedMonth.horasTeoricas);

  // Bolsa de horas y saldo de compensación desde Enero (0,00 h al 1 de enero) hasta el mes anterior
  let runningBolsa = 0;
  let runningDeficit = 0; // <= 0 horas negativas pendientes de compensar en meses siguientes con exceso
  let runningTheoreticalBolsa = 0;

  for (let prevM = 1; prevM < month; prevM++) {
    const prevKey = `${year}-${String(prevM).padStart(2, '0')}`;
    const vRec = validatedMonths?.[prevKey];
    const prevSched = annualSchedule.months[prevM - 1];
    const ovPrev = annualYearOverride?.monthOverrides?.[prevM - 1];
    const isPrevManualHours =
      typeof ovPrev?.horasReales === 'number' && Number.isFinite(ovPrev.horasReales);

    let mOrd = 0;
    let mTarget = roundHours(prevSched.horasTeoricas);
    let mVac = prevSched.vacDays;
    let mPaidExcess = 0;
    let hasPrevActivity = false;

    if (vRec && vRec.payrollSnapshot) {
      hasPrevActivity = true;
      if (isPrevManualHours) {
        mOrd = Math.max(0, ovPrev!.horasReales as number);
      } else if (vRec.assignmentsSnapshot && vRec.assignmentsSnapshot.length > 0) {
        const snapCutoffMode =
          vRec.extrasCutoffMode || vRec.profileSnapshot?.extrasCutoffMode || cutoffMode;
        const snapCustomStart =
          vRec.profileSnapshot?.customCutoffStartDay || customStartDay;
        const prevCutoffRange = getExtrasDateRange(year, prevM, snapCutoffMode, snapCustomStart);
        const prevMonthStart = `${prevKey}-01`;
        const snapAsgMap = new Map<string, DayAssignment>();
        for (const a of vRec.assignmentsSnapshot) {
          const ak = normalizeAssignmentDateStr(a.date);
          if (ak) snapAsgMap.set(ak, { ...a, date: ak });
        }
        // Asegurar arrastre de días del ciclo del mes anterior (ej. 25-31 dic) desde assignments activos
        if (prevCutoffRange.startDateStr < prevMonthStart) {
          const prevCarryKey = prevCutoffRange.startDateStr.slice(0, 7);
          const isPrevCarryValidated = Boolean(validatedMonths?.[prevCarryKey]);
          assignmentsByDate.forEach((a, ak) => {
            if (ak >= prevCutoffRange.startDateStr && ak < prevMonthStart && hasAnyAssignmentRecord(a)) {
              const existingSnap = snapAsgMap.get(ak);
              if (!existingSnap || !hasAnyAssignmentRecord(existingSnap) || !isPrevCarryValidated) {
                snapAsgMap.set(ak, { ...a, date: ak });
              }
            }
          });
        }
        const snapShiftsMap = new Map<string, ShiftDefinition>(shiftsMap);
        if (vRec.shiftsSnapshot && vRec.shiftsSnapshot.length > 0) {
          vRec.shiftsSnapshot.forEach((s) => snapShiftsMap.set(s.code, s));
        }
        const snapBreakdown = computePeriodHoursBreakdownFromMap(
          snapAsgMap,
          snapShiftsMap,
          vRec.yearRateSnapshot || yearRate,
          prevCutoffRange.startDateStr,
          prevCutoffRange.endDateStr,
          prevMonthStart
        );
        mOrd =
          snapBreakdown.workedDayCount > 0 || snapBreakdown.explicitComplementariasHours > 0
            ? snapBreakdown.ordinaryHours
            : vRec.payrollSnapshot.ordinaryConvenioHours;
      } else {
        mOrd = vRec.payrollSnapshot.ordinaryConvenioHours;
      }
      mTarget = roundHours(prevSched.horasTeoricas);
      mVac = prevSched.vacDays;
      mPaidExcess = vRec.payrollSnapshot.horasExcesoMensual || 0;
    } else {
      const prevDaysCount = new Date(year, prevM, 0).getDate();
      const prevCutoffRange = getExtrasDateRange(year, prevM, cutoffMode, customStartDay);
      const prevPrefix = `${year}-${String(prevM).padStart(2, '0')}-`;

      // Verificar si el mes previo no validado tiene turnos, vacaciones o bajas registradas
      for (let d = 1; d <= prevDaysCount; d++) {
        const dStr = `${prevPrefix}${String(d).padStart(2, '0')}`;
        const asg = assignmentsByDate.get(dStr);
        if (!asg) continue;
        if (hasAnyAssignmentRecord(asg)) {
          hasPrevActivity = true;
          break;
        }
      }

      if (isPrevManualHours) {
        hasPrevActivity = true;
        mOrd = Math.max(0, ovPrev!.horasReales as number);
      } else {
        const prevBreakdown = computePeriodHoursBreakdownFromMap(
          assignmentsByDate,
          shiftsMap,
          yearRate,
          prevCutoffRange.startDateStr,
          prevCutoffRange.endDateStr
        );
        if (prevBreakdown.hasAnyActivity) hasPrevActivity = true;
        mOrd = prevBreakdown.ordinaryHours;
      }

      mOrd = Math.round(mOrd * 100) / 100;
    }

    if (!hasPrevActivity) continue;

    const mSickCredit = prevSched.sickCredit;
    const isPrevCuotaManual =
      typeof ovPrev?.cuotaFijaManual === 'number' && Number.isFinite(ovPrev.cuotaFijaManual);
    const usePrevCuotaBolsa = repartoBolsaMode !== 'equilibrado' || isPrevCuotaManual;
    const mCuotaFija = !usePrevCuotaBolsa
      ? roundHours(prevSched.horasTeoricas + mSickCredit)
      : prevSched.cuotaForBolsa;
    const mBolsaCalc = computeMonthlyBolsaAndExcess({
      ordinaryHours: mOrd,
      theoreticalActiveTarget: mTarget,
      sickCredit: mSickCredit,
      cuotaForBolsa: mCuotaFija,
      vacDays: mVac,
      isFinalVacationMonth: Boolean(
        annualSchedule.hasAllStatutoryVacations && prevM === annualSchedule.lastVacMonth
      ),
      useCuotaBolsa: usePrevCuotaBolsa,
      prevBolsa: runningBolsa,
      prevDeficit: runningDeficit,
    });

    const shouldRecomputePrevExcess =
      !vRec ||
      !vRec.payrollSnapshot ||
      isPrevManualHours ||
      Math.abs(mOrd - (vRec.payrollSnapshot.ordinaryConvenioHours || 0)) > 0.009 ||
      Math.abs((vRec.payrollSnapshot.convenioMonthlyHoursTarget || 0) - mTarget) > 0.009 ||
      Math.abs((vRec.payrollSnapshot.cuotaFijaMensualContrato ?? -1) - mCuotaFija) > 0.009 ||
      Math.abs((vRec.payrollSnapshot.bolsaSaldoAnterior ?? 0) - runningBolsa) > 0.009 ||
      Math.abs((vRec.payrollSnapshot.horasExcesoMensual ?? 0) - mBolsaCalc.monthlyExcessOverTheoretical) > 0.009;

    if (shouldRecomputePrevExcess) {
      mPaidExcess = mBolsaCalc.monthlyExcessOverTheoretical;
      runningDeficit = mBolsaCalc.deficitPendienteAlCierre;
      runningBolsa = mBolsaCalc.bolsaHorasAcumulada;
    } else {
      const mDiff = roundHours(mOrd - mTarget);
      if (mDiff < 0) {
        runningDeficit += mDiff;
      } else {
        const absorbedToDeficit = Math.max(0, mDiff - mPaidExcess);
        runningDeficit = Math.min(0, runningDeficit + absorbedToDeficit);
      }
      runningBolsa += (mOrd - mPaidExcess + mSickCredit) - mCuotaFija;
    }

    runningTheoreticalBolsa +=
      repartoBolsaMode === 'equilibrado' ? 0 : prevSched.bolsaNetTheoretical;
  }

  const bolsaSaldoAnterior = roundHours(runningBolsa);
  const deficitAnteriorPendiente = roundHours(runningDeficit);
  const carriedHoursBalance = bolsaSaldoAnterior;

  const remainingScheduleTarget = annualSchedule.months
    .filter((sm) => !validatedMonths?.[`${year}-${String(sm.month).padStart(2, '0')}`])
    .reduce((sum, sm) => sum + sm.horasTeoricas, 0);
  const deviationVsSchedulePrior = runningBolsa - runningTheoreticalBolsa;
  const remainingYearRecalculatedHours =
    yearValidatedRecords.length > 0 || hasMidYearJornadaChange
      ? Math.max(0, roundHours(remainingScheduleTarget - deviationVsSchedulePrior))
      : undefined;

  // 5. Horas festivas (Convenio: horaOrdinaria) - Jornadas en festivo marcado (aparte de salario base)
  const horaOrdinariaUnitRate = yearRate.horaOrdinaria ?? 13.62;
  const finalFestivasHours = roundHours((holidayShiftMinutes + explicitFestivasMinutes) / 60);
  const horasFestivasAmount = parseFloat(
    (finalFestivasHours * horaOrdinariaUnitRate).toFixed(2)
  );

  // 5b. Horas F/T (Fiesta / Trabajo) (Convenio: horaOrdinaria) - Aparte del salario base aunque al mismo precio
  const finalFTHours = roundHours((ftShiftMinutes + explicitFTMinutes) / 60);
  const horasFTAmount = parseFloat(
    (finalFTHours * horaOrdinariaUnitRate).toFixed(2)
  );

  // 6. Horas complementarias y Bolsa de Horas:
  // - Cuota fija redondeada al entero superior (Math.ceil(anual/12)), regularizada tras disfrutar los 31d de vacaciones.
  // - Las horas complementarias cobradas NO entran en la bolsa de horas.
  // - Las horas festivas y F/T se cobran siempre aparte y no computan para la bolsa.
  const sickCreditCurr = currentSchedMonth.sickCredit;
  const ovCurr = annualYearOverride?.monthOverrides?.[month - 1];
  const isCurrCuotaManual =
    typeof ovCurr?.cuotaFijaManual === 'number' && Number.isFinite(ovCurr.cuotaFijaManual);
  const useCurrCuotaBolsa = repartoBolsaMode !== 'equilibrado' || isCurrCuotaManual;
  const effectiveCuotaForBolsaCurr = !useCurrCuotaBolsa
    ? roundHours(currentSchedMonth.horasTeoricas + sickCreditCurr)
    : currentSchedMonth.cuotaForBolsa;
  const cuotaFijaEnteraAnual = currentSchedMonth.cuotaFijaEntera;
  const cuotaFijaMensualContrato = roundHours(effectiveCuotaForBolsaCurr);
  const isPostVacacionesRegularizado = currentSchedMonth.isPostVacacionesRegularizado;
  const lastVacationMonthYear = annualSchedule.lastVacMonth ?? undefined;
  const ordinaryConvenioHours = roundHours(ordinaryShiftMinutes / 60);
  const currBolsaCalc = computeMonthlyBolsaAndExcess({
    ordinaryHours: ordinaryConvenioHours,
    theoreticalActiveTarget: convenioMonthlyHoursTarget,
    sickCredit: sickCreditCurr,
    cuotaForBolsa: effectiveCuotaForBolsaCurr,
    vacDays: currentSchedMonth.vacDays,
    isFinalVacationMonth: Boolean(
      annualSchedule.hasAllStatutoryVacations && month === annualSchedule.lastVacMonth
    ),
    useCuotaBolsa: useCurrCuotaBolsa,
    prevBolsa: bolsaSaldoAnterior,
    prevDeficit: runningDeficit,
  });

  const umbralComplementariasMes = currBolsaCalc.umbralComplementariasMes;
  const rawMonthlyDiff = currBolsaCalc.rawMonthlyDiff;
  const carriedDeficitAppliedHours = currBolsaCalc.carriedDeficitAppliedHours;
  const monthlyExcessOverTheoretical = currBolsaCalc.monthlyExcessOverTheoretical;
  const bolsaLiquidadaVacacionesMes = currBolsaCalc.bolsaLiquidadaVacacionesMes;
  const deficitPendienteAlCierre = currBolsaCalc.deficitPendienteAlCierre;

  // Desglose de Bolsa de Horas del mes (reserva proporcional + gasto real por vacaciones disfrutadas + desvío trabajado)
  const bolsaGeneradaReservaMes =
    repartoBolsaMode === 'equilibrado' ? 0 : roundHours(currentSchedMonth.bolsaAporte);
  const bolsaDescontadaVacacionesMes =
    repartoBolsaMode === 'equilibrado' ? 0 : roundHours(currentSchedMonth.vacBolsaSpend);
  const bolsaHorasMes = currBolsaCalc.bolsaHorasMes;
  const bolsaHorasAcumulada = currBolsaCalc.bolsaHorasAcumulada;

  const roundedDailyOver9h = roundHours(dailyExcessOver9hMinutes / 60);
  const explicitComplementariasHours = roundHours(explicitComplementariasMinutes / 60);
  const finalComplementariasHours =
    roundHours(monthlyExcessOverTheoretical + roundedDailyOver9h + explicitComplementariasHours);
  const importeHorasExtra = parseFloat(
    (finalComplementariasHours * horaOrdinariaUnitRate).toFixed(2)
  );

  // Desglosar prolongaciones ordinarias (<=9h): solo devengan importe en desglose si hay exceso mensual sobre las teóricas
  if (pendingOrdinaryLateDetails.length > 0 && monthlyExcessOverTheoretical > 0) {
    let remainingMonthlyExcess = monthlyExcessOverTheoretical;
    for (const item of pendingOrdinaryLateDetails) {
      if (remainingMonthlyExcess <= 0) break;
      const paidHours = Math.min(item.lateOrdinaryHours, remainingMonthlyExcess);
      remainingMonthlyExcess = Math.max(0, remainingMonthlyExcess - paidHours);
      const durationFormatted = formatMinutesToHoursAndMinutes(item.lateMinutes);
      const reasonText = item.reason ? ` (${item.reason})` : '';
      pushValidExtraDetail({
        date: item.date,
        name: `Terminado más tarde: +${durationFormatted}${reasonText}`,
        amount: paidHours * horaOrdinariaUnitRate,
        notes: `Computado en exceso mensual (${paidHours.toFixed(2).replace('.', ',')} h a H. Complementarias)`,
      });
    }
  }

  // 7. Plus nocturnidad (Convenio: plusNocturnidadHora)
  const roundedNightHours = Math.round(totalNightHours * 100) / 100;
  const nocturnidadUnitRate = yearRate.plusNocturnidadHora ?? 2.48;
  const effectiveNocturnidad = parseFloat((roundedNightHours * nocturnidadUnitRate).toFixed(2));

  // 8. Salario Base (Convenio escalado por % de jornada o base fija recibo Masats; utiliza dias_liquidados si hay alta/baja en el mes)
  const effectiveBaseDia = isMasatsMode
    ? roundCurrency(yearRate.salarioBaseDiaMasats ?? 39.89)
    : roundCurrency(yearRate.salarioBaseDia * partTimeFactor);
  const paidDays = Math.max(0, liquidatedPeriod.diasLiquidados - sickDaysInLiquidatedPeriod);
  const salarioBase = roundCurrency(paidDays * effectiveBaseDia);

  // 9. Prorrateo de pagas extraordinarias — Método 1: devengo por día natural
  // devengo_diario = (dias_paga_extra * salario_base_diario) / 365 (sin redondeo intermedio)
  // importe_paga_mes = Number((devengo_diario * dias_liquidados).toFixed(2))
  const prorrateoMode = profile.prorrateoPagasExtra || (profile.prorratearPagasExtra !== false ? 'tres_pagas' : 'ninguna');
  let prorrataPagasExtra = 0;
  let pagaExtraIntegraMes = 0;
  let pagaExtraIntegraNombre: string | undefined = undefined;

  let prorrataMarzo = 0;
  let prorrataJulio = 0;
  let prorrataDiciemb = 0;
  const diasPagaExtraConvenio = 30;
  const devengoDiarioExact = (diasPagaExtraConvenio * effectiveBaseDia) / 365;
  const prorrataUnitPrice = Number(devengoDiarioExact.toFixed(2));
  const prorrataQuantity = paidDays;
  const perPagaMethod1 = Number((devengoDiarioExact * prorrataQuantity).toFixed(2));

  const fullExtraPayAmount = roundCurrency(diasPagaExtraConvenio * effectiveBaseDia);

  if (prorrateoMode === 'tres_pagas') {
    prorrataMarzo = perPagaMethod1;
    prorrataJulio = perPagaMethod1;
    prorrataDiciemb = perPagaMethod1;
    prorrataPagasExtra = Number((perPagaMethod1 * 3).toFixed(2));
  } else if (prorrateoMode === 'una_paga') {
    prorrataMarzo = perPagaMethod1;
    prorrataPagasExtra = perPagaMethod1;
    if (month === 7) {
      pagaExtraIntegraMes = fullExtraPayAmount;
      pagaExtraIntegraNombre = 'Paga Extraordinaria de Verano (Julio)';
    } else if (month === 12) {
      pagaExtraIntegraMes = fullExtraPayAmount;
      pagaExtraIntegraNombre = 'Paga Extraordinaria de Navidad (Diciembre)';
    }
  } else {
    prorrataPagasExtra = 0;
    if (month === 3) {
      pagaExtraIntegraMes = fullExtraPayAmount;
      pagaExtraIntegraNombre = 'Paga Extraordinaria de Marzo';
    } else if (month === 7) {
      pagaExtraIntegraMes = fullExtraPayAmount;
      pagaExtraIntegraNombre = 'Paga Extraordinaria de Verano (Julio)';
    } else if (month === 12) {
      pagaExtraIntegraMes = fullExtraPayAmount;
      pagaExtraIntegraNombre = 'Paga Extraordinaria de Navidad (Diciembre)';
    }
  }

  // Retribución de Vacaciones según Art. 9 Convenio Colectivo Transporte de Zaragoza (por día natural de vacaciones, proporcional al % de jornada: 10€/día al 100%, 7,50€/día al 75%)
  const basePlusVacacionesDia =
    yearRate.plusVacacionesDia && yearRate.plusVacacionesDia > 0 ? yearRate.plusVacacionesDia : 10.00;
  const plusVacacionesDia = roundCurrency(basePlusVacacionesDia * partTimeFactor);
  const finalVacationPlusDays = cutoffVacationPlusDays;
  const plusVacaciones = isAutoVacationPlusActive
    ? roundCurrency(finalVacationPlusDays * plusVacacionesDia)
    : 0;

  const retribucionVacacionesBase = parseFloat(
    (vacationDays * effectiveBaseDia).toFixed(2)
  );

  // Regularizaciones de nóminas anteriores (+ sumar a cobrar en devengos / - restar a descontar en deducciones)
  const rawPayrollAdjustments: PayrollAdjustmentItem[] = Array.isArray(
    annualYearOverride?.payrollRegularizations?.[month - 1]
  )
    ? annualYearOverride!.payrollRegularizations![month - 1]
        .filter(
          (item) =>
            item &&
            Number.isFinite(Number(item.amount)) &&
            Math.abs(Number(item.amount)) > 0 &&
            typeof item.concept === 'string' &&
            item.concept.trim().length > 0
        )
        .map((item) => ({
          id: String(item.id || `reg-${Math.random().toString(36).slice(2, 9)}`),
          concept: item.concept.trim(),
          type: item.type === 'subtract' ? 'subtract' : 'add',
          amount: roundCurrency(Math.abs(Number(item.amount))),
          sourceMonthLabel: item.sourceMonthLabel?.trim() || undefined,
          notes: item.notes?.trim() || undefined,
        }))
    : [];

  const addAdjustments = rawPayrollAdjustments.filter((a) => a.type === 'add');
  const subAdjustments = rawPayrollAdjustments.filter((a) => a.type === 'subtract');
  const payrollAdjustmentsAddTotal = roundCurrency(
    addAdjustments.reduce((sum, a) => sum + a.amount, 0)
  );
  const payrollAdjustmentsSubTotal = roundCurrency(
    subAdjustments.reduce((sum, a) => sum + a.amount, 0)
  );
  const payrollAdjustmentsNet = roundCurrency(
    payrollAdjustmentsAddTotal - payrollAdjustmentsSubTotal
  );

  // Total Devengado (Bruto total)
  const totalDevengado = parseFloat(
    (
      salarioBase +
      festivoPluses +
      plusQuebrantoMoneda +
      importeHorasExtra +
      effectiveNocturnidad +
      medioPlusConductorAmount +
      horasFestivasAmount +
      horasFTAmount +
      plusRetenAmount +
      plusPuntualidadAmount +
      plusConductorPerceptor +
      prorrataPagasExtra +
      pagaExtraIntegraMes +
      plusVacaciones +
      generalExtrasTotal +
      payrollAdjustmentsAddTotal
    ).toFixed(2)
  );

  // Lista detallada de conceptos con Cuantía (Nº de veces), Precio Unitario e Importe
  const lines: PayrollLineItem[] = [
    {
      id: 'salario-base',
      name: 'Salario Base',
      quantity: paidDays,
      quantityLabel: `${paidDays.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: effectiveBaseDia,
      amount: salarioBase,
      category: 'base',
      isOfficial: true,
    },
  ];

  if (festivoPluses > 0) {
    const festivoQty = holidayDays || 1;
    const festivoRate = holidayDays > 0
      ? parseFloat((festivoPluses / holidayDays).toFixed(2))
      : (yearRate.plusFestivoMayor4h ?? 40.80);
    lines.push({
      id: 'plus-festivo',
      name: 'Plus Festivo',
      quantity: festivoQty,
      quantityLabel: `${festivoQty.toFixed(2).replace('.', ',')}`,
      unit: 'festivo',
      unitPrice: festivoRate,
      amount: parseFloat(festivoPluses.toFixed(2)),
      category: 'plus',
      isOfficial: true,
    });
  }

  if (finalQuebrantoCount > 0 && plusQuebrantoMoneda > 0) {
    lines.push({
      id: 'quebranto-moneda',
      name: 'Quebranto de moneda',
      quantity: finalQuebrantoCount,
      quantityLabel: `${finalQuebrantoCount.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: quebrantoUnitRate,
      amount: plusQuebrantoMoneda,
      category: 'plus',
      isOfficial: true,
    });
  }

  if (finalComplementariasHours > 0 && importeHorasExtra > 0) {
    lines.push({
      id: 'horas-complementarias',
      name: 'Hores Complementarias',
      quantity: finalComplementariasHours,
      quantityLabel: `${finalComplementariasHours.toFixed(2).replace('.', ',')}`,
      unit: 'horas',
      unitPrice: horaOrdinariaUnitRate,
      amount: importeHorasExtra,
      category: 'horas',
      isOfficial: true,
    });
  }

  if (roundedNightHours > 0 && effectiveNocturnidad > 0) {
    lines.push({
      id: 'plus-nocturnidad',
      name: 'Plus nocturnidad',
      quantity: roundedNightHours,
      quantityLabel: `${roundedNightHours.toFixed(2).replace('.', ',')}`,
      unit: 'horas',
      unitPrice: nocturnidadUnitRate,
      amount: effectiveNocturnidad,
      category: 'horas',
      isOfficial: true,
    });
  }

  if (finalMedioPlusCount > 0 && medioPlusConductorAmount > 0) {
    lines.push({
      id: 'medio-plus-conductor',
      name: '1/2 Plus conductor',
      quantity: finalMedioPlusCount,
      quantityLabel: `${finalMedioPlusCount.toFixed(2).replace('.', ',')}`,
      unit: 'servicios',
      unitPrice: reducedConductorUnitRate,
      amount: medioPlusConductorAmount,
      category: 'plus',
      isOfficial: true,
    });
  }

  if (finalFestivasHours > 0 && horasFestivasAmount > 0) {
    lines.push({
      id: 'festivas',
      name: 'Festivas',
      quantity: finalFestivasHours,
      quantityLabel: `${finalFestivasHours.toFixed(2).replace('.', ',')}`,
      unit: 'horas',
      unitPrice: horaOrdinariaUnitRate,
      amount: horasFestivasAmount,
      category: 'horas',
      isOfficial: true,
    });
  }

  if (finalFTHours > 0 && horasFTAmount > 0) {
    lines.push({
      id: 'horas-ft',
      name: 'Horas F/T (Fiesta / Trabajo)',
      quantity: finalFTHours,
      quantityLabel: `${finalFTHours.toFixed(2).replace('.', ',')}`,
      unit: 'horas',
      unitPrice: horaOrdinariaUnitRate,
      amount: horasFTAmount,
      category: 'horas',
      isOfficial: true,
    });
  }

  if (finalRetenCount > 0 && plusRetenAmount > 0) {
    lines.push({
      id: 'plus-reten',
      name: 'Plus reten',
      quantity: finalRetenCount,
      quantityLabel: `${finalRetenCount.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: plusRetenUnitRate,
      amount: plusRetenAmount,
      category: 'plus',
      isOfficial: true,
    });
  }

  if (finalPlusConductorCount > 0 && plusConductorPerceptor > 0) {
    lines.push({
      id: 'plus-conductor',
      name: 'Plus conductor',
      quantity: finalPlusConductorCount,
      quantityLabel: `${finalPlusConductorCount.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: plusConductorUnitRate,
      amount: plusConductorPerceptor,
      category: 'plus',
      isOfficial: true,
    });
  }

  if (finalPuntualidadCount > 0 && plusPuntualidadAmount > 0) {
    lines.push({
      id: 'plus-puntualidad',
      name: 'Plus puntualidad e inicio temprano',
      quantity: finalPuntualidadCount,
      quantityLabel: `${finalPuntualidadCount.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: plusPuntualidadUnitRate,
      amount: plusPuntualidadAmount,
      category: 'plus',
      isOfficial: true,
    });
  }

  const prorrataUnitLabel = 'días';
  const prorrataQtyLabel = prorrataQuantity.toFixed(2).replace('.', ',');

  if (prorrateoMode === 'tres_pagas') {
    lines.push(
      {
        id: 'paga-prorrateada-marzo',
        name: 'Paga Prorrateada Marzo',
        quantity: prorrataQuantity,
        quantityLabel: prorrataQtyLabel,
        unit: prorrataUnitLabel,
        unitPrice: prorrataUnitPrice,
        amount: prorrataMarzo,
        category: 'prorrata',
        isOfficial: true,
      },
      {
        id: 'paga-prorrateada-julio',
        name: 'Paga Prorrateada Julio',
        quantity: prorrataQuantity,
        quantityLabel: prorrataQtyLabel,
        unit: prorrataUnitLabel,
        unitPrice: prorrataUnitPrice,
        amount: prorrataJulio,
        category: 'prorrata',
        isOfficial: true,
      },
      {
        id: 'paga-prorrateada-diciemb',
        name: 'Paga Prorrateada Diciemb.',
        quantity: prorrataQuantity,
        quantityLabel: prorrataQtyLabel,
        unit: prorrataUnitLabel,
        unitPrice: prorrataUnitPrice,
        amount: prorrataDiciemb,
        category: 'prorrata',
        isOfficial: true,
      }
    );
  } else if (prorrateoMode === 'una_paga') {
    lines.push({
      id: 'paga-prorrateada-marzo',
      name: 'Paga Prorrateada Marzo',
      quantity: prorrataQuantity,
      quantityLabel: prorrataQtyLabel,
      unit: prorrataUnitLabel,
      unitPrice: prorrataUnitPrice,
      amount: prorrataMarzo,
      category: 'prorrata',
      isOfficial: true,
    });
    if (pagaExtraIntegraMes > 0) {
      lines.push({
        id: 'paga-extra-integra',
        name: pagaExtraIntegraNombre || 'Paga Extraordinaria Íntegra',
        quantity: 30,
        quantityLabel: '30,00',
        unit: 'días',
        unitPrice: effectiveBaseDia,
        amount: pagaExtraIntegraMes,
        category: 'prorrata',
        isOfficial: true,
      });
    }
  }

  if (plusVacaciones > 0) {
    lines.push({
      id: 'plus-vacaciones',
      name: 'Plus de Vacaciones (Art. 9 Convenio)',
      quantity: finalVacationPlusDays,
      quantityLabel: `${finalVacationPlusDays.toFixed(2).replace('.', ',')}`,
      unit: 'días',
      unitPrice: plusVacacionesDia,
      amount: plusVacaciones,
      category: 'plus',
      isOfficial: true,
    });
  }

  // Append general extras
  lines.push(...generalExtrasItems);

  // Append positive regularizations from previous payrolls (+ a cobrar)
  for (const adj of addAdjustments) {
    lines.push({
      id: `reg-add-${adj.id}`,
      name: `Regularización (+): ${adj.concept}${adj.sourceMonthLabel ? ` (${adj.sourceMonthLabel})` : ''}`,
      quantity: 1,
      quantityLabel: '1,00',
      unit: 'ajuste',
      unitPrice: adj.amount,
      amount: adj.amount,
      category: 'extra',
      isOfficial: false,
    });
  }

  // Seguridad Social Base de Cotización (Spanish Labor Law):
  const regularDevengadoCotizable = totalDevengado - pagaExtraIntegraMes - dietasExentas;
  const extraProrrataCotizacion = prorrateoMode === 'tres_pagas'
    ? 0
    : prorrateoMode === 'una_paga'
      ? Math.round(devengoDiarioExact * prorrataQuantity * 2 * 100) / 100
      : Math.round(devengoDiarioExact * prorrataQuantity * 3 * 100) / 100;

  const baseCalculadaSS = regularDevengadoCotizable + extraProrrataCotizacion;
  const contractPeriodFactor = daysInMonth > 0 ? liquidatedPeriod.diasLiquidados / daysInMonth : 1;
  const minBaseSS = 1323.00 * (isPartTime ? Math.max(partTimeFactor, 0.4) : 1.0) * contractPeriodFactor;
  const maxBaseSS = 4709.25 * contractPeriodFactor;

  const baseCotizacionSS = Math.max(
    minBaseSS,
    Math.min(maxBaseSS, baseCalculadaSS)
  );

  // Deducciones Seguridad Social Trabajador
  const contingenciasComunes = parseFloat((baseCotizacionSS * 0.047).toFixed(2)); // 4.70%
  const desempleoRate = profile.contractType === 'temporal' ? 0.016 : 0.0155; // 1.55%
  const desempleo = parseFloat((baseCotizacionSS * desempleoRate).toFixed(2));
  const formacionProfesional = parseFloat((baseCotizacionSS * 0.001).toFixed(2)); // 0.10%

  // MEI (Mecanismo de Equidad Intergeneracional): 2026 = 0.15%
  const meiRate = 0.0015;
  const mei = parseFloat((baseCotizacionSS * meiRate).toFixed(2));

  const totalSeguridadSocial = parseFloat(
    (contingenciasComunes + desempleo + formacionProfesional + mei).toFixed(2)
  );

  // Base IRPF
  const baseIrpf = Math.max(0, totalDevengado - dietasExentas);
  const retencionIrpf = profile.irpfPercentage;
  const retencionIrpfImporte = parseFloat(((baseIrpf * retencionIrpf) / 100).toFixed(2));

  const cuotaSindical = profile.unionFeeDeduction || 0;
  const anticipos = profile.advancePayment || 0;
  const regularizacionDescuento = payrollAdjustmentsSubTotal;

  const totalDeducido = parseFloat(
    (totalSeguridadSocial + retencionIrpfImporte + cuotaSindical + anticipos + regularizacionDescuento).toFixed(2)
  );

  const liquidoPercibir = parseFloat((totalDevengado - totalDeducido).toFixed(2));

  // Costes Patronales / Empresa (informativo)
  const ssEmpresaCC = parseFloat((baseCotizacionSS * 0.236).toFixed(2)); // 23.60%
  const ssEmpresaDesempleo = parseFloat((baseCotizacionSS * (profile.contractType === 'temporal' ? 0.067 : 0.055)).toFixed(2));
  const ssEmpresaFP = parseFloat((baseCotizacionSS * 0.006).toFixed(2)); // 0.60%
  const ssEmpresaFogasa = parseFloat((baseCotizacionSS * 0.002).toFixed(2)); // 0.20%
  const ssEmpresaMEI = parseFloat((baseCotizacionSS * (meiRate * 4)).toFixed(2)); // ~0.58%
  const totalCosteEmpresa = parseFloat(
    (totalDevengado + ssEmpresaCC + ssEmpresaDesempleo + ssEmpresaFP + ssEmpresaFogasa + ssEmpresaMEI).toFixed(2)
  );

  const totalWorkedMinutesAll =
    ordinaryShiftMinutes +
    dailyExcessOver9hMinutes +
    holidayShiftMinutes +
    explicitFestivasMinutes +
    ftShiftMinutes +
    explicitFTMinutes +
    explicitComplementariasMinutes;
  const computedTotalWorkedHours = roundHours(totalWorkedMinutesAll / 60);

  return {
    monthKey,
    year,
    month,
    totalDays: daysInMonth,
    workedDays,
    restDays,
    holidayDays,
    vacationDays,
    vacationPlusDays: finalVacationPlusDays,
    sickDays,

    totalWorkedHours: computedTotalWorkedHours,
    ordinaryConvenioHours,
    nightHours: roundedNightHours,
    partTimeFactor,
    convenioAnnualHoursBase,
    convenioAnnualHoursTarget,
    convenioMonthlyHoursTarget,

    // Concept repetitions & lines
    lines,
    salarioBaseDays: paidDays,
    salarioBaseUnitPrice: effectiveBaseDia,
    plusFestivoCount: holidayDays,
    quebrantoCount: finalQuebrantoCount,
    horasComplementarias: finalComplementariasHours,
    horasExcesoDiario9h: roundedDailyOver9h,
    horasExcesoMensual: monthlyExcessOverTheoretical,
    horasFestivas: finalFestivasHours,
    horasFT: finalFTHours,
    plusRetenCount: finalRetenCount,
    plusConductorCount: finalPlusConductorCount,
    medioPlusConductorCount: finalMedioPlusCount,
    plusPuntualidadCount: finalPuntualidadCount,
    prorrataDays: prorrataQuantity,
    prorrataDailyRate: prorrataUnitPrice,
    liquidatedDays: liquidatedPeriod.diasLiquidados,
    periodStartDay: liquidatedPeriod.diaInicio,
    periodEndDay: liquidatedPeriod.diaFin,

    // Extras Cutoff Configuration info
    extrasCutoffMode: cutoffMode,
    extrasCutoffPeriod: cutoffRange.periodText,
    extrasCutoffLabel: cutoffRange.label,
    extrasCutoffStartDate: cutoffRange.startDateStr,
    extrasCutoffEndDate: cutoffRange.endDateStr,
    prevMonthCutoffStartDate,
    prevMonthCutoffEndDate,
    currentMonthCutoffStartDate,
    currentMonthCutoffEndDate,
    prevMonthCutoffTotal: parseFloat(
      extrasItemsList
        .filter(
          (item) =>
            item.amount > 0 &&
            Boolean(prevMonthCutoffStartDate && prevMonthCutoffEndDate) &&
            item.date >= prevMonthCutoffStartDate! &&
            item.date <= prevMonthCutoffEndDate!
        )
        .reduce((sum, item) => sum + item.amount, 0)
        .toFixed(2)
    ),
    currentMonthCutoffTotal: parseFloat(
      extrasItemsList
        .filter(
          (item) =>
            item.amount > 0 &&
            item.date >= currentMonthCutoffStartDate &&
            item.date <= currentMonthCutoffEndDate
        )
        .reduce((sum, item) => sum + item.amount, 0)
        .toFixed(2)
    ),
    prevMonthCutoffWorkedDays,
    currentMonthCutoffWorkedDays,
    prevMonthCutoffRecordDays,
    currentMonthCutoffRecordDays,
    prevMonthCutoffRestDays,
    currentMonthCutoffRestDays,
    prevMonthCutoffVacationDays,
    currentMonthCutoffVacationDays,
    extrasItemsList: extrasItemsList
      .filter(
        (item) =>
          item.amount > 0 &&
          item.date >= cutoffRange.startDateStr &&
          item.date <= cutoffRange.endDateStr
      )
      .sort((a, b) => a.date.localeCompare(b.date)),
    pendingNextMonthExtrasCount,
    pendingNextMonthExtrasTotal: parseFloat(pendingNextMonthExtrasTotal.toFixed(2)),

    salarioBase: parseFloat(salarioBase.toFixed(2)),
    retribucionVacacionesBase,
    plusVacaciones,
    plusConductorPerceptor: parseFloat(plusConductorPerceptor.toFixed(2)),
    medioPlusConductorAmount: parseFloat(medioPlusConductorAmount.toFixed(2)),
    plusQuebrantoMoneda: parseFloat(plusQuebrantoMoneda.toFixed(2)),
    plusNocturnidad: effectiveNocturnidad,
    plusFestivos: parseFloat(festivoPluses.toFixed(2)),
    horasFestivasAmount: parseFloat(horasFestivasAmount.toFixed(2)),
    horasFTAmount: parseFloat(horasFTAmount.toFixed(2)),
    plusRetenAmount: parseFloat(plusRetenAmount.toFixed(2)),
    plusPuntualidadAmount: parseFloat(plusPuntualidadAmount.toFixed(2)),
    prorrataPagasExtra,
    pagaExtraIntegraMes,
    pagaExtraIntegraNombre,
    totalExtrasFueraConvenio: parseFloat(generalExtrasTotal.toFixed(2)),
    dietasExentas: parseFloat(dietasExentas.toFixed(2)),
    dietasTributables: parseFloat(dietasTributables.toFixed(2)),
    horasExtra: finalComplementariasHours,
    importeHorasExtra,

    totalDevengado,
    baseCotizacionSS: parseFloat(baseCotizacionSS.toFixed(2)),

    contingenciasComunes,
    desempleo,
    formacionProfesional,
    mei,
    totalSeguridadSocial,

    retencionIrpf,
    retencionIrpfImporte,
    cuotaSindical,
    anticipos,
    totalDeducido,

    liquidoPercibir,

    ssEmpresaCC,
    ssEmpresaDesempleo,
    ssEmpresaFP,
    ssEmpresaFogasa,
    ssEmpresaMEI,
    totalCosteEmpresa,

    carriedHoursBalance,
    carriedDeficitAppliedHours,
    remainingYearRecalculatedHours,
    hasMidYearJornadaChange,

    payrollAdjustments: rawPayrollAdjustments.length > 0 ? rawPayrollAdjustments : undefined,
    payrollAdjustmentsAddTotal: payrollAdjustmentsAddTotal > 0 ? payrollAdjustmentsAddTotal : undefined,
    payrollAdjustmentsSubTotal: payrollAdjustmentsSubTotal > 0 ? payrollAdjustmentsSubTotal : undefined,
    payrollAdjustmentsNet: rawPayrollAdjustments.length > 0 ? payrollAdjustmentsNet : undefined,
    regularizacionDescuento: regularizacionDescuento > 0 ? regularizacionDescuento : undefined,

    cuotaFijaMensualContrato,
    cuotaFijaEnteraAnual,
    isPostVacacionesRegularizado,
    lastVacationMonthYear,
    umbralComplementariasMes,
    bolsaSaldoAnterior,
    bolsaGeneradaReservaMes,
    bolsaDescontadaVacacionesMes,
    bolsaLiquidadaVacacionesMes,
    bolsaHorasMes,
    bolsaHorasAcumulada,
    deficitAnteriorPendiente,
    deficitPendienteAlCierre,
    diferenciaRealVsTeoricasMes: rawMonthlyDiff,
  };
}

/**
 * Calculates monthly net salary evolution across the entire selected year (12 months)
 * Preserves validated monthly payroll snapshots (IRPF & % jornada) and computes live/projected estimates for unvalidated months
 */
export function calculateYearlySalaryEvolution(
  year: number,
  assignments: DayAssignment[],
  shiftsMap: Map<string, ShiftDefinition>,
  convenio: ConvenioInfo,
  profile: WorkerProfile,
  validatedMonths?: ValidatedMonthsMap,
  annualYearOverride?: AnnualYearOverrideData
): MonthlySalaryEvolution[] {
  const yearRate = getEffectiveYearRate(convenio, year);

  const monthNames = [
    'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
    'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
  ];
  const fullMonthNames = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];

  const currentJornadaPct =
    profile.contractType === 'tiempo_parcial'
      ? Math.min(100, Math.max(1, profile.partTimePercentage ?? 50))
      : 100;

  const result: MonthlySalaryEvolution[] = [];

  for (let m = 1; m <= 12; m++) {
    const monthKey = `${year}-${String(m).padStart(2, '0')}`;
    const validatedRecord = validatedMonths?.[monthKey];

    if (validatedRecord && validatedRecord.payrollSnapshot) {
      const snap = validatedRecord.payrollSnapshot;
      result.push({
        month: m,
        monthName: monthNames[m - 1],
        fullMonthName: fullMonthNames[m - 1],
        year,
        netSalary: snap.liquidoPercibir,
        grossSalary: snap.totalDevengado,
        deductions: snap.totalDeducido,
        hasExtraPay: (snap.pagaExtraIntegraMes || 0) > 0,
        extraPayName: snap.pagaExtraIntegraNombre,
        isProjected: false,
        workedDays: snap.workedDays,
        totalHours: snap.totalWorkedHours,
        ordinaryConvenioHours: snap.ordinaryConvenioHours,
        isValidated: true,
        jornadaPct: validatedRecord.jornadaPct,
        irpfPercentage: validatedRecord.irpfPercentage,
      });
      continue;
    }

    const monthPrefix = `${year}-${String(m).padStart(2, '0')}-`;
    const cutoffRangeM = getExtrasDateRange(
      year,
      m,
      profile.extrasCutoffMode || 'direxis_25_24',
      profile.customCutoffStartDay || 25
    );
    const hasLoggedShifts = assignments.some((a) => {
      const d = normalizeAssignmentDateStr(a.date);
      return (
        (d.startsWith(monthPrefix) ||
          (d >= cutoffRangeM.startDateStr && d <= cutoffRangeM.endDateStr)) &&
        ((a.shiftCode && a.shiftCode.trim() !== '' && a.shiftCode.trim().toUpperCase() !== 'D') ||
          Boolean(a.shiftId && a.shiftId !== 'D') ||
          Boolean(a.extras && a.extras.length > 0) ||
          Boolean(a.lateFinishMinutes && a.lateFinishMinutes > 0) ||
          Boolean(a.isHoliday))
      );
    });

    const ovM = annualYearOverride?.monthOverrides?.[m - 1];
    const monthJornadaPct =
      ovM?.jornadaPctManual !== undefined && Number.isFinite(ovM.jornadaPctManual)
        ? Math.min(100, Math.max(1, ovM.jornadaPctManual))
        : currentJornadaPct;
    const profileForMonth: WorkerProfile =
      Math.abs(monthJornadaPct - currentJornadaPct) > 0.01
        ? {
            ...profile,
            partTimePercentage: monthJornadaPct,
            contractType:
              monthJornadaPct < 100
                ? 'tiempo_parcial'
                : profile.contractType === 'tiempo_parcial'
                  ? 'indefinido'
                  : profile.contractType,
          }
        : profile;

    let payroll: PayrollBreakdown;
    let isProjected = false;

    if (hasLoggedShifts) {
      payroll = calculateMonthlyPayroll(
        assignments,
        shiftsMap,
        yearRate,
        profileForMonth,
        year,
        m,
        validatedMonths,
        annualYearOverride
      );
    } else {
      isProjected = true;
      // Generate standard representative schedule covering both the cutoff range and natural month (Mon-Fri 6V.L01)
      const daysInM = new Date(year, m, 0).getDate();
      const monthDates = getDateRangeStrings(
        `${year}-${String(m).padStart(2, '0')}-01`,
        `${year}-${String(m).padStart(2, '0')}-${String(daysInM).padStart(2, '0')}`
      );
      const cutoffDates = getDateRangeStrings(cutoffRangeM.startDateStr, cutoffRangeM.endDateStr);
      const allSyntheticDates = Array.from(new Set([...cutoffDates, ...monthDates])).sort();

      const syntheticAssignments: DayAssignment[] = allSyntheticDates.map((dStr) => {
        const [sy, sm, sd] = dStr.split('-').map(Number);
        const dayOfWeek = new Date(sy, sm - 1, sd).getDay(); // 0 is Sunday, 6 is Saturday
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        return {
          date: dStr,
          shiftCode: isWeekend ? 'D' : '6V.L01',
          isRest: isWeekend,
          isSunday: dayOfWeek === 0,
          extras: [],
        };
      });
      payroll = calculateMonthlyPayroll(
        syntheticAssignments,
        shiftsMap,
        yearRate,
        profileForMonth,
        year,
        m,
        validatedMonths,
        annualYearOverride
      );
    }

    result.push({
      month: m,
      monthName: monthNames[m - 1],
      fullMonthName: fullMonthNames[m - 1],
      year,
      netSalary: payroll.liquidoPercibir,
      grossSalary: payroll.totalDevengado,
      deductions: payroll.totalDeducido,
      hasExtraPay: (payroll.pagaExtraIntegraMes || 0) > 0,
      extraPayName: payroll.pagaExtraIntegraNombre,
      isProjected,
      workedDays: payroll.workedDays,
      totalHours: payroll.totalWorkedHours,
      ordinaryConvenioHours: payroll.ordinaryConvenioHours,
      isValidated: false,
      jornadaPct: monthJornadaPct,
      irpfPercentage: profile.irpfPercentage,
    });
  }

  return result;
}

/**
 * Reconciles legacy validated payroll snapshots whose prorated extra pays
 * were frozen prior to Method 1 using the snapshot's own frozen Salario Base daily rate.
 * Preserves the validated month's % jornada, % IRPF, shifts, and contract days.
 */
export function reconcileValidatedMonthRecordProrrata(
  record: ValidatedMonthRecord
): ValidatedMonthRecord {
  const snap = record?.payrollSnapshot;
  if (!snap || !Array.isArray(snap.lines)) return record;

  const baseLine = snap.lines.find((l) => l.id === 'salario-base');
  const salarioBaseDiario = baseLine?.unitPrice ?? snap.salarioBaseUnitPrice;
  if (!salarioBaseDiario || salarioBaseDiario <= 0) return record;

  const prorrataLines = snap.lines.filter(
    (l) => l.category === 'prorrata' && l.id.startsWith('paga-prorrateada-')
  );
  if (prorrataLines.length === 0) return record;

  const devengoDiarioExact = (30 * salarioBaseDiario) / 365;
  const expectedUnitPrice = Number(devengoDiarioExact.toFixed(2));

  let needsUpdate = Math.abs((snap.prorrataDailyRate ?? 0) - expectedUnitPrice) > 0.009;
  for (const line of prorrataLines) {
    const qty = line.quantity ?? snap.prorrataDays ?? snap.salarioBaseDays ?? snap.totalDays;
    const expectedAmount = Number((devengoDiarioExact * qty).toFixed(2));
    if (
      Math.abs(line.unitPrice - expectedUnitPrice) > 0.009 ||
      Math.abs(line.amount - expectedAmount) > 0.009
    ) {
      needsUpdate = true;
      break;
    }
  }

  if (!needsUpdate) return record;

  const updatedLines = snap.lines.map((line) => {
    if (line.category === 'prorrata' && line.id.startsWith('paga-prorrateada-')) {
      const qty = line.quantity ?? snap.prorrataDays ?? snap.salarioBaseDays ?? snap.totalDays;
      const expectedAmount = Number((devengoDiarioExact * qty).toFixed(2));
      return {
        ...line,
        unitPrice: expectedUnitPrice,
        amount: expectedAmount,
      };
    }
    return line;
  });

  const newProrrataTotal = Number(
    updatedLines
      .filter((l) => l.category === 'prorrata' && l.id.startsWith('paga-prorrateada-'))
      .reduce((acc, l) => acc + l.amount, 0)
      .toFixed(2)
  );
  const deltaProrrata = newProrrataTotal - (snap.prorrataPagasExtra || 0);
  const newTotalDevengado = Number(((snap.totalDevengado || 0) + deltaProrrata).toFixed(2));

  const isPartTime =
    (record.contractType ?? record.profileSnapshot?.contractType) === 'tiempo_parcial' ||
    snap.partTimeFactor < 1;
  const isTemporal =
    (record.contractType ?? record.profileSnapshot?.contractType) === 'temporal';
  const liquidatedDays = snap.liquidatedDays ?? snap.totalDays;
  const contractPeriodFactor = snap.totalDays > 0 ? liquidatedDays / snap.totalDays : 1;

  const prorrateoMode =
    record.prorrateoPagasExtra ||
    record.profileSnapshot?.prorrateoPagasExtra ||
    (prorrataLines.length === 1 ? 'una_paga' : 'tres_pagas');
  const prorrataQty = snap.prorrataDays ?? snap.salarioBaseDays ?? liquidatedDays;
  const extraProrrataCotizacion =
    prorrateoMode === 'tres_pagas'
      ? 0
      : prorrateoMode === 'una_paga'
        ? Number((devengoDiarioExact * prorrataQty * 2).toFixed(2))
        : Number((devengoDiarioExact * prorrataQty * 3).toFixed(2));

  const regularDevengadoCotizable =
    newTotalDevengado - (snap.pagaExtraIntegraMes || 0) - (snap.dietasExentas || 0);
  const baseCalculadaSS = regularDevengadoCotizable + extraProrrataCotizacion;
  const minBaseSS =
    1323.0 * (isPartTime ? Math.max(snap.partTimeFactor, 0.4) : 1.0) * contractPeriodFactor;
  const maxBaseSS = 4709.25 * contractPeriodFactor;
  const newBaseCotizacionSS = Number(
    Math.max(minBaseSS, Math.min(maxBaseSS, baseCalculadaSS)).toFixed(2)
  );

  const contingenciasComunes = parseFloat((newBaseCotizacionSS * 0.047).toFixed(2));
  const desempleo = parseFloat(
    (newBaseCotizacionSS * (isTemporal ? 0.016 : 0.0155)).toFixed(2)
  );
  const formacionProfesional = parseFloat((newBaseCotizacionSS * 0.001).toFixed(2));
  const mei = parseFloat((newBaseCotizacionSS * 0.0015).toFixed(2));
  const totalSeguridadSocial = parseFloat(
    (contingenciasComunes + desempleo + formacionProfesional + mei).toFixed(2)
  );

  const baseIrpf = Math.max(0, newTotalDevengado - (snap.dietasExentas || 0));
  const retencionIrpf = snap.retencionIrpf ?? record.irpfPercentage ?? 0;
  const retencionIrpfImporte = parseFloat(((baseIrpf * retencionIrpf) / 100).toFixed(2));
  const totalDeducido = parseFloat(
    (
      totalSeguridadSocial +
      retencionIrpfImporte +
      (snap.cuotaSindical || 0) +
      (snap.anticipos || 0) +
      (snap.regularizacionDescuento || 0)
    ).toFixed(2)
  );
  const liquidoPercibir = parseFloat((newTotalDevengado - totalDeducido).toFixed(2));

  const ssEmpresaCC = parseFloat((newBaseCotizacionSS * 0.236).toFixed(2));
  const ssEmpresaDesempleo = parseFloat(
    (newBaseCotizacionSS * (isTemporal ? 0.067 : 0.055)).toFixed(2)
  );
  const ssEmpresaFP = parseFloat((newBaseCotizacionSS * 0.006).toFixed(2));
  const ssEmpresaFogasa = parseFloat((newBaseCotizacionSS * 0.002).toFixed(2));
  const ssEmpresaMEI = parseFloat((newBaseCotizacionSS * 0.006).toFixed(2));
  const totalCosteEmpresa = parseFloat(
    (
      newTotalDevengado +
      ssEmpresaCC +
      ssEmpresaDesempleo +
      ssEmpresaFP +
      ssEmpresaFogasa +
      ssEmpresaMEI
    ).toFixed(2)
  );

  return {
    ...record,
    payrollSnapshot: {
      ...snap,
      lines: updatedLines,
      prorrataDailyRate: expectedUnitPrice,
      prorrataPagasExtra: newProrrataTotal,
      totalDevengado: newTotalDevengado,
      baseCotizacionSS: newBaseCotizacionSS,
      contingenciasComunes,
      desempleo,
      formacionProfesional,
      mei,
      totalSeguridadSocial,
      retencionIrpfImporte,
      totalDeducido,
      liquidoPercibir,
      ssEmpresaCC,
      ssEmpresaDesempleo,
      ssEmpresaFP,
      ssEmpresaFogasa,
      ssEmpresaMEI,
      totalCosteEmpresa,
    },
  };
}

export interface ReconcileValidatedContext {
  assignments?: DayAssignment[];
  shifts?: ShiftDefinition[];
  convenio?: ConvenioInfo;
  profile?: WorkerProfile;
  annualCalendarData?: Record<number, AnnualYearOverrideData>;
  refreshFromContext?: boolean;
}

export function reconcileValidatedMonthsMap(
  map: ValidatedMonthsMap,
  context?: ReconcileValidatedContext
): ValidatedMonthsMap {
  const step1: ValidatedMonthsMap = {};
  for (const [k, rec] of Object.entries(map || {})) {
    step1[k] = reconcileValidatedMonthRecordProrrata(rec);
  }

  const entries = Object.entries(step1);
  if (entries.length === 0) return step1;

  // Group records by year so each year's 12-month schedule & running bolsa are reconciled cleanly
  const years = Array.from(new Set(entries.map(([, r]) => r.year))).sort((a, b) => a - b);
  const assignmentsByDate = new Map<string, DayAssignment>();
  if (context?.assignments) {
    for (const a of context.assignments) {
      const k = normalizeAssignmentDateStr(a.date);
      if (k) assignmentsByDate.set(k, { ...a, date: k });
    }
  }

  const roundHours = (v: number): number => {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };

  const reconciled: ValidatedMonthsMap = { ...step1 };

  for (const yr of years) {
    const yearOverride = context?.annualCalendarData?.[yr];
    const overrideAnnualHours = yearOverride?.paramOverrides?.horasAnuales100;
    const sampleRec = entries.find(([, r]) => r.year === yr)?.[1];
    const yearRateFromContext = context?.convenio
      ? getEffectiveYearRate(context.convenio, yr)
      : undefined;
    const baseAnnualHours =
      overrideAnnualHours && overrideAnnualHours > 0
        ? overrideAnnualHours
        : sampleRec?.payrollSnapshot?.convenioAnnualHoursBase &&
            sampleRec.payrollSnapshot.convenioAnnualHoursBase > 0
          ? sampleRec.payrollSnapshot.convenioAnnualHoursBase
          : yearRateFromContext?.horasJornadaAnual && yearRateFromContext.horasJornadaAnual > 0
            ? yearRateFromContext.horasJornadaAnual
            : 1776;
    const vacReglamentariasTarget =
      yearOverride?.paramOverrides?.vacReglamentarias !== undefined
        ? Math.max(0, Math.round(yearOverride.paramOverrides.vacReglamentarias))
        : ANNUAL_VACATION_DAYS_CONVENIO;
    const repartoBolsaMode = yearOverride?.paramOverrides?.repartoBolsa || 'lineal';

    const profilePct =
      context?.profile?.contractType === 'tiempo_parcial'
        ? Math.min(100, Math.max(1, context.profile.partTimePercentage ?? 50))
        : 100;
    const defaultFactor =
      context?.profile !== undefined
        ? profilePct / 100
        : (sampleRec?.jornadaPct ?? 100) / 100;

    const scheduleInputs: AnnualScheduleMonthInput[] = [];
    for (let mIdx = 1; mIdx <= 12; mIdx++) {
      const mKey = `${yr}-${String(mIdx).padStart(2, '0')}`;
      const vRec = reconciled[mKey];
      const daysInM = new Date(yr, mIdx, 0).getDate();
      const ovM = yearOverride?.monthOverrides?.[mIdx - 1];
      const factorM = vRec
        ? Math.min(100, Math.max(1, vRec.jornadaPct)) / 100
        : ovM?.jornadaPctManual !== undefined && Number.isFinite(ovM.jornadaPctManual)
          ? Math.min(100, Math.max(1, ovM.jornadaPctManual)) / 100
          : defaultFactor;

      let vacM = 0;
      let sickM = 0;
      if (vRec && vRec.payrollSnapshot) {
        vacM = vRec.payrollSnapshot.vacationDays;
        sickM = vRec.payrollSnapshot.sickDays;
        if (ovM?.vacNat !== undefined) {
          vacM = Math.max(0, Math.min(daysInM, Math.round(ovM.vacNat)));
        }
        if (ovM?.bajaNat !== undefined) {
          sickM = Math.max(0, Math.min(daysInM - vacM, Math.round(ovM.bajaNat)));
        }
      } else {
        const mPrefix = `${mKey}-`;
        for (let d = 1; d <= daysInM; d++) {
          const dStr = `${mPrefix}${String(d).padStart(2, '0')}`;
          const asg = assignmentsByDate.get(dStr);
          if (!asg) continue;
          const uc = asg.shiftCode?.trim().toUpperCase();
          if (asg.isVacation || uc === 'V' || asg.shiftId === 'V') vacM++;
          else if (asg.isSickLeave || uc === 'B' || asg.shiftId === 'B') sickM++;
        }
        if (ovM?.vacNat !== undefined) {
          vacM = Math.max(0, Math.min(daysInM, Math.round(ovM.vacNat)));
        }
        if (ovM?.bajaNat !== undefined) {
          sickM = Math.max(0, Math.min(daysInM - vacM, Math.round(ovM.bajaNat)));
        }
      }
      scheduleInputs.push({
        month: mIdx,
        daysInMonth: daysInM,
        vacDays: vacM,
        sickDays: sickM,
        partTimeFactor: factorM,
        cuotaManual: ovM?.cuotaFijaManual,
      });
    }

    const annualSchedule = computeAnnualHoursSchedule(
      yr,
      baseAnnualHours,
      scheduleInputs,
      vacReglamentariasTarget
    );

    const shiftsMapForCalc = new Map<string, ShiftDefinition>();
    if (context?.shifts) {
      context.shifts.forEach((s) => shiftsMapForCalc.set(s.code, s));
    }

    let runningBolsa = 0;
    let runningDeficit = 0;

    for (let mIdx = 1; mIdx <= 12; mIdx++) {
      const mKey = `${yr}-${String(mIdx).padStart(2, '0')}`;
      const rec = reconciled[mKey];
      const schedM = annualSchedule.months[mIdx - 1];
      const ovM = yearOverride?.monthOverrides?.[mIdx - 1];
      const isManualHours =
        typeof ovM?.horasReales === 'number' && Number.isFinite(ovM.horasReales);

      const expectedTarget = roundHours(schedM.horasTeoricas);
      const sickCredit = schedM.sickCredit;
      const isManualCuota =
        typeof ovM?.cuotaFijaManual === 'number' && Number.isFinite(ovM.cuotaFijaManual);
      const useCuotaFijaBolsa = repartoBolsaMode !== 'equilibrado' || isManualCuota;
      const expectedCuotaForBolsa = !useCuotaFijaBolsa
        ? roundHours(schedM.horasTeoricas + sickCredit)
        : schedM.cuotaForBolsa;
      const expectedCuotaFijaMensual = roundHours(expectedCuotaForBolsa);

      if (!rec || !rec.payrollSnapshot) {
        // Unvalidated month before a later validated month: only advance running bolsa if it has diary records
        let hasActivity = isManualHours;
        let mOrd = isManualHours ? Math.max(0, ovM!.horasReales as number) : 0;
        if (!hasActivity && assignmentsByDate.size > 0) {
          const cutoffModeCtx = context?.profile?.extrasCutoffMode || 'direxis_25_24';
          const customStartCtx = context?.profile?.customCutoffStartDay || 25;
          const unvalCutoff = getExtrasDateRange(yr, mIdx, cutoffModeCtx, customStartCtx);
          const unvalRate =
            yearRateFromContext || rec?.yearRateSnapshot || ({ horaOrdinaria: 13.62 } as ConvenioYearRate);
          const unvalBreakdown = computePeriodHoursBreakdownFromMap(
            assignmentsByDate,
            shiftsMapForCalc,
            unvalRate,
            unvalCutoff.startDateStr,
            unvalCutoff.endDateStr
          );
          if (unvalBreakdown.hasAnyActivity) hasActivity = true;
          mOrd = unvalBreakdown.ordinaryHours;
        }
        if (!hasActivity) continue;

        const unvalBolsaCalc = computeMonthlyBolsaAndExcess({
          ordinaryHours: mOrd,
          theoreticalActiveTarget: expectedTarget,
          sickCredit,
          cuotaForBolsa: expectedCuotaForBolsa,
          vacDays: schedM.vacDays,
          isFinalVacationMonth: Boolean(
            annualSchedule.hasAllStatutoryVacations && mIdx === annualSchedule.lastVacMonth
          ),
          useCuotaBolsa: useCuotaFijaBolsa,
          prevBolsa: runningBolsa,
          prevDeficit: runningDeficit,
        });
        runningDeficit = unvalBolsaCalc.deficitPendienteAlCierre;
        runningBolsa = unvalBolsaCalc.bolsaHorasAcumulada;
        continue;
      }

      const snap = rec.payrollSnapshot;
      const daysInM = snap.totalDays || new Date(yr, mIdx, 0).getDate();

      // Reconstruir horas limpias (sin festivas ni F/T en ordinarias y sin doble cómputo de "Festivas (horas)")
      // cuando disponemos de las asignaciones del mes validado (snapshot propio o contexto).
      let ordHours = roundHours(snap.ordinaryConvenioHours || 0);
      let dailyOver9 = snap.horasExcesoDiario9h || 0;
      let expectedFestivasHours = roundHours(snap.horasFestivas || 0);
      let expectedFTHours = roundHours(snap.horasFT || 0);
      const oldMonthlyExcess = snap.horasExcesoMensual || 0;
      const oldDailyOver9 = snap.horasExcesoDiario9h || 0;
      const oldTotalCompl = snap.horasComplementarias || 0;
      let explicitManualCompl = Math.max(
        0,
        roundHours(oldTotalCompl - oldMonthlyExcess - oldDailyOver9)
      );
      let expectedNatHours = rec.horasRealizadasMesNatural;

      const recCutoffMode =
        rec.extrasCutoffMode ||
        snap.extrasCutoffMode ||
        rec.profileSnapshot?.extrasCutoffMode ||
        context?.profile?.extrasCutoffMode ||
        'direxis_25_24';
      const recCustomStart =
        rec.profileSnapshot?.customCutoffStartDay || context?.profile?.customCutoffStartDay || 25;
      const recCutoffRange = getExtrasDateRange(yr, mIdx, recCutoffMode, recCustomStart);
      const addedCarryoverAssignments: DayAssignment[] = [];

      const hasSnapAssignments = Boolean(rec.assignmentsSnapshot && rec.assignmentsSnapshot.length > 0);
      const hasContextAssignments = Boolean(context?.assignments && context.assignments.length > 0);
      let expectedPrevCutoffWorkedDays = snap.prevMonthCutoffWorkedDays ?? 0;
      let expectedCurrCutoffWorkedDays = snap.currentMonthCutoffWorkedDays ?? 0;
      const monthStartStr = `${mKey}-01`;
      let rebuiltCarryoverSnapshot = false;

      // Modo explícito "Actualizar": recalcular íntegramente el mes validado desde asignaciones y turnos vigentes
      // preservando su % jornada, % IRPF y tarifa anual congelados al validar.
      if (context?.refreshFromContext) {
        const freshShiftsList: ShiftDefinition[] =
          context.shifts && context.shifts.length > 0
            ? JSON.parse(JSON.stringify(context.shifts))
            : rec.shiftsSnapshot
              ? JSON.parse(JSON.stringify(rec.shiftsSnapshot))
              : [];
        const freshShiftsMap = new Map<string, ShiftDefinition>();
        if (rec.shiftsSnapshot && rec.shiftsSnapshot.length > 0) {
          rec.shiftsSnapshot.forEach((s) => freshShiftsMap.set(s.code, s));
        }
        freshShiftsList.forEach((s) => freshShiftsMap.set(s.code, s));

        const freshProfileBase: WorkerProfile = rec.profileSnapshot
          ? JSON.parse(JSON.stringify(rec.profileSnapshot))
          : {
              ...(context.profile || ({} as WorkerProfile)),
              partTimePercentage: rec.jornadaPct,
              irpfPercentage: rec.irpfPercentage,
              contractType:
                rec.contractType ?? (rec.jornadaPct < 100 ? 'tiempo_parcial' : 'indefinido'),
              salaryBaseRateMode:
                rec.salaryBaseRateMode ?? context.profile?.salaryBaseRateMode ?? 'convenio_53_18',
              prorrateoPagasExtra:
                rec.prorrateoPagasExtra ?? context.profile?.prorrateoPagasExtra ?? 'tres_pagas',
              extrasCutoffMode:
                rec.extrasCutoffMode ?? context.profile?.extrasCutoffMode ?? 'direxis_25_24',
            };
        const recRate =
          rec.yearRateSnapshot || yearRateFromContext || ({ horaOrdinaria: 13.62 } as ConvenioYearRate);

        const mEndStr = `${mKey}-${String(daysInM).padStart(2, '0')}`;
        const snapWindowStart =
          recCutoffRange.startDateStr < monthStartStr ? recCutoffRange.startDateStr : monthStartStr;
        const snapWindowEnd = recCutoffRange.endDateStr > mEndStr ? recCutoffRange.endDateStr : mEndStr;

        const mergedWindowMap = new Map<string, DayAssignment>();
        if (rec.assignmentsSnapshot && rec.assignmentsSnapshot.length > 0) {
          for (const sa of rec.assignmentsSnapshot) {
            const ak = normalizeAssignmentDateStr(sa.date);
            if (!ak || ak < snapWindowStart || ak > snapWindowEnd) continue;
            const isCarryDate = ak < monthStartStr;
            const carryMonthValidated = isCarryDate ? Boolean(reconciled[ak.slice(0, 7)]) : false;
            if (!isCarryDate || carryMonthValidated) {
              mergedWindowMap.set(ak, JSON.parse(JSON.stringify({ ...sa, date: ak })));
            }
          }
        }
        if (context.assignments && context.assignments.length > 0) {
          for (const la of context.assignments) {
            const ak = normalizeAssignmentDateStr(la.date);
            if (!ak || ak < snapWindowStart || ak > snapWindowEnd) continue;
            mergedWindowMap.set(ak, JSON.parse(JSON.stringify({ ...la, date: ak })));
          }
        }

        const freshAssignmentsSnapshot: DayAssignment[] = Array.from(mergedWindowMap.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((cloned) => {
            const uc = (cloned.shiftCode || '').trim().toUpperCase();
            const isSpecial =
              cloned.isRest ||
              cloned.isVacation ||
              cloned.isSickLeave ||
              uc === 'D' ||
              uc === 'V' ||
              uc === 'B';
            if (!isSpecial && (cloned.shiftCode || cloned.shiftId)) {
              const matchedShift = resolveShiftDefinition({ ...cloned, shiftSnapshot: undefined }, freshShiftsMap);
              if (matchedShift) {
                cloned.shiftSnapshot = JSON.parse(JSON.stringify(matchedShift));
              }
            } else if (isSpecial) {
              cloned.shiftSnapshot = undefined;
            }
            return cloned;
          });

        // Para el cálculo de calculateMonthlyPayroll necesitamos el mapa completo de asignaciones
        // asegurando que las asignaciones frescas de la ventana prevalezcan.
        const fullAsgMap = new Map<string, DayAssignment>(assignmentsByDate);
        for (const fa of freshAssignmentsSnapshot) {
          fullAsgMap.set(fa.date, fa);
        }
        const validatedForTargetCalc: ValidatedMonthsMap = { ...reconciled };
        delete validatedForTargetCalc[mKey];
        const frozenRegList =
          rec.payrollRegularizationsSnapshot ?? rec.payrollSnapshot?.payrollAdjustments;
        const baseOverrideForRecalc: AnnualYearOverrideData | undefined =
          yearOverride?.monthOverrides?.[mIdx - 1]?.jornadaPctManual !== undefined
            ? {
                ...yearOverride,
                monthOverrides: {
                  ...yearOverride.monthOverrides,
                  [mIdx - 1]: {
                    ...yearOverride.monthOverrides[mIdx - 1],
                    jornadaPctManual: undefined,
                  },
                },
              }
            : yearOverride;
        const yearOverrideForRecalc: AnnualYearOverrideData | undefined =
          frozenRegList && frozenRegList.length > 0
            ? {
                ...(baseOverrideForRecalc || {}),
                payrollRegularizations: {
                  ...(baseOverrideForRecalc?.payrollRegularizations || {}),
                  [mIdx - 1]: frozenRegList,
                },
              }
            : baseOverrideForRecalc;
        const freshPayroll = calculateMonthlyPayroll(
          Array.from(fullAsgMap.values()),
          freshShiftsMap,
          recRate,
          freshProfileBase,
          yr,
          mIdx,
          validatedForTargetCalc,
          yearOverrideForRecalc
        );

        let filledDaysCount = 0;
        for (let d = 1; d <= daysInM; d++) {
          const dStr = `${mKey}-${String(d).padStart(2, '0')}`;
          if (hasAnyAssignmentRecord(fullAsgMap.get(dStr))) {
            filledDaysCount += 1;
          }
        }

        const freshNatHours =
          isManualHours
            ? Math.max(0, ovM!.horasReales as number)
            : freshPayroll.ordinaryConvenioHours;

        reconciled[mKey] = {
          ...rec,
          filledDaysCount,
          daysInMonth: daysInM,
          horasRealizadasMesNatural: freshNatHours,
          horasTeoricasMes: freshPayroll.convenioMonthlyHoursTarget,
          saldoMesHoras: freshPayroll.bolsaHorasMes ?? 0,
          bolsaAcumuladaAlCierre: freshPayroll.bolsaHorasAcumulada ?? 0,
          payrollSnapshot: freshPayroll,
          shiftsSnapshot: freshShiftsList.length > 0 ? freshShiftsList : rec.shiftsSnapshot,
          assignmentsSnapshot: freshAssignmentsSnapshot,
        };

        runningDeficit = freshPayroll.deficitPendienteAlCierre ?? runningDeficit;
        runningBolsa = freshPayroll.bolsaHorasAcumulada ?? runningBolsa;
        continue;
      }

      let expectedTotalWorkedFromCalc: number | undefined;
      if (hasSnapAssignments || hasContextAssignments) {
        const recAsgMap = new Map<string, DayAssignment>();
        if (hasSnapAssignments && rec.assignmentsSnapshot) {
          for (const a of rec.assignmentsSnapshot) {
            const ak = normalizeAssignmentDateStr(a.date);
            if (ak) recAsgMap.set(ak, { ...a, date: ak });
          }
          // Recuperar o actualizar días de arrastre del ciclo (ej. 25–31 dic) cuando faltan, cambian o se limpian en un mes previo no validado
          if (hasContextAssignments && recCutoffRange.startDateStr < monthStartStr) {
            const liveCarryMap = new Map<string, DayAssignment>();
            for (const a of context!.assignments!) {
              const ak = normalizeAssignmentDateStr(a.date);
              if (ak && ak >= recCutoffRange.startDateStr && ak < monthStartStr) {
                liveCarryMap.set(ak, { ...a, date: ak });
              }
            }
            liveCarryMap.forEach((enriched, ak) => {
              const existingSnap = recAsgMap.get(ak);
              const prevCarryMonthKey = ak.slice(0, 7);
              const isPrevCarryValidated = Boolean(reconciled[prevCarryMonthKey]);
              const shouldBackfill =
                (!existingSnap && hasAnyAssignmentRecord(enriched)) ||
                (existingSnap && !hasAnyAssignmentRecord(existingSnap) && hasAnyAssignmentRecord(enriched)) ||
                (!isPrevCarryValidated && JSON.stringify(existingSnap) !== JSON.stringify(enriched));
              if (shouldBackfill) {
                recAsgMap.set(ak, enriched);
                addedCarryoverAssignments.push(enriched);
                rebuiltCarryoverSnapshot = true;
              }
            });
            for (const ak of Array.from(recAsgMap.keys())) {
              if (ak >= recCutoffRange.startDateStr && ak < monthStartStr) {
                const prevCarryMonthKey = ak.slice(0, 7);
                const isPrevCarryValidated = Boolean(reconciled[prevCarryMonthKey]);
                if (!isPrevCarryValidated && !liveCarryMap.has(ak)) {
                  recAsgMap.delete(ak);
                  rebuiltCarryoverSnapshot = true;
                }
              }
            }
          }
        } else if (hasContextAssignments && context?.assignments) {
          for (const a of context.assignments) {
            const ak = normalizeAssignmentDateStr(a.date);
            if (ak) recAsgMap.set(ak, { ...a, date: ak });
          }
        }
        const recShiftsMap = new Map<string, ShiftDefinition>(shiftsMapForCalc);
        if (rec.shiftsSnapshot && rec.shiftsSnapshot.length > 0) {
          rec.shiftsSnapshot.forEach((s) => recShiftsMap.set(s.code, s));
        }
        const recRate =
          rec.yearRateSnapshot || yearRateFromContext || ({ horaOrdinaria: 13.62 } as ConvenioYearRate);
        const cutoffClean = computePeriodHoursBreakdownFromMap(
          recAsgMap,
          recShiftsMap,
          recRate,
          recCutoffRange.startDateStr,
          recCutoffRange.endDateStr,
          monthStartStr
        );
        if (
          cutoffClean.workedDayCount > 0 ||
          cutoffClean.festivasHours > 0 ||
          cutoffClean.ftHours > 0 ||
          cutoffClean.explicitComplementariasHours > 0
        ) {
          ordHours = cutoffClean.ordinaryHours;
          dailyOver9 = cutoffClean.dailyOver9Hours;
          expectedFestivasHours = cutoffClean.festivasHours;
          expectedFTHours = cutoffClean.ftHours;
          explicitManualCompl = cutoffClean.explicitComplementariasHours;
          expectedNatHours = cutoffClean.ordinaryHours;
          expectedTotalWorkedFromCalc = cutoffClean.totalWorkedHours;
          expectedPrevCutoffWorkedDays = cutoffClean.prevWorkedDayCount;
          expectedCurrCutoffWorkedDays = cutoffClean.currentWorkedDayCount;
        } else {
          const natStart = `${mKey}-01`;
          const natEnd = `${mKey}-${String(daysInM).padStart(2, '0')}`;
          const natClean = computePeriodHoursBreakdownFromMap(
            recAsgMap,
            recShiftsMap,
            recRate,
            natStart,
            natEnd,
            monthStartStr
          );
          if (
            natClean.workedDayCount > 0 ||
            natClean.festivasHours > 0 ||
            natClean.ftHours > 0 ||
            natClean.explicitComplementariasHours > 0
          ) {
            expectedNatHours = natClean.ordinaryHours;
          }
        }
        if (rebuiltCarryoverSnapshot && rec.assignmentsSnapshot) {
          addedCarryoverAssignments.splice(
            0,
            addedCarryoverAssignments.length,
            ...Array.from(recAsgMap.values()).sort((a, b) =>
              (normalizeAssignmentDateStr(a.date) || '').localeCompare(
                normalizeAssignmentDateStr(b.date) || ''
              )
            )
          );
        }
      }

      const valBolsaCalc = computeMonthlyBolsaAndExcess({
        ordinaryHours: ordHours,
        theoreticalActiveTarget: expectedTarget,
        sickCredit,
        cuotaForBolsa: expectedCuotaForBolsa,
        vacDays: schedM.vacDays,
        isFinalVacationMonth: Boolean(
          annualSchedule.hasAllStatutoryVacations && mIdx === annualSchedule.lastVacMonth
        ),
        useCuotaBolsa: useCuotaFijaBolsa,
        prevBolsa: runningBolsa,
        prevDeficit: runningDeficit,
      });

      const rawMonthlyDiff = valBolsaCalc.rawMonthlyDiff;
      const carriedDeficitApplied = valBolsaCalc.carriedDeficitAppliedHours;
      const expectedMonthlyExcess = valBolsaCalc.monthlyExcessOverTheoretical;
      const expectedBolsaLiquidadaVac = valBolsaCalc.bolsaLiquidadaVacacionesMes;
      const expectedDeficitCierre = valBolsaCalc.deficitPendienteAlCierre;
      const expectedUmbralEffective = valBolsaCalc.umbralComplementariasMes;

      const expectedBolsaReserva =
        repartoBolsaMode === 'equilibrado' ? 0 : roundHours(schedM.bolsaAporte);
      const expectedBolsaDescVac =
        repartoBolsaMode === 'equilibrado' ? 0 : roundHours(schedM.vacBolsaSpend);
      const expectedBolsaMes = valBolsaCalc.bolsaHorasMes;
      const expectedBolsaSaldoAnterior = roundHours(runningBolsa);
      const expectedBolsaAcumulada = valBolsaCalc.bolsaHorasAcumulada;

      const expectedTotalCompl = roundHours(
        expectedMonthlyExcess + dailyOver9 + explicitManualCompl
      );
      const newTotalWorkedHours =
        expectedTotalWorkedFromCalc ??
        roundHours(
          ordHours +
            dailyOver9 +
            expectedFestivasHours +
            expectedFTHours +
            explicitManualCompl
        );

      const complLineExisting = Array.isArray(snap.lines)
        ? snap.lines.find((l) => l.id === 'horas-complementarias')
        : undefined;
      const festLineExisting = Array.isArray(snap.lines)
        ? snap.lines.find((l) => l.id === 'festivas')
        : undefined;
      const ftLineExisting = Array.isArray(snap.lines)
        ? snap.lines.find((l) => l.id === 'horas-ft')
        : undefined;
      const horaOrdUnitRate =
        complLineExisting?.unitPrice ??
        festLineExisting?.unitPrice ??
        ftLineExisting?.unitPrice ??
        rec.yearRateSnapshot?.horaOrdinaria ??
        yearRateFromContext?.horaOrdinaria ??
        13.62;
      const expectedImporteHorasExtra = roundCurrency(expectedTotalCompl * horaOrdUnitRate);
      const expectedImporteFestivas = roundCurrency(expectedFestivasHours * horaOrdUnitRate);
      const expectedImporteFT = roundCurrency(expectedFTHours * horaOrdUnitRate);

      const needsScheduleUpdate =
        rebuiltCarryoverSnapshot ||
        (snap.prevMonthCutoffWorkedDays ?? 0) !== expectedPrevCutoffWorkedDays ||
        (snap.currentMonthCutoffWorkedDays ?? 0) !== expectedCurrCutoffWorkedDays ||
        Math.abs((snap.totalWorkedHours || 0) - newTotalWorkedHours) > 0.009 ||
        Math.abs((snap.ordinaryConvenioHours || 0) - ordHours) > 0.009 ||
        Math.abs((snap.horasExcesoDiario9h || 0) - dailyOver9) > 0.009 ||
        Math.abs((snap.horasFestivas || 0) - expectedFestivasHours) > 0.009 ||
        Math.abs((snap.horasFT || 0) - expectedFTHours) > 0.009 ||
        Math.abs((rec.horasRealizadasMesNatural || 0) - expectedNatHours) > 0.009 ||
        Math.abs((snap.convenioAnnualHoursTarget || 0) - annualSchedule.annualHoursTarget) > 0.01 ||
        Math.abs((snap.convenioMonthlyHoursTarget || 0) - expectedTarget) > 0.009 ||
        Math.abs((snap.cuotaFijaMensualContrato ?? -1) - expectedCuotaFijaMensual) > 0.009 ||
        Math.abs(oldMonthlyExcess - expectedMonthlyExcess) > 0.009 ||
        Math.abs((snap.horasComplementarias || 0) - expectedTotalCompl) > 0.009 ||
        Math.abs((snap.importeHorasExtra || 0) - expectedImporteHorasExtra) > 0.009 ||
        Math.abs((snap.umbralComplementariasMes ?? -1) - expectedUmbralEffective) > 0.009 ||
        Math.abs((snap.bolsaLiquidadaVacacionesMes ?? 0) - expectedBolsaLiquidadaVac) > 0.009 ||
        Math.abs((snap.bolsaSaldoAnterior ?? 0) - expectedBolsaSaldoAnterior) > 0.009 ||
        Math.abs((snap.bolsaHorasMes ?? Number.NaN) - expectedBolsaMes) > 0.009 ||
        Math.abs((snap.bolsaHorasAcumulada ?? Number.NaN) - expectedBolsaAcumulada) > 0.009 ||
        Math.abs((rec.horasTeoricasMes || 0) - expectedTarget) > 0.009 ||
        Math.abs((rec.saldoMesHoras ?? Number.NaN) - expectedBolsaMes) > 0.009 ||
        Math.abs((rec.bolsaAcumuladaAlCierre ?? Number.NaN) - expectedBolsaAcumulada) > 0.009;

      if (needsScheduleUpdate) {
        const deltaImporteExtra = roundCurrency(
          expectedImporteHorasExtra - (snap.importeHorasExtra || 0)
        );
        const deltaImporteFestivas = roundCurrency(
          expectedImporteFestivas - (snap.horasFestivasAmount || 0)
        );
        const deltaImporteFT = roundCurrency(
          expectedImporteFT - (snap.horasFTAmount || 0)
        );
        const newTotalDevengado = roundCurrency(
          (snap.totalDevengado || 0) + deltaImporteExtra + deltaImporteFestivas + deltaImporteFT
        );

        let updatedLines = Array.isArray(snap.lines) ? [...snap.lines] : [];
        const upsertOrRemoveLine = (
          lineId: string,
          defaultName: string,
          qty: number,
          amount: number
        ) => {
          const idxL = updatedLines.findIndex((l) => l.id === lineId);
          if (qty > 0 && amount > 0) {
            const existingL = idxL >= 0 ? updatedLines[idxL] : undefined;
            const nextL: PayrollLineItem = {
              id: lineId,
              name: existingL?.name || defaultName,
              quantity: qty,
              quantityLabel: `${qty.toFixed(2).replace('.', ',')}`,
              unit: 'horas',
              unitPrice: horaOrdUnitRate,
              amount,
              category: 'horas',
              isOfficial: true,
            };
            if (idxL >= 0) updatedLines[idxL] = nextL;
            else updatedLines.push(nextL);
          } else if (idxL >= 0) {
            updatedLines = updatedLines.filter((l) => l.id !== lineId);
          }
        };

        upsertOrRemoveLine(
          'horas-complementarias',
          'Hores Complementarias',
          expectedTotalCompl,
          expectedImporteHorasExtra
        );
        upsertOrRemoveLine('festivas', 'Festivas', expectedFestivasHours, expectedImporteFestivas);
        upsertOrRemoveLine(
          'horas-ft',
          'Horas F/T (Fiesta / Trabajo)',
          expectedFTHours,
          expectedImporteFT
        );

        const isPartTime =
          (rec.contractType ?? rec.profileSnapshot?.contractType) === 'tiempo_parcial' ||
          snap.partTimeFactor < 1;
        const isTemporal =
          (rec.contractType ?? rec.profileSnapshot?.contractType) === 'temporal';
        const liquidatedDays = snap.liquidatedDays ?? daysInM;
        const contractPeriodFactor = daysInM > 0 ? liquidatedDays / daysInM : 1;

        const baseLine = updatedLines.find((l) => l.id === 'salario-base');
        const salarioBaseDiario = baseLine?.unitPrice ?? snap.salarioBaseUnitPrice ?? 0;
        const devengoDiarioExact = (30 * salarioBaseDiario) / 365;
        const prorrateoMode =
          rec.prorrateoPagasExtra ||
          rec.profileSnapshot?.prorrateoPagasExtra ||
          'tres_pagas';
        const prorrataQty = snap.prorrataDays ?? snap.salarioBaseDays ?? liquidatedDays;
        const extraProrrataCotizacion =
          prorrateoMode === 'tres_pagas'
            ? 0
            : prorrateoMode === 'una_paga'
              ? Number((devengoDiarioExact * prorrataQty * 2).toFixed(2))
              : Number((devengoDiarioExact * prorrataQty * 3).toFixed(2));

        const regularDevengadoCotizable =
          newTotalDevengado - (snap.pagaExtraIntegraMes || 0) - (snap.dietasExentas || 0);
        const baseCalculadaSS = regularDevengadoCotizable + extraProrrataCotizacion;
        const minBaseSS =
          1323.0 * (isPartTime ? Math.max(snap.partTimeFactor, 0.4) : 1.0) * contractPeriodFactor;
        const maxBaseSS = 4709.25 * contractPeriodFactor;
        const newBaseCotizacionSS = Number(
          Math.max(minBaseSS, Math.min(maxBaseSS, baseCalculadaSS)).toFixed(2)
        );

        const contingenciasComunes = parseFloat((newBaseCotizacionSS * 0.047).toFixed(2));
        const desempleo = parseFloat(
          (newBaseCotizacionSS * (isTemporal ? 0.016 : 0.0155)).toFixed(2)
        );
        const formacionProfesional = parseFloat((newBaseCotizacionSS * 0.001).toFixed(2));
        const mei = parseFloat((newBaseCotizacionSS * 0.0015).toFixed(2));
        const totalSeguridadSocial = parseFloat(
          (contingenciasComunes + desempleo + formacionProfesional + mei).toFixed(2)
        );

        const baseIrpf = Math.max(0, newTotalDevengado - (snap.dietasExentas || 0));
        const retencionIrpf = snap.retencionIrpf ?? rec.irpfPercentage ?? 0;
        const retencionIrpfImporte = parseFloat(((baseIrpf * retencionIrpf) / 100).toFixed(2));
        const totalDeducido = parseFloat(
          (
            totalSeguridadSocial +
            retencionIrpfImporte +
            (snap.cuotaSindical || 0) +
            (snap.anticipos || 0)
          ).toFixed(2)
        );
        const liquidoPercibir = parseFloat((newTotalDevengado - totalDeducido).toFixed(2));

        const ssEmpresaCC = parseFloat((newBaseCotizacionSS * 0.236).toFixed(2));
        const ssEmpresaDesempleo = parseFloat(
          (newBaseCotizacionSS * (isTemporal ? 0.067 : 0.055)).toFixed(2)
        );
        const ssEmpresaFP = parseFloat((newBaseCotizacionSS * 0.006).toFixed(2));
        const ssEmpresaFogasa = parseFloat((newBaseCotizacionSS * 0.002).toFixed(2));
        const ssEmpresaMEI = parseFloat((newBaseCotizacionSS * 0.006).toFixed(2));
        const totalCosteEmpresa = parseFloat(
          (
            newTotalDevengado +
            ssEmpresaCC +
            ssEmpresaDesempleo +
            ssEmpresaFP +
            ssEmpresaFogasa +
            ssEmpresaMEI
          ).toFixed(2)
        );

        const enrichedAssignmentsSnapshot =
          rebuiltCarryoverSnapshot && addedCarryoverAssignments.length > 0
            ? addedCarryoverAssignments
            : rec.assignmentsSnapshot;

        reconciled[mKey] = {
          ...rec,
          ...(enrichedAssignmentsSnapshot ? { assignmentsSnapshot: enrichedAssignmentsSnapshot } : {}),
          horasRealizadasMesNatural: expectedNatHours,
          horasTeoricasMes: expectedTarget,
          saldoMesHoras: expectedBolsaMes,
          bolsaAcumuladaAlCierre: expectedBolsaAcumulada,
          payrollSnapshot: {
            ...snap,
            prevMonthCutoffWorkedDays: expectedPrevCutoffWorkedDays,
            currentMonthCutoffWorkedDays: expectedCurrCutoffWorkedDays,
            totalWorkedHours: newTotalWorkedHours,
            ordinaryConvenioHours: ordHours,
            convenioAnnualHoursBase: baseAnnualHours,
            convenioAnnualHoursTarget: annualSchedule.annualHoursTarget,
            convenioMonthlyHoursTarget: expectedTarget,
            lines: updatedLines,
            horasComplementarias: expectedTotalCompl,
            horasExcesoDiario9h: dailyOver9,
            horasExcesoMensual: expectedMonthlyExcess,
            horasFestivas: expectedFestivasHours,
            horasFestivasAmount: expectedImporteFestivas,
            horasFT: expectedFTHours,
            horasFTAmount: expectedImporteFT,
            horasExtra: expectedTotalCompl,
            importeHorasExtra: expectedImporteHorasExtra,
            totalDevengado: newTotalDevengado,
            baseCotizacionSS: newBaseCotizacionSS,
            contingenciasComunes,
            desempleo,
            formacionProfesional,
            mei,
            totalSeguridadSocial,
            retencionIrpfImporte,
            totalDeducido,
            liquidoPercibir,
            ssEmpresaCC,
            ssEmpresaDesempleo,
            ssEmpresaFP,
            ssEmpresaFogasa,
            ssEmpresaMEI,
            totalCosteEmpresa,
            carriedHoursBalance: expectedBolsaSaldoAnterior,
            carriedDeficitAppliedHours: carriedDeficitApplied,
            cuotaFijaMensualContrato: expectedCuotaFijaMensual,
            cuotaFijaEnteraAnual: schedM.cuotaFijaEntera,
            isPostVacacionesRegularizado: schedM.isPostVacacionesRegularizado,
            lastVacationMonthYear: annualSchedule.lastVacMonth ?? undefined,
            umbralComplementariasMes: expectedUmbralEffective,
            bolsaSaldoAnterior: expectedBolsaSaldoAnterior,
            bolsaGeneradaReservaMes: expectedBolsaReserva,
            bolsaDescontadaVacacionesMes: expectedBolsaDescVac,
            bolsaLiquidadaVacacionesMes: expectedBolsaLiquidadaVac,
            bolsaHorasMes: expectedBolsaMes,
            bolsaHorasAcumulada: expectedBolsaAcumulada,
            deficitAnteriorPendiente: roundHours(runningDeficit),
            deficitPendienteAlCierre: expectedDeficitCierre,
            diferenciaRealVsTeoricasMes: rawMonthlyDiff,
          },
        };
      }

      runningDeficit = expectedDeficitCierre;
      runningBolsa = expectedBolsaAcumulada;
    }
  }

  return reconciled;
}
