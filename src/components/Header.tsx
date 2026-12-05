import React from 'react';
import { FileText, Table, Calendar, ShieldAlert, User as UserIcon, RefreshCw, CloudUpload, CloudDownload } from 'lucide-react';
import { ConvenioInfo, WorkerProfile, PayrollBreakdown, ValidatedMonthsMap } from '../types';
import { User as FirebaseUser } from 'firebase/auth';
import { DriveSyncBadge } from './DriveSyncBadge';
import { PWAInstallButton } from './PWAInstallButton';

interface HeaderProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
  selectedMonth: number;
  selectedYear: number;
  onChangeMonth: (year: number, month: number) => void;
  convenio: ConvenioInfo;
  profile: WorkerProfile;
  payroll: PayrollBreakdown;
  validatedMonths?: ValidatedMonthsMap;
  onOpenConvenioModal: () => void;
  onOpenProfileModal: () => void;
  onExportPDF: () => void;
  onExportExcel: () => void;
  user: FirebaseUser | null;
  isSyncing: boolean;
  lastSyncTime: Date | null;
  nominasFolderUrl?: string;
  isPullingFromDrive?: boolean;
  onPullFromDrive: () => void;
  onOpenLogin: () => void;
  onLogout: () => void;
  hasUnsavedChanges?: boolean;
  isUpdatingDrive?: boolean;
  onSaveToDrive?: () => void;
  hasAppUpdate?: boolean;
  isApplyingAppUpdate?: boolean;
  onApplyAppUpdate?: () => void;
}

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

export const Header: React.FC<HeaderProps> = ({
  currentTab,
  onSelectTab,
  selectedMonth,
  selectedYear,
  onChangeMonth,
  convenio,
  profile,
  payroll,
  validatedMonths,
  onOpenConvenioModal,
  onOpenProfileModal,
  onExportPDF,
  onExportExcel,
  user,
  isSyncing,
  lastSyncTime,
  nominasFolderUrl,
  isPullingFromDrive = false,
  onPullFromDrive,
  onOpenLogin,
  onLogout,
  hasUnsavedChanges = false,
  isUpdatingDrive = false,
  onSaveToDrive,
  hasAppUpdate = false,
  isApplyingAppUpdate = false,
  onApplyAppUpdate,
}) => {
  const hasExplicitConvenioYear = Boolean(convenio?.ratesByYear?.[selectedYear]);

  // Dynamic available years starting strictly at 2026 (plus configured Convenio years, validated years, and next year)
  const availableYears = React.useMemo(() => {
    const yearsSet = new Set<number>([2026, 2027]);
    if (convenio?.ratesByYear) {
      Object.keys(convenio.ratesByYear).forEach((y) => {
        const yNum = Number(y);
        if (yNum >= 2026) yearsSet.add(yNum);
      });
    }
    if (validatedMonths) {
      Object.keys(validatedMonths).forEach((mKey) => {
        const yNum = Number(mKey.split('-')[0]);
        if (yNum >= 2026) yearsSet.add(yNum);
      });
    }
    if (selectedYear >= 2026) {
      yearsSet.add(selectedYear);
      if (selectedYear + 1 <= 2040) yearsSet.add(selectedYear + 1);
    }
    return Array.from(yearsSet).sort((a, b) => a - b);
  }, [convenio, validatedMonths, selectedYear]);

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
      <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-4">
        {/* Brand Zone - Click returns to Menú Principal */}
        <button
          type="button"
          onClick={() => onSelectTab('inicio')}
          title="Volver al Menú Principal"
          className="flex items-center gap-3 text-left group cursor-pointer focus:outline-none"
        >
          <img
            src="/pwa-192x192.png"
            alt="Icono RutaNómina"
            className="w-9 h-9 rounded-xl shadow-sm object-cover shrink-0 border border-slate-200 group-hover:ring-2 group-hover:ring-blue-500/30 transition"
          />
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900 tracking-tight text-base sm:text-lg group-hover:text-blue-700 transition-colors">
                RutaNómina
              </span>
              <span className="hidden sm:inline-block text-xs text-slate-400 font-medium">·</span>
              <span className="hidden sm:inline-block text-xs text-slate-500 font-medium">
                {profile.companyName?.trim() || 'Transporte de Viajeros'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 -mt-0.5 capitalize">
              {currentTab === 'inicio' && 'Menú Principal'}
              {currentTab === 'nomina' && 'Cálculo y Liquidación'}
              {currentTab === 'calendario' && 'Cuadrante y Partes de Trabajo'}
              {currentTab === 'anual' && 'Calendario Anual y Bolsa de Horas'}
              {currentTab === 'turnos' && 'Base de Datos de Turnos'}
              {currentTab === 'extras' && 'Pluses Fuera de Convenio'}
            </p>
          </div>
        </button>

        {/* Center / Month Selector */}
        <div className="flex items-center gap-2">
          <div className="relative">
            <select
              value={`${selectedYear}-${selectedMonth}`}
              onChange={(e) => {
                const [y, m] = e.target.value.split('-').map(Number);
                onChangeMonth(y, m);
              }}
              className="appearance-none bg-slate-100 hover:bg-slate-200/80 text-slate-800 text-xs sm:text-sm font-semibold pl-3 pr-8 py-1.5 rounded-lg border border-slate-200/80 cursor-pointer transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/30"
            >
              <option value="2025-12">Diciembre 2025</option>
              {availableYears.map((y) =>
                MONTH_NAMES.map((name, idx) => (
                  <option key={`${y}-${idx + 1}`} value={`${y}-${idx + 1}`}>
                    {name} {y}
                  </option>
                ))
              )}
            </select>
            <Calendar className="w-3.5 h-3.5 text-slate-500 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>

          {/* Convenio Year Badge / Trigger */}
          <button
            onClick={onOpenConvenioModal}
            title={
              hasExplicitConvenioYear
                ? `Ver o actualizar horas anuales y sueldos del Convenio ${selectedYear}`
                : `El año ${selectedYear} hereda tablas de otro año. Pulsa para configurar sus horas anuales y sueldos.`
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors border cursor-pointer ${
              !hasExplicitConvenioYear
                ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                : 'bg-blue-50 text-blue-700 border-blue-200/70 hover:bg-blue-100'
            }`}
          >
            <ShieldAlert className={`w-3.5 h-3.5 shrink-0 ${!hasExplicitConvenioYear ? 'text-amber-600' : 'text-blue-600'}`} />
            <span>Convenio {selectedYear}</span>
            {!hasExplicitConvenioYear && (
              <span className="text-[10px] font-bold text-amber-700">(Configurar)</span>
            )}
          </button>
        </div>

        {/* Action Controls & Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onPullFromDrive}
            disabled={isPullingFromDrive || isUpdatingDrive}
            title="Traer los datos guardados en Google Drive a la app"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-xl transition-all border shrink-0 bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200 cursor-pointer disabled:opacity-60"
          >
            {isPullingFromDrive ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CloudDownload className="w-3.5 h-3.5 text-blue-600" />
            )}
            <span className="hidden md:inline">{isPullingFromDrive ? 'Trayendo...' : 'Traer Drive'}</span>
          </button>

          {onSaveToDrive && (
            <button
              type="button"
              onClick={onSaveToDrive}
              disabled={isUpdatingDrive || isPullingFromDrive}
              title={
                hasUnsavedChanges
                  ? 'Guardar en Google Drive los cambios locales tal como están ahora'
                  : 'Guardar en Google Drive el estado actual tal como está en la app'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-bold rounded-xl transition-all border shrink-0 ${
                isUpdatingDrive
                  ? 'bg-amber-500 text-white border-amber-600 shadow-sm cursor-wait'
                  : hasUnsavedChanges
                  ? 'bg-amber-500 hover:bg-amber-600 text-white border-amber-600 shadow-md ring-2 ring-amber-300/70 cursor-pointer'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 cursor-pointer'
              }`}
            >
              {isUpdatingDrive ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CloudUpload className="w-3.5 h-3.5" />
              )}
              <span>{isUpdatingDrive ? 'Guardando...' : 'Guardar Drive'}</span>
              {hasUnsavedChanges && !isUpdatingDrive && (
                <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
              )}
            </button>
          )}

          {hasAppUpdate && onApplyAppUpdate && (
            <button
              type="button"
              onClick={onApplyAppUpdate}
              disabled={isApplyingAppUpdate}
              title="Hay una nueva versión disponible. Pulsa para actualizar ahora."
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold text-slate-950 bg-emerald-400 hover:bg-emerald-300 border border-emerald-500 rounded-lg shadow-xs transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isApplyingAppUpdate ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{isApplyingAppUpdate ? 'Actualizando...' : 'Nueva versión'}</span>
              <span className="sm:hidden">Actualizar</span>
            </button>
          )}

          <PWAInstallButton />

          {/* Google Drive Status & User Badge */}
          <DriveSyncBadge
            user={user}
            isSyncing={isSyncing || isUpdatingDrive || isPullingFromDrive}
            isPullingFromDrive={isPullingFromDrive}
            isSavingToDrive={isUpdatingDrive}
            hasUnsavedChanges={hasUnsavedChanges}
            lastSyncTime={lastSyncTime}
            nominasFolderUrl={nominasFolderUrl}
            onPullFromDrive={onPullFromDrive}
            onSaveToDrive={onSaveToDrive}
            onOpenLogin={onOpenLogin}
            onLogout={onLogout}
          />

          <button
            onClick={onExportPDF}
            title="Exportar nómina y partes a PDF oficial"
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>PDF</span>
          </button>

          <button
            onClick={onExportExcel}
            title="Exportar reporte detallado en Excel (.xlsx)"
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
          >
            <Table className="w-3.5 h-3.5 text-emerald-600" />
            <span>Excel</span>
          </button>

          <button
            onClick={onOpenProfileModal}
            className="flex items-center gap-2 p-1 pl-2 sm:pl-2.5 bg-slate-100 hover:bg-slate-200/70 rounded-full border border-slate-200 transition-colors"
            title="Configuración de trabajador y empresa"
          >
            <span className="text-xs font-medium text-slate-700 max-w-[90px] sm:max-w-[110px] truncate hidden sm:inline">
              {profile.name?.trim() ? profile.name.trim().split(' ')[0] : 'Mi Perfil'}
            </span>
            <div className="w-7 h-7 rounded-full bg-slate-800 text-white flex items-center justify-center text-xs font-semibold">
              {profile.name?.trim() ? (
                profile.name.trim().charAt(0).toUpperCase()
              ) : (
                <UserIcon className="w-3.5 h-3.5" />
              )}
            </div>
          </button>
        </div>
      </div>
    </header>
  );
};
