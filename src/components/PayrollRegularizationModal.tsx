import React, { useEffect, useMemo, useState } from 'react';
import {
  PlusCircle,
  MinusCircle,
  Trash2,
  Calculator,
  CheckCircle2,
  X,
  ArrowRight,
  AlertCircle,
} from 'lucide-react';
import { PayrollAdjustmentItem, PayrollAdjustmentType } from '../types';
import { formatCurrency } from '../utils/exporter';

interface PayrollRegularizationModalProps {
  isOpen: boolean;
  year: number;
  month: number;
  monthName: string;
  initialAdjustments: PayrollAdjustmentItem[];
  onConfirmAndCalculate: (items: PayrollAdjustmentItem[]) => void;
  onSkipWithoutChanges: () => void;
}

const MONTHS_FULL_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

function parseDecimalAmount(raw: string): number {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(',', '.');
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.round(parsed * 100) / 100;
}

export const PayrollRegularizationModal: React.FC<PayrollRegularizationModalProps> = ({
  isOpen,
  year,
  month,
  monthName,
  initialAdjustments,
  onConfirmAndCalculate,
  onSkipWithoutChanges,
}) => {
  const [draftItems, setDraftItems] = useState<PayrollAdjustmentItem[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [adjType, setAdjType] = useState<PayrollAdjustmentType>('add');
  const [concept, setConcept] = useState('');
  const [amountText, setAmountText] = useState('');
  const [sourceMonthLabel, setSourceMonthLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const cloned = initialAdjustments.map((item) => ({ ...item }));
    setDraftItems(cloned);
    setShowForm(cloned.length > 0);
    setAdjType('add');
    setConcept('');
    setAmountText('');
    setSourceMonthLabel('');
    setNotes('');
    setFormError(null);
  }, [isOpen, initialAdjustments, year, month]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSkipWithoutChanges();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onSkipWithoutChanges]);

  const previousMonthOptions = useMemo(() => {
    const options: string[] = [];
    let curY = year;
    let curM = month;
    for (let i = 0; i < 12; i++) {
      curM -= 1;
      if (curM < 1) {
        curM = 12;
        curY -= 1;
      }
      if (curY < 2025) break;
      options.push(`${MONTHS_FULL_ES[curM - 1]} ${curY}`);
    }
    return options;
  }, [year, month]);

  if (!isOpen) return null;

  const totals = draftItems.reduce(
    (acc, item) => {
      if (item.type === 'subtract') {
        acc.sub += item.amount;
      } else {
        acc.add += item.amount;
      }
      return acc;
    },
    { add: 0, sub: 0 }
  );
  const netImpact = Math.round((totals.add - totals.sub) * 100) / 100;

  const buildPendingItemIfValid = (): PayrollAdjustmentItem | null => {
    const trimmedConcept = concept.trim();
    const parsedAmount = parseDecimalAmount(amountText);
    if (!trimmedConcept && parsedAmount === 0) return null;
    if (!trimmedConcept) {
      setFormError('Indica el concepto de la regularización (ej: Plus festivo no pagado).');
      return null;
    }
    if (parsedAmount <= 0) {
      setFormError('Introduce un importe mayor que 0,00 €.');
      return null;
    }
    setFormError(null);
    return {
      id: `adj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      concept: trimmedConcept,
      type: adjType,
      amount: parsedAmount,
      sourceMonthLabel: sourceMonthLabel.trim() || undefined,
      notes: notes.trim() || undefined,
    };
  };

  const handleAddDraftItem = () => {
    const item = buildPendingItemIfValid();
    if (!item) return;
    setDraftItems((prev) => [...prev, item]);
    setConcept('');
    setAmountText('');
    setNotes('');
    setFormError(null);
  };

  const handleRemoveDraftItem = (id: string) => {
    setDraftItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleConfirm = () => {
    const hasPendingInput = concept.trim().length > 0 || amountText.trim().length > 0;
    if (hasPendingInput) {
      const pending = buildPendingItemIfValid();
      if (!pending) return;
      onConfirmAndCalculate([...draftItems, pending]);
      return;
    }
    onConfirmAndCalculate(draftItems);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="regularization-modal-title"
    >
      <div className="bg-white rounded-3xl w-full max-w-xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 px-5 py-4 text-white flex items-start justify-between gap-3">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-blue-500/25 text-blue-200 border border-blue-400/30">
              <Calculator className="w-3 h-3" />
              <span>Antes de calcular · {monthName} {year}</span>
            </span>
            <h2 id="regularization-modal-title" className="text-base sm:text-lg font-extrabold leading-snug">
              ¿Hay algún concepto que sumar o restar en esta nómina?
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Regulariza errores de nóminas anteriores para <strong>cobrar (+)</strong> importes pendientes o <strong>descontar (−)</strong> conceptos cobrados indebidamente.
            </p>
          </div>
          <button
            type="button"
            onClick={onSkipWithoutChanges}
            aria-label="Cerrar"
            className="p-1.5 rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {/* Quick initial choice when there are no saved adjustments yet */}
          {!showForm && draftItems.length === 0 ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => onConfirmAndCalculate([])}
                  className="flex flex-col items-start justify-between p-4 rounded-2xl border-2 border-blue-600 bg-blue-50/70 hover:bg-blue-100/70 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between w-full mb-2">
                    <span className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center">
                      <CheckCircle2 className="w-5 h-5" />
                    </span>
                    <ArrowRight className="w-4 h-4 text-blue-700 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                  <p className="text-sm font-extrabold text-slate-900">
                    No, calcular sin ajustes
                  </p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Calcula la nómina de {monthName} {year} solo con los turnos y extras del mes.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setShowForm(true)}
                  className="flex flex-col items-start justify-between p-4 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-amber-50/60 hover:border-amber-300 text-left transition-all cursor-pointer group"
                >
                  <div className="flex items-center justify-between w-full mb-2">
                    <div className="flex items-center gap-1">
                      <span className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                        <PlusCircle className="w-4 h-4" />
                      </span>
                      <span className="w-8 h-8 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center">
                        <MinusCircle className="w-4 h-4" />
                      </span>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                  <p className="text-sm font-extrabold text-slate-900">
                    Sí, sumar o restar concepto
                  </p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Añade uno o varios importes para regularizar nóminas anteriores.
                  </p>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* List of current adjustments */}
              {draftItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
                      Conceptos a regularizar en {monthName} ({draftItems.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setDraftItems([])}
                      className="text-[11px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                    >
                      Quitar todos
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {draftItems.map((item) => {
                      const isSub = item.type === 'subtract';
                      return (
                        <div
                          key={item.id}
                          className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border ${
                            isSub
                              ? 'bg-rose-50/70 border-rose-200'
                              : 'bg-emerald-50/70 border-emerald-200'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded uppercase ${
                                  isSub
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-emerald-600 text-white'
                                }`}
                              >
                                {isSub ? '− Restar' : '+ Sumar'}
                              </span>
                              <span className="text-xs font-bold text-slate-900 truncate">
                                {item.concept}
                              </span>
                              {item.sourceMonthLabel && (
                                <span className="text-[10px] font-semibold text-slate-500 bg-white/80 px-1.5 py-0.5 rounded border border-slate-200">
                                  {item.sourceMonthLabel}
                                </span>
                              )}
                            </div>
                            {item.notes && (
                              <p className="text-[10px] text-slate-600 mt-0.5 truncate">
                                {item.notes}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-sm font-black font-mono ${
                                isSub ? 'text-rose-700' : 'text-emerald-700'
                              }`}
                            >
                              {isSub ? '−' : '+'}
                              {formatCurrency(item.amount)}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftItem(item.id)}
                              title="Eliminar ajuste"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-white transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Totals summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-100 border border-slate-200 text-xs">
                    <div className="flex items-center gap-3">
                      <span className="text-emerald-700 font-bold font-mono">
                        +{formatCurrency(totals.add)}
                      </span>
                      <span className="text-rose-700 font-bold font-mono">
                        −{formatCurrency(totals.sub)}
                      </span>
                    </div>
                    <span
                      className={`font-extrabold font-mono ${
                        netImpact >= 0 ? 'text-emerald-800' : 'text-rose-800'
                      }`}
                    >
                      Efecto neto: {netImpact >= 0 ? '+' : '−'}
                      {formatCurrency(Math.abs(netImpact))}
                    </span>
                  </div>
                </div>
              )}

              {/* Form to add a new regularization concept */}
              <div className="bg-slate-50 rounded-2xl border border-slate-200 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-800">
                    Añadir concepto de regularización
                  </span>
                </div>

                {/* Add vs Subtract toggle */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjType('add')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      adjType === 'add'
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
                    }`}
                  >
                    <PlusCircle className="w-4 h-4" />
                    <span>Sumar (+ a cobrar)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjType('subtract')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      adjType === 'subtract'
                        ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-rose-50'
                    }`}
                  >
                    <MinusCircle className="w-4 h-4" />
                    <span>Restar (− a descontar)</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Concepto *
                    </label>
                    <input
                      type="text"
                      value={concept}
                      onChange={(e) => {
                        setConcept(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      placeholder={
                        adjType === 'add'
                          ? 'Ej: Plus festivo pendiente / Diferencia horas'
                          : 'Ej: Descuento exceso abonado en nómina anterior'
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Importe (€) *
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={amountText}
                      onChange={(e) => {
                        setAmountText(e.target.value);
                        if (formError) setFormError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddDraftItem();
                        }
                      }}
                      placeholder="0,00"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono font-bold text-right text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Nómina de origen (opcional)
                    </label>
                    <select
                      value={sourceMonthLabel}
                      onChange={(e) => setSourceMonthLabel(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
                    >
                      <option value="">Sin especificar</option>
                      {previousMonthOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Observación / Motivo (opcional)
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Ej: Error en plus nocturnidad"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>

                {formError && (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2.5 py-1.5 rounded-lg border border-rose-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{formError}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleAddDraftItem}
                  className={`w-full py-2 px-3 rounded-xl text-xs font-extrabold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                    adjType === 'add'
                      ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : 'bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-300'
                  }`}
                >
                  {adjType === 'add' ? (
                    <PlusCircle className="w-4 h-4" />
                  ) : (
                    <MinusCircle className="w-4 h-4" />
                  )}
                  <span>Añadir concepto a la lista</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        {(showForm || draftItems.length > 0) && (
          <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={onSkipWithoutChanges}
              className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              Omitir y calcular
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-extrabold shadow-xs transition-colors cursor-pointer"
            >
              <Calculator className="w-4 h-4" />
              <span>
                {draftItems.length > 0
                  ? `Aplicar (${draftItems.length}) y calcular nómina`
                  : 'Calcular nómina'}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
